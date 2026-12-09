import { llmAuditor, type AgentConfig, type AuditCtx } from './index'

const cfg: AgentConfig = { key: 'k', model: 'm', baseUrl: 'http://router/v1' }
const ctx: AuditCtx = { title: 'Night Market Lights', type: 'broll', listed: '0.12', quoted: '0.18', reason: 'quote 0.18 above listed 0.12 XLM' }
const reply = (args: unknown) => (async () =>
  new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'explain', arguments: JSON.stringify(args) } }] } }] }))) as unknown as typeof fetch
const audit = (fetch: typeof globalThis.fetch, timeoutMs?: number) => llmAuditor(cfg, { fetch, timeoutMs })(ctx)

test('a good sentence comes back labelled with the model', async () => {
  expect(await audit(reply({ sentence: 'Quoted 0.18 against a 0.12 listing, so it passed.' }))).toBe('m: Quoted 0.18 against a 0.12 listing, so it passed.')
})

test('the prompt carries the asset, both prices and the reason', async () => {
  const seen: any[] = []
  const fetch = (async (_u: string, init?: RequestInit) => { seen.push(JSON.parse(String(init?.body))); return reply({ sentence: 'x' })('http://router/v1/chat/completions') }) as unknown as typeof globalThis.fetch
  await audit(fetch)
  const prompt = seen[0].messages[0].content
  for (const part of ['Night Market Lights', '0.12', '0.18', 'quote 0.18 above listed']) expect(prompt).toContain(part)
})

test.each([
  ['an error reply', (async () => new Response('no', { status: 500 })) as unknown as typeof fetch],
  ['an empty sentence', reply({ sentence: '   ' })],
  ['a sentence over 200 characters', reply({ sentence: 'x'.repeat(201) })],
  ['a reply with the wrong shape', reply({ other: 1 })],
  ['an endpoint that never answers', ((_u: string, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch],
])('%s gives null, never a throw', async (_name, fetch) => {
  expect(await audit(fetch, 20)).toBeNull()
})

test('the label names the model the router actually used', async () => {
  const fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'explain', arguments: JSON.stringify({ sentence: 'ok' }) } }] } }] }), { headers: { 'x-routed-via': 'groq/other-model' } })) as unknown as typeof globalThis.fetch
  expect(await audit(fetch)).toMatch(/^other-model: /)
})
