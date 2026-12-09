import { llmScribe, type AgentConfig, type RecapFacts } from './index'

const cfg: AgentConfig = { key: 'k', model: 'm', baseUrl: 'http://router/v1' }
const facts: RecapFacts = {
  script: 'Rain at a night market in Manila',
  licenses: [{ title: 'Low Tide Lo-fi', artist: 'Lowtide Loops', price: '0.18' }, { title: 'Wok Sizzle', artist: 'Foley Fern', price: '0.05' }],
  passed: [{ title: 'Night Market Lights', reason: 'quote 0.18 above listed 0.12 XLM' }],
}
const reply = (args: unknown) => (async () =>
  new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'recap', arguments: JSON.stringify(args) } }] } }] }))) as unknown as typeof fetch
const write = (fetch: typeof globalThis.fetch, timeoutMs?: number) => llmScribe(cfg, { fetch, timeoutMs })(facts)

test('a good recap comes back labelled with the model', async () => {
  expect(await write(reply({ text: 'Two clips licensed.' }))).toBe('m: Two clips licensed.')
})

test('the prompt carries the script, every license and every passed quote, and says to use only those facts', async () => {
  const seen: any[] = []
  const fetch = (async (_u: string, init?: RequestInit) => { seen.push(JSON.parse(String(init?.body))); return reply({ text: 'x' })('http://router/v1/chat/completions') }) as unknown as typeof globalThis.fetch
  await write(fetch)
  const prompt = seen[0].messages[0].content
  for (const part of ['Rain at a night market', 'Low Tide Lo-fi', 'Lowtide Loops', '0.18', 'Wok Sizzle', 'Night Market Lights', 'quote 0.18 above listed', 'only']) expect(prompt).toContain(part)
})

test.each([
  ['an error reply', (async () => new Response('no', { status: 500 })) as unknown as typeof fetch],
  ['empty text', reply({ text: '' })],
  ['text over 400 characters', reply({ text: 'x'.repeat(401) })],
  ['a reply with the wrong shape', reply({ other: 1 })],
  ['an endpoint that never answers', ((_u: string, init?: RequestInit) =>
    new Promise((_, reject) => init?.signal?.addEventListener('abort', () => reject(init.signal!.reason)))) as unknown as typeof fetch],
])('%s gives null, never a throw', async (_name, fetch) => {
  expect(await write(fetch, 20)).toBeNull()
})

test('the label names the model the router actually used', async () => {
  const fetch = (async () => new Response(JSON.stringify({ choices: [{ message: { tool_calls: [{ function: { name: 'recap', arguments: JSON.stringify({ text: 'ok' }) } }] } }] }), { headers: { 'x-routed-via': 'groq/other-model' } })) as unknown as typeof globalThis.fetch
  expect(await write(fetch)).toMatch(/^other-model: /)
})
