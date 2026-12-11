import type { NoirSigner } from '@noirx402/agent-sdk'
import { fromStroops } from '@noirx402/agent-sdk'
import { runAgent, type NoirPort, type Auditor, type ModelAgent, type Scribe } from '@clippass/agent'
import { randomUUID } from 'node:crypto'
import { ARTISTS, assetById, type JobView } from '@clippass/shared'
import type { JobStore } from './jobs'
import type { ActivityLog } from './activity'

/**
 * Runs jobs one at a time. Every job pays with the same agent key, and concurrent transactions from one
 * account collide on its sequence number, so a second job would fail mid-purchase.
 */
export function createJobQueue(run: (jobId: string) => Promise<void>): (jobId: string) => Promise<void> {
  let chain = Promise.resolve()
  return (jobId) => (chain = chain.then(() => run(jobId)))
}

/** Runs the agent for a paid job, streaming its decisions into the job so polling shows progress. Never rejects. */
export async function runJob(
  jobId: string,
  d: {
    jobs: JobStore; noir: NoirPort; agent: NoirSigner; deviceHash: string; baseUrl: string; delayMs?: number
    planner?: ModelAgent; auditor?: Auditor; scribe?: Scribe; activity?: ActivityLog
    /** The model behind each agent, for the page's legend. */
    agents?: JobView['agents']
  },
): Promise<void> {
  const job = d.jobs.get(jobId)
  if (!job) return
  job.status = 'running'
  if (d.agents) job.agents = d.agents
  try {
    const result = await runAgent({
      script: job.script, mood: job.mood, budget: job.budget, baseUrl: d.baseUrl, noir: d.noir, agent: d.agent,
      deviceHash: d.deviceHash, log: (dec) => {
        job.trace.push(dec)
        if (dec.action === 'refused') {
          const asset = dec.assetId ? assetById(dec.assetId) : undefined
          d.activity?.record({
            id: randomUUID(), // the feed is public and the job id is the only key to a reel
            at: dec.at, kind: 'refused',
            amount: dec.price ?? '0', title: dec.title, reason: dec.reason,
            ...(asset ? { artist: ARTISTS[asset.artist].name } : {}),
          })
        }
      }, delayMs: d.delayMs, planner: d.planner, auditor: d.auditor,
      onLicense: (l) => {
        job.licenses.push(l) // live, so the sheet fills while polling and survives a crash
        d.activity?.recordLicense(l)
      },
    })
    // before 'done', so the page sees the recap with the finished job; the Scribe has its own timeout and never rejects
    const recap = await d.scribe?.({
      script: job.script,
      licenses: result.licenses.map((l) => ({ title: l.title, artist: l.artist, price: fromStroops(BigInt(l.price)) })),
      passed: job.trace.filter((t) => t.action === 'skip' || t.action === 'refused').map((t) => ({ title: t.title, reason: t.reason })),
    }).catch(() => null)
    if (recap) job.recap = recap
    job.summary = result.summary
    job.status = 'done'
  } catch (e) {
    job.status = 'failed'
    job.trace.push({ at: new Date().toISOString(), action: 'failed', reason: `agent crashed: ${e instanceof Error ? e.message : String(e)}` })
    console.error(`job ${jobId} failed`, e)
  }
}
