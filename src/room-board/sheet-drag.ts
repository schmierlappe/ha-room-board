/* A sheet that comes up from the foot, pulled down to close: it follows the
   finger from anywhere on it, and goes when let go far enough down or with a
   flick; else it springs back. Touch events rather than pointer events, so a
   list inside that does scroll keeps its own scrolling until it is at its
   top, and only then hands the pull to the sheet. */

/** Movement before a touch counts as a pull and no longer as a tap. */
const SLOP_PX = 8;
/** Let go past this much (or a quarter of a short sheet), it closes. */
const CLOSE_PX = 110;
/** A downward flick this fast (px per ms) closes it whatever the distance. */
const FLICK = 0.5;
/** A finger that rested this long before letting go did not flick. */
const REST_MS = 80;
const SETTLE_MS = 200;

export function dragToClose(panel: HTMLElement, options: { scroller: () => HTMLElement | undefined; scrim: () => HTMLElement | undefined; onClose: () => void }): void {
  let start: { x: number; y: number } | undefined;
  let pulling = false;
  let closing = false;
  let last = { y: 0, at: 0 };
  let speed = 0;

  const place = (dy: number, ms: number) => {
    panel.style.transition = ms ? `transform ${ms}ms cubic-bezier(0.2, 0.9, 0.3, 1)` : "none";
    panel.style.transform = dy ? `translateY(${dy}px)` : "";
    const scrim = options.scrim();
    if (!scrim) return;
    scrim.style.transition = ms ? `opacity ${ms}ms ease-out` : "none";
    scrim.style.opacity = String(Math.max(0, 1 - dy / Math.max(1, panel.offsetHeight)));
  };
  const forget = () => {
    start = undefined;
    pulling = false;
  };

  panel.addEventListener(
    "touchstart",
    (event) => {
      if (closing) return;
      const touch = event.touches[0];
      /* A second finger ends the pull. */
      if (event.touches.length > 1 || !touch) {
        if (pulling) place(0, SETTLE_MS);
        return forget();
      }
      const scroller = options.scroller();
      if (scroller && scroller.contains(event.target as Node) && scroller.scrollTop > 0) return forget();
      start = { x: touch.clientX, y: touch.clientY };
      last = { y: touch.clientY, at: event.timeStamp };
      speed = 0;
    },
    { passive: true },
  );
  panel.addEventListener(
    "touchmove",
    (event) => {
      const touch = event.touches[0];
      if (!start || !touch) return;
      const dy = touch.clientY - start.y;
      if (!pulling) {
        const dx = touch.clientX - start.x;
        if (Math.hypot(dx, dy) < SLOP_PX) return;
        /* Up or sideways first: not a pull, for the rest of this touch. */
        if (dy <= 0 || Math.abs(dx) > dy) return forget();
        pulling = true;
        panel.style.animation = "none";
      }
      /* Ours now: no scrolling, no pull-to-refresh, and no tap at the end. */
      if (event.cancelable) event.preventDefault();
      const ms = event.timeStamp - last.at;
      if (ms > 0) speed = (touch.clientY - last.y) / ms;
      last = { y: touch.clientY, at: event.timeStamp };
      place(Math.max(0, dy), 0);
    },
    { passive: false },
  );
  panel.addEventListener("touchend", (event) => {
    if (!start || !pulling) return forget();
    const dy = last.y - start.y;
    const flicked = speed > FLICK && event.timeStamp - last.at < REST_MS;
    forget();
    if (!flicked && dy < Math.min(CLOSE_PX, panel.offsetHeight / 4)) return place(0, SETTLE_MS);
    closing = true;
    place(panel.offsetHeight, SETTLE_MS);
    setTimeout(options.onClose, SETTLE_MS);
  });
  panel.addEventListener("touchcancel", () => {
    if (pulling) place(0, SETTLE_MS);
    forget();
  });
}

/** Room a tile needs to say what it says, in px. */
const TILE_MIN_W = 100;
const TILE_MIN_H = 92;
/** The sheet's own top and foot, about; and the gap between tiles. */
const CHROME_PX = 100;
const GAP_PX = 9;

/** How many columns show `count` tiles in a board this size without
    scrolling: as few as leave each tile its height, never so many that a
    tile is too narrow for its name. */
export function tileColumns(count: number, width: number, height: number): number {
  const room = height * 0.92 - CHROME_PX;
  const tall = (cols: number) => room / Math.ceil(count / cols) - GAP_PX;
  const wide = (cols: number) => (width - 32 + GAP_PX) / cols - GAP_PX;
  let cols = width < 560 ? 2 : 3;
  while (tall(cols) < TILE_MIN_H && wide(cols + 1) >= TILE_MIN_W) cols++;
  return cols;
}
