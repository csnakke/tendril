import type { ThemePalette } from '../../preload/index'

/**
 * Accent pairs from Nebula (Settings › Appearance › Accent). 'theme' keeps the
 * theme's own accent; any other recolours it across the window, the editor's
 * headings and links, the preview, the terminal and tmux, with the second
 * colour where a gradient or a second tone shows (links, tab underline, glows).
 */
export const ACCENTS: Record<string, { label: string; a: string; b: string }> = {
  nebula: { label: 'Nebula', a: '#22d3ee', b: '#a78bfa' },
  synth: { label: 'Synthwave', a: '#f472b6', b: '#fb923c' },
  matrix: { label: 'Matrix', a: '#4ade80', b: '#2dd4bf' },
  ion: { label: 'Ion', a: '#60a5fa', b: '#818cf8' },
  solar: { label: 'Solar', a: '#fbbf24', b: '#f43f5e' },
  plasma: { label: 'Plasma', a: '#c084fc', b: '#22d3ee' }
}

type Rgb = [number, number, number]

function rgb(color: string): Rgb | null {
  const h = /^#([0-9a-f]{3}|[0-9a-f]{6})([0-9a-f]{2})?$/i.exec(color.trim())?.[1]
  if (h) {
    const full = h.length === 3 ? [...h].map((c) => c + c).join('') : h
    return [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16)) as Rgb
  }
  const m = /^rgba?\(\s*([\d.]+)[,\s]+([\d.]+)[,\s]+([\d.]+)/i.exec(color.trim())
  return m ? [+m[1], +m[2], +m[3]] : null
}

const hex = (c: Rgb): string => '#' + c.map((v) => Math.round(Math.min(255, Math.max(0, v))).toString(16).padStart(2, '0')).join('')

/** a·t + b·(1−t); `a` when either is not a colour. */
export function blend(a: string, b: string, t: number): string {
  const pa = rgb(a), pb = rgb(b)
  if (!pa || !pb) return a
  return hex([0, 1, 2].map((i) => pb[i] + (pa[i] - pb[i]) * t) as Rgb)
}

/** The two accent colours to use in `mode`: as they are on dark, darkened to read on light (as Nebula's "ink"). */
export function accentPair(id: string, mode: 'light' | 'dark'): { a: string; b: string } | null {
  const acc = ACCENTS[id]
  if (!acc) return null
  return mode === 'dark' ? { a: acc.a, b: acc.b } : { a: blend(acc.a, '#000000', 0.62), b: blend(acc.b, '#000000', 0.7) }
}

/** `p` with the accent pair folded in (headings in the first colour, links in the second). */
export function withAccent(p: ThemePalette, id: string, mode: 'light' | 'dark'): { palette: ThemePalette; second: string } {
  const pair = accentPair(id, mode)
  if (!pair) return { palette: p, second: p.linkColor ?? p.accent }
  return {
    second: pair.b,
    palette: {
      ...p,
      accent: pair.a,
      headingColor: pair.a,
      linkColor: pair.b,
      selection: blend(pair.a, p.bg, mode === 'dark' ? 0.28 : 0.2),
      syntax: { ...p.syntax, heading: pair.a, link: pair.b }
    }
  }
}
