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
  const note = await llmAuditor(a)({ title: 'Night Market Lights', type: 'broll', listed: '0.12', quoted: '0.18', reason: 'quote 0.18 above listed 0.12 XLM' })
  show('Auditor', a.model, note !== null, note ?? '')
} else show('Auditor', undefined, false)

const s = agentConfig('SCRIBE', process.env)
if (s) {
  const recap = await llmScribe(s)({
    script: DEMO_SCRIPT,
    licenses: [{ title: 'Low Tide Lo-fi', artist: 'Lowtide Loops', price: '0.18' }],
    passed: [{ title: 'Neon Crown (exclusive rights)', reason: 'over_limit' }],
  })
  show('Scribe', s.model, recap !== null, recap ?? '')
} else show('Scribe', undefined, false)
