import type { Mood } from '@clippass/shared'
import { askTool, type AgentConfig } from './client'
import { laneTags, type Slot } from './plan'

export type Planner = (script: string, mood: Mood, slots: Slot[]) => Promise<Slot[]>

/**
 * The Planner agent: a model reads the script and picks one tag per b-roll and sfx slot.
 * Tags are limited to each lane's vocabulary (schema enum, re-checked on the reply). Music keeps the creator's mood,
 * and the exclusive slot is never sent, so every reel still reaches the card's over-limit refusal.
 * Any failure returns the rule slots unchanged.
 */
export function llmPlanner(cfg: AgentConfig, o: { timeoutMs?: number; fetch?: typeof fetch } = {}): Planner {
  return async (script, mood, slots) => {
    const seen: Record<string, number> = {}
    // schema keys: broll1, sfx1 (numbered per lane). Music keeps the creator's chosen mood; the exclusive is never sent.
    const keys = slots.map((s) => (s.type === 'broll' || s.type === 'sfx' ? `${s.type}${(seen[s.type] = (seen[s.type] ?? 0) + 1)}` : null))
    const props = Object.fromEntries(keys.flatMap((k, i) => (k ? [[k, {
      type: 'object',
      properties: { tag: { type: 'string', enum: laneTags(slots[i].type) }, why: { type: 'string' } },
      required: ['tag', 'why'],
    }]] : [])))
    const lanes = [...new Set(slots.filter((_, i) => keys[i]).map((s) => s.type))]
    const prompt = [
      `You pick stock media for a short video reel. Mood: ${mood}. Script: "${script.slice(0, 500)}".`,
      'For each slot, choose the one tag that best fits the script, and say why in under 15 words.',
      ...lanes.map((t) => `- ${t} tags: ${laneTags(t).join(', ')}`),
      'Use different b-roll and sfx tags where the script allows.',
    ].join('\n')
    try {
      const { out: raw, model } = await askTool({
        cfg, prompt, timeoutMs: o.timeoutMs ?? 30_000, fetch: o.fetch,
        tool: { name: 'plan', description: 'Record the chosen tag for each slot.', schema: { type: 'object', properties: props, required: Object.keys(props) } },
      })
      const out = raw as Record<string, { tag?: unknown; why?: unknown } | undefined> | null
      return slots.map((s, i) => {
        const r = keys[i] ? out?.[keys[i]!] : undefined
        if (typeof r?.tag !== 'string' || !laneTags(s.type).includes(r.tag) || typeof r.why !== 'string') return s
        return { ...s, tags: [r.tag], why: `${model}: ${r.why.slice(0, 120)}`, by: model }
      })
    } catch (e) {
      console.warn(`planner fell back to rules: ${e instanceof Error ? e.message : String(e)}`)
      return slots
    }
  }
}
