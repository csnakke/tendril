import type { ThemedMenuItem } from '../main/themedMenu'
import { showMenu, type MenuItem } from './tables/menu'

/**
 * Right-click menus the main process builds (explorer, Remote section) are
 * drawn here with Tendril's own menu, so they follow the theme; a pick goes
 * back to the main process, which runs the action (main/themedMenu.ts).
 */

// Where the pointer was at the last right-click: the menu opens there.
let at = { x: 0, y: 0 }
document.addEventListener('contextmenu', (e) => (at = { x: e.clientX, y: e.clientY }), true)

window.api.onMenuShow((token, items) => {
  const convert = (list: ThemedMenuItem[]): MenuItem[] =>
    list.map((i) =>
      i.sep
        ? { sep: true }
        : {
            label: i.label,
            disabled: i.disabled,
            checked: i.checked,
            sub: i.sub ? convert(i.sub) : undefined,
            run: i.id !== undefined ? () => window.api.menuPick(token, i.id!) : undefined
          }
    )
  showMenu(convert(items), at.x, at.y)
})
