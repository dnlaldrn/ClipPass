import type { AssetType, Decision, License } from '@clippass/shared'

export type FrameState = 'empty' | 'paid' | 'refused' | 'skip' | 'failed'

/** One frame on the reel: a slot of the agent's plan and what happened to it. */
export type FrameSpec = {
  key: string
  type: AssetType
  state: FrameState
  title: string
  artist?: string
  price?: string
  hash?: string
  note?: string
}

/** The agent's four slots, in the order it plans them (mirrors packages/agent makePlan). */
export const SLOTS: AssetType[] = ['exclusive', 'music', 'broll', 'sfx']

const STATE: Partial<Record<Decision['action'], FrameState>> = { paid: 'paid', refused: 'refused', skip: 'skip', failed: 'failed' }

/**
 * One frame per lane: its purchase, else its last decision (a skipped overcharge gives way to the next pick). Unreached lanes stay unexposed.
 * `dropUnusedExclusive` (a Planner reel) leaves out the exclusive frame when the Planner never tried the exclusive, rather than show it blank.
 */
export function reelFrames(trace: Decision[], licenses: License[], o: { dropUnusedExclusive?: boolean } = {}): FrameSpec[] {
  const decided = trace.filter((d) => d.assetType && STATE[d.action])
  const slots = o.dropUnusedExclusive && !decided.some((d) => d.assetType === 'exclusive') ? SLOTS.filter((t) => t !== 'exclusive') : SLOTS
  return slots.map((type, i): FrameSpec => {
    const lane = decided.filter((d) => d.assetType === type)
    const d = lane.find((d) => d.action === 'paid') ?? lane.at(-1)
    if (!d) return { key: `slot-${i}`, type, state: 'empty', title: '' }
    const state = STATE[d.action]!
    const frame: FrameSpec = { key: d.assetId ?? `slot-${i}`, type: d.assetType!, state, title: d.title ?? '' }
    if (state === 'paid') {
      frame.artist = licenses.find((l) => l.assetId === d.assetId)?.artist
      frame.price = d.price
      frame.hash = d.hash
    } else {
      if (d.price) frame.price = d.price
      frame.note = d.reason
    }
    return frame
  })
}
