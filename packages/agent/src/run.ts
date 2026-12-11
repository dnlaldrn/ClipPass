import { NoirContractError, fromStroops, type NoirAgentClient, type NoirSigner } from '@noirx402/agent-sdk'
import { ARTISTS, type Asset, type AuditVerdict, type Decision, type License, type Mood, type PlannerPick } from '@clippass/shared'
import { makePlan, type Slot } from './plan'
import { pick } from './pick'
import { decide } from './decide'
import { paidFetch } from './paidFetch'
import { runLoop, type ModelAgent } from './client'
import { finishRefusal, laneOf, openCandidates, outcomeLine, plannerPrompt, plannerTools, type Lane, type PlannerState } from './planner'
import type { Auditor } from './auditor'

/**
 * What one purchase attempt came to. `reason` is the code's reason, as logged; for a veto, the Auditor's own reason.
 * `price` is the quoted price, 0 without a quote.
 */
export type Outcome = { kind: 'paid' | 'skip' | 'veto' | 'refused' | 'failed'; reason: string; price: bigint }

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
  /** Optional model agent that chooses each asset to buy; the rules fill whatever it leaves. */
  planner?: ModelAgent
  /** Optional model agent that reviews each quote before the code checks and the card, and can veto it. It can only block. */
  auditor?: Auditor
  /** Called as each license is paid, before the reel finishes. */
  onLicense?: (l: License) => void
}): Promise<{ licenses: License[]; spent: bigint; summary: string }> {
  const log = (d: Omit<Decision, 'at'>) => p.log({ at: new Date().toISOString(), ...d })
  const rules = makePlan(p.script, p.mood)
  const licenses: License[] = []
  const refusals: string[] = []
  const tried = new Set<string>() // paid or not, an asset is tried once per reel
  const paidLanes = new Set<Lane>() // a lane is filled once money moves, even if the merchant then rejects the proof
  let spent = 0n
  let stopped = null as string | null // a refusal for the whole card, not one asset, ends the reel


  /** One purchase attempt, logged as it goes. With `pick`, the Planner chose it and every decision says so. */
  async function attempt(asset: Asset, why: string, pick?: PlannerPick): Promise<Outcome> {
    let outcome: Outcome = { kind: 'failed', reason: 'no quote', price: 0n }
    const at = { assetId: asset.id, assetType: asset.type, title: asset.title, ...(pick && { pick }) }
    let price = 0n
    let payee = ''
    let audited: { audit?: AuditVerdict } = {} // the Auditor's verdict rides on every decision logged after it
    try {
      const result = await paidFetch(`${p.baseUrl}/api/assets/${asset.id}`, async (q) => {
        price = BigInt(q.price)
        payee = q.merchant
        // quote → Auditor → decide.ts → card → pay: the Auditor sees an overcharge before decide.ts would skip it, and can only block
        const verdict = p.auditor && await p.auditor({ assetId: asset.id, title: asset.title, quoted: fromStroops(price), payee, budgetLeft: fromStroops(p.budget - spent) }).catch(() => null)
        if (verdict) audited = { audit: verdict }
        if (verdict?.verdict === 'veto') {
          log({ action: 'skip', ...at, price: q.price, reason: 'vetoed by the Auditor', ...audited })
          outcome = { kind: 'veto', reason: verdict.reason, price }
          return null
        }
        const d = decide(asset, price, p.budget - spent)
        if (!d.pay) { log({ action: 'skip', ...at, price: q.price, reason: d.reason, ...audited }); outcome = { kind: 'skip', reason: d.reason, price }; return null }
        const check = await p.noir.checkPayment({ deviceHash: p.deviceHash, agent: p.agent.publicKey, asset: q.asset, amount: price })
        if (!check.ok) {
          log({ action: 'refused', ...at, price: q.price, reason: check.reason, ...audited })
          refusals.push(`${asset.title} (${asset.type}, ${check.reason})`)
          outcome = { kind: 'refused', reason: check.reason, price }
          if (check.reason !== 'over_limit') stopped = check.reason // over_limit is this asset's price; the rest are the card's
          return null
        }
        const { hash } = await p.noir.authorizePayment({ agent: p.agent, deviceHash: p.deviceHash, merchant: q.merchant, asset: q.asset, amount: price })
        spent += price
        paidLanes.add(laneOf(asset.type))
        return hash
      }, { fetch: p.fetch, delayMs: p.delayMs })

      if (result.status === 'paid') {
        const decision = `${pick ? "the Planner's pick" : why}; ${fromStroops(price)} XLM within budget and card policy`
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
        log({ action: 'paid', ...at, price: price.toString(), reason: decision, hash: result.hash, ...audited })
        outcome = { kind: 'paid', reason: decision, price }
      } else if (result.status === 'rejected') {
        const reason = `merchant rejected proof: ${result.reason}`
        log({ action: 'failed', ...at, price: price.toString(), reason, hash: result.hash, ...audited })
        outcome = { kind: 'failed', reason, price }
      }
    } catch (e) {
      if (!(e instanceof NoirContractError)) throw e
      const reason = `Noir contract error: ${e.errorName}`
      log({ action: 'failed', ...at, price: price.toString(), reason, ...audited })
      outcome = { kind: 'failed', reason, price }
    }
    return outcome
  }

  /** The rule plan: each slot's best unused asset, and the lane's next one while the agent itself passes on quotes. */
  async function runRules(slots: Slot[]): Promise<void> {
    for (const slot of slots) {
      for (let first = true; ; first = false) {
        const picked = pick(slot, tried)
        if (!picked) { if (first) log({ action: 'skip', assetType: slot.type, reason: `no unused ${slot.type} left` }); break }
        tried.add(picked.asset.id)
        const { kind } = await attempt(picked.asset, picked.why)
        if (kind !== 'skip' && kind !== 'veto') break // the agent itself passed on the quote, so the lane's next asset is worth a try
      }
      if (stopped) break
    }
  }

  if (!p.planner) {
    log({ action: 'plan', reason: `budget ${fromStroops(p.budget)} XLM; plan: ${rules.map((s) => `${s.type} (${s.why})`).join('; ')}` })
    await runRules(rules)
  } else {
    log({ action: 'plan', planner: p.planner.cfg.model, reason: `budget ${fromStroops(p.budget)} XLM; the Planner chooses each asset for music, b-roll and sfx` })
    const history: string[] = []
    const filled = () => paidLanes
    const state = (): PlannerState => ({ script: p.script, mood: p.mood, budgetLeft: p.budget - spent, filled: filled(), tried, history })
    const loop = await runLoop({
      name: 'Planner', agent: p.planner, maxSteps: 10, stepMs: 30_000,
      prompt: () => plannerPrompt(state()), tools: () => plannerTools(state()),
      act: async ({ name, args }, model) => {
        const s = state()
        if (name === 'finish') {
          const refusal = finishRefusal(s)
          if (refusal) history.push(refusal)
          return !refusal
        }
        // the enum offers only open candidates, but a model can send anything: code decides what is buyable
        const asset = openCandidates(s).find((a) => a.id === args.assetId)
        if (!asset) { history.push(`${String(args.assetId).slice(0, 40)}: refused by code, not an open candidate`); return false }
        tried.add(asset.id)
        const why = typeof args.why === 'string' ? args.why.slice(0, 120) : ''
        history.push(outcomeLine(asset.id, await attempt(asset, why, { model, why })))
        return stopped !== null
      },
    })
    // the Planner stopped early (error, deadline, step cap): the rules fill the open lanes in rule order; the exclusive is not retried
    if (loop.end !== 'finished' && !stopped) await runRules(rules.filter((s) => s.type !== 'exclusive' && !filled().has(laneOf(s.type))))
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
