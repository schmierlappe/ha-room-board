import { lite } from "../lite";

/**
 * How the cards come onto the board: when the page loads, in another room, and
 * back from the energy page.
 *
 * The board waits, unseen, until it knows its size and this screen's saved
 * layout — drawn before, it showed the tablet's layout on a phone for a
 * moment and then jumped. Then the cards come in slowly from the top of the
 * board to its foot, a row after the other and the left of a row just before
 * its right. One that turns up later (the servers take a second or
 * two to be read) fades in, and the ones it pushes along glide to their new
 * place. Only transform and opacity move, which the browser does off the
 * main thread; nothing moves in the light mode or with reduced motion.
 */

const RISE_MS = 850;
/** One that turns up once the board is there. */
const LATE_MS = 520;
const GLIDE_MS = 420;
/** From one row to the next, and from a row's left edge to its right. */
const ROW_MS = 240;
const ACROSS_MS = 90;
/** The last row starts no later than this, however many there are. */
const SPREAD_MS = 1200;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";
/** Quick at first and long in settling, without the jolt of a fast start. */
const SOFT = "cubic-bezier(0.25, 0.6, 0.25, 1)";
/** Going from room to room is done more often than loading: the same, brisker. */
const BRISK = 0.7;
/** All of it, with a little to spare. */
export const ENTRANCE_MS = SPREAD_MS + ACROSS_MS + RISE_MS + 60;

type Spot = { x: number; y: number };

export const still = () =>
  lite() || typeof Element.prototype.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

export function createEntrance() {
  let open = false;
  let room: string | undefined;
  let width = 0;
  let spots = new Map<HTMLElement, Spot>();
  let began = 0;
  let pace = 1;
  /* When each card that is coming in starts to show. */
  const starts = new WeakMap<HTMLElement, number>();

  const read = (grid: HTMLElement) => {
    const now = new Map<HTMLElement, Spot>();
    for (const card of grid.children as HTMLCollectionOf<HTMLElement>) {
      if (!card.classList.contains("rb-card") || card.dataset.removed !== undefined) continue;
      /* From the grid's own corner: the heading over it grows and shrinks. */
      const inside = card.offsetParent === grid;
      now.set(card, { x: card.offsetLeft - (inside ? 0 : grid.offsetLeft), y: card.offsetTop - (inside ? 0 : grid.offsetTop) });
    }
    return now;
  };

  /** After the grid is laid out: moves what is new or has moved. */
  const settle = (grid: HTMLElement, inRoom: string, quiet: boolean) => {
    if (!open || still()) return;
    const was = spots;
    const first = room === undefined;
    const sameRoom = room === inRoom;
    const sameWidth = width === grid.clientWidth;
    spots = read(grid);
    room = inRoom;
    width = grid.clientWidth;
    /* Another width or arranging: the cards are simply there. */
    if (quiet || (sameRoom && !sameWidth)) return;
    /* Every card comes in, also one that was in the room before. */
    const anew = first || !sameRoom;

    const top = grid.scrollTop;
    const height = grid.clientHeight || innerHeight;
    /* With a little below the edge: the heading over the cards may still be
       folding, and brings those up. */
    const seen = (spot: Spot, card: HTMLElement) => spot.y + card.offsetHeight > top && spot.y < top + height * 1.4;
    const now = performance.now();
    if (anew) {
      began = now;
      pace = first ? 1 : BRISK;
    }
    const coming = now < began + ENTRANCE_MS * pace;
    /* The rows in view, by where their cards begin. */
    const rows = [...new Set([...spots].filter(([card, spot]) => seen(spot, card)).map(([, spot]) => Math.round(spot.y / 12)))].sort((a, b) => a - b);
    const step = Math.min(ROW_MS, SPREAD_MS / Math.max(1, rows.length - 1));
    const turn = (spot: Spot) => (rows.indexOf(Math.round(spot.y / 12)) * step + (spot.x / (width || 1)) * ACROSS_MS) * pace;
    for (const [card, spot] of spots) {
      const old = anew ? undefined : was.get(card);
      if (!old) {
        if (!seen(spot, card)) continue;
        /* In its row's turn while the board is still coming in. */
        const delay = coming ? Math.max(0, began + turn(spot) - now) : GLIDE_MS / 3;
        starts.set(card, now + delay);
        card.animate(
          [
            { opacity: 0, transform: "translateY(30px) scale(0.96)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: coming ? RISE_MS * pace : LATE_MS, delay, easing: SOFT, fill: "backwards" },
        );
        continue;
      }
      const dx = old.x - spot.x;
      const dy = old.y - spot.y;
      if (Math.abs(dx) + Math.abs(dy) < 3 || (!seen(spot, card) && !seen(old, card))) continue;
      /* Not to be seen yet: it comes in where it now belongs. */
      if ((starts.get(card) ?? 0) > now) continue;
      /* Added to the rise it may still be in, not in its place. */
      card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: GLIDE_MS, easing: EASE, composite: "add" });
    }
  };

  return {
    settle,
    /** The board may be seen from here on. */
    reveal(grid: HTMLElement | undefined, inRoom: string) {
      open = true;
      if (grid) settle(grid, inRoom, false);
      else room = undefined;
    },
  };
}
