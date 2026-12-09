import type { AssetType } from '@clippass/shared'
import { askTool, type AgentConfig } from './client'

/** What the Auditor is shown about one quote the agent did not pay. Prices are XLM strings. */
export type AuditCtx = { title: string; type: AssetType; listed: string; quoted: string; reason: string }
/** Never rejects. Null means no note. */
export type Auditor = (ctx: AuditCtx) => Promise<string | null>

const MAX_CHARS = 200

/**
 * The Auditor agent: one plain sentence on why the agent passed on a quote. It runs only after the code has already
 * decided not to pay, and its text is only ever shown, so it cannot change what is bought.
 */
export function llmAuditor(cfg: AgentConfig, o: { timeoutMs?: number; fetch?: typeof fetch } = {}): Auditor {
  return async (ctx) => {
    const prompt = [
      'A shopping agent just passed on a stock-media quote. In one plain sentence of at most 25 words, say why, using only these facts.',
      `Asset: ${ctx.title} (${ctx.type}). Listed price: ${ctx.listed} XLM. Quoted price: ${ctx.quoted} XLM. Decision: ${ctx.reason}.`,
    ].join('\n')
    try {
      const { out: raw, model } = await askTool({
        cfg, prompt, timeoutMs: o.timeoutMs ?? 8_000, fetch: o.fetch,
        tool: { name: 'explain', description: 'Record the one-sentence explanation.', schema: { type: 'object', properties: { sentence: { type: 'string' } }, required: ['sentence'] } },
      })
      const out = raw as { sentence?: unknown } | null
      const s = typeof out?.sentence === 'string' ? out.sentence.trim() : ''
      return s && s.length <= MAX_CHARS ? `${model}: ${s}` : null
    } catch (e) {
      console.warn(`auditor skipped: ${e instanceof Error ? e.message : String(e)}`)
      return null
    }
  }
}
