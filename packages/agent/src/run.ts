import { NoirContractError, fromStroops, type NoirAgentClient, type NoirSigner } from '@noirx402/agent-sdk'
import { ARTISTS, type Asset, type Decision, type License, type Mood } from '@clippass/shared'
import { makePlan } from './plan'
import { pick } from './pick'
import { decide } from './decide'
import { paidFetch } from './paidFetch'
import type { Planner } from './llm'
import type { Auditor, AuditCtx } from './auditor'

export type NoirPort = {
  checkPayment: NoirAgentClient['checkPayment']
  authorizePayment: NoirAgentClient['authorizePayment']
}

/** The agent: picks each asset for the reel on its own and pays its artist through its Noir agent key. */
export async function runAgent(p: {
  script: string
  mood: Mood
  budget: bigint
  baseUrl: string
  noir: NoirPort
  agent: NoirSigner
  deviceHash: string
  log: (d: Decision) => void
  fetch?: typeof fetch
  delayMs?: number
  /** Optional model that re-tags the rule plan from the script. */
  planner?: Planner
  /** Optional model that explains, in words, why the agent passed on or was refused a quote. Display only. */
  auditor?: Auditor
  /** Called as each license is paid, before the reel finishes. */
  onLicense?: (l: License) => void
}): Promise<{ licenses: License[]; spent: bigint; summary: string }> {
  const log = (d: Omit<Decision, 'at'>) => p.log({ at: new Date().toISOString(), ...d })
  const rules = makePlan(p.script, p.mood)
  const slots = p.planner ? await p.planner(p.script, p.mood, rules) : rules
  const licenses: License[] = []
  const refusals: string[] = []
  const tried = new Set<string>() // paid or not, an asset is tried once per reel
  let spent = 0n
  let stopped = null as string | null // a refusal for the whole card, not one asset, ends the reel

  const planner = slots.find((s) => s.by)?.by
  log({ action: 'plan', ...(planner && { planner }), reason: `budget ${fromStroops(p.budget)} XLM; plan: ${slots.map((s) => `${s.type} (${s.why})`).join('; ')}` })

  /** The Auditor's note for a quote the agent will not pay; an auditor that rejects, or none, means no note. */
  const audit = async (ctx: AuditCtx): Promise<{ note?: string }> => {
    try { const note = await p.auditor?.(ctx); return note ? { note } : {} } catch { return {} }
  }

  /** One purchase attempt. True when the agent itself passed on the quote, so the lane's next asset is worth a try. */
  async function attempt(asset: Asset, why: string): Promise<boolean> {
    let passed = false
    const at = { assetId: asset.id, assetType: asset.type, title: asset.title }
    let price = 0n
    let payee = ''
    try {
      const result = await paidFetch(`${p.baseUrl}/api/assets/${asset.id}`, async (q) => {
        price = BigInt(q.price)
        payee = q.merchant
        const d = decide(asset, price, p.budget - spent)
        const ctx = { title: asset.title, type: asset.type, listed: fromStroops(asset.price), quoted: fromStroops(price) }
        if (!d.pay) { log({ action: 'skip', ...at, price: q.price, reason: d.reason, ...await audit({ ...ctx, reason: d.reason }) }); passed = true; return null }
        const check = await p.noir.checkPayment({ deviceHash: p.deviceHash, agent: p.agent.publicKey, asset: q.asset, amount: price })
        if (!check.ok) {
          log({ action: 'refused', ...at, price: q.price, reason: check.reason, ...await audit({ ...ctx, reason: check.reason }) })
          refusals.push(`${asset.title} (${asset.type}, ${check.reason})`)
          if (check.reason !== 'over_limit') stopped = check.reason // over_limit is this asset's price; the rest are the card's
          return null
        }
        const { hash } = await p.noir.authorizePayment({ agent: p.agent, deviceHash: p.deviceHash, merchant: q.merchant, asset: q.asset, amount: price })
        spent += price
        return hash
      }, { fetch: p.fetch, delayMs: p.delayMs })

      if (result.status === 'paid') {
        const decision = `${why}; ${fromStroops(price)} XLM within budget and card policy`
        const body = result.data !== null && typeof result.data === 'object'
          ? result.data as { licenseId?: unknown; terms?: unknown } : {}
        const license: License = {
          assetId: asset.id, assetType: asset.type, title: asset.title, artist: ARTISTS[asset.artist].name,
          artistAddress: payee, price: price.toString(), hash: result.hash!, decision,
          licenseId: typeof body.licenseId === 'string' ? body.licenseId : result.hash!,
          terms: typeof body.terms === 'string' ? body.terms : 'single use in one reel',
        }
        licenses.push(license)
        p.onLicense?.(license)
        log({ action: 'paid', ...at, price: price.toString(), reason: decision, hash: result.hash })
      } else if (result.status === 'rejected') {
        log({ action: 'failed', ...at, price: price.toString(), reason: `merchant rejected proof: ${result.reason}`, hash: result.hash })
      }
    } catch (e) {
      if (!(e instanceof NoirContractError)) throw e
      log({ action: 'failed', ...at, price: price.toString(), reason: `Noir contract error: ${e.errorName}` })
    }
    return passed
  }

  for (const slot of slots) {
    for (let first = true; ; first = false) {
      const picked = pick(slot, tried)
      if (!picked) { if (first) log({ action: 'skip', assetType: slot.type, reason: `no unused ${slot.type} left` }); break }
      tried.add(picked.asset.id)
      if (!await attempt(picked.asset, picked.why)) break
    }
    if (stopped) break
  }

  const artists = new Set(licenses.map((l) => l.artistAddress)).size
  const summary = [
    `Licensed ${licenses.length} assets from ${artists} artists: ${licenses.map((l) => l.title).join(', ') || 'none'}.`,
    `Spent ${fromStroops(spent)} of ${fromStroops(p.budget)} XLM.`,
    refusals.length ? `Refused by card: ${refusals.join('; ')}.` : 'No card refusals.',
    ...(stopped ? [`Stopped: the card refused the agent (${stopped}), so it made no more purchases.`] : []),
  ].join('\n')
  log({ action: 'done', reason: summary })
  return { licenses, spent, summary }
}
