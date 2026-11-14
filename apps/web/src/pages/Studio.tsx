import { useEffect, useId, useRef, useState } from 'react'
import type { ActivityItem } from '@clippass/shared'
import { getActivity, getBalances, type Balances } from '../api'
import { Address } from '../Address'
import { CountUp } from '../CountUp'
import { Edge } from '../Edge'
import { Hash } from '../Hash'
import { Identicon } from '../Identicon'
import { NotFound } from '../Notices'
import { xlm } from '../format'
import { sound } from '../sound'
import { newestFirst, relativeTime } from './activityFeed'
import '../pages.css'

/** One studio's side of a reel, made for a phone: it chimes and lights up when an agent pays this studio. */
export function Studio({ id }: { id: string }) {
  const [artist, setArtist] = useState<Balances['artists'][number] | null>(null)
  const [payments, setPayments] = useState<ActivityItem[]>([])
  const [missing, setMissing] = useState(false)
  const [offline, setOffline] = useState(false)
  const [lit, setLit] = useState<ActivityItem | null>(null)
  const [listening, setListening] = useState(false)
  const [now, setNow] = useState(Date.now)
  const seen = useRef<Set<string> | null>(null)
  const pageId = useId()

  useEffect(() => {
    let alive = true, pending = false, dim: ReturnType<typeof setTimeout> | undefined
    const timer = setInterval(() => void tick(), 3000)
    async function tick() {
      if (document.hidden || pending) return
      pending = true
      try {
        const [balances, activity] = await Promise.all([getBalances(), getActivity()])
        if (!alive) return
        const found = balances.artists.find(a => a.id === id)
        if (!found) { setMissing(true); clearInterval(timer); return }
        const mine = newestFirst(activity.items).filter(item => item.kind === 'paid' && item.address === found.address)
        const fresh = seen.current ? mine.filter(item => !seen.current!.has(item.id)) : [] // the first load never chimes
        seen.current = new Set(mine.map(item => item.id))
        setArtist(found); setPayments(mine); setOffline(false); setNow(Date.now())
        if (fresh.length) {
          setLit(fresh[0]); sound.play('paid'); navigator.vibrate?.(200)
          clearTimeout(dim); dim = setTimeout(() => setLit(null), 4000)
        }
      } catch { if (alive) setOffline(true) }
      finally { pending = false }
    }
    void tick()
    return () => { alive = false; clearInterval(timer); clearTimeout(dim) }
  }, [id])

  function listen() {
    sound.unlock()
    if (!sound.enabled()) sound.setEnabled(true)
    void navigator.wakeLock?.request('screen').catch(() => {}) // a phone that locks its screen stops polling
    sound.play('press')
    setListening(true)
  }

  if (missing) return <NotFound />
  return <section className={'directory-page studio-page' + (lit ? ' is-lit' : '')} aria-labelledby={`${pageId}-heading`}>
    <p className="studio-kicker"><Edge>Studio · Stellar Testnet</Edge></p>
    <header className="directory-heading studio-heading">
      {artist && <Identicon address={artist.address} />}
      <h1 id={`${pageId}-heading`}>{artist?.name ?? 'Studio'}</h1>
    </header>
    {!artist && <p className="directory-state" role="status">{offline ? 'The server is waking up. Retrying…' : 'Loading studio…'}</p>}
    {artist && <>
      <div className="studio-earnings" aria-live="polite">
        <span>Pending earnings</span>
        <strong><CountUp value={artist.pending} /> XLM</strong>
        {lit && <p className="studio-hit"><Edge>Paid</Edge> +{xlm(lit.amount)} XLM{lit.title ? ` for ${lit.title}` : ''}</p>}
      </div>
      {listening
        ? <p className="hint studio-listening">Listening. This page chimes when an agent pays {artist.name}.</p>
        : <button type="button" className="studio-listen" onClick={listen}>Listen for payments</button>}
      {offline && <p className="error" role="alert">The server isn’t answering. Retrying…</p>}
      <h2 className="studio-subhead">Payments</h2>
      {payments.length
        ? <ol className="studio-payments">{payments.map(item => <li key={item.id} className={item.id === lit?.id ? 'is-new' : undefined}>
          <strong>{item.title ?? 'Agent payment'}</strong>
          <span className="directory-money">{xlm(item.amount)} XLM</span>
          <time dateTime={item.at} title={item.at}>{relativeTime(item.at, now)}</time>
          {item.hash && <Hash hash={item.hash} />}
        </li>)}</ol>
        : <p className="directory-state">No payments yet. Keep this page open during a reel.</p>}
      <p className="activity-footnote">Account <Address address={artist.address} /></p>
    </>}
  </section>
}
