import { llmAuditor, type QuoteFacts } from './auditor'
import { fakeModel, type FakeReply } from './fakeModel'

const cfg = { key: 'k', model: 'a-model', baseUrl: 'http://m' }
const Q: QuoteFacts = { assetId: 'b-market', title: 'Night Market Lights', quoted: '0.18', payee: 'G-LANTERN', budgetLeft: '2.32' }
const lookup: FakeReply = { tool: 'lookup', args: { assetId: 'b-market' } }
/** One Auditor run on the Night Market quote: the scripted replies, then a dead model. */
async function audit(replies: FakeReply[], o: { routedVia?: string } = {}) {
  const model = fakeModel((_p, i) => replies[i] ?? { status: 500 }, o)
  const v = await llmAuditor({ cfg, fetch: model.fetch }, { lantern: 'G-LANTERN' })(Q)
  return { v, model }
}

test('lookup returns listed price, artist and account', async () => {
  const { model } = await audit([lookup, { tool: 'veto', args: { reason: 'Too high.' } }])
  expect(model.prompts[1]).toContain('b-market: listed 0.12 XLM, artist Paper Lantern Films, account G-LANTERN')
})

test('veto and approve come back labelled with the routed model', async () => {
  const veto = await audit([lookup, { tool: 'veto', args: { reason: 'Quoted 0.18 against a 0.12 listing.' } }], { routedVia: 'openrouter/nvidia/nemotron-x' })
  expect(veto.v).toEqual({ model: 'nvidia/nemotron-x', verdict: 'veto', reason: 'Quoted 0.18 against a 0.12 listing.' })
  expect((await audit([{ tool: 'approve', args: { reason: 'Matches.' } }])).v).toEqual({ model: 'a-model', verdict: 'approve', reason: 'Matches.' })
})

test('a reason over 200 characters is refused, then a good one is taken', async () => {
  const { v, model } = await audit([{ tool: 'veto', args: { reason: 'x'.repeat(201) } }, { tool: 'veto', args: { reason: 'Too high.' } }])
  expect(v).toMatchObject({ verdict: 'veto', reason: 'Too high.' })
  expect(model.prompts[1]).toContain('veto refused')
})

test('the prompt carries the quote and budget but not the listing or the cap', async () => {
  const { model } = await audit([{ tool: 'approve', args: { reason: 'ok' } }])
  for (const part of ['Night Market Lights', 'b-market', '0.18 XLM', 'G-LANTERN', '2.32 XLM']) expect(model.prompts[0]).toContain(part)
  expect(model.prompts[0]).not.toMatch(/listed|0\.12/)
  expect(model.prompts[0]).not.toMatch(/\bcap\b|limit|per[- ]payment/i)
})

test('once the quoted asset is looked up, lookup is no longer offered', async () => {
  const { model } = await audit([lookup, { tool: 'veto', args: { reason: 'Too high.' } }])
  const names = (i: number) => model.bodies[i].tools.map((t: { function: { name: string } }) => t.function.name)
  expect(names(0)).toEqual(['lookup', 'approve', 'veto'])
  expect(names(1)).toEqual(['approve', 'veto'])
})

test('step cap or dead model returns null', async () => {
  const long: FakeReply = { tool: 'veto', args: { reason: 'x'.repeat(201) } }
  const capped = await audit([lookup, long, long, long, { tool: 'approve', args: { reason: 'late' } }])
  expect(capped.v).toBeNull()
  expect(capped.model.bodies).toHaveLength(4)
  expect((await audit([])).v).toBeNull()
})
