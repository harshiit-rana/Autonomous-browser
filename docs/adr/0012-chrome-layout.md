# ADR 0012: Chrome Layout, Native View Bounds & Modal Occlusion

- **Status:** Accepted (#232, #237 [LIV-06])
- **Context:** Electron `WebContentsView` children render above the chrome renderer DOM. Hardcoded constants (`topChromeHeight = 88`) and `window.getBounds()` drift on fractional DPI scaling (125%, 150%), window maximize/snap, and drawer resizing, and native views occlude DOM modals (`#settings-modal`, `#plan-preview-modal`).
- **Decision:**
  1. **Measured layout (`layout:report`):** The chrome renderer observes `#webview-viewport` with `ResizeObserver` and sends `{ seq, dpr, mode, viewport, tiles }` in CSS/DIP coordinates. `ViewManager` positions Stage, Theatre, and Grid views relative to `window.getContentBounds()`, rounding edges with `roundRect(x, y, right, bottom)` so fractional scales leave zero 1 px seams.
  2. **Modal occlusion (`overlay:set_active`):** Opening any `role="dialog"` modal calls `setOverlayActive(true)`, hiding all native `WebContentsView` children (`setVisible(false)`) and parking presence overlays until dismissed (button or `Escape`).
  3. **Responsive Compact mode (`< 900 px`):** Below `900 px` viewport width, `#swarm-drawer` switches to a bottom sheet and `#webview-viewport` reports `mode: 'compact'`.
  4. **Persistence:** `layoutMode` (`'stage' | 'grid' | 'theatre'`) and `drawerWidth` persist in `AppSettings`.
