import type { AddressInfo } from 'node:net'
import type { NoirSigner } from '@noirx402/agent-sdk'
import { DEMO_SCRIPT, NOIR_TESTNET_CONTRACTS, POLICY_MAX } from '@clippass/shared'
import type { NoirPort } from '@clippass/agent'
import { createApp } from './app'
import { JobStore } from './jobs'
import { QuoteStore } from './quotes'
import { createVerifier } from './verifier'
import { merchantRouter } from './merchant'
import { runJob, createJobQueue } from './runner'
import type { Auditor, Scribe, RecapFacts } from '@clippass/agent'
import { ActivityLog } from './activity'

const PAYEES = { lowtide: 'GLOW', lantern: 'GLAN', kestrel: 'GKES', fern: 'GFERN' }
const DEVICE = 'ab'.repeat(32)
const agent: NoirSigner = { publicKey: 'GAGENT', signTransaction: async () => '' }

async function setup(noirOverride?: Partial<NoirPort>) {
  const quotes = new QuoteStore()
  const verifier = createVerifier({ quotes, deviceHash: DEVICE })
  const activity = new ActivityLog()
  const server = createApp({ webOrigin: '*', routers: [merchantRouter({ quotes, verifier, payees: PAYEES })] }).listen(0)
  await new Promise((r) => server.once('listening', r))
  const baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  let n = 0
  const noir: NoirPort = {
    checkPayment: async (p) => (p.amount > POLICY_MAX ? { ok: false, reason: 'over_limit' } : { ok: true }),
    authorizePayment: async (p) => {
      const hash = `tx${++n}`
      // stands in for noir.watch delivering the on-chain event
      verifier.recordEvent({ txHash: hash, contractId: NOIR_TESTNET_CONTRACTS.paymentEscrow, merchant: p.merchant, deviceHash: p.deviceHash, amount: p.amount })
      activity.recordPayment({
        id: `e-${hash}`, type: 'payment.authorized', txHash: hash, contractId: NOIR_TESTNET_CONTRACTS.paymentEscrow,
        merchant: p.merchant, deviceHash: p.deviceHash, amount: p.amount, ledger: n, ledgerClosedAt: new Date().toISOString(),
      }, PAYEES)
      return { hash, nonce: 0n }
    },
    ...noirOverride,
  }
  const jobs = new JobStore()
  jobs.create({ jobId: 'j1', script: DEMO_SCRIPT, mood: 'chill', budget: 25_000_000n, paymentIntentId: 'pi', checkoutUrl: 'c' })
  jobs.markPaid('j1')
  return { jobs, noir, baseUrl, activity, close: () => server.close() }
}

test('runJob records refusals and enriches paid activity as licenses arrive', async () => {
  const s = await setup()
  try {
    await runJob('j1', { ...s, agent, deviceHash: DEVICE, delayMs: 0 })
    const items = s.activity.list()
    const paid = items.filter((item) => item.kind === 'paid')
    expect(paid).toHaveLength(3)
    for (const license of s.jobs.get('j1')!.licenses) {
      expect(paid.find((item) => item.id === license.hash)).toMatchObject({
        title: license.title, artist: license.artist, address: license.artistAddress, amount: license.price, hash: license.hash,
      })
    }
    expect(items.filter((item) => item.kind === 'refused')).toEqual([expect.objectContaining({
      id: expect.not.stringContaining('j1'), title: 'Neon Crown (exclusive rights)',
      amount: '20000000', reason: 'over_limit', artist: 'Kestrel Studio',
    })])
    expect(items.find((item) => item.kind === 'refused')!.hash).toBeUndefined()
  } finally { s.close() }
})

test('runJob marks done and stores trace', async () => {
  const s = await setup()
  await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0 })
  s.close()
  const job = s.jobs.get('j1')!
  expect(job.status).toBe('done')
  expect(job.licenses.map((l) => l.assetId)).toEqual(['m-lofi', 'b-food', 's-sizzle'])
  expect(job.trace.find((d) => d.assetId === 'x-crown')!.action).toBe('refused')
  expect(job.trace.find((d) => d.assetId === 'b-market')).toMatchObject({ action: 'skip', reason: 'quote 0.18 above listed 0.12 XLM' }) // the merchant's overcharge
  expect(job.summary).toMatch(/^Licensed 3 assets from 3 artists/)
})

test('runJob records which model runs each agent', async () => {
  const s = await setup()
  const agents = { planner: 'p', auditor: null, scribe: 's' }
  await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0, agents })
  s.close()
  expect(s.jobs.get('j1')!.agents).toEqual(agents)
  expect(s.jobs.view('j1')!.agents).toEqual(agents)
})

test('licenses show up as they are paid and survive a crash mid-reel', async () => {
  const s = await setup()
  const authorize = s.noir.authorizePayment
  let calls = 0
  s.noir.authorizePayment = async (p) => {
    if (++calls === 3) throw new Error('rpc timeout') // not a NoirContractError: aborts the reel
    return authorize(p)
  }
  await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0 })
  s.close()
  const job = s.jobs.get('j1')!
  expect(job.status).toBe('failed')
  expect(job.licenses.map((l) => l.assetId)).toEqual(['m-lofi', 'b-food']) // the two paid before the crash
})

test('runJob marks failed on crash', async () => {
  const s = await setup({ checkPayment: async () => { throw new Error('rpc down') } })
  await expect(runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0 })).resolves.toBeUndefined()
  s.close()
  const job = s.jobs.get('j1')!
  expect(job.status).toBe('failed')
  expect(job.trace.at(-1)!.reason).toMatch(/rpc down/)
})

test('queued jobs never pay concurrently (one agent key = one sequence number)', async () => {
  const s = await setup()
  s.jobs.create({ jobId: 'j2', script: DEMO_SCRIPT, mood: 'chill', budget: 25_000_000n, paymentIntentId: 'pi2', checkoutUrl: 'c' })
  s.jobs.markPaid('j2')
  let inFlight = 0
  const authorize = s.noir.authorizePayment
  s.noir.authorizePayment = async (p) => {
    if (++inFlight > 1) throw new Error('tx_bad_seq')
    await new Promise((r) => setTimeout(r, 20))
    try { return await authorize(p) } finally { inFlight-- }
  }
  const enqueue = createJobQueue((id) => runJob(id, { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0 }))
  await Promise.all([enqueue('j1'), enqueue('j2')])
  s.close()
  expect(s.jobs.get('j1')!.status).toBe('done')
  expect(s.jobs.get('j2')!.status).toBe('done')
})

describe('scribe', () => {
  test('the recap is stored before the job is done, and is built from the reel’s facts', async () => {
    const s = await setup()
    let facts!: RecapFacts
    let statusDuring = ''
    const scribe: Scribe = async (f) => { facts = f; statusDuring = s.jobs.get('j1')!.status; return 'm: recap text' }
    await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0, scribe })
    s.close()
    const job = s.jobs.get('j1')!
    expect(job.recap).toBe('m: recap text')
    expect(job.status).toBe('done')
    expect(statusDuring).toBe('running')
    expect(facts.script).toBe(DEMO_SCRIPT)
    expect(facts.licenses.map((l) => l.title)).toEqual(job.licenses.map((l) => l.title))
    expect(facts.licenses[0]).toEqual({ title: 'Low Tide Lo-fi', artist: 'Lowtide Loops', price: '0.18' })
    expect(facts.passed).toContainEqual({ title: 'Night Market Lights', reason: 'quote 0.18 above listed 0.12 XLM' })
    expect(facts.passed).toContainEqual({ title: 'Neon Crown (exclusive rights)', reason: 'over_limit' })
    expect(s.jobs.view('j1')!.recap).toBe('m: recap text')
  })

  test('a scribe that rejects or returns nothing leaves the reel exactly as it was', async () => {
    const run = async (scribe?: Scribe) => {
      const s = await setup()
      await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0, scribe })
      s.close()
      return s.jobs.get('j1')!
    }
    const base = await run()
    for (const scribe of [async () => { throw new Error('boom') }, async () => null] as Scribe[]) {
      const job = await run(scribe)
      expect(job.status).toBe('done')
      expect(job.recap).toBeUndefined()
      expect(job.licenses.map((l) => [l.assetId, l.price])).toEqual(base.licenses.map((l) => [l.assetId, l.price]))
      expect(job.summary).toBe(base.summary)
    }
  })
})

test('an auditor given to runJob explains the merchant’s overcharge on the job trace', async () => {
  const s = await setup()
  const auditor: Auditor = async (ctx) => `m: ${ctx.title} quoted ${ctx.quoted}`
  await runJob('j1', { jobs: s.jobs, noir: s.noir, agent, deviceHash: DEVICE, baseUrl: s.baseUrl, delayMs: 0, auditor })
  s.close()
  expect(s.jobs.get('j1')!.trace.find((d) => d.assetId === 'b-market')).toMatchObject({ action: 'skip', note: 'm: Night Market Lights quoted 0.18' })
})
