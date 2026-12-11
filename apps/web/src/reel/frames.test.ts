import type { Decision, License } from '@clippass/shared'
import { reelFrames, SLOTS } from './frames'

const d = (o: Partial<Decision>): Decision => ({ at: '', action: 'plan', reason: '', ...o })

test('one frame per slot, in plan order, padded with unexposed frames', () => {
  const trace = [
    d({ action: 'plan', reason: 'budget 2.5 XLM; plan: ...' }),
    d({ action: 'refused', assetId: 'x-crown', assetType: 'exclusive', title: 'Neon Crown (exclusive rights)', price: '20000000', reason: 'over_limit' }),
    d({ action: 'paid', assetId: 'm-lofi', assetType: 'music', title: 'Low Tide Lo-fi', price: '1800000', reason: 'picked …', hash: 'tx1' }),
    d({ action: 'skip', assetType: 'broll', reason: 'no unused broll left' }),
    d({ action: 'failed', reason: 'agent crashed: rpc down' }), // no slot: never becomes a frame
  ]
  const licenses = [{ assetId: 'm-lofi', artist: 'Lowtide Loops' }] as License[]
  const frames = reelFrames(trace, licenses)
  expect(frames).toHaveLength(SLOTS.length)
  expect(frames.slice(0, 3)).toEqual([
    { key: 'x-crown', type: 'exclusive', state: 'refused', title: 'Neon Crown (exclusive rights)', price: '20000000', note: 'over_limit' },
    { key: 'm-lofi', type: 'music', state: 'paid', title: 'Low Tide Lo-fi', artist: 'Lowtide Loops', price: '1800000', hash: 'tx1' },
    { key: 'slot-2', type: 'broll', state: 'skip', title: '', note: 'no unused broll left' },
  ])
  expect(frames.slice(3).map((f) => [f.type, f.state])).toEqual([['sfx', 'empty']])
})

test('a lane shows its purchase after an earlier skip in the same lane', () => {
  const trace = [
    d({ action: 'skip', assetId: 'b-market', assetType: 'broll', title: 'Night Market Lights', price: '1800000', reason: 'quote 0.18 above listed 0.12 XLM' }),
    d({ action: 'paid', assetId: 'b-food', assetType: 'broll', title: 'Street Food Close-ups', price: '1500000', reason: 'picked …', hash: 'tx2' }),
  ]
  const frames = reelFrames(trace, [{ assetId: 'b-food', artist: 'Kestrel Studio' }] as License[])
  expect(frames.map((f) => f.state)).toEqual(['empty', 'empty', 'paid', 'empty'])
  expect(frames[2]).toEqual({ key: 'b-food', type: 'broll', state: 'paid', title: 'Street Food Close-ups', artist: 'Kestrel Studio', price: '1500000', hash: 'tx2' })
})

test('a Planner reel that never tried the exclusive has three frames; rules and sample reels keep four', () => {
  const trace = [
    d({ action: 'paid', assetId: 'm-lofi', assetType: 'music', title: 'Low Tide Lo-fi', price: '1800000', reason: 'p', hash: 'tx1' }),
    d({ action: 'paid', assetId: 'b-glass', assetType: 'broll', title: 'Rain on Glass', price: '1000000', reason: 'p', hash: 'tx2' }),
  ]
  expect(reelFrames(trace, [], { dropUnusedExclusive: true }).map((f) => f.type)).toEqual(['music', 'broll', 'sfx'])
  expect(reelFrames(trace, [])).toHaveLength(SLOTS.length)
  const tried = [d({ action: 'refused', assetId: 'x-crown', assetType: 'exclusive', title: 'Neon Crown (exclusive rights)', price: '20000000', reason: 'over_limit' }), ...trace]
  expect(reelFrames(tried, [], { dropUnusedExclusive: true })).toHaveLength(SLOTS.length)
})
