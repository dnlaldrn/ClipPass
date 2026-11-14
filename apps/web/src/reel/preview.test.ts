import { ASSETS, type License } from '@clippass/shared'
import { SAMPLE_JOB } from '../sample'
import { captions, CREDITS_AT, previewCues, sceneFor } from './preview'

test('the sample reel previews its music, then its b-roll, then its effect, before the credits', () => {
  const cues = previewCues(SAMPLE_JOB.licenses)
  expect(cues.map(c => c.license.title)).toEqual(['Low Tide Lo-fi', 'Night Market Lights', 'Wok Sizzle'])
  expect(cues[0].at).toBe(0)
  expect(cues[1].at).toBe(cues[0].until)
  expect(cues.at(-1)!.until).toBeCloseTo(CREDITS_AT)
  expect(previewCues([])).toEqual([])
})

test('captions keep the script in order: at most four, cut with an ellipsis', () => {
  expect(captions(SAMPLE_JOB.script)).toEqual(['Rain at a', 'night market in', 'Manila, street food', 'sizzle, crowd chatter'])
  const long = captions(Array.from({ length: 40 }, (_, i) => `w${i}`).join(' '))
  expect(long).toHaveLength(4)
  expect(long[3]).toMatch(/w23…$/)
  expect(captions('  ')).toEqual([])
})

test('every b-roll in the catalog has a scene', () => {
  for (const asset of ASSETS.filter(a => a.type === 'broll')) {
    const scene = sceneFor([{ assetType: 'broll', assetId: asset.id } as License])
    expect(Object.values(scene).some(Boolean), asset.id).toBe(true)
  }
})
