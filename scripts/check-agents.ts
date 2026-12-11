// Calls each configured model agent once and prints whether it answered. Never prints a key.
import { DEMO_SCRIPT } from '@clippass/shared'
import { agentConfig, llmAuditor, llmScribe, plannerPrompt, plannerTools, runLoop, type PlannerState } from '@clippass/agent'
import { loadDotEnv } from './env-file'

loadDotEnv()
const show = (name: string, model: string | undefined, answered: boolean, text = '') =>
  console.log(`${name.padEnd(8)} ${model ? model.padEnd(28) : 'off'.padEnd(28)} ${model ? (answered ? 'ANSWERED' : 'FELL BACK (see the warning above)') : ''} ${text}`)

const p = agentConfig('PLANNER', process.env)
if (p) {
  // one forced step on the opening state of the demo reel; nothing is bought
  const state: PlannerState = { script: DEMO_SCRIPT, mood: 'chill', budgetLeft: 25_000_000n, filled: new Set(), tried: new Set(), history: [] }
  let said = ''
  const r = await runLoop({
    name: 'Planner', agent: { cfg: p }, maxSteps: 1, stepMs: 30_000, prompt: () => plannerPrompt(state), tools: () => plannerTools(state),
    act: async (c) => { said = `${c.name}(${JSON.stringify(c.args)})`; return true },
  })
  show('Planner', p.model, r.end === 'finished', said || r.end)
} else show('Planner', undefined, false)

const a = agentConfig('AUDITOR', process.env)
if (a) {
  // the demo's overcharged quote; the Auditor should look it up and veto it
  const v = await llmAuditor({ cfg: a }, { lantern: 'G-LANTERN' })({ assetId: 'b-market', title: 'Night Market Lights', quoted: '0.18', payee: 'G-LANTERN', budgetLeft: '2.32' })
  show('Auditor', a.model, v !== null, v ? `${v.verdict}: ${v.reason}` : '')
} else show('Auditor', undefined, false)

const s = agentConfig('SCRIBE', process.env)
if (s) {
  // fake tools: every license verifies and every payout is pretend, so nothing on Testnet moves
  const license = { assetId: 'm-lofi', assetType: 'music' as const, title: 'Low Tide Lo-fi', artist: 'Lowtide Loops', artistAddress: 'G-LOWTIDE', price: '1800000', hash: '0'.repeat(64), licenseId: '0'.repeat(64), terms: 'single use in one reel', decision: 'check' }
  const paid: string[] = []
  const out = await llmScribe({ cfg: s }, {
    verify: async () => 'verified',
    payOut: async (artist) => ({ artist, name: 'Lowtide Loops', amount: '1800000', hash: '1'.repeat(64) }),
  })({ script: DEMO_SCRIPT, licenses: [license], passed: [{ title: 'Neon Crown (exclusive rights)', reason: 'over_limit' }] }, { check: () => {}, payout: (p) => paid.push(p.artist) })
  show('Scribe', s.model, out.recap !== undefined, `paid [${paid.join(', ')}] ${out.recap ?? ''}`)
} else show('Scribe', undefined, false)
