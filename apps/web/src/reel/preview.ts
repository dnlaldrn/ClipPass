import type { AssetType, License } from '@clippass/shared'

/** The preview runs this long; the credits take over at CREDITS_AT. */
export const PREVIEW_SECONDS = 9
export const CREDITS_AT = 7.2

const ORDER: AssetType[] = ['exclusive', 'music', 'broll', 'sfx'] // the music opens, the picture follows, the effect lands last

export type PreviewCue = { at: number; until: number; license: License }

/** When each licensed asset's lower third shows: the running time before the credits, split evenly. */
export function previewCues(licenses: License[]): PreviewCue[] {
  const shown = ORDER.flatMap(type => licenses.filter(l => l.assetType === type))
  const span = CREDITS_AT / Math.max(1, shown.length)
  return shown.map((license, i) => ({ at: i * span, until: (i + 1) * span, license }))
}

/** The script as on-screen captions: at most 4, from its first 24 words. */
export function captions(script: string): string[] {
  const words = script.trim().split(/\s+/).filter(Boolean)
  const shown = words.slice(0, 24), size = Math.max(3, Math.ceil(shown.length / 4))
  const out: string[] = []
  for (let i = 0; i < shown.length; i += size) out.push(shown.slice(i, i + size).join(' '))
  if (words.length > shown.length && out.length) out[out.length - 1] += '…'
  return out
}

export type Scene = { rain: boolean; lights: boolean; sun: boolean; steam: boolean }
/** What the mocked b-roll shows, by licensed asset id (packages/shared catalog). */
const SCENES: Record<string, Partial<Scene>> = {
  'b-drizzle': { rain: true, lights: true }, 'b-beach': { sun: true }, 'b-glass': { rain: true, lights: true },
  'b-market': { lights: true }, 'b-food': { lights: true, steam: true },
}
export const sceneFor = (licenses: License[]): Scene =>
  ({ rain: false, lights: false, sun: false, steam: false, ...(SCENES[licenses.find(l => l.assetType === 'broll')?.assetId ?? ''] ?? { lights: true }) })
