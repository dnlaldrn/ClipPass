import type { ArtistId, AssetType, Mood } from './catalog'

export type CatalogItem = {
  id: string
  type: AssetType
  title: string
  artistId: ArtistId
  artist: string
  address: string
  price: string
  tags: string[]
}
export type Catalog = { cardLimit: string; assets: CatalogItem[] }

export type ActivityItem = {
  id: string
  at: string
  kind: 'paid' | 'refused'
  amount: string
  artist?: string
  address?: string
  title?: string
  hash?: string
  reason?: string
}
export type Activity = { items: ActivityItem[] }

/** A license payment read back from Testnet by its transaction hash; the asset fields are set when payee and amount match the catalog. */
export type LicenseCheck = {
  hash: string
  at: string
  amount: string
  address: string
  artist?: string
  assetId?: string
  assetType?: AssetType
  title?: string
}

export type Quote402 = {
  quoteId: string
  price: string
  asset: string
  merchant: string
  network: 'testnet'
  expiresAt: string
}

export type ProofReason =
  | 'not_found' | 'unknown_quote' | 'consumed_quote' | 'expired_quote' | 'reused'
  | 'wrong_contract' | 'wrong_merchant' | 'wrong_device' | 'low_amount'

export type DecisionAction = 'plan' | 'skip' | 'refused' | 'paid' | 'failed' | 'done'

export type Decision = {
  at: string
  action: DecisionAction
  assetId?: string
  assetType?: AssetType
  /** The asset's catalog title, so the page can name assets it never licensed. */
  title?: string
  price?: string
  reason: string
  /** Auditor's model-written sentence about a skip or refusal, `<model>: <text>`. Display only; never part of `reason`. */
  note?: string
  /** On the plan row: the model that tagged any slot. Absent when the rules planned. */
  planner?: string
  hash?: string
}

/** One licensed asset: `artist` is the display name, `artistAddress` the account the agent paid. */
export type License = {
  assetId: string
  assetType: AssetType
  title: string
  artist: string
  artistAddress: string
  price: string
  hash: string
  licenseId: string
  terms: string
  decision: string
}

export type JobStatus = 'awaiting_payment' | 'paid' | 'running' | 'done' | 'failed'

export type JobView = {
  jobId: string
  script: string
  mood: Mood
  budget: string
  status: JobStatus
  veloStatus: string | null
  checkoutUrl: string
  trace: Decision[]
  licenses: License[]
  summary: string | null
  /** Scribe's model-written recap, `<model>: <text>`. Display only; absent when no Scribe ran or it failed. */
  recap?: string
}
