import { askTool, type AgentConfig } from './client'

/** What the Scribe is told about one finished reel. Prices are XLM strings. */
export type RecapFacts = {
  script: string
  licenses: { title: string; artist: string; price: string }[]
  passed: { title?: string; reason: string }[]
}
/** Never rejects. Null means no recap. */
export type Scribe = (facts: RecapFacts) => Promise<string | null>

const MAX_CHARS = 400

/**
 * The Scribe agent: a short recap of a finished reel for the job page. It sees facts only and its text is only shown,
 * so it cannot change what was bought.
 */
export function llmScribe(cfg: AgentConfig, o: { timeoutMs?: number; fetch?: typeof fetch } = {}): Scribe {
  return async (f) => {
    const prompt = [
      'Write a 2 to 3 sentence recap of a finished video reel for its creator. Use only the facts below; do not invent clips, artists, prices or reasons.',
      `Script: "${f.script.slice(0, 500)}"`,
      `Licensed: ${f.licenses.map((l) => `${l.title} by ${l.artist} for ${l.price} XLM`).join('; ') || 'nothing'}.`,
      `Passed on or refused: ${f.passed.map((p) => `${p.title ?? 'a lane'} (${p.reason})`).join('; ') || 'nothing'}.`,
    ].join('\n')
    try {
      const { out: raw, model } = await askTool({
        cfg, prompt, timeoutMs: o.timeoutMs ?? 15_000, fetch: o.fetch,
        tool: { name: 'recap', description: 'Record the recap text.', schema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] } },
      })
      const out = raw as { text?: unknown } | null
      const t = typeof out?.text === 'string' ? out.text.trim() : ''
      return t && t.length <= MAX_CHARS ? `${model}: ${t}` : null
    } catch (e) {
      console.warn(`scribe skipped: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }
}
