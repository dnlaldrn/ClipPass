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

type Message = { content?: string | null; tool_calls?: { function?: { arguments?: unknown } }[] }

/** A router that quietly falls back (it retries the next model on a 429) must not land on Gemini, which AGENTS.md bans, or blend models. */
const BANNED_ROUTE = /gemini|gemma|fusion/i

/** Drops a model's reasoning block; some free routes put it in the reply text. */
const stripThink = (s: string) => s.replace(/<think>[\s\S]*?<\/think>/gi, '').trim()

/**
 * Asks a model for one structured answer through an OpenAI-style chat endpoint.
 * First a forced tool call; a route that ignores tools, or answers 400 to it, gets one more request asking for the same JSON as text.
 * Returns the parsed object for the caller to validate, with the model the router says it ran (`x-routed-via`, else the pinned one).
 * Throws on any failure, and when the router routed to a banned model; the message never holds the key or the URL.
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
  const call = async (extra: object, prompt: string): Promise<{ message: Message; model: string }> => {
    let res: Response
    try {
      res = await doFetch(`${o.cfg.baseUrl}/chat/completions`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${o.cfg.key}` },
        signal,
        // free routes can spend hidden reasoning tokens, so a small budget returns empty text
        body: JSON.stringify({ model: o.cfg.model, max_tokens: 1024, temperature: 0, messages: [{ role: 'user', content: prompt }], ...extra }),
      })
    } catch (e) {
      throw new Error(`model request failed (${e instanceof Error ? e.name : 'error'})`)
    }
    if (!res.ok) {
      // the provider's short error code (e.g. tool_use_failed) says why; the body itself can echo the prompt, so only the code is kept
      const code = await res.json().then((b: { error?: { code?: unknown } }) => b?.error?.code, () => undefined)
      throw Object.assign(new Error(`model request failed (http ${res.status}${typeof code === 'string' && /^[a-z_]{1,40}$/i.test(code) ? ': ' + code : ''})`), { status: res.status })
    }
    const via = res.headers.get('x-routed-via') ?? ''
    if (BANNED_ROUTE.test(via)) throw new Error('model request failed (the router used a model that is not allowed)')
    const body = (await res.json()) as { model?: unknown; choices?: { message?: Message }[] }
    // OpenRouter and similar name the model that ran in the body, not in a header
    if (typeof body.model === 'string' && BANNED_ROUTE.test(body.model)) throw new Error('model request failed (the router used a model that is not allowed)')
    const message = body.choices?.[0]?.message ?? {}
    return { message, model: via ? via.slice(via.indexOf('/') + 1) : o.cfg.model } // 'groq/openai/gpt-oss-120b' → 'openai/gpt-oss-120b'
  }

  // a malformed forced tool call comes back as a 400 (Groq: tool_use_failed); ask once more in plain text. Other statuses are not retried.
  const first = await call({
    tools: [{ type: 'function', function: { name: o.tool.name, description: o.tool.description, parameters: o.tool.schema } }],
    tool_choice: { type: 'function', function: { name: o.tool.name } },
  }, o.prompt).catch((e: { status?: number }) => { if (e.status === 400) return null; throw e })
  const args = first?.message.tool_calls?.[0]?.function?.arguments
  if (first && args && typeof args === 'object') return { out: args, model: first.model }
  if (first && typeof args === 'string' && args.trim()) return { out: parse(args), model: first.model }

  const second = await call({}, `${o.prompt}\n\nAnswer with only a JSON object matching this JSON schema, nothing else:\n${JSON.stringify(o.tool.schema)}`)
  return { out: parse(second.message.content ?? ''), model: second.model }
}

function parse(text: string): unknown {
  const t = stripThink(text)
  if (!t) throw new Error('model returned nothing')
  // models answer in text with a code fence or a lead-in sentence, so take the outermost braces
  const span = t.slice(t.indexOf('{'), t.lastIndexOf('}') + 1)
  for (const candidate of [t, span]) { try { return JSON.parse(candidate) } catch { /* try the next */ } }
  throw new Error('model reply was not JSON')
}
