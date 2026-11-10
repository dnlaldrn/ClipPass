import { useState } from 'react'
import { isConnected, requestAccess, signTransaction } from '@stellar/freighter-api'
import { prepareOwner, submitOwner, type OwnerAction } from './api'
import { runOwnerAction } from './ownerAction'
import { txLink } from './format'
import { sound } from './sound'

const DONE: Record<OwnerAction, string> = {
  revoke: 'Agent revoked. The card refuses its next payment.',
  restore: 'Agent restored with the 1 XLM cap.',
}

/** The page address ends in ?owner: the card owner's link. Hiding the box is tidiness; the owner's signature is the security. */
export const ownerLink = () => new URLSearchParams(globalThis.location?.search).has('owner') // no location when rendered on the server

/** On the owner's link (?owner) only. Anyone can press these, but only the card owner's wallet can sign them. */
export function OwnerControls() {
  const [busy, setBusy] = useState<OwnerAction | null>(null)
  const [done, setDone] = useState<{ action: OwnerAction; hash: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  async function run(action: OwnerAction) {
    sound.play('press'); setBusy(action); setDone(null); setError(null)
    try {
      const hash = await runOwnerAction(action, { wallet: { isConnected, requestAccess, signTransaction }, prepare: prepareOwner, submit: submitOwner })
      setDone({ action, hash })
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally { setBusy(null) }
  }
  return <div className="claim owner" aria-busy={!!busy}>
    <h2>Card owner</h2>
    <div className="owner-actions">
      <button type="button" onClick={() => void run('revoke')} disabled={!!busy}>{busy === 'revoke' ? 'Working…' : 'Revoke agent'}</button>
      <button type="button" onClick={() => void run('restore')} disabled={!!busy}>{busy === 'restore' ? 'Working…' : 'Restore agent'}</button>
    </div>
    {done && <p role="status">{DONE[done.action]} <a href={txLink(done.hash)} target="_blank" rel="noreferrer">View on Stellar</a></p>}
    {error && <p className="error" role="alert">{error}</p>}
  </div>
}
