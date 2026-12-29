/**
 * The light mode, for screens that can't keep up with the full board: a
 * Shelly Wall Display (an Android 8 WebView on a small quad-core) draws the
 * frosted glass, the drifting glows and the sky's particles a frame at a
 * time and stutters on every touch, where an iPhone does them all at once.
 *
 * Light mode keeps everything on the board and only drops what is costly
 * to draw: no blur behind the glass, nothing moving on its own, a still sky.
 *
 * Each screen can set it for itself in the board's settings (kept in that
 * browser), which wins over `performance` in the card's config: `auto` (the
 * default) turns it on for a Shelly display or another weak Android screen,
 * `lite` always, `full` never. `?rb_lite=1` (or `0`) in the address sets
 * this screen's choice too.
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

const KEY = "ha-room-board-lite";

function stored(): boolean | undefined {
  try {
    const value = localStorage.getItem(KEY);
    return value === null ? undefined : value === "1";
  } catch {
    return undefined;
  }
}

function store(on: boolean | undefined): void {
  try {
    if (on === undefined) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, on ? "1" : "0");
  } catch {
    /* A browser that keeps nothing: the choice lasts until the page reloads. */
  }
}

const [lite, setLite] = createSignal(false);
/** This screen's own choice: on, off, or undefined to leave it to the config. */
const [choice, setChoice] = createSignal<boolean | undefined>(stored());
export { lite, choice as liteChoice };

let mode: unknown;
const hosts = new Set<HTMLElement>();

function update(): boolean {
  const own = choice();
  const on = own ?? (mode === "lite" ? true : mode === "full" ? false : weakScreen());
  setLite(on);
  for (const host of hosts) host.toggleAttribute("data-lite", on);
  return on;
}

/** Works out the mode from the config's `performance` and this screen's own
    choice, marks the card with it and returns it. */
export function applyPerformance(next: unknown, host?: HTMLElement): boolean {
  mode = next;
  if (host) hosts.add(host);
  const asked = fromAddress();
  if (asked !== undefined && asked !== choice()) {
    store(asked);
    setChoice(asked);
  }
  return update();
}

/** This screen's own choice, from the settings; undefined goes back to the
    config's (and finding a weak screen by itself). */
export function chooseLite(on: boolean | undefined): void {
  store(on);
  setChoice(on);
  update();
}
