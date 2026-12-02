/**
 * The moving backdrop behind the window's panels (Settings › Appearance ›
 * Background animation), ported from Nebula. Kept cheap, as there:
 *  - the aurora is drawn on a tiny canvas (1/10 scale) and scaled up by the
 *    browser, which blurs it for free;
 *  - the particle network is capped by area and frame rate, and stops while
 *    the window is hidden, minimised or in the background; drawn without
 *    graphics acceleration (VMs), it runs at half the frame rate;
 *  - the grid floor (Full) is a CSS transform animation, done by the compositor.
 * Off draws nothing; with Glass on, Off still shows the aurora, standing still,
 * so frosted panels have something behind them. The colours are the accent pair.
 */

const app = document.getElementById('app') as HTMLElement
const layer = document.createElement('div')
layer.id = 'bg-fx'
layer.setAttribute('aria-hidden', 'true')
const auroraEl = document.createElement('canvas')
auroraEl.className = 'bg-aurora'
const grid = document.createElement('div')
grid.className = 'grid-floor'
grid.innerHTML = '<div><div></div></div>'
const netEl = document.createElement('canvas')
netEl.className = 'bg-net'
const vignette = document.createElement('div')
vignette.className = 'bg-vignette'
layer.append(auroraEl, grid, netEl, vignette)
app.prepend(layer)

const actx = auroraEl.getContext('2d', { alpha: true })!
const nctx = netEl.getContext('2d', { alpha: true })!
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)')
/** Drawn in software (no graphics acceleration): half the frame rate, as blurring a moving backdrop is costly there. */
let software = false
void window.api.gpuSoftware().then((s) => {
  software = s
  start()
}).catch(() => {})

type Motion = 'off' | 'subtle' | 'full'
interface Particle { x: number; y: number; vx: number; vy: number; r: number }

let stopBackdrop: () => void = () => {}

function start(): void {
  stopBackdrop()
  const root = document.documentElement
  const glass = root.dataset.glass === 'on'
  const motion: Motion = reducedMotion.matches ? 'off' : ((root.dataset.motion as Motion) ?? 'off')
  layer.hidden = motion === 'off' && !glass
  grid.hidden = motion !== 'full'
  // The grid floor is a CSS animation: it steps (15 fps) when drawn in software, and stops with the rest.
  layer.classList.toggle('soft', software)
  layer.classList.remove('paused')
  if (layer.hidden) {
    stopBackdrop = () => {}
    return
  }
  const css = getComputedStyle(root)
  const colA = css.getPropertyValue('--accent').trim() || '#22d3ee'
  const colB = css.getPropertyValue('--accent-2').trim() || '#a78bfa'
  const light = root.dataset.theme === 'light'
  const frameMs = 1000 / ((motion === 'full' ? 60 : 30) / (software ? 2 : 1))

  let w = 0
  let h = 0
  let parts: Particle[] = []
  const mouse = { x: -9999, y: -9999 }

  const resize = (): void => {
    const r = app.getBoundingClientRect()
    w = Math.max(1, r.width)
    h = Math.max(1, r.height)
    const dpr = Math.min(window.devicePixelRatio || 1, 1.5)
    auroraEl.width = Math.max(32, Math.round(w / 10))
    auroraEl.height = Math.max(20, Math.round(h / 10))
    netEl.width = Math.round(w * dpr)
    netEl.height = Math.round(h * dpr)
    nctx.setTransform(dpr, 0, 0, dpr, 0, 0)
    const density = motion === 'full' ? 16000 : 26000
    const count = motion === 'off' ? 0 : Math.min(motion === 'full' ? 110 : 60, Math.round((w * h) / density))
    parts = Array.from({ length: count }, () => ({
      x: Math.random() * w,
      y: Math.random() * h,
      vx: (Math.random() - 0.5) * 0.25,
      vy: (Math.random() - 0.5) * 0.25,
      r: Math.random() * 1.4 + 0.4
    }))
  }

  const blobs = [
    { c: colA, x: 0.2, y: 0.25, r: 0.55, sx: 0.00011, sy: 0.00007, p: 0 },
    { c: colB, x: 0.8, y: 0.3, r: 0.5, sx: 0.00008, sy: 0.00012, p: 2 },
    { c: colA, x: 0.65, y: 0.85, r: 0.45, sx: 0.00013, sy: 0.00009, p: 4 },
    { c: colB, x: 0.15, y: 0.8, r: 0.4, sx: 0.0001, sy: 0.00011, p: 1 }
  ]

  const drawAurora = (t: number): void => {
    const aw = auroraEl.width
    const ah = auroraEl.height
    actx.clearRect(0, 0, aw, ah)
    actx.globalCompositeOperation = light ? 'source-over' : 'lighter'
    for (const b of blobs) {
      const x = (b.x + Math.sin(t * b.sx + b.p) * 0.15) * aw
      const y = (b.y + Math.cos(t * b.sy + b.p) * 0.15) * ah
      const r = b.r * Math.max(aw, ah) * (1 + Math.sin(t * 0.0003 + b.p) * 0.1)
      const g = actx.createRadialGradient(x, y, 0, x, y, r)
      g.addColorStop(0, rgba(b.c, light ? 0.28 : 0.32))
      g.addColorStop(1, rgba(b.c, 0))
      actx.fillStyle = g
      actx.fillRect(0, 0, aw, ah)
    }
  }

  const linkDist = 130
  const drawNet = (): void => {
    nctx.clearRect(0, 0, w, h)
    const interactive = motion === 'full'
    for (const p of parts) {
      p.x += p.vx
      p.y += p.vy
      if (p.x < -20) p.x = w + 20
      else if (p.x > w + 20) p.x = -20
      if (p.y < -20) p.y = h + 20
      else if (p.y > h + 20) p.y = -20
      if (interactive) {
        const dx = p.x - mouse.x
        const dy = p.y - mouse.y
        const d2 = dx * dx + dy * dy
        if (d2 < 22000 && d2 > 1) {
          const f = 0.6 / Math.sqrt(d2)
          p.x += dx * f
          p.y += dy * f
        }
      }
    }
    nctx.lineWidth = 0.6
    for (let i = 0; i < parts.length; i++) {
      const a = parts[i]
      for (let j = i + 1; j < parts.length; j++) {
        const b = parts[j]
        const dx = a.x - b.x
        const dy = a.y - b.y
        const d2 = dx * dx + dy * dy
        if (d2 < linkDist * linkDist) {
          nctx.strokeStyle = rgba(i % 2 ? colA : colB, (1 - Math.sqrt(d2) / linkDist) * (light ? 0.25 : 0.35))
          nctx.beginPath()
          nctx.moveTo(a.x, a.y)
          nctx.lineTo(b.x, b.y)
          nctx.stroke()
        }
      }
      if (interactive) {
        const d = Math.hypot(a.x - mouse.x, a.y - mouse.y)
        if (d < 180) {
          nctx.strokeStyle = rgba(colA, (1 - d / 180) * 0.5)
          nctx.beginPath()
          nctx.moveTo(a.x, a.y)
          nctx.lineTo(mouse.x, mouse.y)
          nctx.stroke()
        }
      }
    }
    for (let i = 0; i < parts.length; i++) {
      const p = parts[i]
      nctx.fillStyle = rgba(i % 3 ? colA : colB, light ? 0.55 : 0.8)
      nctx.beginPath()
      nctx.arc(p.x, p.y, p.r, 0, Math.PI * 2)
      nctx.fill()
    }
  }

  resize()
  let raf = 0
  let last = 0
  let running = motion !== 'off'
  const loop = (t: number): void => {
    if (!running) return
    raf = requestAnimationFrame(loop)
    if (t - last < frameMs - 1) return
    last = t
    drawAurora(t)
    drawNet()
  }
  // Still while the window is hidden, minimised, or behind another app's window.
  const onVis = (): void => {
    layer.classList.toggle('paused', document.hidden || !document.hasFocus())
    if (document.hidden || !document.hasFocus()) {
      running = false
      cancelAnimationFrame(raf)
      // Started in the background: one still frame rather than nothing.
      if (last === 0) drawAurora(0)
    } else if (motion !== 'off' && !running) {
      running = true
      raf = requestAnimationFrame(loop)
    }
  }
  const onMove = (e: PointerEvent): void => {
    const r = app.getBoundingClientRect()
    mouse.x = e.clientX - r.left
    mouse.y = e.clientY - r.top
  }
  const onLeave = (): void => {
    mouse.x = mouse.y = -9999
  }
  let resizeTimer = 0
  const ro = new ResizeObserver(() => {
    clearTimeout(resizeTimer)
    resizeTimer = window.setTimeout(() => {
      resize()
      if (motion === 'off') drawAurora(0)
    }, 150)
  })
  ro.observe(app)

  nctx.clearRect(0, 0, w, h)
  if (motion === 'off') drawAurora(0)
  else raf = requestAnimationFrame(loop)
  document.addEventListener('visibilitychange', onVis)
  window.addEventListener('blur', onVis)
  window.addEventListener('focus', onVis)
  if (!document.hasFocus()) onVis()
  if (motion === 'full') {
    window.addEventListener('pointermove', onMove, { passive: true })
    document.addEventListener('pointerleave', onLeave)
  }

  stopBackdrop = () => {
    running = false
    cancelAnimationFrame(raf)
    clearTimeout(resizeTimer)
    ro.disconnect()
    document.removeEventListener('visibilitychange', onVis)
    window.removeEventListener('blur', onVis)
    window.removeEventListener('focus', onVis)
    window.removeEventListener('pointermove', onMove)
    document.removeEventListener('pointerleave', onLeave)
  }
}

/** A theme colour (#hex, or rgb() from an Obsidian theme) at opacity `a`. */
function rgba(color: string, a: number): string {
  const m = /rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color)
  if (m) return `rgba(${m[1]},${m[2]},${m[3]},${a.toFixed(3)})`
  let h = color.replace('#', '')
  if (h.length === 3) h = [...h].map((c) => c + c).join('')
  const n = parseInt(h.slice(0, 6), 16)
  return Number.isNaN(n) ? `rgba(128,128,128,${a.toFixed(3)})` : `rgba(${(n >> 16) & 255},${(n >> 8) & 255},${n & 255},${a.toFixed(3)})`
}

// Colours come from the theme and accent; on/off and speed from Settings.
document.addEventListener('theme-applied', start)
document.addEventListener('effects-applied', start)
reducedMotion.addEventListener('change', start)
