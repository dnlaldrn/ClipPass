import { Router } from 'express'
import { ARTISTS, ASSETS, type Activity, type ActivityItem, type ArtistId, type License } from '@clippass/shared'
import type { NoirEvent } from '@noirx402/agent-sdk'

export type AuthorizedPayment = Extract<NoirEvent, { type: 'payment.authorized' }>

/** On-chain payments name no asset, but artist plus price is unique in the catalog. */
export function catalogMatch(merchant: string, amount: bigint, payees: Record<ArtistId, string>) {
  const id = (Object.keys(ARTISTS) as ArtistId[]).find((id) => payees[id] === merchant)
  return { artist: id && ARTISTS[id].name, asset: id && ASSETS.find((a) => a.artist === id && a.price === amount) }
}

/** The last 100 events. Refusals deliberately have no persistence or chain transaction. */
export class ActivityLog {
  private items = new Map<string, ActivityItem>()

  record(item: ActivityItem): void {
    this.items.set(item.id, { ...this.items.get(item.id), ...item })
    const newest = this.list()
    this.items = new Map(newest.map((entry) => [entry.id, entry]))
  }

  list(): ActivityItem[] {
    return [...this.items.values()].sort((a, b) => Date.parse(b.at) - Date.parse(a.at)).slice(0, 100).map((item) => ({ ...item }))
  }

  recordPayment(event: AuthorizedPayment, payees: Record<ArtistId, string>): void {
    const { artist, asset } = catalogMatch(event.merchant, event.amount, payees)
    this.record({
      id: event.txHash, at: event.ledgerClosedAt, kind: 'paid', amount: event.amount.toString(),
      address: event.merchant, hash: event.txHash,
      ...(artist ? { artist } : {}), ...(asset ? { title: asset.title } : {}),
    })
  }

  recordLicense(license: License): void {
    // Normally watch arrives first (it also verifies the proof), but tolerate either order.
    this.record({
      id: license.hash, at: this.items.get(license.hash)?.at ?? new Date().toISOString(),
      kind: 'paid', amount: this.items.get(license.hash)?.amount ?? license.price,
      artist: license.artist, address: license.artistAddress,
      title: license.title, hash: license.hash,
    })
  }
}

export function activityRouter(d: { activity: ActivityLog }): Router {
  const r = Router()
  r.get('/api/activity', (_req, res) => {
    const result: Activity = { items: d.activity.list() }
    res.json(result)
  })
  return r
}
