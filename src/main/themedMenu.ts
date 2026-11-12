import type { MenuItemConstructorOptions, WebContents } from 'electron'

/**
 * Right-click menus drawn by the window in Tendril's theme, instead of the
 * native popup (which follows the desktop's look). The main process still
 * builds the items and keeps their actions; the window gets only what to
 * show, and a pick sends back which item of the menu on screen it was, so
 * the window cannot run anything that was not offered.
 */

export interface ThemedMenuItem {
  label?: string
  sep?: boolean
  disabled?: boolean
  checked?: boolean
  /** Which action a pick runs; absent for an item without one. */
  id?: number
  sub?: ThemedMenuItem[]
}

let shown = 0
let actions = new Map<number, () => void>()

/** Show `template` as a themed menu in `wc`'s window, at the pointer. */
export function popupMenu(wc: WebContents, template: MenuItemConstructorOptions[]): void {
  actions = new Map()
  let n = 0
  const convert = (items: MenuItemConstructorOptions[]): ThemedMenuItem[] =>
    tidy(
      items
      .filter((i) => i.visible !== false)
      .map((i) => {
        if (i.type === 'separator') return { sep: true }
        const item: ThemedMenuItem = { label: i.label ?? '' }
        if (i.enabled === false) item.disabled = true
        if (i.type === 'checkbox' || i.type === 'radio') item.checked = !!i.checked
        if (Array.isArray(i.submenu)) item.sub = convert(i.submenu)
        else if (i.click) {
          const click = i.click as () => void
          item.id = ++n
          actions.set(item.id, () => click())
        }
        return item
      })
    )
  wc.send('menu:show', ++shown, convert(template))
}

/** No separator at the start or end, and never two in a row. */
function tidy(items: ThemedMenuItem[]): ThemedMenuItem[] {
  const out: ThemedMenuItem[] = []
  for (const i of items) if (!i.sep || (out.length && !out[out.length - 1].sep)) out.push(i)
  while (out.length && out[out.length - 1].sep) out.pop()
  return out
}

/** The window's pick: runs the item's action, once, if it is from the menu on screen. */
export function pickMenu(token: unknown, id: unknown): void {
  if (token !== shown) return
  const run = actions.get(Number(id))
  actions = new Map()
  run?.()
}
