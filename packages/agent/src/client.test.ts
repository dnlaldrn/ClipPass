import { agentConfig, runLoop, type AgentConfig, type LoopTool, type ModelAgent } from './client'
import { fakeModel, type FakeReply } from './fakeModel'

const KEY = 'sk-secret-key-123'
const cfg: AgentConfig = { key: KEY, model: 'gpt-oss-20b', baseUrl: 'http://router/v1' }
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

describe('runLoop', () => {
  const TOOLS: LoopTool[] = [
    { name: 'buy', description: 'buy one', schema: { type: 'object', properties: { id: { type: 'string' } } } },
    { name: 'finish', description: 'stop', schema: { type: 'object', properties: {} } },
  ]
  const finish: FakeReply = { tool: 'finish', args: {} }
  /** A fake clock at a real epoch, so X-RateLimit-Reset values read as timestamps. */
  function clock() {
    let t = 1_765_000_000_000
    const sleeps: number[] = []
    return { now: () => t, sleep: async (ms: number) => { sleeps.push(ms); t += ms }, sleeps, t0: t }
  }
  const loop = (agent: ModelAgent, o: Partial<Parameters<typeof runLoop>[0]> = {}) => {
    const calls: { name: string; args: Record<string, unknown>; model: string }[] = []
    const result = runLoop({
      name: 'Test', agent, prompt: () => `step ${calls.length}`, tools: () => TOOLS, maxSteps: 10, stepMs: 30_000,
      act: async (c, model) => { calls.push({ ...c, model }); return c.name === 'finish' },
      ...o,
    })
    return result.then((r) => ({ r, calls }))
  }
  const sequence = (...replies: FakeReply[]) => (_p: string, i: number) => replies[i] ?? finish

  test('sends a fresh prompt, the tools and tool_choice required each step, and never re-sends history', async () => {
    const m = fakeModel(sequence({ tool: 'buy', args: { id: 'a' } }, { tool: 'buy', args: { id: 'b' } }, finish))
    const { r, calls } = await loop({ cfg, fetch: m.fetch })
    expect(r).toEqual({ end: 'finished', steps: 3, tokens: 300, model: 'gpt-oss-20b' })
    expect(calls.map((c) => [c.name, c.args])).toEqual([['buy', { id: 'a' }], ['buy', { id: 'b' }], ['finish', {}]])
    expect(m.prompts).toEqual(['step 0', 'step 1', 'step 2'])
    for (const b of m.bodies) {
      expect(b).toMatchObject({ model: 'gpt-oss-20b', max_tokens: 1024, temperature: 0, tool_choice: 'required' })
      expect(b.messages).toEqual([{ role: 'user', content: expect.any(String) }])
      expect(b.tools.map((t: { function: { name: string } }) => t.function.name)).toEqual(['buy', 'finish'])
    }
  })

  test('asks gpt-oss models for low reasoning effort, so their reasoning does not use up max_tokens before the tool call', async () => {
    const m = fakeModel(sequence(finish))
    await loop({ cfg: { ...cfg, model: 'openai/gpt-oss-120b' }, fetch: m.fetch })
    expect(m.bodies[0].reasoning_effort).toBe('low')
  })

  test('sends no reasoning_effort to other models', async () => {
    const m = fakeModel(sequence(finish))
    await loop({ cfg: { ...cfg, model: 'nvidia/nemotron-3.5-lightning:free' }, fetch: m.fetch })
    expect(m.bodies[0]).not.toHaveProperty('reasoning_effort')
  })

  test('only the first of several tool calls runs', async () => {
    const m = fakeModel(sequence({ tool: 'finish', args: {}, extra: [{ tool: 'buy', args: { id: 'x' } }] }))
    const { calls } = await loop({ cfg, fetch: m.fetch })
    expect(calls.map((c) => c.name)).toEqual(['finish'])
  })

  test('stops at the step cap', async () => {
    const m = fakeModel(() => ({ tool: 'buy', args: { id: 'a' } }))
    const { r } = await loop({ cfg, fetch: m.fetch }, { maxSteps: 4 })
    expect(r).toMatchObject({ end: 'step_cap', steps: 4 })
    expect(m.bodies).toHaveLength(4)
  })

  test('retries malformed replies up to 3 times without counting them as steps', async () => {
    const m = fakeModel(sequence({ status: 400, code: 'tool_use_failed' }, { text: 'no tool here' }, { tool: 'pay', args: {} }, finish))
    const { r } = await loop({ cfg, fetch: m.fetch })
    expect(r).toMatchObject({ end: 'finished', steps: 1 })
    expect(m.bodies).toHaveLength(4)

    const bad = fakeModel(sequence({ tool: 'finish', args: '{not json' }, { status: 400, code: 'tool_use_failed' }, { text: '' }, { tool: 'pay', args: {} }))
    const out = await loop({ cfg, fetch: bad.fetch })
    expect(out.r).toMatchObject({ end: 'error', steps: 0 })
    expect(out.calls).toEqual([])
    expect(bad.bodies).toHaveLength(4)
  })

  test('a 429 waits retry-after seconds within the deadline', async () => {
    const c = clock()
    const m = fakeModel(sequence({ status: 429, headers: { 'retry-after': '2' } }, finish))
    const { r } = await loop({ cfg, fetch: m.fetch, now: c.now, sleep: c.sleep })
    expect(c.sleeps).toEqual([2000])
    expect(r).toMatchObject({ end: 'finished', steps: 1 })
  })

  test('a 429 reads X-RateLimit-Reset as epoch ms or epoch seconds', async () => {
    for (const [reset, wait] of [[(t0: number) => t0 + 1500, 1500], [(t0: number) => (t0 + 3000) / 1000, 3000]] as const) {
      const c = clock()
      const m = fakeModel(sequence({ status: 429, headers: { 'x-ratelimit-reset': String(reset(c.t0)) } }, finish))
      const { r } = await loop({ cfg, fetch: m.fetch, now: c.now, sleep: c.sleep })
      expect(c.sleeps).toEqual([wait])
      expect(r.end).toBe('finished')
    }
  })

  test('a 429 past the deadline gives up at once', async () => {
    const c = clock()
    const m = fakeModel(sequence({ status: 429, headers: { 'retry-after': '60' } }))
    const { r } = await loop({ cfg, fetch: m.fetch, now: c.now, sleep: c.sleep }, { stepMs: undefined, totalMs: 20_000 })
    expect(r).toMatchObject({ end: 'deadline', steps: 0 })
    expect(c.sleeps).toEqual([])
    expect(m.bodies).toHaveLength(1)
  })

  test('an OpenRouter 429 with the reset only in its error body gives up at once', async () => {
    const c = clock()
    const reset = String(c.t0 + 5 * 3_600_000) // OpenRouter's daily free quota: reset hours away, in error.metadata.headers
    const m = fakeModel(sequence({ status: 429, body: { error: { code: 429, metadata: { headers: { 'X-RateLimit-Reset': reset } } } } }))
    const { r } = await loop({ cfg, fetch: m.fetch, now: c.now, sleep: c.sleep }, { stepMs: undefined, totalMs: 20_000 })
    expect(r).toMatchObject({ end: 'deadline', steps: 0 })
    expect(c.sleeps).toEqual([])
    expect(m.bodies).toHaveLength(1)
  })

  test('a model that never answers ends at the deadline', async () => {
    const m = fakeModel(() => 'hang')
    const { r } = await loop({ cfg, fetch: m.fetch }, { stepMs: 20 })
    expect(r).toMatchObject({ end: 'deadline', steps: 0 })
  })

  test('401, a banned route and a network error end in error with no key in the message', async () => {
    const runs = [
      fakeModel(() => ({ status: 401 })),
      fakeModel(() => finish, { routedVia: 'google/gemini-3.5-flash' }),
      fakeModel(() => finish, { bodyModel: 'google/gemma-4-31b' }),
      fakeModel(() => { throw new Error(`connect refused ${KEY}`) }),
    ]
    for (const m of runs) {
      const { r, calls } = await loop({ cfg, fetch: m.fetch })
      expect(r.end).toBe('error')
      expect(r.error).toMatch(/^model request failed/)
      expect(r.error).not.toContain(KEY)
      expect(calls).toEqual([])
    }
  })

  test('a think block around string arguments is stripped', async () => {
    const m = fakeModel(sequence({ tool: 'finish', args: '<think>hmm</think>{"why":"done"}' }))
    const { calls } = await loop({ cfg, fetch: m.fetch })
    expect(calls[0].args).toEqual({ why: 'done' })
  })

  test('the routed model is returned and handed to each act', async () => {
    const m = fakeModel(sequence(finish), { routedVia: 'groq/openai/gpt-oss-120b' })
    const { r, calls } = await loop({ cfg, fetch: m.fetch })
    expect(r.model).toBe('openai/gpt-oss-120b')
    expect(calls[0].model).toBe('openai/gpt-oss-120b')
  })
})
