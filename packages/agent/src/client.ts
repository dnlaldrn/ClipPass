export type AgentConfig = { key: string; model: string; baseUrl: string }
export type AgentPrefix = 'PLANNER' | 'AUDITOR' | 'SCRIBE'

/**
 * One agent's settings from env: `<PREFIX>_KEY`, `<PREFIX>_MODEL`, and the router URL
 * (`<PREFIX>_URL` wins over `FREELLMAPI_URL`). Null when the agent is not set up.
 * The model must be pinned: the router cannot exclude Google per request, and AGENTS.md bans the Gemini API.
 */
export function agentConfig(prefix: AgentPrefix, env: Record<string, string | undefined>): AgentConfig | null {
  const key = env[`${prefix}_KEY`]
  const model = env[`${prefix}_MODEL`]?.trim()
  if (!key || !model) return null
  if (/(^|\/)(auto|free|fusion)\b(?!-)|gemini|gemma/i.test(model)) {
    throw new Error(`${prefix}_MODEL must be one pinned, non-Gemini model id (got "${model}")`)
  }
  const url = env[`${prefix}_URL`] || env.FREELLMAPI_URL || 'http://localhost:3001/v1'
  return { key, model, baseUrl: url.replace(/\/+$/, '') }
}

type Message = { content?: string | null; tool_calls?: { function?: { name?: unknown; arguments?: unknown } }[] }
type ChatError = Error & { status?: number; code?: string; headers?: Headers }

/** A router that quietly falls back (it retries the next model on a 429) must not land on Gemini, which AGENTS.md bans, or blend models. */
const BANNED_ROUTE = /gemini|gemma|fusion/i

/** Drops a model's reasoning block; some free routes put it in the reply text. */
const stripThink = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()

/**
 * One chat-completion request. Returns the reply message, the model the router says it ran (`x-routed-via`, else the pinned one)
 * and the tokens it used. Throws on any failure, and when the router routed to a banned model; the message never holds the key or the URL.
 */
async function chat(cfg: AgentConfig, extra: object, prompt: string, signal: AbortSignal | undefined, doFetch: typeof fetch): Promise<{ message: Message; model: string; tokens: number }> {
  let res: Response
  try {
    res = await doFetch(`${cfg.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${cfg.key}` },
      signal,
      // free routes can spend hidden reasoning tokens, so a small budget returns empty text
      body: JSON.stringify({ model: cfg.model, max_tokens: 1024, temperature: 0, messages: [{ role: 'user', content: prompt }], ...extra }),
    })
  } catch (e) {
    throw new Error(`model request failed (${e instanceof Error ? e.name : 'error'})`)
  }
  if (!res.ok) {
    // the provider's short error code (e.g. tool_use_failed) says why; the body itself can echo the prompt, so only the code is kept
    const raw = await res.json().then((b: { error?: { code?: unknown } }) => b?.error?.code, () => undefined)
    const code = typeof raw === 'string' && /^[a-z_]{1,40}$/i.test(raw) ? raw : undefined
    throw Object.assign(new Error(`model request failed (http ${res.status}${code ? ': ' + code : ''})`), { status: res.status, code, headers: res.headers })
  }
  const via = res.headers.get('x-routed-via') ?? ''
  if (BANNED_ROUTE.test(via)) throw new Error('model request failed (the router used a model that is not allowed)')
  const body = (await res.json()) as { model?: unknown; choices?: { message?: Message }[]; usage?: { total_tokens?: unknown } }
  // OpenRouter and similar name the model that ran in the body, not in a header
  if (typeof body.model === 'string' && BANNED_ROUTE.test(body.model)) throw new Error('model request failed (the router used a model that is not allowed)')
  const tokens = typeof body.usage?.total_tokens === 'number' ? body.usage.total_tokens : 0
  return { message: body.choices?.[0]?.message ?? {}, model: via ? via.slice(via.indexOf('/') + 1) : cfg.model, tokens } // 'groq/openai/gpt-oss-120b' → 'openai/gpt-oss-120b'
}

/**
 * Asks a model for one structured answer through an OpenAI-style chat endpoint.
 * First a forced tool call; a route that ignores tools, or answers 400 to it, gets one more request asking for the same JSON as text.
 * Returns the parsed object for the caller to validate, with the model the router says it ran.
 */
export async function askTool(o: {
  cfg: AgentConfig
  prompt: string
  tool: { name: string; description: string; schema: object }
  timeoutMs: number
  fetch?: typeof fetch
}): Promise<{ out: unknown; model: string }> {
  const doFetch = o.fetch ?? fetch
  const signal = AbortSignal.timeout(o.timeoutMs) // one deadline for both requests
  // a malformed forced tool call comes back as a 400 (Groq: tool_use_failed); ask once more in plain text. Other statuses are not retried.
  const first = await chat(o.cfg, {
    tools: [{ type: 'function', function: { name: o.tool.name, description: o.tool.description, parameters: o.tool.schema } }],
    tool_choice: { type: 'function', function: { name: o.tool.name } },
  }, o.prompt, signal, doFetch).catch((e: { status?: number }) => { if (e.status === 400) return null; throw e })
  const args = first?.message.tool_calls?.[0]?.function?.arguments
  if (first && args && typeof args === 'object') return { out: args, model: first.model }
  if (first && typeof args === 'string' && args.trim()) return { out: parse(args), model: first.model }

  const second = await chat(o.cfg, {}, `${o.prompt}\n\nAnswer with only a JSON object matching this JSON schema, nothing else:\n${JSON.stringify(o.tool.schema)}`, signal, doFetch)
  return { out: parse(second.message.content ?? ''), model: second.model }
}

export type LoopTool = { name: string; description: string; schema: object }
/** How a loop ended: the model called a finishing tool the caller accepted, or it ran out of steps or time, or a request failed. */
export type LoopEnd = 'finished' | 'step_cap' | 'deadline' | 'error'
export type LoopResult = { end: LoopEnd; steps: number; tokens: number; model: string; error?: string }
/** A model agent as the loops take it: its config, plus seams for tests. */
export type ModelAgent = { cfg: AgentConfig; fetch?: typeof fetch; sleep?: (ms: number) => Promise<void>; now?: () => number }

/** Malformed replies (a 400 tool_use_failed, no tool call, an unknown tool, unparseable arguments) retried per loop; they are not steps. */
const MALFORMED_RETRIES = 3

/** How long a 429 asks to wait: Groq's retry-after in seconds, or OpenRouter's X-RateLimit-Reset as epoch ms, epoch s or seconds. */
function waitMs(h: Headers | undefined, now: number): number {
  const after = h?.get('retry-after')
  if (after && Number.isFinite(Number(after))) return Math.max(0, Number(after) * 1000)
  const reset = Number(h?.get('x-ratelimit-reset') ?? NaN)
  if (Number.isFinite(reset)) return Math.max(0, reset > 1e12 ? reset - now : reset > 1e9 ? reset * 1000 - now : reset * 1000)
  return 1000
}

/**
 * An agent loop: each step builds the prompt fresh from the caller's state (the chat history is never re-sent), forces one tool call
 * from `tools()`, and runs it through `act`, which returns true when the agent is done. It ends when `act` says so, at `maxSteps`,
 * at the deadline (`stepMs` per model call including 429 waits, `totalMs` for the whole loop), or on a request that fails.
 * A throw from `act` is the caller's own error, so it propagates. Logs one line per loop, never the key.
 */
export async function runLoop(o: {
  name: string
  agent: ModelAgent
  prompt: () => string
  tools: () => LoopTool[]
  act: (call: { name: string; args: Record<string, unknown> }, model: string) => Promise<boolean>
  maxSteps: number
  stepMs?: number
  totalMs?: number
}): Promise<LoopResult> {
  const { cfg } = o.agent
  const doFetch = o.agent.fetch ?? fetch
  const now = o.agent.now ?? Date.now
  const sleep = o.agent.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)))
  const loopEnd = o.totalMs === undefined ? Infinity : now() + o.totalMs
  let steps = 0, tokens = 0, malformed = 0, model = cfg.model
  const done = (end: LoopEnd, error?: string): LoopResult => {
    console.log(`${o.name}: ${end} after ${steps} steps, ${tokens} tokens (${model})${error ? `: ${error}` : ''}`)
    return { end, steps, tokens, model, ...(error && { error }) }
  }

  while (steps < o.maxSteps) {
    const callEnd = Math.min(loopEnd, now() + (o.stepMs ?? Infinity))
    const tools = o.tools()
    const prompt = o.prompt()
    const extra = { tools: tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.schema } })), tool_choice: 'required' }
    let reply: Awaited<ReturnType<typeof chat>> | null = null
    for (;;) {
      const left = callEnd - now()
      if (left <= 0) return done('deadline')
      const signal = Number.isFinite(left) ? AbortSignal.timeout(left) : undefined
      try {
        reply = await chat(cfg, extra, prompt, signal, doFetch)
        break
      } catch (e) {
        if (signal?.aborted) return done('deadline')
        const err = e as ChatError
        if (err.status === 429) {
          const wait = waitMs(err.headers, now())
          if (now() + wait >= callEnd) return done('deadline')
          await sleep(wait)
          continue
        }
        if (err.status === 400 && err.code === 'tool_use_failed') break
        return done('error', err.message)
      }
    }
    if (reply) { tokens += reply.tokens; model = reply.model }
    const fn = reply?.message.tool_calls?.[0]?.function
    let args: unknown
    try { args = typeof fn?.arguments === 'string' ? parse(fn.arguments) : fn?.arguments } catch { args = undefined }
    if (typeof fn?.name !== 'string' || !tools.some((t) => t.name === fn.name) || !args || typeof args !== 'object') {
      if (++malformed > MALFORMED_RETRIES) return done('error', 'model request failed (malformed tool calls)')
      continue
    }
    steps++
    if (await o.act({ name: fn.name, args: args as Record<string, unknown> }, model)) return done('finished')
  }
  return done('step_cap')
}

function parse(text: string): unknown {
  const t = stripThink(text)
  if (!t) throw new Error('model returned nothing')
  // models answer in text with a code fence or a lead-in sentence, so take the outermost braces
  const span = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)
  for (const candidate of [t, span]) { try { return JSON.parse(candidate) } catch { /* try the next */ } }
  throw new Error('model reply was not JSON')
}
