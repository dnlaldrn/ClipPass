import { NoirContractError, type NoirSigner } from '@noirx402/agent-sdk'
import { DEMO_SCRIPT, POLICY_MAX, assetById, type Decision, type Mood } from '@clippass/shared'
import { makePlan, pick, runAgent, paidFetch, type Auditor, type AuditCtx, type ModelAgent, type NoirPort } from './index'
import { fakeModel, type FakeReply } from './fakeModel'

const signer: NoirSigner = { publicKey: 'GAGENT', signTransaction: async () => '' }
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status })

/** Plays the stock library: 402 quote payable to the artist without proof, a license with one. */
function fakeMerchant(o: { notFound?: boolean; markup?: bigint; overcharge?: Record<string, bigint>; licenseBody?: unknown } = {}) {
  const proofs: string[] = []
  const quotes: string[] = []
  const fakeFetch = (async (url: string, init?: RequestInit) => {
    const id = url.split('/').pop()!
    const asset = assetById(id)
    if (!asset) return json(404, { error: 'unknown asset' })
    const proof = new Headers(init?.headers).get('X-Payment')
    if (!proof) {
      quotes.push(id)
      const price = (o.overcharge?.[id] ?? asset.price + (o.markup ?? 0n)).toString()
      return json(402, { quoteId: `q-${id}`, price, asset: 'CSAC', merchant: `G-${asset.artist}`, network: 'testnet', expiresAt: '' })
    }
    proofs.push(proof)
    return o.notFound ? json(402, { reason: 'not_found' }) : json(200, o.licenseBody === undefined ? { assetId: id, licenseId: proof } : o.licenseBody)
  }) as typeof globalThis.fetch
  return { fetch: fakeFetch, proofs, quotes }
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

async function run(budget: bigint, m = fakeMerchant(), n = fakeNoir(), script = DEMO_SCRIPT, mood: Mood = 'chill', planner?: ModelAgent, auditor?: Auditor) {
  const log: Decision[] = []
  const result = await runAgent({
    script, mood, budget, baseUrl: 'http://merchant', noir: n.noir, agent: signer, deviceHash: 'ab'.repeat(32),
    log: (d) => log.push(d), fetch: m.fetch, delayMs: 0, planner, auditor,
  })
  return { log, result, ...n, ...m }
}

const runWith = (o: { budget: bigint }) => run(o.budget)

const P_CFG = { key: 'k', model: 'p-model', baseUrl: 'http://m' }
const buy = (assetId: string, why = 'fits the script'): FakeReply => ({ tool: 'buy', args: { assetId, why } })
const finishCall: FakeReply = { tool: 'finish', args: { why: 'the reel is complete' } }
/** A reel with a scripted Planner: its tool calls in order, then `after` (finish by default) for every later step. */
async function plannerRun(replies: FakeReply[], o: { budget?: bigint; merchant?: ReturnType<typeof fakeMerchant>; noir?: ReturnType<typeof fakeNoir>; after?: FakeReply; auditor?: Auditor } = {}) {
  const model = fakeModel((_p, i) => replies[i] ?? o.after ?? finishCall)
  const r = await run(o.budget ?? 25_000_000n, o.merchant ?? fakeMerchant(), o.noir ?? fakeNoir(), DEMO_SCRIPT, 'chill', { cfg: P_CFG, fetch: model.fetch }, o.auditor)
  return { ...r, model }
}
const ids = (r: { licenses: { assetId: string }[] }) => r.licenses.map((l) => l.assetId)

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

test('pick skips an asset already tried in this reel and says so', () => {
  const picked = pick({ type: 'broll', tags: ['market'], why: '' }, new Set(['b-market']))
  expect(picked?.asset.id).toBe('b-food')
  expect(picked?.why).toMatch(/^Night Market Lights already tried in this reel; next best Street Food Close-ups/)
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
  const { log } = await runWith({ budget: 1_000_000n }) // 0.1 XLM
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
  test('a Planner run puts its model on the plan decision', async () => {
    const { log } = await plannerRun([buy('m-lofi'), buy('b-glass'), buy('s-rain'), finishCall])
    expect(log.find((d) => d.action === 'plan')?.planner).toBe('p-model')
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

describe('Planner agent', () => {
  test('picks every asset; each decision carries its model and why', async () => {
    const { result, log } = await plannerRun([buy('m-lofi', 'calm rain mood'), buy('b-glass'), buy('s-rain'), finishCall])
    expect(ids(result)).toEqual(['m-lofi', 'b-glass', 's-rain'])
    for (const d of log.filter((d) => d.action === 'paid')) {
      expect(d.pick).toEqual({ model: 'p-model', why: expect.any(String) })
      expect(d.reason).toMatch(/^the Planner's pick; /)
    }
    expect(log.find((d) => d.assetId === 'm-lofi')!.pick!.why).toBe('calm rain mood')
    expect(result.licenses[0].decision).toBe("the Planner's pick; 0.18 XLM within budget and card policy")
    expect(log.some((d) => d.assetId === 'x-crown')).toBe(false)
  })

  test('adapts after the card refuses the exclusive', async () => {
    const { model, log, result } = await plannerRun([buy('x-crown'), buy('m-drift'), buy('b-glass'), buy('s-rain'), finishCall])
    expect(log.find((d) => d.assetId === 'x-crown')).toMatchObject({ action: 'refused', reason: 'over_limit', pick: { model: 'p-model' } })
    expect(model.prompts[1]).toContain('x-crown: refused by the card (over_limit)')
    const offered = model.bodies[1].tools.find((t: any) => t.function.name === 'buy').function.parameters.properties.assetId.enum
    expect(offered).not.toContain('x-crown')
    expect(offered).toContain('m-drift')
    expect(ids(result)).toEqual(['m-drift', 'b-glass', 's-rain'])
  })

  test('adapts after a skip by code', async () => {
    const merchant = fakeMerchant({ overcharge: { 'b-market': 1_800_000n } })
    const { model, result } = await plannerRun([buy('m-lofi'), buy('b-market'), buy('b-food'), buy('s-sizzle'), finishCall], { merchant })
    expect(model.prompts[2]).toContain('b-market: skipped by code, quote 0.18 above listed 0.12 XLM')
    expect(ids(result)).toEqual(['m-lofi', 'b-food', 's-sizzle'])
  })

  test('an unknown, tried or filled-lane asset is refused by code with no quote', async () => {
    const merchant = fakeMerchant()
    const { model, result } = await plannerRun(
      [buy('m-nope'), buy('x-crown'), buy('x-crown'), buy('m-lofi'), buy('m-drift'), buy('b-glass'), buy('s-rain'), finishCall], { merchant })
    expect(merchant.quotes.filter((id) => id === 'x-crown')).toHaveLength(1)
    expect(merchant.quotes).not.toContain('m-nope')
    expect(merchant.quotes).not.toContain('m-drift')
    expect(model.prompts[1]).toContain('m-nope: refused by code, not an open candidate')
    expect(model.prompts[3]).toContain('x-crown: refused by code, not an open candidate')
    expect(model.prompts[5]).toContain('m-drift: refused by code, not an open candidate')
    expect(ids(result)).toEqual(['m-lofi', 'b-glass', 's-rain'])
  })

  test('finish is refused while an affordable lane is open', async () => {
    const { model, result } = await plannerRun([finishCall, buy('m-lofi'), buy('b-glass'), buy('s-rain'), finishCall])
    expect(model.prompts[1]).toContain('finish refused: lanes still open: music, broll, sfx')
    expect(ids(result)).toEqual(['m-lofi', 'b-glass', 's-rain'])
  })

  test('finish is accepted when nothing open fits the budget', async () => {
    const { model, log, result } = await plannerRun([buy('m-lofi'), finishCall], { budget: 2_000_000n })
    expect(ids(result)).toEqual(['m-lofi'])
    expect(model.bodies).toHaveLength(2)
    expect(log.filter((d) => d.assetId && !d.pick)).toEqual([])
  })

  test('endless finishing hits the step cap and the rules fill the open lanes', async () => {
    const { model, log, result } = await plannerRun([], { after: finishCall })
    expect(model.bodies).toHaveLength(10)
    expect(ids(result)).toEqual(['m-lofi', 'b-market', 's-sizzle'])
    expect(log.filter((d) => d.action === 'paid').every((d) => d.pick === undefined)).toBe(true)
    expect(log.some((d) => d.assetId === 'x-crown')).toBe(false)
  })

  test('the Planner fails at step 3 and the rules finish the reel', async () => {
    const { log, result } = await plannerRun([buy('m-lofi'), buy('b-glass')], { after: { status: 500 } })
    expect(ids(result)).toEqual(['m-lofi', 'b-glass', 's-sizzle'])
    expect(log.find((d) => d.assetId === 's-sizzle')!.pick).toBeUndefined()
    expect(log.some((d) => d.assetId === 'x-crown')).toBe(false)
  })

  test('a card-wide refusal ends the reel with no fallback', async () => {
    const { model, result } = await plannerRun([buy('m-lofi'), buy('b-glass'), buy('s-rain')], { noir: fakeNoir({ revokeAfter: 1 }) })
    expect(ids(result)).toEqual(['m-lofi'])
    expect(model.bodies).toHaveLength(2)
    expect(result.summary.split('\n').at(-1)).toMatch(/^Stopped: /)
  })

  test('the prompt carries budget and candidates, and never mentions the card cap', async () => {
    const { model } = await plannerRun([buy('m-lofi'), buy('b-glass'), buy('s-rain'), finishCall])
    expect(model.prompts[0]).toContain('Budget left: 2.5 XLM')
    expect(model.prompts[0]).toContain('x-crown | exclusive | Neon Crown (exclusive rights) | upbeat, chill, dramatic, cinematic | 2 XLM')
    for (const prompt of model.prompts) expect(prompt).not.toMatch(/\bcap\b|limit|per[- ]payment/i)
  })
})
