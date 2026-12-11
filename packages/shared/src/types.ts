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

/** The Planner model that chose an asset, and its own words on why. */
export type PlannerPick = { model: string; why: string }
/** The Auditor model's verdict on one quote. It can only block: an approve still goes through the code checks and the card. */
export type AuditVerdict = { model: string; verdict: 'approve' | 'veto'; reason: string }
/** A license payment read back from Testnet: it matches the license, it does not, or Testnet has no such transaction yet. */
export type LicenseVerdict = 'verified' | 'mismatch' | 'not_found'
/** One artist's claim of their pending earnings, signed with the artist's own key. */
export type Payout = { artist: ArtistId; name: string; amount: string; hash: string }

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
  /** The Planner's pick of this asset. Absent when the rules picked it. */
  pick?: PlannerPick
  /** The Auditor's verdict on this quote. Absent when no Auditor gave one; the rules then decided alone. */
  audit?: AuditVerdict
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
  /** The model behind each agent on this reel; null where the rules ran instead. */
  agents?: { planner: string | null; auditor: string | null; scribe: string | null }
  /** What the Scribe agent did after the purchases, filled as it works. Absent when no Scribe ran. */
  scribe?: { model: string; checks: { hash: string; result: LicenseVerdict }[]; payouts: Payout[] }
}
