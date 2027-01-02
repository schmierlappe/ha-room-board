/**
 * Home Assistant's sidebar, from a board that fills the screen.
 *
 * Home Assistant opens it on `hass-toggle-menu`. kiosk-mode hides it with
 * styles of its own and stops that event, so there its styles are set aside
 * while the sidebar is open, and put back when it closes: the sidebar slides
 * in over the board as it does anywhere else, without the page being loaded
 * again. Only if that fails is it, with kiosk-mode's own way out
 * (`?disable_km`).
 */

type Main = HTMLElement & { _drawerOpen?: boolean };
type Drawer = HTMLElement & { type?: string; open?: boolean };

const mainOf = (): Main | null =>
  document.querySelector("home-assistant")?.shadowRoot?.querySelector<Main>("home-assistant-main") ?? null;
const drawerOf = (): Drawer | null => mainOf()?.shadowRoot?.querySelector<Drawer>("ha-drawer") ?? null;

/** Whether Home Assistant's sidebar is on screen now. */
export function sidebarShown(): boolean {
  const el = mainOf()?.shadowRoot?.querySelector<HTMLElement>("ha-sidebar");
  if (!el) return false;
  const style = getComputedStyle(el);
  if (style.display === "none" || style.visibility === "hidden") return false;
  const box = el.getBoundingClientRect();
  return box.width > 8 && box.right > 8 && box.left < innerWidth;
}

/** The styles kiosk-mode hides the sidebar with. */
function kioskStyles(): HTMLStyleElement[] {
  const drawer = drawerOf();
  if (!drawer) return [];
  const find = (root: ParentNode | null | undefined) => [...(root?.querySelectorAll<HTMLStyleElement>('style[id^="kiosk"]') ?? [])];
  return [...find(drawer), ...find(drawer.shadowRoot)];
}

let restore: (() => void) | undefined;

/** Opens the sidebar over the board; does nothing where it is on screen. */
export function openSidebar(from: HTMLElement): void {
  if (restore || sidebarShown()) return;
  const styles = kioskStyles();
  if (!styles.length) {
    from.dispatchEvent(new CustomEvent("hass-toggle-menu", { bubbles: true, composed: true, detail: { open: true } }));
    return;
  }

  const main = mainOf()!;
  const drawer = drawerOf()!;
  for (const style of styles) style.media = "not all";
  /* Over the board where Home Assistant has it slide in (a phone, or a
     sidebar set to always hidden); on a wide screen it stands beside it,
     until the board is touched again. */
  const slides = drawer.type === "modal";
  const back = () => {
    restore = undefined;
    for (const style of styles) style.media = "";
    drawer.removeEventListener("hass-drawer-closed", back);
    from.removeEventListener("pointerdown", back, true);
    window.removeEventListener("location-changed", back);
  };
  restore = back;
  if (slides) {
    drawer.addEventListener("hass-drawer-closed", back);
    main._drawerOpen = true;
  } else {
    from.addEventListener("pointerdown", back, true);
    window.addEventListener("location-changed", back);
  }
  setTimeout(() => {
    if (!restore || sidebarShown()) return;
    back();
    const url = new URL(location.href);
    url.searchParams.set("disable_km", "");
    location.href = url.toString();
  }, 900);
}

/* ---------- the swipe ---------- */

/** How far in from the screen's left edge it may start. Android keeps the
 *  first centimetre or so for its own "back", so not the very edge alone;
 *  the picture has nothing to swipe, and gives it more room. */
const EDGE_PX = 48;
const SCENE_EDGE_PX = 110;
const SWIPE_PX = 56;

/** A swipe there means something else: a slider, a row scrolled sideways, a
 *  card being arranged, an open sheet. */
function taken(path: EventTarget[], board: HTMLElement): boolean {
  for (const el of path) {
    if (el === board) return false;
    if (!(el instanceof HTMLElement)) continue;
    if (el.matches('input, [role="slider"], .rb-overlay, .rb-areasheet, [data-arranging="true"]')) return true;
    const style = getComputedStyle(el);
    if (style.touchAction === "none") return true;
    if (el.scrollLeft > 2 && /auto|scroll/.test(style.overflowX)) return true;
  }
  return false;
}

/** A swipe in from the left edge opens Home Assistant's sidebar. */
export function sidebarSwipe(board: HTMLElement): () => void {
  let from: { x: number; y: number } | undefined;
  let target: EventTarget | undefined;

  const start = (event: TouchEvent) => {
    from = undefined;
    const touch = event.touches[0];
    if (!touch || event.touches.length > 1) return;
    const path = event.composedPath();
    const scene = path.some((el) => el instanceof HTMLElement && el.classList.contains("rb-scene"));
    if (touch.clientX > (scene ? SCENE_EDGE_PX : EDGE_PX) || taken(path, board) || sidebarShown()) return;
    from = { x: touch.clientX, y: touch.clientY };
    target = path[0];
  };

  const move = (event: TouchEvent) => {
    const touch = event.touches[0];
    if (!from || !touch) return;
    const across = touch.clientX - from.x;
    const down = Math.abs(touch.clientY - from.y);
    if (event.touches.length > 1 || (down > 24 && down > across)) {
      from = undefined;
      return;
    }
    if (across < SWIPE_PX || across < down * 1.6) return;
    from = undefined;
    /* The card under the finger lets go of it: several page on a swipe, and
       one that began there would turn a page as well. */
    target?.dispatchEvent(new PointerEvent("pointercancel", { bubbles: true, composed: true, pointerType: "touch" }));
    const swallow = (up: Event) => up.stopPropagation();
    window.addEventListener("pointerup", swallow, { capture: true, once: true });
    setTimeout(() => window.removeEventListener("pointerup", swallow, true), 1500);
    openSidebar(board);
  };

  const end = () => (from = undefined);
  board.addEventListener("touchstart", start, { passive: true });
  board.addEventListener("touchmove", move, { passive: true });
  board.addEventListener("touchend", end);
  board.addEventListener("touchcancel", end);
  return () => {
    board.removeEventListener("touchstart", start);
    board.removeEventListener("touchmove", move);
    board.removeEventListener("touchend", end);
    board.removeEventListener("touchcancel", end);
    restore?.();
  };
}
