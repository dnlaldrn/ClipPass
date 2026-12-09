import { agentConfig, askTool, type AgentConfig } from './client'

const KEY = 'sk-secret-key-123'
const cfg: AgentConfig = { key: KEY, model: 'gpt-oss-20b', baseUrl: 'http://router/v1' }
const tool = { name: 'pick', description: 'pick tags', schema: { type: 'object', properties: { a: { type: 'number' } } } }

const toolReply = (args: unknown) => ({ choices: [{ message: { content: null, tool_calls: [{ type: 'function', function: { name: 'pick', arguments: JSON.stringify(args) } }] } }] })
const textReply = (content: string | null) => ({ choices: [{ message: { content } }] })
const ok = (body: unknown) => new Response(JSON.stringify(body))
/** Fake router: answers each request from the queue and records what it was sent. */
function router(...replies: Response[]) {
  const seen: { url: string; headers: Headers; body: any }[] = []
  const fetch = (async (url: string, init?: RequestInit) => {
    seen.push({ url, headers: new Headers(init?.headers), body: JSON.parse(String(init?.body)) })
    const r = replies.shift()
    if (!r) throw new Error('unexpected extra request')
    return r
  }) as unknown as typeof globalThis.fetch
  return { fetch, seen }
}
const call = (fetch: typeof globalThis.fetch, timeoutMs = 1000) => askTool({ cfg, prompt: 'hello', tool, timeoutMs, fetch })
const ask = (fetch: typeof globalThis.fetch, timeoutMs = 1000) => call(fetch, timeoutMs).then((r) => r.out)
const routed = (body: unknown, via: string) => new Response(JSON.stringify(body), { headers: { 'x-routed-via': via } })

describe('agentConfig', () => {
  const env = { PLANNER_KEY: KEY, PLANNER_MODEL: 'gpt-oss-20b' }

  test('is null unless both the key and the model are set', () => {
    expect(agentConfig('PLANNER', {})).toBeNull()
    expect(agentConfig('PLANNER', { PLANNER_KEY: KEY })).toBeNull()
    expect(agentConfig('PLANNER', { PLANNER_MODEL: 'm' })).toBeNull()
  })

  test('defaults to the local router', () => {
    expect(agentConfig('PLANNER', env)).toEqual({ key: KEY, model: 'gpt-oss-20b', baseUrl: 'http://localhost:3001/v1' })
  })

  test('FREELLMAPI_URL loses a trailing slash and a per-agent URL wins over it', () => {
    expect(agentConfig('PLANNER', { ...env, FREELLMAPI_URL: 'http://r:1/v1/' })?.baseUrl).toBe('http://r:1/v1')
    expect(agentConfig('PLANNER', { ...env, FREELLMAPI_URL: 'http://r:1/v1', PLANNER_URL: 'http://t/v1/t/abc/' })?.baseUrl).toBe('http://t/v1/t/abc')
  })

  test('a :free suffix on a named model is allowed', () => {
    expect(agentConfig('AUDITOR', { AUDITOR_KEY: KEY, AUDITOR_MODEL: 'nvidia/nemotron-3-super:free' })?.model).toBe('nvidia/nemotron-3-super:free')
  })

  test.each(['auto', 'auto:fast', 'fusion', ' Auto ', 'Gemini-3.5-Flash', 'gemma-4-31b', 'openrouter/auto', 'openrouter/free', 'openrouter/auto:nitro'])('refuses the model %s and names the env var, not the key', (model) => {
    expect(() => agentConfig('AUDITOR', { AUDITOR_KEY: KEY, AUDITOR_MODEL: model })).toThrow(/AUDITOR_MODEL/)
    try { agentConfig('AUDITOR', { AUDITOR_KEY: KEY, AUDITOR_MODEL: model }) } catch (e) { expect(String(e)).not.toContain(KEY) }
  })
})

describe('askTool', () => {
  test('sends the key, the model, a forced tool call and a generous token budget, and returns the arguments', async () => {
    const { fetch, seen } = router(ok(toolReply({ a: 1 })))
    await expect(ask(fetch)).resolves.toEqual({ a: 1 })
    expect(seen).toHaveLength(1)
    expect(seen[0].url).toBe('http://router/v1/chat/completions')
    expect(seen[0].headers.get('authorization')).toBe(`Bearer ${KEY}`)
    expect(seen[0].body).toMatchObject({
      model: 'gpt-oss-20b',
      tool_choice: { type: 'function', function: { name: 'pick' } },
      tools: [{ type: 'function', function: { name: 'pick', parameters: tool.schema } }],
    })
    expect(seen[0].body.max_tokens).toBeGreaterThanOrEqual(512)
  })

  test('with no tool call it asks once more for the JSON in plain text, without tools', async () => {
    const { fetch, seen } = router(ok(textReply('sorry')), ok(textReply('{"a":2}')))
    await expect(ask(fetch)).resolves.toEqual({ a: 2 })
    expect(seen).toHaveLength(2)
    expect(seen[1].body.tools).toBeUndefined()
    expect(seen[1].body.tool_choice).toBeUndefined()
    expect(JSON.stringify(seen[1].body.messages)).toContain('JSON')
  })

  test('a think block before the JSON is stripped', async () => {
    const { fetch } = router(ok(textReply('x')), ok(textReply('<think>hmm {"b":0}</think>\n{"a":1}')))
    await expect(ask(fetch)).resolves.toEqual({ a: 1 })
  })

  test('a non-OK status, empty content and unparseable JSON each throw', async () => {
    await expect(ask(router(new Response('no', { status: 429 })).fetch)).rejects.toThrow(/429/)
    await expect(ask(router(ok(textReply('x')), ok(textReply(''))).fetch)).rejects.toThrow()
    await expect(ask(router(ok(textReply('x')), ok(textReply('not json'))).fetch)).rejects.toThrow()
  })

  const badTool = () => new Response(JSON.stringify({ error: { code: 'tool_use_failed', failed_generation: 'secret script text' } }), { status: 400 })

  test('a 400 on the forced tool call is retried once as plain text, without tools', async () => {
    const r = router(badTool(), ok(textReply('{"a":5}')))
    await expect(ask(r.fetch)).resolves.toEqual({ a: 5 })
    expect(r.seen).toHaveLength(2)
    expect(r.seen[1].body.tools).toBeUndefined()
  })

  test('two 400s throw with the provider code and nothing else from the body', async () => {
    const err = await ask(router(badTool(), badTool()).fetch).catch((e: Error) => e)
    expect(String(err)).toMatch(/http 400: tool_use_failed/)
    expect(String(err)).not.toContain('secret script text')
  })

  test('a wrong key (401) is not retried', async () => {
    const r = router(new Response('no', { status: 401 }))
    await expect(ask(r.fetch)).rejects.toThrow(/401/)
    expect(r.seen).toHaveLength(1)
  })

  test('an endpoint that never answers is abandoned at the timeout', async () => {
    const hang = ((_url: string, init?: RequestInit) =>
      new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof globalThis.fetch
    await expect(ask(hang, 20)).rejects.toThrow()
  })

  test('no thrown error carries the key', async () => {
    const boom = (async () => { throw new Error(`connect failed with Bearer ${KEY}`) }) as unknown as typeof globalThis.fetch
    for (const fetch of [boom, router(new Response('no', { status: 500 })).fetch]) {
      await ask(fetch).then(() => { throw new Error('should reject') }, (e) => expect(String(e)).not.toContain(KEY))
    }
  })
})

describe('what the router actually ran', () => {
  test('the model named in x-routed-via is returned, so a label never credits the wrong model', async () => {
    const r = await call(router(routed(toolReply({ a: 1 }), 'groq/openai/gpt-oss-120b')).fetch)
    expect(r).toEqual({ out: { a: 1 }, model: 'openai/gpt-oss-120b' })
  })

  test('without the header it is the pinned model', async () => {
    expect((await call(router(ok(toolReply({ a: 1 }))).fetch)).model).toBe('gpt-oss-20b')
  })

  test.each(['google/gemini-3.5-flash', 'google/gemma-4-31b', 'router/fusion'])('a router that fell back to %s is refused, and the error holds no key', async (via) => {
    await call(router(routed(toolReply({ a: 1 }), via)).fetch).then(() => { throw new Error('should reject') }, (e) => {
      expect(String(e)).toMatch(/banned|not allowed/i)
      expect(String(e)).not.toContain(KEY)
    })
  })

  test('a model named in the response body is checked too (OpenRouter sends no x-routed-via)', async () => {
    await expect(call(router(ok({ ...toolReply({ a: 1 }), model: 'google/gemini-3.5-flash' })).fetch)).rejects.toThrow(/not allowed/i)
    await expect(call(router(ok({ ...toolReply({ a: 1 }), model: 'nvidia/nemotron-3-super:free' })).fetch)).resolves.toMatchObject({ out: { a: 1 } })
  })

  test('the plain-text retry is checked too', async () => {
    await expect(call(router(ok(textReply('x')), routed(textReply('{"a":1}'), 'google/gemini-3.5-flash')).fetch)).rejects.toThrow(/banned|not allowed/i)
  })
})

describe('a reply that is text, the way most models answer', () => {
  const second = (text: string) => router(ok(textReply('x')), ok(textReply(text))).fetch
  test('JSON in a fenced block', async () => { await expect(ask(second('```json\n{"a":3}\n```'))).resolves.toEqual({ a: 3 }) })
  test('JSON after a lead-in sentence', async () => { await expect(ask(second('Here is the JSON: {"a":4} Hope that helps.'))).resolves.toEqual({ a: 4 }) })
  test('tool arguments that arrive as an object, not a string', async () => {
    const body = { choices: [{ message: { tool_calls: [{ function: { name: 'pick', arguments: { a: 5 } } }] } }] }
    await expect(ask(router(ok(body)).fetch)).resolves.toEqual({ a: 5 })
  })
})
