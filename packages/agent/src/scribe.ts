import { fromStroops } from '@noirx402/agent-sdk'
import { ARTISTS, assetById, type ArtistId, type License, type LicenseVerdict, type Payout } from '@clippass/shared'
import { runLoop, type ModelAgent } from './client'

/** What the Scribe is told about one finished reel. */
export type ScribeFacts = { script: string; licenses: License[]; passed: { title?: string; reason: string }[] }
/** The server's tools: read a license payment back from Testnet, and claim one artist's pending earnings with that artist's key. */
export type ScribeTools = {
  verify: (l: License) => Promise<LicenseVerdict>
  /** Null when there was nothing to claim. */
  payOut: (artist: ArtistId) => Promise<Payout | null>
}
/** Called as each check and payout happens, so the job page fills while the Scribe works. */
export type ScribeEvents = { check: (c: { hash: string; result: LicenseVerdict }) => void; payout: (p: Payout) => void }
/** Never rejects. `recap` is absent when the Scribe did not finish. */
export type Scribe = (facts: ScribeFacts, on: ScribeEvents) => Promise<{ model: string; recap?: string }>

const MAX_RECAP = 400

/**
 * The Scribe agent: verifies each license payment on Testnet, pays out the artists whose licenses all verified, and writes the recap
 * from what it checked and paid. Code refuses any payout to an artist not fully verified in this reel, and never pays one twice.
 */
export function llmScribe(agent: ModelAgent, tools: ScribeTools): Scribe {
  return async (facts, on) => {
    // short ids, so no 64-character hash ever reaches the prompt; code maps them back
    const ids = facts.licenses.map((_, i) => `L${i + 1}`)
    const artistOf = (l: License) => assetById(l.assetId)!.artist
    const artists = [...new Set(facts.licenses.map(artistOf))]
    const verdicts = new Map<string, LicenseVerdict>() // by short id
    const paid = new Set<ArtistId>()
    const history: string[] = []
    let recap: string | undefined

    const prompt = () => [
      'You close out a finished video reel. Verify each license payment on Stellar Testnet, pay out each artist whose licenses in this reel all verified, then call finish with a 2 to 3 sentence recap for the creator, using only what you checked and paid. Answer only by calling a tool.',
      `Script: "${facts.script.slice(0, 500)}"`,
      'Licenses:',
      ...facts.licenses.map((l, i) => `- ${ids[i]}: ${l.title} by ${l.artist} (artist id ${artistOf(l)}), ${fromStroops(BigInt(l.price))} XLM`),
      `Passed on or refused: ${facts.passed.map((p) => `${p.title ?? 'a lane'} (${p.reason})`).join('; ') || 'nothing'}.`,
      'What happened so far:',
      ...(history.length ? history.map((h) => `- ${h}`) : ['- nothing yet']),
    ].join('\n')

    // only what is left to do is offered (not_found can be checked again): a model shown its own results again repeated them (Dec 11)
    const tools_ = () => {
      const unchecked = ids.filter((l) => verdicts.get(l) === undefined || verdicts.get(l) === 'not_found')
      const unpaid = artists.filter((a) => !paid.has(a))
      return [
        ...(unchecked.length ? [{ name: 'verify', description: 'Read one license payment back from Stellar Testnet.', schema: { type: 'object', properties: { licenseId: { type: 'string', enum: unchecked } }, required: ['licenseId'] } }] : []),
        ...(unpaid.length ? [{ name: 'pay_out', description: 'Pay one artist their pending earnings.', schema: { type: 'object', properties: { artistId: { type: 'string', enum: unpaid } }, required: ['artistId'] } }] : []),
        { name: 'finish', description: `End with the recap, at most ${MAX_RECAP} characters.`, schema: { type: 'object', properties: { recap: { type: 'string' } }, required: ['recap'] } },
      ]
    }

    /** Why code refuses to pay this artist, or null when every one of its licenses in this reel verified and it is not paid yet. */
    const payRefusal = (id: ArtistId): string | null => {
      const own = ids.filter((_, i) => artistOf(facts.licenses[i]) === id)
      if (!own.length) return 'no license from this artist in this reel'
      if (paid.has(id)) return 'already paid in this run'
      const open = own.filter((l) => verdicts.get(l) !== 'verified')
      return open.length ? `not every license is verified (${open.map((l) => `${l} ${verdicts.get(l) ?? 'unchecked'}`).join(', ')})` : null
    }

    try {
      const loop = await runLoop({
        name: 'Scribe', agent, maxSteps: 10, totalMs: 90_000, prompt, tools: tools_,
        act: async ({ name, args }) => {
          if (name === 'verify') {
            const i = ids.indexOf(String(args.licenseId))
            if (i < 0) { history.push(`${String(args.licenseId).slice(0, 20)}: no such license`); return false }
            const result = await tools.verify(facts.licenses[i])
            verdicts.set(ids[i], result)
            on.check({ hash: facts.licenses[i].hash, result })
            history.push(`${ids[i]}: ${result}`)
            return false
          }
          if (name === 'pay_out') {
            const id = String(args.artistId) as ArtistId
            const label = `pay_out ${id.slice(0, 20)}`
            const refusal = id in ARTISTS ? payRefusal(id) : 'no license from this artist in this reel'
            if (refusal) { history.push(`${label}: refused by code, ${refusal}`); return false }
            try {
              const p = await tools.payOut(id)
              if (!p) { history.push(`${label}: nothing to claim`); return false }
              paid.add(id)
              on.payout(p)
              history.push(`${label}: paid ${fromStroops(BigInt(p.amount))} XLM`)
            } catch (e) {
              history.push(`${label}: claim failed`)
              console.warn(`scribe claim for ${id} failed: ${e instanceof Error ? e.name : 'error'}`)
            }
            return false
          }
          const text = typeof args.recap === 'string' ? args.recap.trim() : ''
          if (!text || text.length > MAX_RECAP) { history.push(`finish refused: the recap must be 1 to ${MAX_RECAP} characters`); return false }
          recap = text
          return true
        },
      })
      return { model: loop.model, ...(recap && { recap }) }
    } catch (e) {
      console.warn(`scribe stopped: ${e instanceof Error ? e.message : String(e)}`)
      return { model: agent.cfg.model, ...(recap && { recap }) }
    }
  }
}
