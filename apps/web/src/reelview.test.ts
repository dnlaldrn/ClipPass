import { readFileSync } from 'node:fs'
import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import type { JobView } from '@clippass/shared'
import { ChainStrip } from './ChainStrip'
import { ErrorBoundary } from './ErrorBoundary'
import { Nav } from './Nav'
import { Receipt } from './ReceiptPage'
import { ReelView } from './ReelView'
import { SamplePage } from './SamplePage'
import { MEDIA_NOTE, receiptJson } from './receipt'
import { SAMPLE_JOB } from './sample'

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
  const skip = { at: '2026-11-07', action: 'skip' as const, assetId: 'b-market', assetType: 'broll' as const, title: 'Night Market Lights', price: '1800000', reason: 'quote 0.18 above listed 0.12 XLM' }
  const withNote = (note: string): JobView => ({ ...SAMPLE_JOB, trace: [...SAMPLE_JOB.trace.slice(0, -1), { ...skip, note }, SAMPLE_JOB.trace.at(-1)!] })

  test('an Auditor note shows under its decision and the caught banner still finds the skip', () => {
    const html = view(withNote('m: Quoted 0.18 against 0.12.'))
    expect(html).toContain('m: Quoted 0.18 against 0.12.')
    expect(html).toContain('Caught by the agent.')
    expect(html).toContain('model-written')
  })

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
    const html = view({ ...withNote(bad), recap: bad })
    expect(html).not.toContain('<img src=x')
    expect(html).toContain('&lt;img src=x')
  })

  test('the receipt carries neither a note nor the recap', () => {
    const job = { ...withNote('m: NOTE-TEXT'), recap: 'm: RECAP-TEXT' }
    const html = renderToStaticMarkup(createElement(Receipt, { job, backHref: '/r' }))
    expect(html).not.toMatch(/NOTE-TEXT|RECAP-TEXT/)
    expect(receiptJson(job)).not.toMatch(/NOTE-TEXT|RECAP-TEXT/)
  })
})


test('the plan row says which model planned, or that rules did', () => {
  const withPlanner = (planner?: string): JobView => ({ ...SAMPLE_JOB, trace: SAMPLE_JOB.trace.map((d) => (d.action === 'plan' ? { ...d, planner } : d)) })
  expect(view(withPlanner('openai/gpt-oss-20b'))).toMatch(/Planner<\/span> openai\/gpt-oss-20b/)
  expect(view(withPlanner())).toMatch(/Planner<\/span> rules/)
})
