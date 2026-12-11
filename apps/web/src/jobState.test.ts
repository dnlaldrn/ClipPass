import type { JobStatus, JobView } from '@clippass/shared'
import { agentWorking, checkoutEnded, isTerminalVelo, MAX_FAILED_POLLS, needsDoneCue, pollingEnded, scribePaidAll, showServerDown } from './jobState'
import { SAMPLE_JOB } from './sample'

const job = (status: JobStatus, veloStatus: string | null) => ({ status, veloStatus }) as JobView

test('failed, expired and cancelled are the terminal Velo statuses', () => {
  for (const s of ['failed', 'expired', 'cancelled']) expect(isTerminalVelo(s)).toBe(true)
  for (const s of ['awaiting_route', 'created', 'pending', 'paid', null]) expect(isTerminalVelo(s)).toBe(false)
})

test('polling ends on a finished reel or a dead checkout, and not before', () => {
  for (const s of ['failed', 'expired', 'cancelled']) expect(pollingEnded(job('awaiting_payment', s))).toBe(true)
  expect(pollingEnded(job('done', 'paid'))).toBe(true)
  expect(pollingEnded(job('failed', null))).toBe(true)
  expect(pollingEnded(job('awaiting_payment', 'pending'))).toBe(false)
  expect(pollingEnded(job('awaiting_payment', null))).toBe(false)
  expect(pollingEnded(job('paid', 'paid'))).toBe(false)
  expect(pollingEnded(job('running', 'paid'))).toBe(false)
})

test('a paid reel is never treated as an ended checkout', () => {
  expect(checkoutEnded(job('running', 'failed'))).toBe(false)
})

test('Retry shows from the first failure on an empty page, and at the limit once a reel is showing', () => {
  expect(MAX_FAILED_POLLS).toBe(3)
  expect(showServerDown(0, false)).toBe(false)
  expect(showServerDown(1, false)).toBe(true)
  expect(showServerDown(2, true)).toBe(false)
  expect(showServerDown(3, true)).toBe(true)
})

test('the agent is working until its done line is on the page, even while the Scribe still runs', () => {
  const at = (action: string) => ({ at: '', action, reason: '' })
  const running = (...trace: string[]) => ({ status: 'running', trace: trace.map(at) }) as unknown as JobView
  expect(agentWorking(running('plan', 'paid'))).toBe(true)
  expect(agentWorking(running('plan', 'paid', 'done'))).toBe(false)
  expect(agentWorking({ status: 'done', trace: [] } as unknown as JobView)).toBe(false)
})

test('the done cue plays once: when the line arrives, or on the flip if it never did', () => {
  expect(needsDoneCue('running', 'done', false)).toBe(true)
  expect(needsDoneCue('running', 'done', true)).toBe(false) // the done line already played it
  expect(needsDoneCue('done', 'done', false)).toBe(false)
  expect(needsDoneCue(null, 'done', false)).toBe(false) // opened on a finished reel
})

test('scribePaidAll is true only when every artist in the reel was paid', () => {
  const names = [...new Set(SAMPLE_JOB.licenses.map((l) => l.artist))]
  const paid = (ns: string[]): JobView => ({ ...SAMPLE_JOB, scribe: { model: 'm', checks: [], payouts: ns.map((name) => ({ artist: 'lowtide', name, amount: '1', hash: 'h' })) } })
  expect(scribePaidAll(paid(names))).toBe(true)
  expect(scribePaidAll(paid(names.slice(1)))).toBe(false) // one artist held back
  expect(scribePaidAll(SAMPLE_JOB)).toBe(false) // no Scribe ran
  expect(scribePaidAll({ ...paid(names), licenses: [] })).toBe(false)
})
