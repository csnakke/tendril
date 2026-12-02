import { EditorView, basicSetup } from 'codemirror'
import { Compartment, EditorState, type Extension, type StateEffect } from '@codemirror/state'
import { languageFor } from './codeLanguage'
import { CHART_CSS, PAGES_CSS, PROPERTIES_CSS, TABLE_CSS, renderBody, renderStandaloneHtml } from './markdown'
import { isPaged } from './pages'
import { parseFrontMatter } from './frontmatter'
import { hasToc, toggleToc, updateToc } from './toc'
import { extractHeadings } from './headings'
import type { Command, Session, SessionTab } from '../preload/index'
import { currentEditorTheme, exportFontCss, initAppearance, settings, themeCompartment, updateSettings } from './appearance'
import { livePreview } from './livePreview'
import { multiCursor, multiCursorKeymap } from './multiCursor'
import { formatAccelerator, resolveBindings } from '../shared/keybindings'
import { openSettings } from './settingsDialog'
import { initSidebar, setRoot, sidebarFileOpened, toggleSidebar } from './sidebar'
import { mountIcons } from './icons/index'
import { fetchObsidianPalette } from './themes/settings'
import { pickTemplate } from './templatePicker'
import { currentRoot } from './sidebar'
import { tableKeymap } from './tables/editor'
import { closePopup, installTableMenu, openInsertTablePicker, showMenu } from './tables/menu'
import { alertBox, confirmBox, errorMessage, isMessageBoxOpen, messageBox } from './messageBox'
import { embeddedImageEnv, imageDropPaste, imageEnv, initImages, openImageDialog, previewImageSrc } from './images'
import { openImageViewer } from './imageViewer'
import { linkPaste } from './linkPaste'
import { openPromptBar, promptStream, stopPrompt } from './promptBar'
import { IMAGE_FILE, dirOf, isMarkdownFile } from './paths'
import { initGraphPane, toggleGraphPane } from './graph/pane'
import { documentShown, initTerminal, pasteSudo, terminalMaximized, toggleTerminal } from './terminal'
// The explorer's Remote section (SSH), ssh's password dialog and the transfers chip wire themselves up.
import { onRemoteFileOpen } from './remote'
import './contextMenus'
import './background'
import './sshPrompt'
import { decorateCodeBlocks, setDocKey } from './codeRun'
import { openAppMenu } from './appMenu'
import { openChartDialog } from './charts/dialog'
import { chartAtLine } from './charts/editor'
import { softTabKeymap, tabSizeConfig } from './softTab'
import { initTabBar, renderTabs } from './tabBar'

mountIcons()

type Mode = 'edit' | 'split' | 'reading'

const $ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T
const editorEl = $('#editor')
const previewEl = $('#preview')
const panesEl = $('#panes')
const filenameEl = $('#filename')
const statusPathEl = $('#status-path')

// The view the user picked. A file that is not Markdown is always shown in
// Edit view (see shownMode); the pick comes back with the next Markdown tab.
// A new file always starts in Edit view (see newTab, newFromTemplate).
let mode: Mode = 'edit'
// Settings are loaded (initAppearance); until then editor config uses defaults.
let appearanceReady = false
const currentTabSize = (): number => (appearanceReady ? settings().tabSize : 4)
const currentWrap = (): boolean => (appearanceReady ? settings().wrapText : true)

const WELCOME = `# Untitled

<!-- toc -->
<!-- tocstop -->

## Getting started

Type Markdown here. **Ctrl+2** shows a live preview side by side.

### Table of contents

Press **Ctrl+Shift+T** (or the TOC button) to insert a linked TOC between
\`<!-- toc -->\` markers, and again to remove it. It is refreshed on every save and
written into the file as plain Markdown, so links work here, on GitHub, GitBook, and
in exported HTML/PDF.

## Views

**Ctrl+E** toggles Edit / Reading. **Ctrl+1 / 2 / 3** pick Edit / Split / Reading.
`

// ---- Editor ---------------------------------------------------------------

const livePreviewCompartment = new Compartment()
const keymapCompartment = new Compartment()
const tabSizeCompartment = new Compartment()
const wrapCompartment = new Compartment()
// Markdown, or Python / JavaScript with linting: follows the tab's file name (codeLanguage.ts).
const languageCompartment = new Compartment()

let renderTimer: number | undefined

/** Extensions for a fresh document state; the compartments are re-synced when its tab is shown. */
function editorExtensions(path: string | null): Extension[] {
  return [
    basicSetup,
    languageCompartment.of(languageFor(path)),
    themeCompartment.of(currentEditorTheme()),
    livePreviewCompartment.of([]),
    tabSizeCompartment.of(tabSizeConfig(currentTabSize())),
    // Tab between table cells; right-click a table for Word-like formatting.
    tableKeymap,
    // Elsewhere Tab inserts spaces (Settings › Editor › Tab size).
    softTabKeymap,
    multiCursor,
    keymapCompartment.of([]),
    imageDropPaste,
    linkPaste, // a URL pasted over a selection becomes [selection](url)
    promptStream, // tracks where a streaming "Prompt Me" reply goes; Escape stops it
    wrapCompartment.of(currentWrap() ? EditorView.lineWrapping : []),
    EditorView.updateListener.of((u) => {
      if (u.docChanged) {
        window.clearTimeout(renderTimer)
        renderTimer = window.setTimeout(renderPreview, 150)
        updateDirty()
      }
      if (u.docChanged || u.selectionSet) scheduleSession()
    })
  ]
}

// ---- Tabs -----------------------------------------------------------------

/**
 * One open document. There is a single EditorView; each tab keeps its own
 * EditorState (text, undo history, selection) and the view is switched
 * between them, so every editor feature keeps working on "the" view.
 */
interface Tab {
  id: number
  path: string | null
  /** The document while the tab is in the background; the shown tab's lives in `view`. */
  state: EditorState
  /** The text as last loaded or saved; the tab is dirty while the document differs. */
  saved: string
  /** The file's line ending. CodeMirror keeps lines, not separators, so the
   * editor text is always LF; the original ending is put back on save. */
  eol: '\n' | '\r\n'
  dirty: boolean
  /** A remote file (path ssh://…) the server will not let you write. */
  readOnly?: boolean
  /** Where the tab was scrolled when it was left; null = bring the caret into view. */
  scroll: { editor: StateEffect<unknown>; preview: number } | null
}

let tabSeq = 0
const tabs: Tab[] = []

/** CodeMirror's view of a text: every line break becomes LF. */
const lf = (text: string): string => text.replace(/\r\n?/g, '\n')

function makeTab(o: { content: string; path: string | null; saved?: string; eol?: '\n' | '\r\n'; anchor?: number; head?: number }): Tab {
  let state = EditorState.create({ doc: o.content, extensions: editorExtensions(o.path) })
  if (o.anchor || o.head) {
    const clamp = (n = 0): number => Math.min(n, state.doc.length)
    state = state.update({ selection: { anchor: clamp(o.anchor), head: clamp(o.head) } }).state
  }
  const doc = state.doc.toString()
  const saved = o.saved ?? doc
  return {
    id: ++tabSeq,
    path: o.path,
    state,
    saved,
    eol: o.eol ?? (o.content.includes('\r\n') ? '\r\n' : '\n'),
    dirty: doc !== saved,
    scroll: null
  }
}

// The welcome text is not the user's work: it is never kept or asked about.
let active = makeTab({ content: WELCOME, path: null })
// Run on a code block asks once per note: the note is its file, or its tab while unsaved.
setDocKey(() => active.path ?? `tab:${active.id}`)
tabs.push(active)

const view = new EditorView({ parent: editorEl, state: active.state })

installTableMenu(view, () => openPromptBar(view), () => isMarkdownFile(active.path))
initImages({ view, docPath: () => localPath(active.path), save: () => save(false) })

function source(): string {
  return view.state.doc.toString()
}

/** The tab's current text, wherever its state lives. */
function textOf(tab: Tab): string {
  return tab === active ? source() : tab.state.doc.toString()
}

/** An untitled tab nobody has typed into: opening a file reuses it. */
const isBlank = (tab: Tab): boolean => !tab.path && !tab.dirty

/** A file on a server, opened from the Remote section: ssh://<host><path>. */
const isRemotePath = (p: string | null): boolean => !!p && p.startsWith('ssh://')
/** The path where a local file is expected (images, explorer, terminal folder); none for a remote one. */
const localPath = (p: string | null): string | null => (isRemotePath(p) ? null : p)

const nameOf = (tab: Tab): string => (tab.path ? tab.path.split(/[\\/]/).pop()! : 'untitled.md')

function drawTabs(): void {
  renderTabs(tabs.map((t) => ({ id: t.id, title: nameOf(t), path: t.path, dirty: t.dirty })), active.id)
}

/** Put `tab` in the editor, keeping the one it replaces (text, undo, selection, scroll). */
async function activate(tab: Tab): Promise<void> {
  // A document tab clicked (or opened) while the terminal is maximized comes to the front.
  documentShown()
  if (tab === active) return
  // A streaming reply writes into whatever the view shows: finish it first.
  await stopPrompt()
  closePopup()
  active.state = view.state
  active.scroll = { editor: view.scrollSnapshot(), preview: previewEl.scrollTop }
  active = tab
  view.setState(tab.state)
  syncEditorConfig()
  renderPreview()
  if (tab.scroll) {
    view.dispatch({ effects: tab.scroll.editor })
    previewEl.scrollTop = tab.scroll.preview
  } else {
    view.dispatch({ effects: EditorView.scrollIntoView(view.state.selection.main.head, { y: 'center' }) })
  }
  showActive()
  scheduleSession()
  if (shownMode() !== 'reading') view.focus()
}

/** Commands that write or render Markdown: in any other file they do nothing and their buttons are greyed out. */
const MARKDOWN_ONLY: readonly Command[] = ['toc', 'insertTable', 'insertImage', 'insertChart', 'exportHtml', 'exportPdf']
const MARKDOWN_ONLY_BUTTONS = MARKDOWN_ONLY.map((c) => `#doc-tools button[data-cmd="${c}"]`).join(', ') + ', #export-btn'
/** Commands on the document on screen: with the terminal maximized there is none, so they and their buttons wait. */
const DOCUMENT_ONLY: readonly Command[] = [...MARKDOWN_ONLY, 'save', 'viewEdit', 'viewSplit', 'viewReading', 'cycleView']

/** Greys out what the shown tab cannot use: Markdown-only tools elsewhere, document tools behind a maximized terminal. */
function syncDocumentControls(): void {
  const md = isMarkdownFile(active.path)
  const max = terminalMaximized()
  // The editor's tool strip shows the Markdown tools for notes only.
  document.documentElement.dataset.docKind = md ? 'md' : 'code'
  // TOC, inserts and export write or render Markdown: notes only.
  for (const b of document.querySelectorAll<HTMLButtonElement>(MARKDOWN_ONLY_BUTTONS)) b.disabled = !md || max
  $<HTMLButtonElement>('#doc-tools button[data-cmd="save"]').disabled = max
  // Only Markdown offers Split and Reading.
  for (const b of document.querySelectorAll<HTMLButtonElement>('#modes button')) b.disabled = max || (!md && b.dataset.mode !== 'edit')
}
document.addEventListener('terminal-layout', syncDocumentControls)

// ---- Status bar: the open file's path as breadcrumbs -----------------------------

let home: string | null = null
void window.api.homeDir().then((h) => {
  home = h
  renderPath(active.path)
})

/** Home › Downloads › note.md; each folder opens in the explorer. */
function renderPath(path: string | null): void {
  if (!path) {
    statusPathEl.replaceChildren()
    return
  }
  if (isRemotePath(path)) return renderRemotePath(path)
  const sep = path.includes('\\') && !path.includes('/') ? '\\' : '/'
  const inHome = !!home && (path === home || path.startsWith(home + sep))
  const rest = (inHome ? path.slice(home!.length) : path).split(/[\\/]/).filter(Boolean)
  const crumbs: { label: string; dir: string | null }[] = []
  let dir = inHome ? home! : sep === '/' ? '' : ''
  if (inHome) crumbs.push({ label: 'Home', dir: home })
  rest.forEach((part, i) => {
    dir = dir ? dir.replace(/[\\/]+$/, '') + sep + part : sep === '/' ? '/' + part : part
    crumbs.push({ label: part, dir: i < rest.length - 1 ? dir : null })
  })
  statusPathEl.replaceChildren(
    ...crumbs.map((c, i) => {
      const el = document.createElement(c.dir ? 'button' : 'span')
      el.className = c.dir ? 'crumb' : 'crumb current'
      el.textContent = c.label
      if (c.dir) {
        const target = c.dir
        el.title = `Show ${target} in the explorer`
        el.addEventListener('click', () => void setRoot(target))
      }
      if (i === 0) return el
      const wrap = document.createDocumentFragment()
      const chev = document.createElement('span')
      chev.className = 'crumb-sep'
      chev.textContent = '›'
      wrap.append(chev, el)
      return wrap
    })
  )
  statusPathEl.title = path
}

/** host › folders › file for a remote tab (and whether the server lets you save it). */
function renderRemotePath(uri: string): void {
  const m = /^ssh:\/\/([^/]+)(\/.*)$/.exec(uri)
  const parts = m ? [m[1], ...m[2].split('/').filter(Boolean)] : [uri]
  const els: Node[] = []
  parts.forEach((label, i) => {
    if (i) {
      const chev = document.createElement('span')
      chev.className = 'crumb-sep'
      chev.textContent = '›'
      els.push(chev)
    }
    const el = document.createElement('span')
    el.className = i === 0 ? 'crumb remote-host' : i === parts.length - 1 ? 'crumb current' : 'crumb'
    el.textContent = label
    els.push(el)
  })
  if (active.readOnly) {
    const ro = document.createElement('span')
    ro.className = 'crumb remote-ro'
    ro.textContent = 'read-only on the server'
    els.push(ro)
  }
  statusPathEl.replaceChildren(...els)
  statusPathEl.title = m ? `${m[1]}:${m[2]}` : uri
}

/** Title bar, file name, status bar, explorer and tab strip follow the shown tab. */
function showActive(): void {
  const path = active.path
  window.api.setTitle(path ?? '')
  filenameEl.textContent = nameOf(active)
  renderPath(path)
  applyMode()
  sidebarFileOpened(localPath(path))
  updateDirty()
  drawTabs()
}

function insertTab(tab: Tab): void {
  tabs.splice(tabs.indexOf(active) + 1, 0, tab)
}

/**
 * Show a document: in its own tab if that file is already open, else in the
 * current tab when it is blank (the welcome text, an untouched New), else in a
 * new tab next to the current one.
 */
async function openDocument(content: string, path: string | null): Promise<void> {
  const open = path ? tabs.find((t) => t.path === path) : undefined
  if (open) return activate(open)
  const tab = makeTab({ content, path })
  if (isBlank(active)) tabs.splice(tabs.indexOf(active), 1, tab)
  else insertTab(tab)
  await activate(tab)
}

async function newTab(): Promise<void> {
  const tab = makeTab({ content: '', path: null })
  insertTab(tab)
  await activate(tab)
  setMode('edit')
}

/** Close a tab, asking first when it has unsaved changes. The last tab is replaced by a blank one. */
async function closeTab(tab: Tab): Promise<void> {
  if (tab.dirty) {
    if (isMessageBoxOpen()) return
    await activate(tab)
    const choice = await messageBox({
      title: `Save changes to ${nameOf(tab)}?`,
      detail: "Your changes will be lost if you don't save them.",
      buttons: [{ label: 'Save', kind: 'primary' }, { label: "Don't Save", kind: 'danger' }, { label: 'Cancel' }],
      cancel: 2
    })
    if (choice === 2) return
    if (choice === 0 && !(await save(false))) return
  }
  const i = tabs.indexOf(tab)
  if (i < 0) return
  tabs.splice(i, 1)
  if (tabs.length === 0) tabs.push(makeTab({ content: '', path: null }))
  if (tab === active) await activate(tabs[Math.min(i, tabs.length - 1)])
  else drawTabs()
  window.api.setDirty(tabs.some((t) => t.dirty))
  scheduleSession()
}

async function cycleTab(step: 1 | -1): Promise<void> {
  const i = tabs.indexOf(active)
  await activate(tabs[(i + step + tabs.length) % tabs.length])
}

initTabBar({
  select: (id) => void run(() => activate(tabs.find((t) => t.id === id) ?? active)),
  close: (id) => {
    const tab = tabs.find((t) => t.id === id)
    if (tab) void run(() => closeTab(tab))
  },
  create: () => void run(newTab),
  move: (id, index) => {
    const from = tabs.findIndex((t) => t.id === id)
    if (from < 0) return
    const [tab] = tabs.splice(from, 1)
    tabs.splice(index, 0, tab)
    drawTabs()
    scheduleSession()
  }
})

// ---- Session (hot exit) ---------------------------------------------------

// Nothing is written until the last session has been read back, or the
// start-up tab would overwrite it.
let restored = false
let sessionTimer: number | undefined

/** The open tabs as the session keeps them: text only for unsaved work. */
function sessionSnapshot(): Session {
  const out: SessionTab[] = []
  let activeIndex = 0
  for (const t of tabs) {
    if (isBlank(t)) continue
    const state = t === active ? view.state : t.state
    if (t === active) activeIndex = out.length
    const { anchor, head } = state.selection.main
    out.push({ path: t.path, ...(t.dirty ? { content: state.doc.toString(), eol: t.eol } : {}), anchor, head })
  }
  return { tabs: out, active: activeIndex }
}

function scheduleSession(): void {
  if (!restored) return
  window.clearTimeout(sessionTimer)
  sessionTimer = window.setTimeout(() => void window.api.saveSession(sessionSnapshot()).catch(() => {}), 1000)
}

/** Reopen last time's tabs: clean files are re-read from disk, unsaved text comes from the session. */
async function restoreSession(): Promise<void> {
  try {
    const s = await window.api.loadSession()
    const back: Tab[] = []
    let shown: Tab | null = null
    for (const [i, st] of (s?.tabs ?? []).entries()) {
      const read = st.path ? await window.api.readFile(st.path) : null
      const disk = read && 'content' in read ? read : null
      let tab: Tab
      if (st.content === undefined) {
        if (!disk) continue // a saved file that has since gone: nothing of the user's is lost
        tab = makeTab({ content: disk.content, path: st.path, anchor: st.anchor, head: st.head })
      } else {
        // Unsaved text: dirty against the file as it is now (or against nothing, if it has gone).
        tab = makeTab({ content: st.content, path: st.path, saved: disk ? lf(disk.content) : '', eol: st.eol, anchor: st.anchor, head: st.head })
      }
      back.push(tab)
      if (i === s!.active) shown = tab
    }
    if (back.length === 0) return
    // The start-up tab goes, unless something was typed into it meanwhile.
    const kept = tabs.filter((t) => !isBlank(t))
    tabs.splice(0, tabs.length, ...back, ...kept)
    await activate(shown ?? back[0])
  } finally {
    restored = true
  }
}

function cursorLine(): number {
  return view.state.doc.lineAt(view.state.selection.main.head).number - 1
}

/** The shown tab's dirty flag, the window's (any tab), and the tab strip when it changes. */
function updateDirty(): void {
  const was = active.dirty
  active.dirty = source() !== active.saved
  filenameEl.classList.toggle('dirty', active.dirty)
  window.api.setDirty(tabs.some((t) => t.dirty))
  if (was !== active.dirty) drawTabs()
}

/** File > New from Template, or "New from Template Here…" in the explorer. */
async function newFromTemplate(folder: string | null): Promise<void> {
  const doc = await pickTemplate(folder)
  if (!doc) return
  await openDocument(doc.content, doc.path) // already saved where the user chose
  view.dispatch({ selection: { anchor: Math.min(doc.cursor, view.state.doc.length) }, scrollIntoView: true })
  setMode('edit')
}

/** Open a file from the sidebar (or anywhere else that has a path). */
async function openPath(path: string): Promise<void> {
  const open = tabs.find((t) => t.path === path)
  if (open) return activate(open)
  if (IMAGE_FILE.test(path)) return openImageViewer(path)
  const f = await window.api.readFile(path)
  if ('content' in f) await openDocument(f.content, f.path)
  else await alertBox('Cannot open file', `${path.split(/[\\/]/).pop()}\n\n${f.error}`)
}

/** Open a file from the Remote section (over the open connection). */
async function openRemote(path: string): Promise<void> {
  const f = await window.api.remoteReadFile(path)
  const open = tabs.find((t) => t.path === f.path)
  if (open) return activate(open)
  if ('error' in f) return alertBox('Cannot open file', `${path.split('/').pop()}\n\n${f.error}`)
  await openDocument(f.content, f.path)
  active.readOnly = !f.writable
  renderPath(active.path)
}

/**
 * Replace the document as one undoable change. Only the part that differs is
 * touched (common prefix and suffix are kept), so the selection and scroll
 * position map through unchanged wherever the edit is elsewhere.
 */
function replaceSource(next: string): void {
  const cur = source()
  if (next === cur) return
  let from = 0
  const max = Math.min(cur.length, next.length)
  while (from < max && cur.charCodeAt(from) === next.charCodeAt(from)) from++
  let suffix = 0
  while (suffix < max - from && cur.charCodeAt(cur.length - 1 - suffix) === next.charCodeAt(next.length - 1 - suffix)) suffix++
  view.dispatch({ changes: { from, to: cur.length - suffix, insert: next.slice(from, next.length - suffix) }, scrollIntoView: true })
}

// ---- Preview --------------------------------------------------------------

function renderPreview(): void {
  // Only Markdown has a preview: any other file stays in Edit view.
  if (!isMarkdownFile(active.path)) {
    previewEl.replaceChildren()
    previewEl.classList.remove('paged')
    return
  }
  const top = previewEl.scrollTop
  const src = source()
  previewEl.innerHTML = renderBody(src, imageEnv(localPath(active.path), 'preview'))
  decorateCodeBlocks(previewEl)
  previewEl.classList.toggle('paged', isPaged(src))
  previewEl.scrollTop = top
}

// In-preview anchor jumps (TOC links) scroll instead of navigating.
previewEl.addEventListener('click', (e) => {
  const a = (e.target as HTMLElement).closest('a')
  if (!a) return
  const href = a.getAttribute('href') ?? ''
  e.preventDefault()
  if (href.startsWith('#')) {
    const id = decodeURIComponent(href.slice(1))
    const el = previewEl.querySelector<HTMLElement>(`[id="${CSS.escape(id)}"]`)
    el?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  } else if (/^https?:/.test(href)) {
    void window.api.openExternal(href)
  }
})

// Double-click a chart in the preview to edit it.
previewEl.addEventListener('dblclick', (e) => {
  const fig = (e.target as Element).closest<HTMLElement>('figure.chart[data-line], .chart-error[data-line]')
  if (!fig) return
  const block = chartAtLine(view.state, Number(fig.dataset.line))
  if (!block) return
  e.preventDefault()
  if (shownMode() === 'reading') setMode('split')
  view.dispatch({ selection: { anchor: block.from }, scrollIntoView: true })
  openChartDialog(view, block.from)
})

// Proportional scroll sync in split mode.
let syncing = false
function syncScroll(from: HTMLElement, to: HTMLElement): void {
  if (syncing || shownMode() !== 'split') return
  const max = from.scrollHeight - from.clientHeight
  if (max <= 0) return
  syncing = true
  to.scrollTop = (from.scrollTop / max) * (to.scrollHeight - to.clientHeight)
  requestAnimationFrame(() => (syncing = false))
}
view.scrollDOM.addEventListener('scroll', () => syncScroll(view.scrollDOM, previewEl))
previewEl.addEventListener('scroll', () => syncScroll(previewEl, view.scrollDOM))

/** The view on screen: Split and Reading show rendered Markdown, so other files stay in Edit. */
function shownMode(): Mode {
  return isMarkdownFile(active.path) ? mode : 'edit'
}

function setMode(next: Mode): void {
  if (next !== 'edit' && !isMarkdownFile(active.path)) return
  mode = next
  applyMode()
  if (next !== 'reading') view.focus()
}

/** Panes and the view buttons follow the shown tab: only Markdown offers Split and Reading. */
function applyMode(): void {
  const shown = shownMode()
  panesEl.dataset.mode = shown
  document.querySelectorAll<HTMLButtonElement>('#modes button').forEach((b) => b.classList.toggle('active', b.dataset.mode === shown))
  syncDocumentControls()
  syncLivePreview()
}

/** Markdown renders in place in Edit view, always; Split already shows a preview beside it. */
function syncLivePreview(): void {
  if (!appearanceReady) return
  const inPlace = shownMode() === 'edit' && isMarkdownFile(active.path)
  view.dispatch({ effects: livePreviewCompartment.reconfigure(inPlace ? livePreview((src) => previewImageSrc(localPath(active.path), src)) : []) })
  editorEl.classList.toggle('live-preview', inPlace)
}

// ---- Commands -------------------------------------------------------------

/** Word-like refresh on save: update the TOC if the document has one. */
function refreshStructure(src: string): string {
  return hasToc(src) ? updateToc(src) : src
}

async function save(as = false): Promise<boolean> {
  const tab = active
  // Only a Markdown file has a TOC: anything else is saved as typed.
  if (isMarkdownFile(tab.path)) replaceSource(refreshStructure(source()))
  const content = source()
  const text = tab.eol === '\n' ? content : content.replace(/\n/g, tab.eol)
  if (!as && isRemotePath(tab.path)) return saveRemote(tab, content, text)
  // Save As of a remote file makes a local copy, which the tab then shows.
  const path = await window.api.saveFile(as ? null : tab.path, text, as && isRemotePath(tab.path) ? nameOf(tab) : undefined)
  if (!path) return false
  if (isRemotePath(tab.path)) tab.readOnly = false
  const pathChanged = path !== tab.path
  tab.path = path
  tab.saved = content
  if (tab !== active) {
    // Switched away while the save dialog was open.
    tab.dirty = textOf(tab) !== content
    drawTabs()
  } else {
    showActive()
    if (pathChanged) {
      // Relative images now resolve against the new folder, and a new extension
      // may change the language (Markdown, Python, …) and how it previews.
      syncEditorConfig()
      renderPreview()
    }
  }
  scheduleSession()
  return true
}

/**
 * Save a remote tab over the connection. When the file changed on the server
 * since it was opened, ask: overwrite it, take the server's version, or neither.
 */
async function saveRemote(tab: Tab, content: string, text: string): Promise<boolean> {
  try {
    let r = await window.api.remoteWriteFile(tab.path!, text, false)
    if ('conflict' in r) {
      const choice = await messageBox({
        title: `${nameOf(tab)} changed on the server`,
        detail: 'It was changed (or its state is unknown) since you opened it here. Overwrite it with your version, or load the version on the server? Loading replaces your changes here; Undo brings them back.',
        // Enter takes the server's version (Undo gets yours back); overwriting the server's takes a click.
        buttons: [{ label: 'Overwrite', kind: 'danger' }, { label: 'Load from server', kind: 'primary' }, { label: 'Cancel' }],
        cancel: 2
      })
      if (choice === 2) return false
      if (choice === 1) {
        const f = await window.api.remoteReloadFile(tab.path!)
        if ('error' in f) throw new Error(f.error)
        await activate(tab)
        replaceSource(lf(f.content))
        tab.saved = lf(f.content)
        tab.readOnly = !f.writable
        updateDirty()
        showActive()
        return false
      }
      r = await window.api.remoteWriteFile(tab.path!, text, true)
    }
    tab.saved = content
    tab.readOnly = false
    if (tab === active) {
      updateDirty()
      showActive()
    } else {
      tab.dirty = textOf(tab) !== content
      drawTabs()
    }
    scheduleSession()
    return true
  } catch (err) {
    await alertBox(`Could not save ${nameOf(tab)} to the server`, `${errorMessage(err)}\n\nYour changes are still here; save again once that is fixed, or use Save As to keep a local copy.`)
    return false
  }
}

/**
 * The window is closing (main process asks). Like Sublime Text's hot exit
 * nothing is asked: the tabs, unsaved text included, go to the session and
 * come back on the next start.
 */
async function hotExit(): Promise<void> {
  window.clearTimeout(sessionTimer)
  // Still restoring: the stored session is intact, and overwriting it now would lose it.
  if (restored) {
    try {
      await window.api.saveSession(sessionSnapshot())
    } catch (err) {
      const close = await confirmBox('Could not keep your unsaved changes', `${errorMessage(err)}\n\nClose anyway? Unsaved changes will be lost.`, { ok: 'Close', danger: true })
      if (!close) return
    }
  }
  window.api.closeWindow()
}

const commands: Record<Command, () => void | Promise<void>> = {
  new: () => newTab(),
  open: async () => {
    const f = await window.api.openFile()
    if (f) await openDocument(f.content, f.path)
  },
  save: async () => {
    await save(false)
  },
  saveAs: async () => {
    await save(true)
  },
  hotExit,
  closeTab: () => closeTab(active),
  nextTab: () => cycleTab(1),
  prevTab: () => cycleTab(-1),
  exportHtml: async () => {
    const font = await exportFontCss(true)
    const env = await embeddedImageEnv(source(), localPath(active.path))
    await window.api.exportHtml(renderStandaloneHtml(source(), docTitle(), font, env), fileName())
  },
  exportPdf: async () => {
    const font = await exportFontCss(false)
    const s = settings()
    const html = renderStandaloneHtml(source(), docTitle(), font, imageEnv(localPath(active.path), 'pdf'), { mode: 'pdf', pdfFont: s.pdfFont })
    await window.api.exportPdf(html, fileName(), { paged: isPaged(source()), title: docTitle(), paper: s.pdfPaper, header: s.pdfHeader })
  },
  toc: () => replaceSource(toggleToc(source(), cursorLine())),
  viewEdit: () => setMode('edit'),
  viewSplit: () => setMode('split'),
  viewReading: () => setMode('reading'),
  cycleView: () => setMode(mode === 'reading' ? 'edit' : 'reading'),
  settings: () => openSettings(),
  toggleSidebar: () => toggleSidebar(),
  toggleGraphPane: () => toggleGraphPane(),
  toggleTerminal: () => toggleTerminal(),
  pasteSudo: () => pasteSudo(),
  newFromTemplate: () => newFromTemplate(currentRoot()),
  insertImage: () => {
    if (shownMode() === 'reading') setMode('split')
    openImageDialog()
  },
  insertTable: () => {
    if (shownMode() === 'reading') setMode('split')
    openInsertTablePicker(view, $('#insert-table-btn'))
  },
  // Edits the chart under the cursor, or inserts a new one there.
  insertChart: () => {
    if (shownMode() === 'reading') setMode('split')
    openChartDialog(view)
  },
  toggleWrap: async () => {
    await updateSettings({ wrapText: !settings().wrapText })
    syncEditorConfig()
  }
}

function fileName(): string {
  return nameOf(active)
}

function docTitle(): string {
  const fmTitle = parseFrontMatter(source())?.data['title']
  if (typeof fmTitle === 'string' && fmTitle.trim()) return fmTitle.trim()
  const h1 = extractHeadings(source()).find((h) => h.level === 1)
  return h1?.plain ?? fileName().replace(/\.(md|markdown|txt|html?)$/i, '')
}

/** Editor keymap and toolbar tooltips follow Settings > Keybindings. */
function syncKeybindings(): void {
  if (!appearanceReady) return
  const overrides = settings().keybindings
  view.dispatch({ effects: keymapCompartment.reconfigure(multiCursorKeymap(overrides)) })
  const keys = resolveBindings(overrides)
  document.querySelectorAll<HTMLElement>('[data-cmd][title]').forEach((b) => {
    b.dataset.title ??= b.title.replace(/\s*\([^()]*\)$/, '')
    const combo = formatAccelerator(keys[b.dataset.cmd!] ?? '', window.api.platform).join('+')
    b.title = combo ? `${b.dataset.title} (${combo})` : b.dataset.title
  })
}

/**
 * Everything a tab's state holds that follows the app rather than the
 * document: a background tab missed any change made while it was hidden.
 */
function syncEditorConfig(): void {
  view.dispatch({
    effects: [
      languageCompartment.reconfigure(languageFor(active.path)),
      themeCompartment.reconfigure(currentEditorTheme()),
      tabSizeCompartment.reconfigure(tabSizeConfig(currentTabSize())),
      wrapCompartment.reconfigure(currentWrap() ? EditorView.lineWrapping : [])
    ]
  })
  previewEl.classList.toggle('nowrap', !currentWrap())
  syncLivePreview()
  syncKeybindings()
}

/** What to call it when a command fails (an IPC handler throwing: EACCES, disk full, …). */
const FAILURE: Partial<Record<Command, string>> = {
  open: 'Could not open the file',
  save: 'Could not save the file',
  saveAs: 'Could not save the file',
  closeTab: 'Could not save the file',
  exportHtml: 'Could not export HTML',
  exportPdf: 'Could not export PDF'
}

/** Run a command; its failure is shown, not swallowed. */
async function run(cmd: Command | (() => void | Promise<void>), title = 'Something went wrong'): Promise<void> {
  try {
    if (typeof cmd === 'string' && MARKDOWN_ONLY.includes(cmd) && !isMarkdownFile(active.path)) return
    if (typeof cmd === 'string' && DOCUMENT_ONLY.includes(cmd) && terminalMaximized()) return
    if (typeof cmd === 'string') await commands[cmd]?.()
    else await cmd()
  } catch (err) {
    await alertBox(typeof cmd === 'string' ? FAILURE[cmd] ?? title : title, errorMessage(err))
  }
}

// Files opened before the last session is back (the command line's arrives
// on load) wait for it, so they land among its tabs rather than under them.
let sessionDone: () => void = () => {}
const sessionRestored = new Promise<void>((resolve) => (sessionDone = resolve))

window.api.onCommand((cmd) => void run(cmd))
// A file handed over by the OS (double-click, "Open with", the command line).
window.api.onOpenPath((f) => void run(async () => {
  await sessionRestored
  await openDocument(f.content, f.path)
}))
window.api.onTemplateNew((folder) => void run(() => newFromTemplate(folder)))
document.addEventListener('new-note', (e) => void run(() => newFromTemplate((e as CustomEvent<string | null>).detail)))
// A note went to the Trash: its tab keeps the text, but it is untitled now.
document.addEventListener('file-trashed', (e) => {
  const trashed = (e as CustomEvent<string>).detail
  const hit = tabs.filter((t) => t.path === trashed)
  if (hit.length === 0) return
  for (const t of hit) {
    t.path = null
    t.saved = ''
    t.dirty = textOf(t) !== ''
  }
  if (hit.includes(active)) showActive()
  else {
    drawTabs()
    window.api.setDirty(tabs.some((t) => t.dirty))
  }
  scheduleSession()
})
// A file or folder was renamed in the explorer: its open tabs (and those of files inside it) follow.
document.addEventListener('file-renamed', (e) => {
  const { from, to } = (e as CustomEvent<{ from: string; to: string }>).detail
  let shown = false
  for (const t of tabs) {
    if (!t.path || isRemotePath(t.path)) continue
    if (t.path !== from && !t.path.startsWith(from + '/') && !t.path.startsWith(from + '\\')) continue
    t.path = to + t.path.slice(from.length)
    if (t === active) shown = true
  }
  if (shown) {
    // A new extension may change the language (Markdown, Python, …) and the preview.
    syncEditorConfig()
    renderPreview()
    showActive()
  } else drawTabs()
  scheduleSession()
})
document.addEventListener('settings-changed', syncEditorConfig)

document.querySelectorAll<HTMLButtonElement>('#toolbar button[data-cmd], #doc-tools button[data-cmd]').forEach((b) => {
  b.addEventListener('click', () => void run(b.dataset.cmd as Command))
})
const exportBtn = $('#export-btn')
exportBtn.addEventListener('click', () => {
  const r = exportBtn.getBoundingClientRect()
  showMenu(
    [
      { label: 'Export to HTML…', run: () => void run('exportHtml') },
      { label: 'Export to PDF…', run: () => void run('exportPdf') }
    ],
    r.left,
    r.bottom + 4
  )
})

// ---- Window chrome ------------------------------------------------------------

// macOS puts window controls on the left; CSS reorders the toolbar on it.
document.documentElement.dataset.platform = window.api.platform

const menuBtn = $('#menu-btn')
// Drawn in the window (appMenu.ts) so it takes the app's theme; focus stays in the editor.
menuBtn.addEventListener('mousedown', (e) => e.preventDefault())
menuBtn.addEventListener('click', () => {
  const r = menuBtn.getBoundingClientRect()
  openAppMenu(r.left, r.bottom + 4, (cmd) => void run(cmd))
})
document.querySelectorAll<HTMLButtonElement>('#win-controls button').forEach((b) => {
  b.addEventListener('click', () => {
    if (b.dataset.win === 'minimize') window.api.minimize()
    else if (b.dataset.win === 'maximize') window.api.toggleMaximize()
    else window.api.requestClose()
  })
})
$('#toolbar').addEventListener('dblclick', (e) => {
  if ((e.target as HTMLElement).closest('button, select, input')) return
  window.api.toggleMaximize()
})
document.querySelectorAll<HTMLDivElement>('#resize-handles div').forEach((h) => {
  h.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return
    e.preventDefault()
    try {
      h.setPointerCapture(e.pointerId)
    } catch {
      /* capture is an optimisation; window-level listeners below still work */
    }
    window.api.resizeStart(h.dataset.edge!, e.screenX, e.screenY)
    const move = (ev: PointerEvent): void => window.api.resizeMove(ev.screenX, ev.screenY)
    const up = (): void => {
      window.removeEventListener('pointermove', move)
      window.removeEventListener('pointerup', up)
      window.removeEventListener('pointercancel', up)
      window.api.resizeEnd()
    }
    window.addEventListener('pointermove', move)
    window.addEventListener('pointerup', up)
    window.addEventListener('pointercancel', up)
  })
})

function setZoomed(z: boolean): void {
  document.documentElement.dataset.zoomed = String(z)
}
window.api.onWindowState(setZoomed)
void window.api.isZoomed().then(setZoomed)
// Where the window cannot be repositioned (Wayland), only right/bottom handles make sense.
void window.api.canMoveWindow().then((can) => {
  document.documentElement.dataset.fixedOrigin = String(!can)
})

// Dev hooks for scripts and TENDRIL_AUTOJS automation. `npm run import-theme`
// drives the production build, so these stay put; what makes them reachable —
// TENDRIL_AUTOJS — is refused in a packaged app (see main/index.ts).
;(window as Window & { __editor?: EditorView }).__editor = view
;(window as Window & { __importObsidianTheme?: typeof fetchObsidianPalette }).__importObsidianTheme = fetchObsidianPalette

// ---- Init -----------------------------------------------------------------

// Preview shares the properties/pages CSS with exports so both look alike.
const sharedCss = document.createElement('style')
sharedCss.textContent = PROPERTIES_CSS + PAGES_CSS + TABLE_CSS + CHART_CSS
document.head.appendChild(sharedCss)

setMode('edit')
renderPreview()
updateDirty()
drawTabs()
void initAppearance(view).then(() => {
  appearanceReady = true
  syncEditorConfig()
  // Last time's tabs come back before anything else is opened.
  void run(restoreSession, 'Could not restore the last session').finally(sessionDone)
  // Notes clicked in the graph open behind it, like any other open.
  initGraphPane((p) => void run(() => openPath(p), 'Could not open the file'))
  onRemoteFileOpen((p) => run(() => openRemote(p), 'Could not open the file'))
  // The shell starts in the explorer's folder, else the open file's folder (else home).
  initTerminal({ cwd: () => currentRoot() ?? (localPath(active.path) ? dirOf(active.path!) : null), focusEditor: () => view.focus() })
  return initSidebar((p) => run(() => openPath(p), 'Could not open the file'))
})
view.focus()
