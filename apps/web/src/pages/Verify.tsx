import { useEffect, useId, useState, type FormEvent } from 'react'
import type { LicenseCheck } from '@clippass/shared'
import { getLicense } from '../api'
import { Address } from '../Address'
import { Edge } from '../Edge'
import { Hash } from '../Hash'
import { Identicon } from '../Identicon'
import { xlm } from '../format'
import { SAMPLE_JOB } from '../sample'
import { sound } from '../sound'
import { LANE_LABELS } from './catalog'
import '../pages.css'

const linkedHash = () => new URLSearchParams(globalThis.location?.search).get('tx') ?? ''

/** Paste a transaction hash; the server reads it from Testnet and matches payee and amount to the catalog. */
export function Verify() {
  const [hash, setHash] = useState(linkedHash)
  const [result, setResult] = useState<LicenseCheck | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const pageId = useId()

  async function check(value: string) {
    const tx = value.trim()
    if (!tx) return
    history.replaceState(null, '', `/verify?tx=${encodeURIComponent(tx)}`) // the address is shareable
    setBusy(true); setError(null); setResult(null)
    try { setResult(await getLicense(tx)); sound.play('paid') }
    catch (e) { setError(e instanceof Error ? e.message : String(e)); sound.play('refused') }
    finally { setBusy(false) }
  }
  useEffect(() => { if (linkedHash()) void check(linkedHash()) }, [])
  function submit(e: FormEvent) { e.preventDefault(); void check(hash) }
  function sample() { const tx = SAMPLE_JOB.licenses[1].hash; setHash(tx); void check(tx) }

  return <section className="directory-page verify-page" aria-labelledby={`${pageId}-heading`}>
    <header className="directory-heading"><h1 id={`${pageId}-heading`}>Verify a license</h1></header>
    <form className="verify-form" onSubmit={submit}>
      <label>Transaction hash
        <input value={hash} onChange={e => setHash(e.target.value)} placeholder="64 characters from a receipt or stellar.expert" spellCheck={false} autoComplete="off" />
      </label>
      <button type="submit" disabled={busy}>{busy ? 'Reading Testnet…' : 'Verify'}</button>
    </form>
    <p className="verify-sample">No hash at hand? <button type="button" className="page-action" onClick={sample} disabled={busy}>Use one from the sample reel</button></p>
    {error && <p className="error verify-error" role="alert">{error}</p>}
    {result && <article className="verify-result" aria-live="polite">
      <p className="verify-stamp"><Edge>{result.title ? 'Verified license payment' : 'Verified payment'}</Edge></p>
      <h2>{result.title ?? `${xlm(result.amount)} XLM payment`}</h2>
      <dl className="studio-facts verify-facts">
        <div><dt>Lane</dt><dd>{result.assetType ? LANE_LABELS[result.assetType] : '—'}</dd></div>
        <div><dt>Paid</dt><dd>{xlm(result.amount)} XLM</dd></div>
        <div><dt>Date</dt><dd>{new Date(result.at).toLocaleString('en', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' })} UTC</dd></div>
      </dl>
      <div className="directory-identity"><Identicon address={result.address} /><Address address={result.address} name={result.artist} /></div>
      <Hash hash={result.hash} />
      <p className="activity-footnote">Read from Stellar Testnet: a successful Noir escrow payment from the ClipPass card to this account. {result.title
        ? 'The artist and the amount match one catalog listing.'
        : result.artist ? 'No asset from this artist is listed at this price.' : 'The account is not one of the four ClipPass studios.'}</p>
    </article>}
  </section>
}
