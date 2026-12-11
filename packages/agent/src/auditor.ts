import { fromStroops } from '@noirx402/agent-sdk'
import { ARTISTS, ASSETS, assetById, type ArtistId, type AuditVerdict } from '@clippass/shared'
import { runLoop, type ModelAgent } from './client'

/** One quote, as the Auditor is shown it before any payment. Prices are XLM strings; the catalog listing is not included. */
export type QuoteFacts = { assetId: string; title: string; quoted: string; payee: string; budgetLeft: string }
/** Never rejects. Null means no verdict, and the rules decide alone. */
export type Auditor = (q: QuoteFacts) => Promise<AuditVerdict | null>

const MAX_REASON = 200

/**
 * The Auditor agent: reviews each quote before the code checks and the card, looking things up in the catalog, then approves or vetoes.
 * It can only block. An approve still has to pass decide.ts and the card.
 */
export function llmAuditor(agent: ModelAgent, payees: Partial<Record<ArtistId, string>>): Auditor {
  return async (q) => {
    const history: string[] = []
    let verdict: AuditVerdict | null = null
    const prompt = () => [
      'You audit a stock-media payment before a shopping agent pays it. Look up the quoted asset in the catalog, then approve the payment or veto it with a short reason. Veto a quote that does not match the catalog.',
      `Quote: ${q.title} (${q.assetId}), ${q.quoted} XLM, payable to ${q.payee}. Budget left: ${q.budgetLeft} XLM.`,
      'What you found so far:',
      ...(history.length ? history.map((h) => `- ${h}`) : ['- nothing yet']),
    ].join('\n')
    const reason = { type: 'string', description: `At most ${MAX_REASON} characters.` }
    let lookedUp = false
    // lookup is left out once the quoted asset's entry is in the prompt: a model shown its own result again looked it up again (Dec 11)
    const tools = () => [
      ...(lookedUp ? [] : [{ name: 'lookup', description: 'Read one asset’s catalog entry.', schema: { type: 'object', properties: { assetId: { type: 'string', enum: ASSETS.map((a) => a.id) } }, required: ['assetId'] } }]),
      { name: 'approve', description: 'Let the payment go ahead.', schema: { type: 'object', properties: { reason }, required: ['reason'] } },
      { name: 'veto', description: 'Block the payment.', schema: { type: 'object', properties: { reason }, required: ['reason'] } },
    ]
    try {
      await runLoop({
        name: 'Auditor', agent, maxSteps: 4, totalMs: 20_000, prompt, tools,
        act: async ({ name, args }, model) => {
          if (name === 'lookup') {
            const a = assetById(String(args.assetId))
            if (args.assetId === q.assetId) lookedUp = true
            history.push(a
              ? `${a.id}: listed ${fromStroops(a.price)} XLM, artist ${ARTISTS[a.artist].name}, account ${payees[a.artist] ?? 'unknown'}`
              : `${String(args.assetId).slice(0, 20)}: no such asset`)
            return false
          }
          const text = typeof args.reason === 'string' ? args.reason.trim() : ''
          if (!text || text.length > MAX_REASON) { history.push(`${name} refused: the reason must be 1 to ${MAX_REASON} characters`); return false }
          verdict = { model, verdict: name === 'veto' ? 'veto' : 'approve', reason: text }
          return true
        },
      })
    } catch (e) {
      console.warn(`auditor stopped: ${e instanceof Error ? e.message : String(e)}`)
    }
    return verdict
  }
}
