import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { Decision, JobView, License } from '@clippass/shared'
import { ChainStrip } from './ChainStrip'
import { ErrorBoundary } from './ErrorBoundary'
import { Nav } from './Nav'
import { Receipt } from './ReceiptPage'
import { ReelView } from './ReelView'
import { SamplePage } from './SamplePage'
import { MEDIA_NOTE, receiptJson } from './receipt'
import { SAMPLE_JOB } from './sample'
import { txLink } from './format'

const view = (job: JobView, props = {}) => renderToStaticMarkup(createElement(ReelView, { job, receiptHref: '/r', ...props }))
const unpaid = (veloStatus: string | null): JobView => ({ ...SAMPLE_JOB, status: 'awaiting_payment', veloStatus, trace: [], licenses: [], summary: null })

test('ReelView has no sound and no fetching of its own', () => {
  const source = readFileSync(new URL('./ReelView.tsx', import.meta.url), 'utf8')
  expect(source).not.toMatch(/\.\/sound|getJob|getBalances|useEffect/)
})

test('the sample shows its one line, its receipt link, and no payout or live balances', () => {
  const html = renderToStaticMarkup(createElement(SamplePage))
  expect(html).toContain('Recorded Testnet reel. Log text rebuilt from the catalog. Nothing here spends.')
  expect(html).toContain('href="/sample/receipt"')
  expect(html).not.toContain('Pay out artists')
  expect(html).not.toContain('Card escrow')
  expect(html).not.toContain('LICENSED')
})

test('the payout button appears only with payout props', () => {
  const payout = { payouts: null, claiming: false, error: null, onClaim() {} }
  expect(view(SAMPLE_JOB, { payout, balances: null })).toContain('Pay out artists')
})

test('the owner box renders in the sidebar only when the page passes one in', () => {
  expect(view(SAMPLE_JOB, { owner: createElement('p', null, 'OWNER BOX') })).toMatch(/<aside[^>]*>.*OWNER BOX.*<\/aside>/s)
  expect(view(SAMPLE_JOB)).not.toContain('OWNER BOX')
})

test('the receipt link waits for a license', () => {
  expect(view(SAMPLE_JOB)).toContain('href="/r"')
  expect(view(unpaid(null))).not.toContain('href="/r"')
})

test('a dead checkout says so and links to a new reel', () => {
  for (const status of ['failed', 'expired', 'cancelled']) {
    const html = view(unpaid(status))
    expect(html).toContain(`Checkout ${status}. The agent never started.`)
    expect(html).toContain('href="/"')
    expect(html).not.toContain('The agent starts once Velo')
  }
  expect(view(unpaid('pending'))).toContain('The agent starts once Velo')
})

test('an overcharge the agent caught and an owner revoke each get a proof line', () => {
  const at = SAMPLE_JOB.trace[0].at
  const html = view({ ...SAMPLE_JOB, trace: [...SAMPLE_JOB.trace,
    { at, action: 'skip', assetId: 'b-market', assetType: 'broll', title: 'Night Market Lights', price: '1800000', reason: 'quote 0.18 above listed 0.12 XLM' },
    { at, action: 'refused', assetId: 's-sizzle', assetType: 'sfx', title: 'Wok Sizzle', price: '500000', reason: 'no_agent' },
  ] })
  expect(html).toContain('<strong>Caught by the agent.</strong> Night Market Lights: quote 0.18 above listed 0.12 XLM. The agent passed on it.')
  expect(html).toContain('<strong>Stopped by the owner.</strong> The card’s owner revoked the agent, so Noir refused its next payment.')
  expect(view(SAMPLE_JOB)).not.toMatch(/Caught by the agent|Stopped by the owner/)
})

test('a paid reel in the queue says it is waiting', () => {
  expect(view({ ...SAMPLE_JOB, status: 'paid' })).toContain('Waiting for the agent. Another reel may be finishing first.')
})

test('the receipt lists each asset, the total, the refusal and the mocked-media line', () => {
  const html = renderToStaticMarkup(createElement(Receipt, { job: SAMPLE_JOB, backHref: '/sample' }))
  for (const l of SAMPLE_JOB.licenses) for (const text of [l.title, l.artist, l.terms, l.hash]) expect(html).toContain(text)
  for (const text of ['Nov 7, 2026', '0.35 XLM', 'chill', 'over_limit', MEDIA_NOTE, 'Save as PDF', 'Download JSON', 'href="/sample"']) expect(html).toContain(text)
  expect(html.split(MEDIA_NOTE)).toHaveLength(2)
})

test('the active nav link is marked and every link is a real anchor', () => {
  const html = renderToStaticMarkup(createElement(Nav, { path: '/artists' }))
  for (const href of ['/library', '/artists', '/activity', '/sample']) expect(html).toContain(`href="${href}"`)
  expect(html.match(/aria-current="page"/g)).toHaveLength(1)
  expect(html).toContain('href="/artists" aria-current="page"')
})

test('ChainStrip shows the loading mark, not the failure mark, before any answer', () => {
  const html = renderToStaticMarkup(createElement(ChainStrip))
  expect(html).toContain('…')
  expect(html).not.toContain('—')
})

test('the error boundary replaces a crashed page with a way home', () => {
  const boundary = new ErrorBoundary({ children: null })
  boundary.state = ErrorBoundary.getDerivedStateFromError()
  const html = renderToStaticMarkup(boundary.render() as ReactElement)
  expect(html).toContain('href="/"')
  expect(html).toContain('This page broke.')
})

describe('model-written text', () => {
  test('AGENT WORKING goes away once the done line is shown, while the Scribe may still be running', () => {
    const running = (trace: JobView['trace']): JobView => ({ ...SAMPLE_JOB, status: 'running', trace })
    expect(view(running(SAMPLE_JOB.trace.slice(0, -1)))).toContain('AGENT WORKING')
    expect(view(running(SAMPLE_JOB.trace))).not.toContain('AGENT WORKING')
  })

  test('a Scribe recap shows with the finished job, and nothing model-written shows without one', () => {
    expect(view({ ...SAMPLE_JOB, recap: 'm: A short recap.' })).toContain('m: A short recap.')
    expect(view(SAMPLE_JOB)).not.toContain('model-note')
  })

  test('model text is escaped, never markup', () => {
    const bad = '<img src=x onerror=alert(1)>'
    const html = view({ ...SAMPLE_JOB, recap: bad })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x')
  })

  test('the receipt carries no model text', () => {
    const job = { ...SAMPLE_JOB, recap: 'm: RECAP-TEXT' }
    const html = renderToStaticMarkup(createElement(Receipt, { job, backHref: '/r' }))
    expect(html).not.toMatch(/RECAP-TEXT/)
    expect(receiptJson(job)).not.toMatch(/RECAP-TEXT/)
  })
})


test('the plan row says which model planned, or that rules did', () => {
  const withPlanner = (planner?: string): JobView => ({ ...SAMPLE_JOB, trace: SAMPLE_JOB.trace.map((d) => (d.action === 'plan' ? { ...d, planner } : d)) })
  expect(view(withPlanner('openai/gpt-oss-20b'))).toMatch(/Planner<\/span> openai\/gpt-oss-20b/)
  expect(view(withPlanner())).toMatch(/Planner<\/span> rules/)
})

describe('agent steps', () => {
  const [lofi, market, sizzle] = SAMPLE_JOB.licenses
  const P = 'openai/gpt-oss-20b', A = 'nvidia/nemotron', S = 'openai/gpt-oss-120b'
  const at = '2026-12-12'
  const paid = (l: License, extra: Partial<Decision> = {}): Decision =>
    ({ at, action: 'paid', assetId: l.assetId, assetType: l.assetType, title: l.title, price: l.price, hash: l.hash, reason: 'the Planner\'s pick; 0.18 XLM within budget and card policy', ...extra })
  const job = (o: Partial<JobView> = {}, words: { why?: string; veto?: string } = {}): JobView => ({
    ...SAMPLE_JOB,
    agents: { planner: P, auditor: A, scribe: S },
    trace: [
      { at, action: 'plan', planner: P, reason: 'budget 2.5 XLM; the Planner chooses each asset for music, b-roll and sfx' },
      { at, action: 'refused', assetId: 'x-crown', assetType: 'exclusive', title: 'Neon Crown (exclusive rights)', price: '20000000', reason: 'over_limit', pick: { model: P, why: 'covers the reel' }, audit: { model: A, verdict: 'approve', reason: 'matches the catalog' } },
      paid(lofi, { pick: { model: P, why: words.why ?? 'PICK-WHY calm rain mood' }, audit: { model: A, verdict: 'approve', reason: 'APPROVE-REASON' } }),
      { at, action: 'skip', assetId: 'b-food', assetType: 'broll', title: 'Street Food Close-ups', price: '1800000', reason: 'vetoed by the Auditor', pick: { model: P, why: 'food' }, audit: { model: A, verdict: 'veto', reason: words.veto ?? 'VETO-REASON quoted above the listing' } },
      paid(market),
      paid(sizzle, { pick: { model: P, why: 'sizzle' } }),
      { at, action: 'done', reason: SAMPLE_JOB.summary! },
    ],
    ...o,
  })
  const payout = { payouts: null, claiming: false, error: null, onClaim: () => {} }
  const payTo = (names: string[]) => names.map((name) => ({ artist: 'lowtide' as const, name, amount: '1800000', hash: 'f'.repeat(64) }))
  const tagChips = (html: string) => (html.match(/class="tag-chip"/g) ?? []).length

  test('a Planner pick shows its model and why, and a rules pick says rules', () => {
    const html = view(job())
    expect(html).toMatch(/Planner<\/span> openai\/gpt-oss-20b/)
    expect(html).toContain('PICK-WHY calm rain mood')
    expect(html).toMatch(/Planner<\/span> rules/)
  })

  test('a veto shows the Auditor, its model and reason, and the caught banner', () => {
    const html = view(job())
    expect(html).toMatch(/Auditor<\/span> nvidia\/nemotron vetoed/)
    expect(html).toContain('VETO-REASON quoted above the listing')
    expect(html).toContain('Caught by the Auditor.')
  })

  test('an approve shows next to the card verdict, and a rules step says rules', () => {
    const html = view(job())
    expect(html.match(/Auditor<\/span> nvidia\/nemotron approved/g)).toHaveLength(2)
    expect(html).toContain('APPROVE-REASON')
    expect(html).toMatch(/Card<\/span> ok/)
    expect(html).toContain('over_limit')
    expect(html).toMatch(/Auditor<\/span> rules/)
    expect(view(SAMPLE_JOB)).not.toMatch(/Auditor<\/span>/)
  })

  test('each license shows its Scribe result and each Scribe payout its tx link', () => {
    const scribe = { model: S, checks: [{ hash: lofi.hash, result: 'verified' as const }, { hash: market.hash, result: 'not_found' as const }], payouts: payTo(['Lowtide Loops']) }
    const html = view(job({ scribe }), { payout })
    expect(html).toMatch(/Scribe<\/span> verified/)
    expect(html).toMatch(/Scribe<\/span> not found/)
    expect(html).toContain(`href="${txLink('f'.repeat(64))}"`)
  })

  test('the Pay out button hides once the Scribe paid every artist in the reel, and shows otherwise', () => {
    const names = [...new Set(SAMPLE_JOB.licenses.map((l) => l.artist))]
    expect(view(job({ scribe: { model: S, checks: [], payouts: payTo(names) } }), { payout })).not.toContain('Pay out artists')
    expect(view(job({ scribe: { model: S, checks: [], payouts: payTo(names.slice(1)) } }), { payout })).toContain('Pay out artists')
    expect(view(job(), { payout })).toContain('Pay out artists')
  })

  test('the Pay out button waits while the Scribe may still be claiming', () => {
    const scribing = job({ status: 'running' }) // the done line is in, the status has not flipped yet
    expect(view(scribing, { payout })).not.toContain('Pay out artists')
    expect(view({ ...scribing, agents: { planner: P, auditor: A, scribe: null } }, { payout })).toContain('Pay out artists')
  })

  test('the legend lists each agent’s model or off, and is absent on the sample', () => {
    const html = view(job({ agents: { planner: P, auditor: null, scribe: S } }))
    expect(html).toContain('agent-legend')
    expect(html).toMatch(/Auditor<\/span> off/)
    expect(html).toMatch(/Scribe<\/span> openai\/gpt-oss-120b/)
    expect(view(SAMPLE_JOB)).not.toContain('agent-legend')
  })

  test('a Planner reel that never tried the exclusive drops its plan chip; the sample keeps it', () => {
    expect(tagChips(view(job()))).toBe(4)
    expect(tagChips(view(job({ trace: job().trace.filter((d) => d.assetType !== 'exclusive') })))).toBe(3)
    expect(tagChips(view(SAMPLE_JOB))).toBe(4)
  })

  test('model text in pick.why and audit.reason is escaped', () => {
    const bad = '<img src=x onerror=alert(1)>'
    const html = view(job({}, { why: bad, veto: bad }))
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x')
  })

  test('the receipt carries no pick, audit or recap text', () => {
    const j = { ...job(), recap: 'm: RECAP-TEXT' }
    const html = renderToStaticMarkup(createElement(Receipt, { job: j, backHref: '/r' }))
    for (const text of [html, receiptJson(j)]) expect(text).not.toMatch(/PICK-WHY|APPROVE-REASON|VETO-REASON|RECAP-TEXT/)
  })
})
