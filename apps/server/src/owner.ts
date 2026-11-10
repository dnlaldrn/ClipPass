import { randomUUID } from 'node:crypto'
import { Router } from 'express'
import { TransactionBuilder } from '@stellar/stellar-sdk'
import type { NoirAgentClient, NoirOperation } from '@noirx402/agent-sdk'
import { POLICY_MAX, XLM_SAC } from '@clippass/shared'

export type OwnerNoir = Pick<NoirAgentClient, 'getDeviceOwner' | 'getPolicy' | 'prepare' | 'submit'>

const PREPARED_TTL_MS = 5 * 60_000 // prepare() sets a 300 s transaction timeout
const MAX_OPEN = 20
const POLICY_DAYS = 30 // same as scripts/setup.ts

/**
 * The owner's kill switch from the browser. The server builds the transaction for the card owner's account,
 * the owner's wallet signs it, and the Noir contract checks that signature. No owner key lives here.
 */
export function ownerRouter(d: { noir: OwnerNoir; deviceHash: string; agent: string; networkPassphrase: string; now?: () => number }): Router {
  const r = Router()
  const now = d.now ?? Date.now
  const open = new Map<string, { hash: string; op: NoirOperation; expiresAt: number }>()
  const txHash = (xdr: string) => TransactionBuilder.fromXDR(xdr, d.networkPassphrase).hash().toString('hex')

  r.post('/api/owner/prepare', async (req, res) => {
    const action = req.body?.action
    if (action !== 'revoke' && action !== 'restore') return res.status(400).json({ error: 'Action must be revoke or restore.' })
    for (const [id, p] of open) if (now() > p.expiresAt) open.delete(id)
    if (open.size >= MAX_OPEN) return res.status(429).json({ error: 'Too many unsigned requests. Try again in a few minutes.' })
    const [owner, policy] = await Promise.all([d.noir.getDeviceOwner(d.deviceHash), d.noir.getPolicy(d.deviceHash)])
    if (!owner) return res.status(409).json({ error: 'The card is not registered.' })
    if (action === 'revoke' && !policy) return res.status(409).json({ error: 'The agent is already revoked.' })
    if (action === 'restore' && policy) return res.status(409).json({ error: 'The agent is already active.' })
    const op: NoirOperation = action === 'revoke'
      ? { kind: 'revokeAgent', deviceHash: d.deviceHash }
      : { kind: 'registerAgent', deviceHash: d.deviceHash, agent: d.agent, asset: XLM_SAC, maxAmount: POLICY_MAX, expiresAt: new Date(now() + POLICY_DAYS * 86_400_000) }
    const xdr = await d.noir.prepare(owner, op)
    const id = randomUUID()
    open.set(id, { hash: txHash(xdr), op, expiresAt: now() + PREPARED_TTL_MS })
    res.json({ id, xdr, owner, networkPassphrase: d.networkPassphrase })
  })

  r.post('/api/owner/submit', async (req, res) => {
    const id = String(req.body?.id ?? '')
    const p = open.get(id)
    if (!p || now() > p.expiresAt) return res.status(409).json({ error: 'That request expired. Press the button again.' })
    const signedXdr = String(req.body?.signedXdr ?? '')
    let hash: string
    try { hash = txHash(signedXdr) } catch { return res.status(400).json({ error: 'That is not a signed Stellar transaction.' }) }
    // Signatures don't change a transaction's hash, so only a signed copy of what this server prepared gets through.
    if (hash !== p.hash) return res.status(400).json({ error: 'That is not the transaction this server prepared.' })
    open.delete(id) // single use, even if the network then refuses it
    try {
      res.json({ hash: await d.noir.submit(signedXdr, p.op) })
    } catch (e) {
      res.status(502).json({ error: `Stellar did not accept it: ${e instanceof Error ? e.message : String(e)}` })
    }
  })
  return r
}
