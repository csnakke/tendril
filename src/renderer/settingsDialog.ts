import type { FontFamily, LlmProvider, NerdFont, Theme } from '../preload/index'
import { settings, updateSettings } from './appearance'
import { renderIconSets, renderThemeGrid } from './themes/settings'
import { alertBox, confirmBox, errorMessage } from './messageBox'
import { renderKeybindings } from './keybindingsPage'
import { ensureStore, syncSsh } from './settingsSsh'
import { ACCENTS } from './themes/accents'
import { leaveTmux, syncTmux } from './settingsTmux'
import { addEye, hideSecret, hideSecrets, typedValue } from './reveal'

type Target = 'uiFont' | 'editorFont' | 'terminalFont'
const TARGETS: Target[] = ['uiFont', 'editorFont', 'terminalFont']

const dialog = document.getElementById('settings') as HTMLDialogElement
let catalogue: NerdFont[] | null = null
let families: FontFamily[] = []
const progress = new Map<string, number>()

const $ = <T extends HTMLElement>(sel: string): T => dialog.querySelector(sel) as T

/** Open Settings, on `page` (a section name such as "ssh") when given. */
export function openSettings(page?: string): void {
  syncTheme()
  syncBorder()
  authorInput.value = settings().author
  assetsInput.value = settings().assetsFolder
  wrapTextInput.checked = settings().wrapText
  tabSizeInput.value = String(settings().tabSize)
  syncSizes()
  syncWeights()
  syncExport()
  syncAi()
  void syncTemplatesDir()
  renderThemeGrid()
  renderIconSets()
  renderKeybindings()
  void refreshFamilies()
  void syncSsh()
  void syncTmux()
  dialog.showModal()
  if (page) dialog.querySelector<HTMLButtonElement>(`.st-nav button[data-page="${page}"]`)?.click()
  // Don't land focus (and its ring) on the close button.
  $('.st-pages').focus()
}

// ---- Theme -----------------------------------------------------------------

function syncTheme(): void {
  dialog.querySelectorAll<HTMLInputElement>('input[name=theme]').forEach((r) => {
    r.checked = r.value === settings().theme
  })
  syncEffects()
}
dialog.querySelectorAll<HTMLInputElement>('input[name=theme]').forEach((r) => {
  r.addEventListener('change', () => void updateSettings({ theme: r.value as Theme }))
})

// ---- Accent, background animation, glass (the look from Nebula) -------------------

const accentChips = $('#accent-chips')
const glassInput = $<HTMLInputElement>('#glass')

function syncEffects(): void {
  const s = settings()
  const chosen = s.accent in ACCENTS ? s.accent : 'theme'
  const chip = (id: string, label: string, dot: string): HTMLButtonElement => {
    const b = document.createElement('button')
    b.type = 'button'
    b.setAttribute('role', 'radio')
    b.setAttribute('aria-checked', String(id === chosen))
    b.classList.toggle('active', id === chosen)
    b.innerHTML = `<span class="dot"></span>`
    b.querySelector<HTMLElement>('.dot')!.style.background = dot
    b.append(label)
    b.addEventListener('click', () => void updateSettings({ accent: id }).then(syncEffects))
    return b
  }
  accentChips.replaceChildren(
    chip('theme', 'Theme', 'linear-gradient(135deg, var(--fg), var(--muted))'),
    ...Object.entries(ACCENTS).map(([id, a]) => chip(id, a.label, `linear-gradient(135deg, ${a.a}, ${a.b})`))
  )
  dialog.querySelectorAll<HTMLInputElement>('input[name=motion]').forEach((r) => (r.checked = r.value === s.motion))
  glassInput.checked = s.glass
  void window.api.gpuSoftware().then((soft) => ($('#fx-software').hidden = !soft)).catch(() => {})
}
dialog.querySelectorAll<HTMLInputElement>('input[name=motion]').forEach((r) => {
  r.addEventListener('change', () => void updateSettings({ motion: r.value as 'off' | 'subtle' | 'full' }))
})
glassInput.addEventListener('change', () => void updateSettings({ glass: glassInput.checked }))

// ---- Navigation -----------------------------------------------------------------

dialog.querySelectorAll<HTMLButtonElement>('.st-nav button').forEach((b) => {
  b.addEventListener('click', () => {
    dialog.querySelectorAll('.st-nav button').forEach((x) => x.classList.toggle('active', x === b))
    dialog.querySelectorAll<HTMLElement>('.st-pages section').forEach((s) => s.classList.toggle('active', s.dataset.page === b.dataset.page))
    $('.st-pages').scrollTop = 0
  })
})

// ---- Editor ---------------------------------------------------------------------

const wrapTextInput = $<HTMLInputElement>('#wrap-text')
wrapTextInput.addEventListener('change', () => {
  void updateSettings({ wrapText: wrapTextInput.checked }).then(() => document.dispatchEvent(new CustomEvent('settings-changed')))
})

const tabSizeInput = $<HTMLInputElement>('#tab-size')
const applyTabSize = (): void => {
  const n = Math.round(Number(tabSizeInput.value))
  if (!Number.isFinite(n) || tabSizeInput.value.trim() === '') return
  const size = Math.min(16, Math.max(1, n))
  tabSizeInput.value = String(size)
  if (size !== settings().tabSize) {
    void updateSettings({ tabSize: size }).then(() => document.dispatchEvent(new CustomEvent('settings-changed')))
  }
}
tabSizeInput.addEventListener('input', applyTabSize)
tabSizeInput.addEventListener('change', applyTabSize)

// ---- Export -------------------------------------------------------------------

const pdfHeaderInput = $<HTMLInputElement>('#pdf-header')
function syncExport(): void {
  const s = settings()
  dialog.querySelectorAll<HTMLInputElement>('input[name=pdfPaper]').forEach((r) => (r.checked = r.value === s.pdfPaper))
  dialog.querySelectorAll<HTMLInputElement>('input[name=pdfFont]').forEach((r) => (r.checked = r.value === s.pdfFont))
  pdfHeaderInput.checked = s.pdfHeader
}
dialog.querySelectorAll<HTMLInputElement>('input[name=pdfPaper]').forEach((r) => {
  r.addEventListener('change', () => void updateSettings({ pdfPaper: r.value as 'A4' | 'Letter' }))
})
dialog.querySelectorAll<HTMLInputElement>('input[name=pdfFont]').forEach((r) => {
  r.addEventListener('change', () => void updateSettings({ pdfFont: r.value as 'editor' | 'sans' | 'serif' }))
})
pdfHeaderInput.addEventListener('change', () => void updateSettings({ pdfHeader: pdfHeaderInput.checked }))

// ---- AI -----------------------------------------------------------------------

const llmTestResult = $('#llm-test-result')
const aiFields: [string, 'llmLocalUrl' | 'llmLocalModel' | 'openRouterModel'][] = [
  ['#llm-local-url', 'llmLocalUrl'], ['#llm-local-model', 'llmLocalModel'], ['#openrouter-model', 'openRouterModel']
]
// The stored key is never read back (main/settings.ts keeps it), so the field
// starts empty and says whether one is there; typing a new one replaces it.
const keyInput = $<HTMLInputElement>('#openrouter-key')
const keyClear = $<HTMLButtonElement>('#openrouter-key-clear')
function syncAi(): void {
  const s = settings()
  dialog.querySelectorAll<HTMLInputElement>('input[name=llmProvider]').forEach((r) => (r.checked = r.value === s.llmProvider))
  dialog.querySelectorAll<HTMLElement>('.ai-provider').forEach((el) => (el.hidden = el.dataset.provider !== s.llmProvider))
  $('.ai-test').hidden = s.llmProvider === 'none'
  for (const [sel, key] of aiFields) $<HTMLInputElement>(sel).value = s[key]
  hideSecret(keyInput)
  keyInput.value = ''
  keyInput.placeholder = s.openRouterKeySet ? 'A key is saved — type a new one to replace it' : 'sk-or-…'
  keyClear.hidden = !s.openRouterKeySet
  llmTestResult.textContent = 'Not tested.'
}
dialog.querySelectorAll<HTMLInputElement>('input[name=llmProvider]').forEach((r) => {
  r.addEventListener('change', () => void updateSettings({ llmProvider: r.value as LlmProvider }).then(syncAi))
})
for (const [sel, key] of aiFields) {
  const input = $<HTMLInputElement>(sel)
  input.addEventListener('change', () => void updateSettings({ [key]: input.value.trim() }))
}
keyInput.addEventListener('change', async () => {
  // An empty field (or the saved key shown by the eye) means "left alone"; Remove is how a key is taken away.
  const key = typedValue(keyInput).trim()
  if (!key || !(await ensureStore())) return
  try {
    await window.api.aiSaveKey(key)
    await updateSettings({})
    syncAi()
  } catch (err) {
    await alertBox('Could not save the key', errorMessage(err))
  }
})
keyClear.addEventListener('click', async () => {
  await window.api.aiClearKey()
  await updateSettings({})
  syncAi()
})
// A key from an earlier version, still in the keychain, cannot be shown: it moves into pass once the store is set up.
addEye(keyInput, () => (settings().openRouterKeyInPass ? { kind: 'openRouter' } : null))
$('#llm-test').addEventListener('click', async () => {
  llmTestResult.textContent = 'Connecting…'
  try {
    llmTestResult.textContent = await window.api.llmTest()
  } catch (err) {
    llmTestResult.textContent = errorMessage(err)
  }
})

// ---- Images -------------------------------------------------------------------

const assetsInput = $<HTMLInputElement>('#assets-folder')
assetsInput.addEventListener('change', () => {
  // A folder name only: no separators, no dots-only names.
  const name = assetsInput.value.trim().replace(/[\\/:*?"<>|]+/g, '').replace(/^\.+$/, '') || 'assets'
  assetsInput.value = name
  void updateSettings({ assetsFolder: name })
})

// ---- Templates ----------------------------------------------------------------

const authorInput = $<HTMLInputElement>('#author')
authorInput.addEventListener('change', () => void updateSettings({ author: authorInput.value.trim() }))
$('#settings-templates-folder').addEventListener('click', () => void window.api.openTemplatesFolder())

const templatesDirInput = $<HTMLInputElement>('#templates-dir')
async function syncTemplatesDir(): Promise<void> {
  const dir = settings().templatesDir
  templatesDirInput.value = dir ?? `${await window.api.defaultTemplatesDir()}  (default)`
  templatesDirInput.title = templatesDirInput.value
}
$('#templates-browse').addEventListener('click', async () => {
  const dir = await window.api.pickDir(settings().templatesDir)
  if (dir) await updateSettings({ templatesDir: dir })
  await syncTemplatesDir()
})
$('#templates-reset').addEventListener('click', async () => {
  await updateSettings({ templatesDir: null })
  await syncTemplatesDir()
})

// ---- Window border ----------------------------------------------------------

const borderInput = $<HTMLInputElement>('#border-color')

function syncBorder(): void {
  const cur = settings().borderColor
  borderInput.value = cur ?? cssColorToHex(getComputedStyle(document.documentElement).getPropertyValue('--border'))
}

/** <input type=color> only accepts #rrggbb; resolve theme colours through a canvas. */
function cssColorToHex(color: string): string {
  const ctx = document.createElement('canvas').getContext('2d')!
  ctx.fillStyle = color.trim() || '#000'
  return ctx.fillStyle as string
}

borderInput.addEventListener('input', () => void updateSettings({ borderColor: borderInput.value }))
$('#border-reset').addEventListener('click', () => {
  void updateSettings({ borderColor: null }).then(syncBorder)
})

// ---- Font sizes ----------------------------------------------------------------

type SizeKey = 'uiFontSize' | 'editorFontSize' | 'terminalFontSize'
const sizeInputs = [...dialog.querySelectorAll<HTMLInputElement>('input[data-size]')]

function syncSizes(): void {
  for (const i of sizeInputs) i.value = String(settings()[i.dataset.size as SizeKey])
}
for (const i of sizeInputs) {
  const apply = (): void => {
    const min = Number(i.min), max = Number(i.max)
    const n = Number(i.value)
    if (!Number.isFinite(n) || i.value.trim() === '') return
    const size = Math.min(max, Math.max(min, n))
    i.value = String(size)
    void updateSettings({ [i.dataset.size as SizeKey]: size })
  }
  i.addEventListener('input', apply) // live: the spinner and typing both preview immediately
  i.addEventListener('change', apply)
}

// ---- Font weights ----------------------------------------------------------------

type WeightKey = 'uiFontWeight' | 'editorFontWeight' | 'terminalFontWeight'
const WEIGHT_NAMES: Record<number, string> = {
  100: 'Thin', 200: 'Extra Light', 300: 'Light', 400: 'Regular', 450: 'Retina', 500: 'Medium', 600: 'Semi Bold', 700: 'Bold', 800: 'Extra Bold', 900: 'Black'
}
/** What the built-in font stacks offer; the system picks its nearest face. */
const DEFAULT_WEIGHTS = [300, 400, 500, 600, 700]
const weightSelects = [...dialog.querySelectorAll<HTMLSelectElement>('select[data-weight]')]
const fontOf = (key: WeightKey): Target => key.replace('Weight', '') as Target

/** Each weight select lists the upright weights the chosen family really has. */
function syncWeights(): void {
  for (const sel of weightSelects) {
    const key = sel.dataset.weight as WeightKey
    const fam = families.find((f) => f.family === settings()[fontOf(key)])
    const weights = fam ? [...new Set(fam.faces.filter((f) => f.style === 'normal').map((f) => f.weight))].sort((a, b) => a - b) : DEFAULT_WEIGHTS
    const cur = settings()[key]
    // The saved weight stays listed even when this family lacks it; the browser then uses the nearest face.
    const list = weights.includes(cur) ? weights : [...weights, cur].sort((a, b) => a - b)
    sel.replaceChildren(
      ...list.map((w) => {
        const o = document.createElement('option')
        o.value = String(w)
        o.textContent = weights.includes(w) ? WEIGHT_NAMES[w] ?? String(w) : `${WEIGHT_NAMES[w] ?? w} (not in this font)`
        o.selected = w === cur
        return o
      })
    )
  }
}
for (const sel of weightSelects) {
  sel.addEventListener('change', () => void updateSettings({ [sel.dataset.weight as WeightKey]: Number(sel.value) }).then(syncWeights))
}

// ---- Font selectors ----------------------------------------------------------

async function refreshFamilies(): Promise<void> {
  families = await window.api.installedFamilies()
  for (const target of TARGETS) {
    const sel = $<HTMLSelectElement>(`select[data-target=${target}]`)
    const cur = settings()[target]
    sel.innerHTML = '<option value="">Default</option>'
    for (const f of families) {
      const o = document.createElement('option')
      o.value = f.family
      o.textContent = f.family
      o.selected = f.family === cur
      sel.appendChild(o)
    }
    if (cur && !families.some((f) => f.family === cur)) sel.value = ''
  }
  syncWeights()
}

dialog.querySelectorAll<HTMLSelectElement>('select[data-target]').forEach((sel) => {
  sel.addEventListener('change', () => {
    void updateSettings({ [sel.dataset.target as Target]: sel.value || null }).then(syncWeights)
  })
})

/** Prefer the proportional face for the UI and the mono face for the editor and terminal. */
function pickFamily(pkgFamilies: FontFamily[], target: Target): string {
  const want = target === 'uiFont' ? / Propo$/ : / Mono$/
  return (pkgFamilies.find((f) => want.test(f.family)) ?? pkgFamilies[0]).family
}

// ---- Nerd Fonts search + install -------------------------------------------

async function loadCatalogue(): Promise<NerdFont[]> {
  if (!catalogue) catalogue = await window.api.listNerdFonts()
  return catalogue
}

function renderResults(target: Target, query: string): void {
  const list = $<HTMLUListElement>(`ul[data-target=${target}]`)
  list.innerHTML = ''
  // The list is a focus-scoped dropdown: only show it while its input is focused.
  if (!catalogue || document.activeElement !== $(`input[data-target=${target}]`)) return
  const q = query.trim().toLowerCase()
  const hits = q ? catalogue.filter((f) => f.name.toLowerCase().includes(q)) : catalogue
  for (const f of hits.slice(0, 30)) {
    const li = document.createElement('li')
    const pct = progress.get(f.name)
    // f.name comes from the GitHub release listing: set it as text, never markup.
    li.innerHTML = `<span class="name"></span><span class="meta">${f.sizeMb} MB</span>` +
      (pct !== undefined ? `<span class="badge">${pct}%</span>` :
        f.installed ? `<span class="badge ok">installed</span>` : `<button type="button">Install</button>`)
    li.querySelector('.name')!.textContent = f.name
    li.dataset.name = f.name
    list.appendChild(li)
  }
  if (hits.length === 0) list.innerHTML = '<li class="empty">No match</li>'
}

async function install(name: string, target: Target): Promise<void> {
  const input = $<HTMLInputElement>(`input[data-target=${target}]`)
  progress.set(name, 0)
  renderResults(target, input.value)
  try {
    const pkgFamilies = await window.api.installNerdFont(name)
    catalogue = catalogue?.map((f) => (f.name === name ? { ...f, installed: true } : f)) ?? null
    await updateSettings({ [target]: pickFamily(pkgFamilies, target) })
    await refreshFamilies()
  } catch (err) {
    await alertBox(`Could not install ${name}`, (err as Error).message)
  } finally {
    progress.delete(name)
    renderResults(target, input.value)
  }
}

window.api.onFontProgress(({ name, pct }) => {
  if (!progress.has(name)) return
  progress.set(name, pct)
  for (const target of TARGETS) {
    renderResults(target, $<HTMLInputElement>(`input[data-target=${target}]`).value)
  }
})

for (const target of TARGETS) {
  const input = $<HTMLInputElement>(`input[data-target=${target}]`)
  const list = $<HTMLUListElement>(`ul[data-target=${target}]`)

  input.addEventListener('focus', async () => {
    list.innerHTML = '<li class="empty">Loading Nerd Fonts…</li>'
    try {
      await loadCatalogue()
      renderResults(target, input.value)
    } catch (err) {
      if (document.activeElement === input) list.innerHTML = `<li class="empty">Could not load list: ${(err as Error).message}</li>`
    }
  })
  input.addEventListener('blur', () => {
    input.value = ''
    list.innerHTML = ''
  })
  // Keep the input focused while clicking inside the list so blur doesn't clear it mid-click.
  list.addEventListener('mousedown', (e) => e.preventDefault())
  input.addEventListener('input', () => renderResults(target, input.value))
  input.addEventListener('keydown', (e) => {
    if (e.key !== 'Enter' || !catalogue) return
    e.preventDefault()
    const q = input.value.trim().toLowerCase()
    const hit = catalogue.find((f) => f.name.toLowerCase() === q) ?? catalogue.find((f) => f.name.toLowerCase().includes(q))
    if (!hit) return
    if (hit.installed) {
      const pkgFamilies = families.filter((f) => f.pkg === hit.name)
      if (pkgFamilies.length) void updateSettings({ [target]: pickFamily(pkgFamilies, target) }).then(refreshFamilies)
    } else {
      void install(hit.name, target)
    }
  })
  list.addEventListener('click', (e) => {
    const li = (e.target as HTMLElement).closest<HTMLLIElement>('li[data-name]')
    if (!li || !(e.target as HTMLElement).matches('button')) return
    void install(li.dataset.name!, target)
  })
}

$('#settings-close').addEventListener('click', async () => {
  if (await leaveTmux()) dialog.close()
})
// Escape: the same, so unsaved tmux changes are not lost by accident.
dialog.addEventListener('cancel', (e) => {
  e.preventDefault()
  void leaveTmux().then((ok) => ok && dialog.close())
})
// A shown password does not stay in the closed dialog.
dialog.addEventListener('close', () => hideSecrets(dialog))

// ---- Backup -----------------------------------------------------------------------------

$('#backup-export').addEventListener('click', async () => {
  try {
    const done = await window.api.backupExport()
    if (done) await alertBox('Settings exported', done)
  } catch (err) {
    await alertBox('Could not export', errorMessage(err))
  }
})
$('#backup-import').addEventListener('click', async () => {
  try {
    const done = await window.api.backupImport()
    if (!done) return
    if (await confirmBox('Settings imported', `${done}\n\nRestart Tendril now to apply them? Open tabs are kept.`, { ok: 'Restart' })) window.api.relaunch()
  } catch (err) {
    await alertBox('Could not import', errorMessage(err))
  }
})
