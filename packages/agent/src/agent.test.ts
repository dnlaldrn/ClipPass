import { NoirContractError, type NoirSigner } from '@noirx402/agent-sdk'
import { DEMO_SCRIPT, POLICY_MAX, assetById, type Decision, type Mood } from '@clippass/shared'
import { makePlan, pick, runAgent, paidFetch, type Auditor, type AuditCtx, type NoirPort, type Planner } from './index'

const signer: NoirSigner = { publicKey: 'GAGENT', signTransaction: async () => '' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

/** Plays the stock library: 402 quote payable to the artist without proof, a license with one. */
function fakeMerchant(o: { notFound?: boolean; markup?: bigint; overcharge?: Record<string, bigint>; licenseBody?: unknown } = {}) {
  const proofs: string[] = []
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const id = url.split('/').pop()!
    const asset = assetById(id)
    if (!asset) return json(404, { error: 'unknown asset' })
    const proof = new Headers(init?.headers).get('X-Payment')
    if (!proof) {
      const price = (o.overcharge?.[id] ?? asset.price + (o.markup ?? 0n)).toString()
      return json(402, { quoteId: `q-${id}`, price, asset: 'CSAC', merchant: `G-${asset.artist}`, network: 'testnet', expiresAt: '' })
    }
    proofs.push(proof)
    return o.notFound ? json(402, { reason: 'not_found' }) : json(200, o.licenseBody === undefined ? { assetId: id, licenseId: proof } : o.licenseBody)
  }) as typeof globalThis.fetch
  return { fetch: fakeFetch, proofs }
}

/** Mirrors the on-chain policy: refuses anything over the 1 XLM cap, and everything once revoked after `revokeAfter` payments. */
function fakeNoir(o: { throwOnce?: boolean; revokeAfter?: number } = {}) {
  const authorized: { amount: bigint; merchant: string }[] = []
  const counts = { checks: 0 }
  let thrown = false
  const noir: NoirPort = {
    checkPayment: async (p) => {
      counts.checks++
      if (o.revokeAfter !== undefined && authorized.length >= o.revokeAfter) return { ok: false, reason: 'no_agent' }
      return p.amount > POLICY_MAX ? { ok: false, reason: 'over_limit' } : { ok: true }
    },
    authorizePayment: async (p) => {
      if (o.throwOnce && !thrown) { thrown = true; throw new NoirContractError('paymentEscrow', 7, 'DuplicateAuth', 'authorize') }
      authorized.push({ amount: p.amount, merchant: p.merchant })
      return { hash: `tx${authorized.length}`, nonce: 0n }
    },
  }
  return { noir, authorized, counts }
}

async function run(budget: bigint, m = fakeMerchant(), n = fakeNoir(), script = DEMO_SCRIPT, mood: Mood = 'chill', planner?: Planner, auditor?: Auditor) {
  const log: Decision[] = []
  const result = await runAgent({
    script, mood, budget, baseUrl: 'http://merchant', noir: n.noir, agent: signer, deviceHash: 'ab'.repeat(32),
    log: (d) => log.push(d), fetch: m.fetch, delayMs: 0, planner, auditor,
  })
  return { log, result, ...n, ...m }
}

const runWith = (o: { budget: bigint; planner?: Planner }) => run(o.budget, fakeMerchant(), fakeNoir(), DEMO_SCRIPT, 'chill', o.planner)

test('licenses retain the paid response licenseId and terms', async () => {
  const { result } = await run(25_000_000n, fakeMerchant({ licenseBody: { licenseId: 'license-from-merchant', terms: 'merchant terms' } }))
  expect(result.licenses).toHaveLength(3)
  for (const license of result.licenses) expect(license).toMatchObject({ licenseId: 'license-from-merchant', terms: 'merchant terms' })
})

test('missing or invalid license fields fall back to the hash and reel terms', async () => {
  for (const licenseBody of [null, {}, { licenseId: 42, terms: false }]) {
    const { result } = await run(25_000_000n, fakeMerchant({ licenseBody }))
    expect(result.licenses).toHaveLength(3)
    for (const license of result.licenses) {
      expect(license.licenseId).toBe(license.hash)
      expect(license.terms).toBe('single use in one reel')
    }
  }
})

test('plan: exclusive first, then music, b-roll, sfx', () => {
  expect(makePlan(DEMO_SCRIPT, 'chill').map((s) => s.type)).toEqual(['exclusive', 'music', 'broll', 'sfx'])
  expect(makePlan(DEMO_SCRIPT, 'chill')[2].tags).toEqual(['rain', 'night', 'market', 'street', 'food'])
})

test('matching ignores case, punctuation and suffixes', () => {
  expect(makePlan('RAIN!!! Night-markets… street-food', 'chill')[2].tags.sort()).toEqual(['food', 'market', 'night', 'rain', 'street'])
})

test('demo reel licenses three assets from three artists and the card refuses the exclusive', async () => {
  const { result, log, authorized } = await run(25_000_000n)
  expect(result.licenses.map((l) => l.assetId)).toEqual(['m-lofi', 'b-market', 's-sizzle'])
  expect(new Set(result.licenses.map((l) => l.artistAddress)).size).toBe(3)
  expect(result.spent).toBe(3_500_000n)
  expect(log.find((d) => d.assetId === 'x-crown')).toMatchObject({ action: 'refused', reason: 'over_limit', title: 'Neon Crown (exclusive rights)' })
  expect(authorized.some((a) => a.amount === 20_000_000n)).toBe(false)
  expect(result.summary).toBe([
    'Licensed 3 assets from 3 artists: Low Tide Lo-fi, Night Market Lights, Wok Sizzle.',
    'Spent 0.35 of 2.5 XLM.',
    'Refused by card: Neon Crown (exclusive rights) (exclusive, over_limit).',
  ].join('\n'))
})

test('pick reason: cheaper of equal matches', async () => {
  const { result } = await run(25_000_000n)
  const why = Object.fromEntries(result.licenses.map((l) => [l.assetId, l.decision]))
  expect(why['s-sizzle']).toMatch(/^picked Wok Sizzle over Market Crowd: same match, 0.02 cheaper/)
})

test('same tag on repeated slots still licenses distinct assets', async () => {
  const planner: Planner = async (_s, _m, slots) => slots.flatMap((s) => (s.type === 'broll' ? [s, s, s].map((b) => ({ ...b, tags: ['market'] })) : [s]))
  const { result } = await runWith({ budget: 25_000_000n, planner })
  const broll = result.licenses.filter((l) => l.assetType === 'broll')
  expect(broll.map((l) => l.assetId)).toEqual(['b-market', 'b-food', 'b-drizzle'])
  expect(broll[1].decision).toMatch(/^Night Market Lights already tried in this reel; next best Street Food Close-ups/)
})

test('script with no tag words still fills every slot', async () => {
  const { result } = await run(25_000_000n, fakeMerchant(), fakeNoir(), 'hello world')
  expect(result.licenses.map((l) => l.assetType)).toEqual(['music', 'broll', 'sfx'])
  expect(result.licenses[1].decision).toMatch(/^no tag match; cheapest unused: City Drizzle/)
})

test('quote above the listed price is skipped', async () => {
  const { result, log } = await run(25_000_000n, fakeMerchant({ markup: 1n })) // every quote is listed price + 1 stroop
  expect(result.licenses).toEqual([])
  for (const d of log.filter((d) => d.assetId)) expect(d).toMatchObject({ action: 'skip', reason: expect.stringMatching(/^quote .* above listed .* XLM$/) })
})

test('an overcharged quote is skipped and the next asset in the same lane is bought', async () => {
  const { result, log } = await run(25_000_000n, fakeMerchant({ overcharge: { 'b-market': 1_800_000n } }))
  expect(result.licenses.map((l) => l.assetId)).toEqual(['m-lofi', 'b-food', 's-sizzle'])
  expect(new Set(result.licenses.map((l) => l.artistAddress)).size).toBe(3)
  expect(log.filter((d) => d.assetType === 'broll').map((d) => [d.action, d.assetId])).toEqual([['skip', 'b-market'], ['paid', 'b-food']])
  expect(log.find((d) => d.assetId === 'b-market')!.reason).toBe('quote 0.18 above listed 0.12 XLM')
  expect(result.licenses[1].decision).toMatch(/^Night Market Lights already tried in this reel; next best Street Food Close-ups/)
})

test('a lane whose every quote is skipped logs no extra used-up line', async () => {
  const { log } = await run(25_000_000n, fakeMerchant({ markup: 1n }))
  expect(log.filter((d) => d.assetType === 'sfx').map((d) => d.assetId)).toEqual(['s-sizzle', 's-crowd', 's-rain', 's-whoosh'])
})

test('a card-wide refusal stops the reel', async () => {
  const { result, log, counts } = await run(25_000_000n, fakeMerchant(), fakeNoir({ revokeAfter: 1 }))
  expect(result.licenses.map((l) => l.assetId)).toEqual(['m-lofi'])
  expect(log.find((d) => d.assetId === 'b-market')).toMatchObject({ action: 'refused', reason: 'no_agent' })
  expect(log.some((d) => d.assetType === 'sfx')).toBe(false)
  expect(counts.checks).toBe(3) // exclusive, music, b-roll; nothing after the refusal
  expect(result.summary.split('\n').at(-1)).toBe('Stopped: the card refused the agent (no_agent), so it made no more purchases.')
})

test('over budget is skipped', async () => {
  const { log } = await runWith({ budget: 1_000_000n, planner: async (_s, _m, slots) => slots.slice(1) }) // 0.1 XLM, no exclusive
  expect(log.find((d) => d.assetId === 'm-lofi')).toMatchObject({ action: 'skip', reason: expect.stringMatching(/^over budget/) })
})

test('NoirContractError fails only that purchase', async () => {
  const { log, result } = await run(25_000_000n, fakeMerchant(), fakeNoir({ throwOnce: true }))
  expect(log.find((d) => d.action === 'failed')!.assetId).toBe('m-lofi') // first authorize; the exclusive never reaches it
  expect(result.licenses.map((l) => l.assetId)).toEqual(['b-market', 's-sizzle'])
})

test('pick returns null when a lane is used up', () => {
  expect(pick({ type: 'exclusive', tags: ['chill'], why: '' }, new Set(['x-crown']))).toBeNull()
})

test('gives up after 3 not_found retries', async () => {
  const m = fakeMerchant({ notFound: true })
  const r = await paidFetch('http://merchant/api/assets/s-sizzle', async () => 'txX', { fetch: m.fetch, delayMs: 0 })
  expect(r).toEqual({ status: 'rejected', reason: 'not_found', hash: 'txX' })
  expect(m.proofs).toHaveLength(3)
})

test('declined quote makes no proof request', async () => {
  const m = fakeMerchant()
  expect(await paidFetch('http://merchant/api/assets/s-sizzle', async () => null, { fetch: m.fetch })).toEqual({ status: 'declined' })
  expect(m.proofs).toHaveLength(0)
})

describe('plan row names the planner', () => {
  test('a model-tagged slot puts its model on the plan decision', async () => {
    const planner: Planner = async (_s, _m, slots) => slots.map((s, i) => (i === 2 ? { ...s, by: 'm' } : s))
    const { log } = await runWith({ budget: 25_000_000n, planner })
    expect(log.find((d) => d.action === 'plan')?.planner).toBe('m')
  })
  test('the rule plan has no planner', async () => {
    const { log } = await runWith({ budget: 25_000_000n })
    expect(log.find((d) => d.action === 'plan')).not.toHaveProperty('planner')
  })
})

describe('auditor', () => {
  const overcharge = () => fakeMerchant({ overcharge: { 'b-market': 1_800_000n } })

  test('explains the skip and the card refusal, and is never asked about a paid asset', async () => {
    const asked: AuditCtx[] = []
    const auditor: Auditor = async (ctx) => { asked.push(ctx); return `m: about ${ctx.title}` }
    const { log, result } = await run(25_000_000n, overcharge(), fakeNoir(), DEMO_SCRIPT, 'chill', undefined, auditor)
    expect(log.find((d) => d.action === 'skip' && d.assetId === 'b-market')).toMatchObject({ note: 'm: about Night Market Lights' })
    expect(log.find((d) => d.action === 'refused' && d.assetId === 'x-crown')).toMatchObject({ note: 'm: about Neon Crown (exclusive rights)' })
    expect(asked).toContainEqual({ title: 'Night Market Lights', type: 'broll', listed: '0.12', quoted: '0.18', reason: 'quote 0.18 above listed 0.12 XLM' })
    expect(asked).toContainEqual({ title: 'Neon Crown (exclusive rights)', type: 'exclusive', listed: '2', quoted: '2', reason: 'over_limit' })
    const paidTitles = result.licenses.map((l) => l.title)
    expect(asked.some((c) => paidTitles.includes(c.title))).toBe(false)
    expect(log.filter((d) => d.action === 'paid').every((d) => d.note === undefined)).toBe(true)
  })

  test.each([
    ['rejects', async () => { throw new Error('boom') }],
    ['returns nothing', async () => null],
  ])('an auditor that %s changes nothing about what is bought', async (_name, auditor) => {
    const base = await run(25_000_000n, overcharge())
    const withAuditor = await run(25_000_000n, overcharge(), fakeNoir(), DEMO_SCRIPT, 'chill', undefined, auditor as Auditor)
    expect(withAuditor.result).toEqual(base.result)
    expect(withAuditor.authorized).toEqual(base.authorized)
    expect(withAuditor.log.some((d) => d.note !== undefined)).toBe(false)
    expect(withAuditor.log.map((d) => d.reason)).toEqual(base.log.map((d) => d.reason))
  })
})
