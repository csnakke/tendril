import { contextBridge, ipcRenderer, webUtils } from 'electron'
import type { ObsidianTheme, ThemeDef } from '../main/themes'

export type { ObsidianTheme, ThemeDef, ThemePalette } from '../main/themes'
export type { Template, TemplateKind } from '../main/templates'
export type { Keybindings } from '../shared/keybindings'
export type { GraphData, GraphLink, GraphNode } from '../shared/graph'
export type { Session, SessionTab } from '../main/session'
import type { Session } from '../main/session'
import type { GraphData } from '../shared/graph'
import type { Template } from '../main/templates'
import type { ThemedMenuItem } from '../main/themedMenu'
import type { LintKind, LintMessage } from '../shared/lint'
import type { RemoteEntry, RemoteState, RevealTarget, SshHost, SshHostInput, SshPrompt, SshSecrets, Transfer } from '../shared/ssh'
export type { RemoteEntry, RemoteState, RevealTarget, SshForward, SshHost, SshHostInput, SshPrompt, SshSecrets, Transfer } from '../shared/ssh'

export type Command =
  | 'new'
  | 'open'
  | 'save'
  | 'saveAs'
  | 'exportHtml'
  | 'exportPdf'
  | 'toc'
  | 'viewEdit'
  | 'viewSplit'
  | 'viewReading'
  | 'cycleView'
  | 'settings'
  | 'toggleSidebar'
  | 'toggleGraphPane'
  | 'toggleTerminal'
  | 'pasteSudo'
  | 'toggleWrap'
  | 'newFromTemplate'
  | 'hotExit'
  | 'closeTab'
  | 'nextTab'
  | 'prevTab'
  | 'insertTable'
  | 'insertImage'
  | 'insertChart'

export interface OpenedFile {
  path: string
  content: string
}
/** A file that could not be opened, and why (binary, too large, missing, …), in a sentence. */
export interface UnreadableFile {
  path: string
  error: string
}

export interface PdfOptions {
  /** Paged (report) documents get wider top/bottom margins for their cover and breaks. */
  paged: boolean
  title: string
  paper: 'A4' | 'Letter'
  /** Running title / date header and "Page n of m" footer. */
  header: boolean
}

export type Theme = 'light' | 'dark' | 'system'
export interface Settings {
  theme: Theme
  uiFont: string | null
  editorFont: string | null
  uiFontSize: number
  uiFontWeight: number
  editorFontWeight: number
  editorFontSize: number
  terminalFont: string | null
  terminalFontSize: number
  terminalFontWeight: number
  terminalHeight: number
  sshHosts: SshHost[]
  sudoSaved: boolean
  graphFolders: string[]
  borderColor: string | null
  sidebarOpen: boolean
  sidebarWidth: number
  sidebarRoot: string | null
  graphPaneOpen: boolean
  graphPaneHeight: number
  graphPaneWidth: number
  themeId: string
  iconSet: 'lucide' | 'tabler' | 'phosphor' | 'remix' | 'iconoir'
  /**
   * Look borrowed from Nebula: an accent pair that recolours the theme's accent
   * ('theme' keeps the theme's own), a moving backdrop, and frosted panels.
   */
  accent: string
  motion: 'off' | 'subtle' | 'full'
  glass: boolean
  wrapText: boolean
  tabSize: number
  author: string
  templatesDir: string | null
  assetsFolder: string
  keybindings: Record<string, string>
  pdfPaper: 'A4' | 'Letter'
  pdfFont: 'editor' | 'sans' | 'serif'
  pdfHeader: boolean
  llmProvider: LlmProvider
  llmLocalUrl: string
  llmLocalModel: string
  /** Always '' when read: the key lives in the main process (see main/settings.ts). */
  openRouterKey: string
  /** Whether a key is stored, so the dialog can say so without holding it. */
  openRouterKeySet: boolean
  /** The key is in Tendril's password store (an older one may still wait in the keychain). */
  openRouterKeyInPass: boolean
  openRouterModel: string
}
export type LlmProvider = 'none' | 'local' | 'openrouter'
export interface DirEntry {
  name: string
  path: string
  isDir: boolean
  /** Folders only: holds a graph marker. */
  graph?: boolean
}
export interface DirListing {
  path: string
  parent: string | null
  graph: boolean
  entries: DirEntry[]
}
export interface NerdFont {
  name: string
  url: string
  sizeMb: number
  installed: boolean
}
export interface ImportedImage {
  /** Absolute path of the copied file. */
  path: string
  /** Path relative to the note's folder, posix separators, './' prefixed. */
  rel: string
}
export interface FontFamily {
  family: string
  pkg: string
  faces: { file: string; weight: number; style: 'normal' | 'italic' }[]
}

let llmSeq = 0
const llmListeners = new Map<number, (text: string) => void>()
ipcRenderer.on('llm:delta', (_e, id: number, text: string) => llmListeners.get(id)?.(text))

const api = {
  platform: process.platform,
  getSettings: (): Promise<Settings> => ipcRenderer.invoke('settings:get'),
  setSettings: (patch: Partial<Settings>): Promise<Settings> => ipcRenderer.invoke('settings:set', patch),
  listNerdFonts: (): Promise<NerdFont[]> => ipcRenderer.invoke('fonts:list'),
  installedFamilies: (): Promise<FontFamily[]> => ipcRenderer.invoke('fonts:families'),
  fontCss: (family: string, embed: boolean): Promise<string> => ipcRenderer.invoke('fonts:css', family, embed),
  installNerdFont: (name: string): Promise<FontFamily[]> => ipcRenderer.invoke('fonts:install', name),
  uninstallNerdFont: (name: string): Promise<void> => ipcRenderer.invoke('fonts:uninstall', name),
  onFontProgress: (cb: (p: { name: string; pct: number }) => void): void => {
    ipcRenderer.on('fonts:progress', (_e, p) => cb(p))
  },
  listObsidianThemes: (): Promise<ObsidianTheme[]> => ipcRenderer.invoke('themes:list'),
  fetchObsidianTheme: (repo: string): Promise<{ css: string; name: string; author: string; modes: ('light' | 'dark')[] }> =>
    ipcRenderer.invoke('themes:fetch', repo),
  installedThemes: (): Promise<ThemeDef[]> => ipcRenderer.invoke('themes:installed'),
  saveTheme: (def: ThemeDef): Promise<void> => ipcRenderer.invoke('themes:save', def),
  uninstallTheme: (id: string): Promise<void> => ipcRenderer.invoke('themes:uninstall', id),
  openFile: (): Promise<OpenedFile | null> => ipcRenderer.invoke('file:open'),
  readFile: (path: string): Promise<OpenedFile | UnreadableFile> => ipcRenderer.invoke('file:read', path),
  /** Write `content` to `path`; with no path, ask where (starting at `suggested`). Null when cancelled. */
  saveFile: (path: string | null, content: string, suggested?: string): Promise<string | null> =>
    ipcRenderer.invoke('file:save', path, content, suggested),
  exportHtml: (html: string, suggestedName: string): Promise<string | null> =>
    ipcRenderer.invoke('export:html', html, suggestedName),
  exportPdf: (html: string, suggestedName: string, opts: PdfOptions): Promise<string | null> =>
    ipcRenderer.invoke('export:pdf', html, suggestedName, opts),
  openExternal: (url: string): Promise<void> => ipcRenderer.invoke('shell:openExternal', url),
  /**
   * "Prompt Me": the active provider's reply to `prompt`, with the selected text
   * as context. `onDelta` gets the text as it streams in; the promise resolves
   * with the whole reply, or null when the request was cancelled.
   */
  llmComplete: (prompt: string, selection: string, onDelta: (text: string) => void): Promise<string | null> => {
    const id = ++llmSeq
    llmListeners.set(id, onDelta)
    return ipcRenderer.invoke('llm:complete', id, prompt, selection).finally(() => llmListeners.delete(id))
  },
  /** Abort every in-flight completion (the editor runs one at a time). */
  llmCancel: (): void => ipcRenderer.send('llm:cancel'),
  /** Start the user's shell in a pseudo-terminal (in `cwd` when it is a folder); resolves with its id. */
  termStart: (cols: number, rows: number, cwd: string | null): Promise<number> => ipcRenderer.invoke('term:start', cols, rows, cwd),
  termWrite: (id: number, data: string): void => ipcRenderer.send('term:write', id, data),
  termResize: (id: number, cols: number, rows: number): void => ipcRenderer.send('term:resize', id, cols, rows),
  termKill: (id: number): void => ipcRenderer.send('term:kill', id),
  /** Ctrl+Alt+P: paste the saved sudo password into the shell; resolves with why not, or null. */
  termPasteSudo: (id: number): Promise<string | null> => ipcRenderer.invoke('term:pasteSudo', id),
  onTermData: (cb: (id: number, data: string) => void): void => {
    ipcRenderer.on('term:data', (_e, id: number, data: string) => cb(id, data))
  },
  /** The theme's colours for tmux's status bar and borders. */
  tmuxColors: (colors: { bg: string; barBg: string; fg: string; muted: string; border: string; accent: string; selection: string; glass?: boolean }): void => ipcRenderer.send('tmux:colors', colors),
  /** Settings › TMUX: the saved config, the default one, and whether tmux is installed. */
  tmuxGetConfig: (): Promise<{ text: string; defaultText: string; installed: boolean }> => ipcRenderer.invoke('tmux:getConfig'),
  /** Save it if tmux accepts it; resolves with tmux's complaint otherwise. */
  tmuxSaveConfig: (text: string): Promise<string | null> => ipcRenderer.invoke('tmux:saveConfig', text),
  onTermExit: (cb: (id: number, code: number) => void): void => {
    ipcRenderer.on('term:exit', (_e, id: number, code: number) => cb(id, code))
  },
  // ---- SSH: saved hosts, the remote explorer, transfers (secrets go to main and `pass`; back only through secretReveal) ----
  sshPassStatus: (): Promise<{ installed: boolean; ready: boolean; broken: boolean }> => ipcRenderer.invoke('ssh:passStatus'),
  /** Set up Tendril's own password store (once): a GPG key protected by `passphrase`, then `pass init`. */
  sshSetupStore: (passphrase: string): Promise<void> => ipcRenderer.invoke('ssh:setupStore', passphrase),
  /** Wipe Tendril's password store (every saved secret) and set it up again with a new passphrase. */
  sshResetStore: (passphrase: string): Promise<void> => ipcRenderer.invoke('ssh:resetStore', passphrase),
  sshSaveHost: (host: SshHostInput, secrets: SshSecrets): Promise<SshHost[]> => ipcRenderer.invoke('ssh:saveHost', host, secrets),
  sshDeleteHost: (id: string): Promise<SshHost[]> => ipcRenderer.invoke('ssh:deleteHost', id),
  /** A key file's path (the main process reads it when the host is saved). */
  sshPickKey: (): Promise<string | null> => ipcRenderer.invoke('ssh:pickKey'),
  sshTest: (id: string): Promise<string> => ipcRenderer.invoke('ssh:test', id),
  sshSaveSudo: (password: string): Promise<void> => ipcRenderer.invoke('ssh:saveSudo', password),
  sshClearSudo: (): Promise<void> => ipcRenderer.invoke('ssh:clearSudo'),
  /** A saved secret, for Settings' eye button: only with the store's master passphrase. */
  secretReveal: (target: RevealTarget, passphrase: string): Promise<string> => ipcRenderer.invoke('secret:reveal', target, passphrase),
  onSshPrompt: (cb: (p: SshPrompt) => void): void => {
    ipcRenderer.on('ssh:prompt', (_e, p: SshPrompt) => cb(p))
  },
  sshPromptReply: (id: number, value: string | null, save: boolean): void => ipcRenderer.send('ssh:promptReply', id, value, save),
  remoteConnect: (target: { hostId: string } | { quick: string }): Promise<RemoteState> => ipcRenderer.invoke('remote:connect', target),
  remoteDisconnect: (): void => ipcRenderer.send('remote:disconnect'),
  remoteState: (): Promise<RemoteState> => ipcRenderer.invoke('remote:state'),
  onRemoteState: (cb: (s: RemoteState) => void): void => {
    ipcRenderer.on('remote:state', (_e, s: RemoteState) => cb(s))
  },
  remoteList: (dir: string): Promise<RemoteEntry[]> => ipcRenderer.invoke('remote:list', dir),
  /** The remote folder "Upload to remote" (local explorer menu) sends to. */
  remoteSelect: (dir: string): void => ipcRenderer.send('remote:select', dir),
  remoteForward: (id: string, on: boolean): Promise<void> => ipcRenderer.invoke('remote:forward', id, on),
  /** Open a shell on the connected host in terminal `terminal` (its sudo prompt carries Tendril's marker). */
  remoteOpenShell: (terminal: number): Promise<void> => ipcRenderer.invoke('remote:openShell', terminal),
  /** A remote file for the editor; its tab path is ssh://<host><path>. */
  remoteReadFile: (path: string): Promise<{ path: string; content: string; writable: boolean } | { path: string; error: string }> =>
    ipcRenderer.invoke('remote:readFile', path),
  /** The file of a remote tab, read again (after a conflict). */
  remoteReloadFile: (uri: string): Promise<{ path: string; content: string; writable: boolean } | { path: string; error: string }> =>
    ipcRenderer.invoke('remote:reloadFile', uri),
  /** Save a remote tab: conflict when the file changed on the server since it was read, unless `force`. */
  remoteWriteFile: (uri: string, content: string, force: boolean): Promise<{ ok: true } | { conflict: true }> =>
    ipcRenderer.invoke('remote:writeFile', uri, content, force),
  remoteUpload: (paths: string[], dir: string): Promise<void> => ipcRenderer.invoke('remote:upload', paths, dir),
  remoteDownload: (paths: string[], localDir: string | null): Promise<void> => ipcRenderer.invoke('remote:download', paths, localDir),
  remoteContextMenu: (path: string, isDir: boolean, localRoot: string | null): void => ipcRenderer.send('remote:contextMenu', path, isDir, localRoot),
  onRemoteRefresh: (cb: (dir: string) => void): void => {
    ipcRenderer.on('remote:refresh', (_e, dir: string) => cb(dir))
  },
  transfers: (): Promise<Transfer[]> => ipcRenderer.invoke('xfer:list'),
  onTransfers: (cb: (list: Transfer[]) => void): void => {
    ipcRenderer.on('xfer:list', (_e, list: Transfer[]) => cb(list))
  },
  transferStop: (id: number): void => ipcRenderer.send('xfer:stop', id),
  transferResume: (id: number): void => ipcRenderer.send('xfer:resume', id),
  transfersClear: (): void => ipcRenderer.send('xfer:clear'),
  /** Settings › Backup: resolve with a summary, or null when the dialog was cancelled. */
  backupExport: (): Promise<string | null> => ipcRenderer.invoke('backup:export'),
  backupImport: (): Promise<string | null> => ipcRenderer.invoke('backup:import'),
  relaunch: (): void => ipcRenderer.send('app:relaunch'),
  /** ESLint / Ruff findings for a source file's text (run in the main process, see main/lint.ts). */
  lint: (kind: LintKind, text: string): Promise<LintMessage[]> => ipcRenderer.invoke('lint:run', kind, text),
  /** Reach the active provider and check the model; resolves with a short status line. */
  llmTest: (): Promise<string> => ipcRenderer.invoke('llm:test'),
  /** The OpenRouter key goes into pass; the settings come back (without it). */
  aiSaveKey: (key: string): Promise<Settings> => ipcRenderer.invoke('ai:saveKey', key),
  aiClearKey: (): Promise<Settings> => ipcRenderer.invoke('ai:clearKey'),
  showInFolder: (path: string): Promise<void> => ipcRenderer.invoke('shell:showInFolder', path),
  explorerContextMenu: (path: string, isDir: boolean, folder: string, isRoot: boolean): void =>
    ipcRenderer.send('explorer:contextMenu', path, isDir, folder, isRoot),
  /** Rename a file or folder in its folder; resolves with the new path. */
  renameItem: (path: string, name: string): Promise<string> => ipcRenderer.invoke('explorer:rename', path, name),
  /** Explorer › right-click › Rename… was chosen for `path`. */
  onRenameRequest: (cb: (path: string) => void): void => {
    ipcRenderer.on('explorer:rename', (_e, path: string) => cb(path))
  },
  /** A right-click menu to draw in Tendril's theme (main/themedMenu.ts); the pick goes back by id. */
  onMenuShow: (cb: (token: number, items: ThemedMenuItem[]) => void): void => {
    ipcRenderer.on('menu:show', (_e, token: number, items: ThemedMenuItem[]) => cb(token, items))
  },
  menuPick: (token: number, id: number): void => ipcRenderer.send('menu:pick', token, id),
  onTrashRequest: (cb: (path: string) => void): void => {
    ipcRenderer.on('explorer:trash', (_e, path: string) => cb(path))
  },
  trashItem: (path: string): Promise<void> => ipcRenderer.invoke('shell:trash', path),
  openTrash: (): Promise<void> => ipcRenderer.invoke('shell:openTrash'),
  onTemplateNew: (cb: (folder: string) => void): void => {
    ipcRenderer.on('template:new', (_e, folder: string) => cb(folder))
  },
  listUserTemplates: (): Promise<Template[]> => ipcRenderer.invoke('templates:list'),
  openTemplatesFolder: (): Promise<string> => ipcRenderer.invoke('templates:openFolder'),
  defaultTemplatesDir: (): Promise<string> => ipcRenderer.invoke('templates:defaultDir'),
  fileExists: (path: string): Promise<boolean> => ipcRenderer.invoke('file:exists', path),
  ensureDir: (dir: string): Promise<void> => ipcRenderer.invoke('dir:ensure', dir),
  pickImages: (): Promise<string[]> => ipcRenderer.invoke('image:pick'),
  /** Copy a file (or raw bytes) into the assets folder; the name is de-duplicated. */
  importImage: (opts: { docDir: string; assetsDir: string; name: string; srcPath?: string; data?: ArrayBuffer; overwrite?: boolean }): Promise<ImportedImage> =>
    ipcRenderer.invoke('image:import', opts),
  fileDataUrl: (path: string): Promise<string | null> => ipcRenderer.invoke('file:dataUrl', path),
  pathForFile: (file: File): string => webUtils.getPathForFile(file),
  listDir: (dir: string): Promise<DirListing> => ipcRenderer.invoke('dir:list', dir),
  homeDir: (): Promise<string> => ipcRenderer.invoke('dir:home'),
  /** Whether the window is drawn without graphics acceleration (the backdrop then runs at a lower frame rate). */
  gpuSoftware: (): Promise<boolean> => ipcRenderer.invoke('gpu:software'),
  pickDir: (current: string | null): Promise<string | null> => ipcRenderer.invoke('dir:pick', current),
  watchDir: (dir: string): void => ipcRenderer.send('dir:watch', dir),
  unwatchDir: (dir: string): void => ipcRenderer.send('dir:unwatch', dir),
  onDirChanged: (cb: (dir: string) => void): void => {
    ipcRenderer.on('dir:changed', (_e, dir: string) => cb(dir))
  },
  /** The tag graph of a folder carrying the graph marker; rejects for any other folder. */
  buildGraph: (dir: string): Promise<GraphData> => ipcRenderer.invoke('graph:build', dir),
  isGraphFolder: (dir: string): Promise<boolean> => ipcRenderer.invoke('graph:isEnabled', dir),
  /** A graph folder's notes changed on disk; rebuild to redraw. */
  onGraphChanged: (cb: (dir: string) => void): void => {
    ipcRenderer.on('graph:changed', (_e, dir: string) => cb(dir))
  },
  /** A folder was marked or unmarked from the explorer's context menu. */
  onGraphMarker: (cb: (dir: string, enabled: boolean) => void): void => {
    ipcRenderer.on('graph:marker', (_e, dir: string, enabled: boolean) => cb(dir, enabled))
  },
  /** The tabs left open last time (hot exit), or null on a first start. */
  loadSession: (): Promise<Session | null> => ipcRenderer.invoke('session:load'),
  saveSession: (session: Session): Promise<void> => ipcRenderer.invoke('session:save', session),
  setDirty: (dirty: boolean): void => ipcRenderer.send('state:dirty', dirty),
  setTitle: (title: string): void => ipcRenderer.send('state:title', title),
  closeWindow: (): void => ipcRenderer.send('window:close'),
  requestClose: (): void => ipcRenderer.send('window:requestClose'),
  minimize: (): void => ipcRenderer.send('window:minimize'),
  toggleMaximize: (): void => ipcRenderer.send('window:toggleMaximize'),
  isZoomed: (): Promise<boolean> => ipcRenderer.invoke('window:isZoomed'),
  canMoveWindow: (): Promise<boolean> => ipcRenderer.invoke('window:canMove'),
  onWindowState: (cb: (zoomed: boolean) => void): void => {
    ipcRenderer.on('window:state', (_e, z: boolean) => cb(z))
  },
  /** An Electron built-in action for the in-app menu (undo, copy, zoom, quit…; main keeps an allow-list). */
  menuRole: (role: string): void => ipcRenderer.send('menu:role', role),
  /** Keep menu accelerators from firing while a shortcut is being recorded. */
  suspendMenu: (on: boolean): void => ipcRenderer.send('menu:suspend', on),
  resizeStart: (edge: string, x: number, y: number): void => ipcRenderer.send('window:resizeStart', edge, x, y),
  resizeMove: (x: number, y: number): void => ipcRenderer.send('window:resizeMove', x, y),
  resizeEnd: (): void => ipcRenderer.send('window:resizeEnd'),
  onCommand: (cb: (cmd: Command) => void): void => {
    ipcRenderer.on('command', (_e, cmd: Command) => cb(cmd))
  },
  onOpenPath: (cb: (file: OpenedFile) => void): void => {
    ipcRenderer.on('file:opened', (_e, file: OpenedFile) => cb(file))
  }
}

export type Api = typeof api

contextBridge.exposeInMainWorld('api', api)
