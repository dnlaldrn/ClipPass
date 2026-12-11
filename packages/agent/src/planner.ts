import { fromStroops } from '@noirx402/agent-sdk'
import { ASSETS, type Asset, type AssetType, type Mood } from '@clippass/shared'
import type { LoopTool } from './client'
import type { Outcome } from './run'

/** The reel's three paid lanes. One license per lane; the exclusive counts as music. */
export type Lane = 'music' | 'broll' | 'sfx'
const LANES: Lane[] = ['music', 'broll', 'sfx']
export const laneOf = (t: AssetType): Lane => (t === 'exclusive' ? 'music' : t)

/** What the Planner sees before each step: rebuilt from the reel every time, never a chat history. */
export type PlannerState = {
  script: string
  mood: Mood
  budgetLeft: bigint
  filled: ReadonlySet<Lane>
  tried: ReadonlySet<string>
  history: readonly string[]
}

/** Every asset not yet tried whose lane is still open. Neon Crown is one while music is open. */
export const openCandidates = (s: PlannerState): Asset[] => ASSETS.filter((a) => !s.tried.has(a.id) && !s.filled.has(laneOf(a.type)))

/** The Planner's goal and the reel's current state. It says nothing about the card's limits: the agent learns those from the card. */
export function plannerPrompt(s: PlannerState): string {
  return [
    'You license stock media for a short video reel, paying each artist from a fixed budget.',
    'Goal: one music track, one b-roll clip and one sound effect that fit the script and mood, within the budget. An exclusive-rights track counts as the music.',
    `Script: "${s.script.slice(0, 500)}". Mood: ${s.mood}.`,
    `Budget left: ${fromStroops(s.budgetLeft)} XLM. Lanes filled: ${[...s.filled].join(', ') || 'none'}.`,
    'What happened so far:',
    ...(s.history.length ? s.history.map((h) => `- ${h}`) : ['- nothing yet']),
    'Open candidates (id | type | title | tags | listed price):',
    ...openCandidates(s).map((a) => `- ${a.id} | ${a.type} | ${a.title} | ${a.tags.join(', ')} | ${fromStroops(a.price)} XLM`),
    'Call buy for the next asset to license, or finish when the reel is complete or nothing open fits the budget.',
  ].join('\n')
}

/** `buy` offers only open candidates, and is left out when there are none, so its enum is never empty. */
export function plannerTools(s: PlannerState): LoopTool[] {
  const why = { type: 'string', description: 'Why, in under 15 words.' }
  const open = openCandidates(s).map((a) => a.id)
  return [
    ...(open.length ? [{
      name: 'buy', description: 'License one open candidate for this reel.',
      schema: { type: 'object', properties: { assetId: { type: 'string', enum: open }, why }, required: ['assetId', 'why'] },
    }] : []),
    { name: 'finish', description: 'End the reel.', schema: { type: 'object', properties: { why }, required: ['why'] } },
  ]
}

/** Null when the Planner may finish: every lane filled, or nothing open fits the budget left. Otherwise the tool's answer. */
export function finishRefusal(s: PlannerState): string | null {
  const affordable = openCandidates(s).filter((a) => a.price <= s.budgetLeft)
  if (!affordable.length) return null
  return `finish refused: lanes still open: ${LANES.filter((l) => affordable.some((a) => laneOf(a.type) === l)).join(', ')}`
}

/** One line of the Planner's history for a purchase attempt. */
export function outcomeLine(assetId: string, o: Outcome): string {
  switch (o.kind) {
    case 'paid': return `${assetId}: paid ${fromStroops(o.price)} XLM`
    case 'skip': return `${assetId}: skipped by code, ${o.reason}`
    case 'veto': return `${assetId}: vetoed by the Auditor: ${o.reason}`
    case 'refused': return `${assetId}: refused by the card (${o.reason})`
    case 'failed': return `${assetId}: failed, ${o.reason}`
  }
}
