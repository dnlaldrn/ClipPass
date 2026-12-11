import { fileURLToPath } from 'node:url'
import { Router } from 'express'
import { scValToNative, xdr } from '@stellar/stellar-sdk'
import { normalizeDeviceHash } from '@noirx402/agent-sdk'
import { NOIR_TESTNET_CONTRACTS, XLM_SAC, type ArtistId, type License, type LicenseCheck, type LicenseVerdict } from '@clippass/shared'
import { catalogMatch } from './activity'

/** The parts of a Horizon operation record this check reads. */
export type HorizonOperation = { type: string; transaction_successful: boolean; created_at: string; parameters?: { value: string }[] }
/** A transaction's operations, or null when Testnet has no such transaction. */
export type FetchOperations = (hash: string) => Promise<HorizonOperation[] | null>

// Horizon, not RPC: RPC keeps about 7 days, so older licenses would stop verifying.
export const horizonOperations: FetchOperations = async (hash) => {
  const res = await fetch(`https://horizon-testnet.stellar.org/transactions/${hash}/operations`, { signal: AbortSignal.timeout(10_000) })
  if (res.status === 404) return null
  if (!res.ok) throw new Error(`Horizon answered ${res.status}`)
  return (await res.json())._embedded.records
}

/** Demo media rendered by scripts/render-media.ts: <assetId>.mp3, or .mp4 for b-roll. */
export const MEDIA = fileURLToPath(new URL('../media/', import.meta.url))

const native = (p: { value: string }) => scValToNative(xdr.ScVal.fromXDR(p.value, 'base64'))

/**
 * A successful call to the Noir escrow's authorize(agent, device, merchant, asset, amount, nonce) from this card,
 * in XLM, is a license payment. The contract only lets it succeed within the agent's policy.
 */
export function readLicense(hash: string, ops: HorizonOperation[], d: { deviceHash: string; payees: Record<ArtistId, string> }): LicenseCheck | null {
  for (const op of ops) {
    const p = op.parameters
    if (!op.transaction_successful || op.type !== 'invoke_host_function' || p?.length !== 8) continue
    if (native(p[0]) !== NOIR_TESTNET_CONTRACTS.paymentEscrow || native(p[1]) !== 'authorize') continue
    if (Buffer.from(native(p[3])).toString('hex') !== normalizeDeviceHash(d.deviceHash) || native(p[5]) !== XLM_SAC) continue
    const address = String(native(p[4])), amount = BigInt(native(p[6]))
    const { artist, asset } = catalogMatch(address, amount, d.payees)
    return {
      hash, at: op.created_at, amount: amount.toString(), address,
      ...(artist ? { artist } : {}), ...(asset ? { assetId: asset.id, assetType: asset.type, title: asset.title } : {}),
    }
  }
  return null
}

/**
 * The Scribe's check of one license: the payment on Testnet must go to the license's artist for the license's price.
 * Horizon can lag a few seconds behind a confirmed payment, so a missing transaction or a Horizon error is retried (about 15 s by default)
 * before it is reported as not_found. Never throws.
 */
export async function verifyLicense(
  l: Pick<License, 'hash' | 'artistAddress' | 'price'>,
  d: { deviceHash: string; payees: Record<ArtistId, string>; operations?: FetchOperations; tries?: number; delayMs?: number },
): Promise<LicenseVerdict> {
  const operations = d.operations ?? horizonOperations
  const tries = d.tries ?? 6
  for (let attempt = 1; attempt <= tries; attempt++) {
    const ops = await operations(l.hash).catch(() => null)
    if (ops) {
      const found = readLicense(l.hash, ops, d)
      return found?.address === l.artistAddress && found.amount === l.price ? 'verified' : 'mismatch'
    }
    if (attempt < tries) await new Promise((r) => setTimeout(r, d.delayMs ?? 2500))
  }
  return 'not_found'
}

export function verifyRouter(d: { deviceHash: string; payees: Record<ArtistId, string>; operations?: FetchOperations }): Router {
  const r = Router()
  const operations = d.operations ?? horizonOperations
  /** The license for a hash, or the HTTP answer saying why there is none. */
  async function lookup(raw: string): Promise<LicenseCheck | { status: number; error: string }> {
    const hash = raw.trim().toLowerCase()
    if (!/^[0-9a-f]{64}$/.test(hash)) return { status: 400, error: 'A transaction hash is 64 characters of 0–9 and a–f.' }
    let ops: HorizonOperation[] | null
    try { ops = await operations(hash) } catch (e) {
      console.error('license lookup failed', e)
      return { status: 502, error: 'Stellar Testnet isn’t answering. Try again.' }
    }
    if (!ops) return { status: 404, error: 'Stellar Testnet has no transaction with that hash.' }
    return readLicense(hash, ops, d) ?? { status: 404, error: 'That transaction is on Testnet, but it isn’t a ClipPass license payment.' }
  }
  r.get('/api/licenses/:hash', async (req, res) => {
    const license = await lookup(req.params.hash)
    if ('error' in license) return res.status(license.status).json({ error: license.error })
    res.json(license)
  })
  // shortcut: the hash is the key and hashes are public on-chain, so anyone who finds one can download; add buyer sign-in before real media.
  r.get('/api/licenses/:hash/download', async (req, res) => {
    const license = await lookup(req.params.hash)
    if ('error' in license) return res.status(license.status).json({ error: license.error })
    if (!license.assetId) return res.status(404).json({ error: 'That payment matches no catalog asset, so there is no file for it.' })
    const ext = license.assetType === 'broll' ? 'mp4' : 'mp3'
    res.download(`${MEDIA}${license.assetId}.${ext}`, `${license.title!.replace(/[^\w]+/g, '-').replace(/^-|-$/g, '')}.${ext}`)
  })
  return r
}
