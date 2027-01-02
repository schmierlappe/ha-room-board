import { lite } from "../lite";

/**
 * How the cards come onto the board when the page loads.
 *
 * The board waits, unseen, until it knows its size and this screen's saved
 * layout — drawn before, it showed the tablet's layout on a phone for a
 * moment and then jumped. Then the cards rise into place one after another,
 * from the top left. One that turns up later (the servers take a second or
 * two to be read) fades in, and the ones it pushes along glide to their new
 * place. Only transform and opacity move, which the browser does off the
 * main thread; nothing moves in the light mode or with reduced motion.
 */

const RISE_MS = 460;
const GLIDE_MS = 420;
/** The last card starts this long after the first. */
const SPREAD_MS = 340;
const EASE = "cubic-bezier(0.22, 1, 0.36, 1)";

type Spot = { x: number; y: number };

export const still = () =>
  lite() || typeof Element.prototype.animate !== "function" || matchMedia("(prefers-reduced-motion: reduce)").matches;

export function createEntrance() {
  let open = false;
  let room: string | undefined;
  let width = 0;
  let spots = new Map<HTMLElement, Spot>();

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
    /* Another room, another width or arranging: the cards are simply there. */
    if (quiet || (!first && (!sameRoom || !sameWidth))) return;

    const top = grid.scrollTop;
    const height = grid.clientHeight || innerHeight;
    const seen = (spot: Spot, card: HTMLElement) => spot.y + card.offsetHeight > top && spot.y < top + height;
    for (const [card, spot] of spots) {
      const old = was.get(card);
      if (!old) {
        if (!seen(spot, card)) continue;
        const along = Math.min(1, ((spot.y - top) / height) * 0.75 + (spot.x / (width || 1)) * 0.25);
        card.animate(
          [
            { opacity: 0, transform: "translateY(18px) scale(0.975)" },
            { opacity: 1, transform: "none" },
          ],
          { duration: RISE_MS, delay: first ? Math.max(0, along) * SPREAD_MS : GLIDE_MS / 3, easing: EASE, fill: "backwards" },
        );
        continue;
      }
      const dx = old.x - spot.x;
      const dy = old.y - spot.y;
      if (Math.abs(dx) + Math.abs(dy) < 3 || (!seen(spot, card) && !seen(old, card))) continue;
      card.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: "none" }], { duration: GLIDE_MS, easing: EASE });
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
