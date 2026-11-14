import { useEffect, useId, useRef, useState } from 'react'
import type { JobView } from '@clippass/shared'
import { Edge } from './Edge'
import { Icon } from './Icon'
import { xlm } from './format'
import { LANES } from './mirror'
import { totalSpent } from './receipt'
import { EDGE, FACE, rng } from './reel/atlas'
import { captions, CREDITS_AT, PREVIEW_SECONDS, previewCues, sceneFor, type PreviewCue, type Scene } from './reel/preview'
import { sound } from './sound'

const W = 360, H = 640
const PRINT = '#f1bd45', ACETATE = '#c75f2a', PAPER = '#f4efe9', DIM = '#cdbfb2', BLACK = '#0d0907'
const LANE = Object.fromEntries(LANES.map(l => [l.type, l.label]))

type Shot = { cues: PreviewCue[]; lines: string[]; scene: Scene; seed: string; total: string; artists: number }
type Ctx = CanvasRenderingContext2D

function wrap(ctx: Ctx, text: string, max: number): string[] {
  const lines: string[] = []
  for (const word of text.split(' ')) {
    const last = lines.at(-1)
    if (last && ctx.measureText(`${last} ${word}`).width <= max) lines[lines.length - 1] = `${last} ${word}`
    else lines.push(word)
  }
  return lines
}

/** The mocked b-roll: drawn from the licensed clip's scene, the same every frame for one reel (seeded), moving with m. */
function picture(ctx: Ctx, s: Scene, seed: string, m: number) {
  const sky = ctx.createLinearGradient(0, 0, 0, H)
  if (s.sun) { sky.addColorStop(0, '#2b1626'); sky.addColorStop(0.55, ACETATE); sky.addColorStop(0.56, '#3a2219'); sky.addColorStop(1, BLACK) }
  else { sky.addColorStop(0, BLACK); sky.addColorStop(1, '#2a1a12') }
  ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H)
  const r = rng(seed)
  if (s.sun) {
    ctx.fillStyle = PRINT; ctx.beginPath(); ctx.arc(W / 2, H * 0.55, 70, Math.PI, 0); ctx.fill()
    ctx.fillStyle = 'rgba(241,189,69,.35)'
    for (let i = 0; i < 9; i++) { const w = 120 - i * 10 + Math.sin(m * 2 + i) * 8; ctx.fillRect(W / 2 - w / 2, H * 0.58 + i * 14, w, 3) }
  }
  if (s.lights) for (let i = 0; i < 26; i++) {
    const x = r() * W + Math.sin(m * 0.6 + i) * 8, y = H * (0.12 + r() * 0.5), size = 6 + r() * 20
    ctx.globalAlpha = 0.25 + 0.2 * Math.sin(m * 2.4 + i * 1.7) ** 2
    ctx.fillStyle = r() > 0.4 ? PRINT : ACETATE
    ctx.beginPath(); ctx.arc(x, y, size, 0, Math.PI * 2); ctx.fill()
  }
  ctx.globalAlpha = 1
  if (s.steam) for (let i = 0; i < 10; i++) {
    const rise = (m * 50 + i * 37) % 260
    ctx.fillStyle = `rgba(244,239,233,${0.14 * (1 - rise / 260)})`
    ctx.beginPath(); ctx.arc(W / 2 + Math.sin(i * 2.1 + m) * 50, H * 0.85 - rise, 18 + rise / 8, 0, Math.PI * 2); ctx.fill()
  }
  if (s.rain) {
    ctx.strokeStyle = 'rgba(205,215,222,.4)'; ctx.lineWidth = 1.5; ctx.beginPath()
    for (let i = 0; i < 110; i++) { const x = (r() * W - m * 40 + W * 2) % W, y = (r() * H + m * 700) % H; ctx.moveTo(x, y); ctx.lineTo(x - 4, y + 18) }
    ctx.stroke()
  }
}

function credits(ctx: Ctx, shot: Shot, alpha: number) {
  ctx.fillStyle = BLACK; ctx.fillRect(0, 0, W, H)
  ctx.globalAlpha = alpha
  ctx.fillStyle = PRINT; ctx.font = `15px ${EDGE}`; ctx.fillText('LICENSED ON STELLAR TESTNET', 24, 96)
  shot.cues.forEach((q, i) => {
    const y = 160 + i * 96
    ctx.fillStyle = PRINT; ctx.font = `13px ${EDGE}`; ctx.fillText(LANE[q.license.assetType].toUpperCase(), 24, y)
    ctx.fillStyle = PAPER; ctx.font = `800 22px ${FACE}`; ctx.fillText(q.license.title, 24, y + 28, W - 48)
    ctx.fillStyle = DIM; ctx.font = `500 15px ${FACE}`; ctx.fillText(`${q.license.artist} · ${xlm(q.license.price)} XLM`, 24, y + 52, W - 48)
  })
  ctx.fillStyle = PAPER; ctx.font = `800 20px ${FACE}`
  ctx.fillText(`${shot.total} XLM to ${shot.artists} artist${shot.artists === 1 ? '' : 's'}`, 24, H - 96, W - 48)
  ctx.fillStyle = DIM; ctx.font = `500 14px ${FACE}`; ctx.fillText('Mocked media, made in your browser.', 24, H - 66, W - 48)
  ctx.globalAlpha = 1
}

function draw(ctx: Ctx, t: number, still: boolean, shot: Shot) {
  if (t >= CREDITS_AT) return credits(ctx, shot, still ? 1 : Math.min(1, (t - CREDITS_AT) / 0.5))
  const m = still ? 0 : t, zoom = 1 + m / PREVIEW_SECONDS * 0.08
  ctx.save(); ctx.translate(W / 2, H / 2); ctx.scale(zoom, zoom); ctx.translate(-W / 2, -H / 2)
  picture(ctx, shot.scene, shot.seed, m)
  ctx.restore()
  const fx = shot.cues.find(q => q.license.assetType === 'sfx')
  if (fx && !still && t >= fx.at && t < fx.at + 0.5) { ctx.fillStyle = `rgba(241,189,69,${0.35 * (1 - (t - fx.at) / 0.5)})`; ctx.fillRect(0, 0, W, H) }
  const line = shot.lines[Math.min(shot.lines.length - 1, Math.floor(t / CREDITS_AT * shot.lines.length))]
  if (line) {
    ctx.font = `800 26px ${FACE}`; ctx.textAlign = 'center'; ctx.lineJoin = 'round'; ctx.lineWidth = 6; ctx.strokeStyle = BLACK; ctx.fillStyle = PAPER
    wrap(ctx, line, W - 48).forEach((text, i) => { ctx.strokeText(text, W / 2, H * 0.4 + i * 32); ctx.fillText(text, W / 2, H * 0.4 + i * 32) })
    ctx.textAlign = 'left'
  }
  const cue = shot.cues.find(q => t >= q.at && t < q.until)
  if (cue) {
    const k = still ? 1 : Math.min(1, (t - cue.at) / 0.35), x = 20 - (1 - k) * 24
    ctx.globalAlpha = k
    ctx.fillStyle = 'rgba(13,9,7,.86)'; ctx.fillRect(x - 8, H - 150, W - 24, 112)
    ctx.fillStyle = PRINT; ctx.font = `15px ${EDGE}`; ctx.fillText(`${LANE[cue.license.assetType].toUpperCase()} · LICENSED`, x + 6, H - 122)
    ctx.fillStyle = PAPER; ctx.font = `800 24px ${FACE}`; ctx.fillText(cue.license.title, x + 6, H - 90, W - 60)
    ctx.fillStyle = DIM; ctx.font = `500 15px ${FACE}`; ctx.fillText(`${cue.license.artist} · ${xlm(cue.license.price)} XLM`, x + 6, H - 62, W - 60)
    ctx.globalAlpha = 1
  }
  ctx.fillStyle = PRINT; ctx.font = `13px ${EDGE}`; ctx.fillText('CLIPPASS PREVIEW · MOCKED MEDIA', 16, 28)
  ctx.textAlign = 'right'; ctx.fillText(`00:0${Math.floor(t)}`, W - 16, 28); ctx.textAlign = 'left'
}

/** A short preview built from the reel's licensed assets. The media is mocked: the picture and sound are made in the browser. */
export function ReelPreview({ job }: { job: JobView }) {
  const dialog = useRef<HTMLDialogElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  const [run, setRun] = useState(0) // 0 while closed; each Play starts a new run
  const titleId = useId()
  const cues = previewCues(job.licenses)
  useEffect(() => {
    const ctx = canvas.current?.getContext('2d')
    if (!run || !ctx) return
    const scale = Math.min(2, window.devicePixelRatio || 1)
    ctx.canvas.width = W * scale; ctx.canvas.height = H * scale; ctx.setTransform(scale, 0, 0, scale, 0, 0)
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches
    const shot: Shot = {
      cues: previewCues(job.licenses), lines: captions(job.script), scene: sceneFor(job.licenses), seed: job.jobId,
      total: xlm(totalSpent(job).toString()), artists: new Set(job.licenses.map(l => l.artistAddress)).size,
    }
    const fx = shot.cues.find(q => q.license.assetType === 'sfx')
    const stop = sound.score(job.mood, fx?.license.assetId, fx?.at ?? 0, PREVIEW_SECONDS)
    const start = performance.now()
    let raf = 0
    const frame = (now: number) => {
      const t = Math.min(PREVIEW_SECONDS, (now - start) / 1000)
      draw(ctx, t, still, shot)
      if (t < PREVIEW_SECONDS) raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => { cancelAnimationFrame(raf); stop() }
  }, [run, job])
  function play() {
    sound.unlock()
    dialog.current?.showModal()
    dialog.current?.scrollTo(0, 0) // showModal scrolls to its first button, which pushes the clip off a phone screen
    setRun(n => n + 1)
  }

  return <>
    <button type="button" className="button-quiet play-reel" onClick={play}><Icon name="play" />Play reel</button>
    <dialog ref={dialog} className="reel-preview" aria-labelledby={titleId} onClose={() => setRun(0)}>
      <canvas ref={canvas} aria-hidden="true" />
      <div className="reel-preview-side">
        <h2 id={titleId}>Reel preview</h2>
        <ol>{cues.map(q => <li key={q.license.hash}><Edge>{LANE[q.license.assetType]}</Edge><strong>{q.license.title}</strong><span>{q.license.artist} · {xlm(q.license.price)} XLM</span></li>)}</ol>
        <p className="hint">Media is mocked. The picture and sound are made in your browser from these licensed assets. The payments are real Testnet transactions.</p>
        <div className="reel-preview-actions">
          <button type="button" onClick={() => setRun(n => n + 1)}>Play again</button>
          <button type="button" className="button-quiet" onClick={() => dialog.current?.close()}>Close</button>
        </div>
      </div>
    </dialog>
  </>
}
