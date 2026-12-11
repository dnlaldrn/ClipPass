import type { JobView } from '@clippass/shared'

/** Consecutive failed polls before polling stops and the page offers Retry. */
export const MAX_FAILED_POLLS = 3

const TERMINAL_VELO = new Set(['failed', 'expired', 'cancelled'])

export const isTerminalVelo = (status: string | null) => status !== null && TERMINAL_VELO.has(status)

/** The server stops refreshing `veloStatus` once a job is paid, so only an unpaid job can end this way. */
export const checkoutEnded = (job: JobView) => job.status === 'awaiting_payment' && isTerminalVelo(job.veloStatus)

export const pollingEnded = (job: JobView) => job.status === 'done' || job.status === 'failed' || checkoutEnded(job)

/** The agent is busy until its `done` line is on the page; the Scribe may still run after it, before the status flips. */
export const agentWorking = (job: JobView) => job.status === 'running' && job.trace.at(-1)?.action !== 'done'

/** The done cue plays once: on the done line, or on the status flip when no done line was ever seen arriving. */
export const needsDoneCue = (prev: JobView['status'] | null, next: JobView['status'], doneCued: boolean) =>
  prev !== null && prev !== 'done' && next === 'done' && !doneCued

/** Polling stops at the limit. With nothing on screen yet, the first failure already shows Retry. */
export const showServerDown = (failures: number, hasJob: boolean) =>
  failures >= MAX_FAILED_POLLS || (!hasJob && failures > 0)

/** True once the Scribe has paid out every artist with a license in this reel; the page then hides "Pay out artists". */
export const scribePaidAll = (job: JobView) =>
  job.licenses.length > 0 && job.licenses.every((l) => job.scribe?.payouts.some((p) => p.name === l.artist) ?? false)
