/**
 * The light mode, for screens that can't keep up with the full board: a
 * Shelly Wall Display (an Android 8 WebView on a small quad-core) draws the
 * frosted glass, the drifting glows and the sky's particles a frame at a
 * time and stutters on every touch, where an iPhone does them all at once.
 *
 * Light mode keeps everything on the board and only drops what is costly
 * to draw: no blur behind the glass, nothing moving on its own, a still sky.
 *
 * `performance` in the card's config: `auto` (the default) turns it on for a
 * Shelly display or another weak Android screen, `lite` always, `full`
 * never. `?rb_lite=1` (or `0`) in the address overrides both, for a test.
 */
import { createSignal } from "solid-js";

export type Performance = "auto" | "lite" | "full";

/** A Shelly Wall Display, or an Android screen as weak as one. */
export function weakScreen(): boolean {
  if (typeof navigator === "undefined") return false;
  const ua = navigator.userAgent ?? "";
  if (/shelly/i.test(ua)) return true;
  if (!/Android/i.test(ua)) return false;
  const version = Number(/Android (\d+)/i.exec(ua)?.[1] ?? 99);
  const memory = (navigator as Navigator & { deviceMemory?: number }).deviceMemory;
  const cores = navigator.hardwareConcurrency ?? 0;
  return version <= 9 || (memory !== undefined && memory <= 2) || (cores > 0 && cores <= 4);
}

function fromAddress(): boolean | undefined {
  try {
    const value = new URLSearchParams(location.search).get("rb_lite");
    return value === null ? undefined : value !== "0" && value !== "false";
  } catch {
    return undefined;
  }
}

const [lite, setLite] = createSignal(false);
export { lite };

/** Works out the mode from the config's `performance` and returns it. */
export function applyPerformance(mode: unknown): boolean {
  const on = fromAddress() ?? (mode === "lite" ? true : mode === "full" ? false : weakScreen());
  setLite(on);
  return on;
}
