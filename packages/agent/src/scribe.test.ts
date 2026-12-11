import { ARTISTS, DEMO_SCRIPT, assetById, type ArtistId, type License, type LicenseVerdict, type Payout } from '@clippass/shared'
import { llmScribe, type ScribeTools } from './scribe'
import { fakeModel, type FakeReply } from './fakeModel'

const cfg = { key: 'k', model: 's-model', baseUrl: 'http://m' }
const H1 = '1'.repeat(64), H2 = '2'.repeat(64), H3 = '3'.repeat(64)
const lic = (assetId: string, hash: string): License => {
  const a = assetById(assetId)!
  return { assetId, assetType: a.type, title: a.title, artist: ARTISTS[a.artist].name, artistAddress: `G-${a.artist}`, price: a.price.toString(), hash, licenseId: hash, terms: 'single use in one reel', decision: 'd' }
}
const REEL = [lic('m-lofi', H1), lic('b-glass', H2), lic('s-rain', H3)] // lowtide, lantern, fern

const v = (licenseId: string): FakeReply => ({ tool: 'verify', args: { licenseId } })
const pay = (artistId: string): FakeReply => ({ tool: 'pay_out', args: { artistId } })
const fin = (recap = 'Three clips licensed; every artist was paid.'): FakeReply => ({ tool: 'finish', args: { recap } })

/** A Scribe run with a scripted model (a dead model after the script) and fake tools. `verdicts` hands out results per hash, in order. */
async function scribeRun(replies: FakeReply[], o: { licenses?: License[]; verdicts?: Record<string, LicenseVerdict[]>; payOut?: ScribeTools['payOut'] } = {}) {
  const model = fakeModel((_p, i) => replies[i] ?? { status: 500 })
  const paid: ArtistId[] = []
  const tools: ScribeTools = {
    verify: async (l) => o.verdicts?.[l.hash]?.shift() ?? 'verified',
    payOut: o.payOut ?? (async (a) => { paid.push(a); return { artist: a, name: ARTISTS[a].name, amount: '1', hash: `c-${a}` } }),
  }
  const checks: { hash: string; result: LicenseVerdict }[] = []
  const payouts: Payout[] = []
  const out = await llmScribe({ cfg, fetch: model.fetch }, tools)(
    { script: DEMO_SCRIPT, licenses: o.licenses ?? REEL, passed: [{ title: 'Neon Crown (exclusive rights)', reason: 'over_limit' }] },
    { check: (c) => checks.push(c), payout: (p) => payouts.push(p) },
  )
  return { out, model, paid, checks, payouts }
}

test('verifies, pays out the verified artists and writes the recap', async () => {
  const r = await scribeRun([v('L1'), v('L2'), v('L3'), pay('lowtide'), pay('lantern'), pay('fern'), fin()])
  expect(r.out).toEqual({ model: 's-model', recap: 'Three clips licensed; every artist was paid.' })
  expect(r.paid).toEqual(['lowtide', 'lantern', 'fern'])
  expect(r.checks).toEqual([H1, H2, H3].map((hash) => ({ hash, result: 'verified' })))
  expect(r.payouts.map((p) => p.hash)).toEqual(['c-lowtide', 'c-lantern', 'c-fern'])
  expect(r.model.prompts[0]).toContain('L1: Low Tide Lo-fi by Lowtide Loops (artist id lowtide), 0.18 XLM')
  expect(r.model.prompts[0]).toContain('Neon Crown (exclusive rights) (over_limit)')
  for (const prompt of r.model.prompts) expect(prompt).not.toContain(H1)
})

test('the prompt asks for the recap through the finish tool, not as text', async () => {
  // gpt-oss-120b wrote the recap as plain text when told to "finish with a recap", which Groq rejects (Dec 11)
  const r = await scribeRun([fin()])
  expect(r.model.prompts[0]).toContain('call finish with a 2 to 3 sentence recap')
  expect(r.model.prompts[0]).toContain('Answer only by calling a tool.')
})

test('pay_out of an unverified artist is refused by code', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), fin()], { verdicts: { [H1]: ['not_found'] } })
  expect(r.paid).toEqual([])
  expect(r.model.prompts[2]).toContain('pay_out lowtide: refused by code')
})

test('pay_out of an artist with no license in this reel is refused', async () => {
  const r = await scribeRun([pay('fern'), fin()], { licenses: REEL.slice(0, 2) })
  expect(r.paid).toEqual([])
  expect(r.model.prompts[1]).toContain('pay_out fern: refused by code')
})

test('an artist with one verified and one mismatched license is held back', async () => {
  const r = await scribeRun([v('L1'), v('L2'), pay('kestrel'), fin()], { licenses: [lic('m-reveal', H1), lic('b-food', H2)], verdicts: { [H2]: ['mismatch'] } })
  expect(r.paid).toEqual([])
  expect(r.model.prompts[3]).toContain('pay_out kestrel: refused by code')
})

test('not_found then verified, then the payout goes through', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), v('L1'), pay('lowtide'), fin()], { verdicts: { [H1]: ['not_found', 'verified'] } })
  expect(r.paid).toEqual(['lowtide'])
  expect(r.checks).toEqual([{ hash: H1, result: 'not_found' }, { hash: H1, result: 'verified' }])
})

test('paying an artist twice is refused', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), pay('lowtide'), fin()], { licenses: REEL.slice(0, 2) })
  expect(r.paid).toEqual(['lowtide'])
  expect(r.model.prompts[3]).toContain('pay_out lowtide: refused by code')
})

test('only licenses without a final verdict can be verified, and only unpaid artists paid', async () => {
  const r = await scribeRun([v('L1'), v('L2'), pay('lowtide'), fin()], { licenses: [lic('m-lofi', H1), lic('b-glass', H2), lic('s-rain', H3)], verdicts: { [H2]: ['not_found'] } })
  const tool = (i: number, name: string) => r.model.bodies[i].tools.find((t: { function: { name: string } }) => t.function.name === name)?.function.parameters.properties
  expect(tool(1, 'verify').licenseId.enum).toEqual(['L2', 'L3'])
  expect(tool(2, 'verify').licenseId.enum).toEqual(['L2', 'L3']) // not_found can be checked again
  expect(tool(3, 'pay_out').artistId.enum).toEqual(['lantern', 'fern'])
})

test('verify and pay_out are left out once nothing is left to verify or pay', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), fin()], { licenses: REEL.slice(0, 1) })
  const names = (i: number) => r.model.bodies[i].tools.map((t: { function: { name: string } }) => t.function.name)
  expect(names(0)).toEqual(['verify', 'pay_out', 'finish'])
  expect(names(1)).toEqual(['pay_out', 'finish'])
  expect(names(2)).toEqual(['finish'])
})

test('a payOut that returns null records nothing to claim and adds no payout', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), fin()], { payOut: async () => null })
  expect(r.payouts).toEqual([])
  expect(r.model.prompts[2]).toContain('pay_out lowtide: nothing to claim')
})

test('a payOut that throws is reported and the Scribe carries on', async () => {
  const r = await scribeRun([v('L1'), pay('lowtide'), fin()], { payOut: async () => { throw new Error('rpc down') } })
  expect(r.payouts).toEqual([])
  expect(r.model.prompts[2]).toContain('pay_out lowtide: claim failed')
  expect(r.out.recap).toBeDefined()
})

test('a recap over 400 characters is refused and the Scribe writes it again', async () => {
  const r = await scribeRun([fin('x'.repeat(401)), fin('Short.')])
  expect(r.out.recap).toBe('Short.')
  expect(r.model.prompts[1]).toContain('finish refused')
})

test('a dead model pays nobody and returns no recap', async () => {
  const r = await scribeRun([])
  expect(r.out).toEqual({ model: 's-model' })
  expect(r.paid).toEqual([])
})
