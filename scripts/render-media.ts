/**
 * Renders the catalog's demo media into apps/server/media: MP3 for music and SFX, MP4 for b-roll.
 * Everything is synthesized here, so ClipPass owns every file. Needs ffmpeg on PATH. Run: npm run media
 * The files are committed, so nobody has to run this unless the catalog changes.
 */
import { spawnSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { ASSETS } from '@clippass/shared'

const OUT = fileURLToPath(new URL('../apps/server/media/', import.meta.url))
const RATE = 44_100

/** Deterministic 0..1 noise from a key, so a re-render gives the same file. */
function rng(key: string) {
  let h = 2166136261
  for (const c of key) h = Math.imul(h ^ c.charCodeAt(0), 16777619)
  return () => ((h = Math.imul(h ^ (h >>> 15), 2246822507) ^ Math.imul(h ^ (h >>> 13), 3266489909)) >>> 0) / 4294967296
}

function ffmpeg(args: string[], input: Buffer) {
  const r = spawnSync('ffmpeg', ['-y', '-loglevel', 'error', ...args], { input, maxBuffer: 1 << 30 })
  if (r.status !== 0) throw new Error(`ffmpeg failed: ${r.stderr?.toString() || r.error}`)
}

function mp3(id: string, samples: Float32Array) {
  const peak = samples.reduce((m, v) => Math.max(m, Math.abs(v)), 0) || 1
  const pcm = Buffer.alloc(samples.length * 2)
  for (let i = 0; i < samples.length; i++) pcm.writeInt16LE(Math.round(samples[i] / peak * 0.89 * 32767), i * 2)
  ffmpeg(['-f', 's16le', '-ar', String(RATE), '-ac', '1', '-i', '-', '-b:a', '128k', `${OUT}${id}.mp3`], pcm)
}

// ── Music: plucked arpeggio, a bass root per bar and an optional hat, over four chords ──
type Track = { bpm: number; chords: number[][]; hat: boolean; decay: number }
const hz = (midi: number) => 440 * 2 ** ((midi - 69) / 12)
const TRACKS: Record<string, Track> = {
  'm-sunny': { bpm: 120, chords: [[60, 64, 67, 72], [55, 59, 62, 67], [57, 60, 64, 69], [53, 57, 60, 65]], hat: true, decay: 6 },
  'm-lofi': { bpm: 78, chords: [[57, 60, 64, 67], [53, 57, 60, 64], [48, 52, 55, 59], [55, 59, 62, 65]], hat: true, decay: 3.5 },
  'm-drift': { bpm: 66, chords: [[50, 53, 57, 64], [46, 50, 53, 57], [50, 53, 57, 64], [43, 50, 55, 58]], hat: false, decay: 1.6 },
  'm-reveal': { bpm: 72, chords: [[45, 48, 52, 57], [41, 45, 48, 53], [38, 41, 45, 50], [40, 44, 47, 52]], hat: false, decay: 2.2 },
  'x-crown': { bpm: 100, chords: [[52, 55, 59, 64], [48, 52, 55, 60], [55, 59, 62, 67], [50, 54, 57, 62]], hat: true, decay: 4.5 },
}
function music(id: string, t: Track): Float32Array {
  const step = 30 / t.bpm, bars = 8, out = new Float32Array(Math.ceil((bars * 8 * step + 2) * RATE)), r = rng(id)
  const note = (at: number, f: number, level: number, decay: number) => {
    const start = Math.floor(at * RATE), n = Math.min(out.length - start, Math.floor(RATE * 5 / decay))
    for (let i = 0; i < n; i++) {
      const s = i / RATE, env = Math.min(1, s * 200) * Math.exp(-s * decay)
      out[start + i] += level * env * (Math.sin(2 * Math.PI * f * s) + 0.3 * Math.sin(4 * Math.PI * f * s))
    }
  }
  for (let bar = 0; bar < bars; bar++) {
    const chord = t.chords[bar % t.chords.length], at = bar * 8 * step
    note(at, hz(chord[0] - 12), 0.5, 1.2)
    for (let e = 0; e < 8; e++) {
      note(at + e * step, hz(chord[[0, 1, 2, 3, 2, 1, 2, 3][e]]), e % 4 ? 0.22 : 0.32, t.decay)
      if (t.hat && e % 2) {
        const start = Math.floor((at + e * step) * RATE)
        for (let i = 0; i < RATE * 0.04; i++) out[start + i] += 0.07 * (r() * 2 - 1) * Math.exp(-i / (RATE * 0.01))
      }
    }
  }
  return out
}

// ── SFX: shaped noise ──
function sfx(id: string): Float32Array {
  const seconds = id === 's-whoosh' ? 1.4 : 4, out = new Float32Array(seconds * RATE), r = rng(id)
  let low = 0, low2 = 0, crackle = 0
  for (let i = 0; i < out.length; i++) {
    const s = i / RATE, white = r() * 2 - 1, fade = Math.min(1, s * 8, (seconds - s) * 4)
    if (id === 's-rain') { // steady low hiss with drops
      low += 0.12 * (white - low)
      out[i] = fade * (low * 2.2 + (r() > 0.9993 ? 0.6 : 0) * white)
    } else if (id === 's-whoosh') { // a band sweeping up, loudest in the middle
      const k = 0.02 + 0.3 * (s / seconds) ** 2
      low += k * (white - low); low2 += k * 0.4 * (low - low2)
      out[i] = Math.sin(Math.PI * s / seconds) ** 2 * (low - low2) * 3
    } else if (id === 's-sizzle') { // bright hiss whose loudness crackles
      low += 0.55 * (white - low)
      if (r() > 0.995) crackle = 0.5 + r()
      crackle *= 0.9992
      out[i] = fade * (white - low) * (0.35 + crackle * 0.5)
    } else { // crowd: a murmur band that swells at speech rate
      low += 0.09 * (white - low); low2 += 0.02 * (low - low2)
      const swell = 0.55 + 0.25 * Math.sin(s * 9.1) * Math.sin(s * 2.3) + 0.2 * Math.sin(s * 5.7 + 1)
      out[i] = fade * (low - low2) * 4 * swell
    }
  }
  return out
}

// ── B-roll: the same scenes as the site's reel preview (apps/web/src/reel/preview.ts), drawn into raw frames ──
const W = 720, H = 1280, FPS = 24, SECONDS = 6
type Scene = { rain?: boolean; lights?: boolean; sun?: boolean; steam?: boolean }
const SCENES: Record<string, Scene> = {
  'b-drizzle': { rain: true, lights: true }, 'b-beach': { sun: true }, 'b-glass': { rain: true, lights: true },
  'b-market': { lights: true }, 'b-food': { lights: true, steam: true },
}
type RGB = [number, number, number]
const PRINT: RGB = [241, 189, 69], ACETATE: RGB = [199, 95, 42], BLACK: RGB = [13, 9, 7]
const mix = (a: RGB, b: RGB, k: number): RGB => [a[0] + (b[0] - a[0]) * k, a[1] + (b[1] - a[1]) * k, a[2] + (b[2] - a[2]) * k]

function broll(id: string, scene: Scene) {
  const frames = Buffer.alloc(W * H * 3 * FPS * SECONDS)
  for (let n = 0; n < FPS * SECONDS; n++) {
    const px = frames.subarray(n * W * H * 3, (n + 1) * W * H * 3), m = n / FPS, r = rng(id)
    const blend = (x: number, y: number, c: RGB, a: number) => {
      if (x < 0 || x >= W || y < 0 || y >= H) return
      const i = (y * W + x) * 3
      for (let k = 0; k < 3; k++) px[i + k] += (c[k] - px[i + k]) * a
    }
    const disc = (cx: number, cy: number, radius: number, c: RGB, a: number, top = false) => {
      for (let y = Math.floor(cy - radius); y <= (top ? cy : cy + radius); y++) for (let x = Math.floor(cx - radius); x <= cx + radius; x++) {
        const edge = radius - Math.hypot(x - cx, y - cy)
        if (edge > 0) blend(x, y, c, a * Math.min(1, edge / 2))
      }
    }
    for (let y = 0; y < H; y++) { // sky
      const v = y / H
      const c = scene.sun ? (v < 0.55 ? mix([43, 22, 38], ACETATE, v / 0.55) : mix([58, 34, 25], BLACK, (v - 0.55) / 0.45)) : mix(BLACK, [42, 26, 18], v)
      for (let x = 0; x < W; x++) { const i = (y * W + x) * 3; px[i] = c[0]; px[i + 1] = c[1]; px[i + 2] = c[2] }
    }
    if (scene.sun) {
      disc(W / 2, H * 0.55, 140, PRINT, 1, true)
      for (let i = 0; i < 9; i++) {
        const w = 240 - i * 20 + Math.sin(m * 2 + i) * 16, y0 = Math.floor(H * 0.58 + i * 28)
        for (let y = y0; y < y0 + 6; y++) for (let x = Math.floor(W / 2 - w / 2); x < W / 2 + w / 2; x++) blend(x, y, PRINT, 0.35)
      }
    }
    if (scene.lights) for (let i = 0; i < 26; i++) {
      const x = r() * W + Math.sin(m * 0.6 + i) * 16, y = H * (0.12 + r() * 0.5), size = 12 + r() * 40
      disc(x, y, size, r() > 0.4 ? PRINT : ACETATE, 0.25 + 0.2 * Math.sin(m * 2.4 + i * 1.7) ** 2)
    }
    if (scene.steam) for (let i = 0; i < 10; i++) {
      const rise = (m * 100 + i * 74) % 520
      disc(W / 2 + Math.sin(i * 2.1 + m) * 100, H * 0.85 - rise, 36 + rise / 4, [244, 239, 233], 0.14 * (1 - rise / 520))
    }
    if (scene.rain) for (let i = 0; i < 160; i++) {
      const x = (r() * W - m * 80 + W * 2) % W, y = (r() * H + m * 1400) % H
      for (let k = 0; k < 36; k++) { blend(Math.floor(x - k * 0.22), Math.floor(y + k), [205, 215, 222], 0.4); blend(Math.floor(x - k * 0.22) + 1, Math.floor(y + k), [205, 215, 222], 0.4) }
    }
  }
  ffmpeg(['-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${W}x${H}`, '-r', String(FPS), '-i', '-',
    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '26', '-movflags', '+faststart', `${OUT}${id}.mp4`], frames)
}

mkdirSync(OUT, { recursive: true })
for (const a of ASSETS) {
  if (a.type === 'broll') broll(a.id, SCENES[a.id] ?? { lights: true })
  else mp3(a.id, a.type === 'sfx' ? sfx(a.id) : music(a.id, TRACKS[a.id] ?? TRACKS['m-lofi']))
  console.log('rendered', a.id)
}
