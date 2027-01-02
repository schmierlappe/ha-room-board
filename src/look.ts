/**
 * How the board looks, chosen on the board itself: its theme, dark or light,
 * the themes somebody made, and the handful of options worth changing without
 * opening YAML.
 *
 * Kept in Home Assistant's user data, so it follows the person to every
 * screen; a screen can be given a look of its own, which stays in that
 * browser. The card's YAML is what both start from: nothing chosen here, and
 * the board is as the YAML has it.
 *
 * A theme is a recipe — an accent, three glows, a page colour for the night
 * and one for the day, and how strong the glow and how clear the glass — and
 * the colours the board reads are worked out of it, so that any recipe stays
 * readable in both modes.
 */
import { createSignal } from "solid-js";
import { inkOn, setDarkOverride, themeChanged } from "./theme";

export type Mode = "auto" | "dark" | "light";

export type Recipe = {
  id: string;
  name: string;
  accent: string;
  glows: [string, string, string];
  /** The page behind everything, at night and by day. */
  night: string;
  day: string;
  /** 0–100: how strong the glows are, and how much shows through the cards. */
  glow: number;
  glass: number;
};

export type Look = {
  theme?: string;
  mode?: Mode;
  themes?: Recipe[];
  settings?: Record<string, unknown>;
};
type ScreenLook = { theme?: string; mode?: Mode };

export const HA_THEME = "home_assistant";

/* Aurora and Forest are drawn by their own CSS (ha/themes.ts); their recipes
   here are for the gallery and to start a theme of one's own from. */
export const PRESETS: Recipe[] = [
  { id: "aurora", name: "Aurora", accent: "#8b7bff", glows: ["#7c5cff", "#1cc4ba", "#ff5caa"], night: "#0b0e1a", day: "#eef0f8", glow: 70, glass: 54 },
  { id: "forest", name: "Forest", accent: "#2fd39a", glows: ["#10b981", "#14a0aa", "#96d63c"], night: "#0c1d28", day: "#ecf5f1", glow: 55, glass: 52 },
  { id: "ocean", name: "Ocean", accent: "#38a8ff", glows: ["#1d7fe8", "#12c2d6", "#5468ff"], night: "#07141f", day: "#eaf3fa", glow: 62, glass: 54 },
  { id: "sunset", name: "Sunset", accent: "#ff8552", glows: ["#ff6a3d", "#c13fa8", "#ffb340"], night: "#1a0f16", day: "#faf1ec", glow: 60, glass: 52 },
  { id: "rose", name: "Rose", accent: "#f472b6", glows: ["#e0559b", "#8b5cf6", "#ff9a8b"], night: "#180e18", day: "#faf0f5", glow: 56, glass: 52 },
  { id: "ember", name: "Ember", accent: "#f0b84a", glows: ["#b8741a", "#8a3b1e", "#e8c15a"], night: "#15110b", day: "#f8f4ea", glow: 48, glass: 50 },
  { id: "graphite", name: "Graphite", accent: "#a9b4c6", glows: ["#55617a", "#3d4657", "#6b7690"], night: "#101216", day: "#f0f1f3", glow: 34, glass: 46 },
  { id: "midnight", name: "Midnight", accent: "#6ea8ff", glows: ["#1e3a8a", "#312e81", "#0e4a5c"], night: "#000000", day: "#f2f4f8", glow: 36, glass: 40 },
];

/* ---------- colour ---------- */

type Hsl = [number, number, number];
const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

function rgbOf(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16);
  return [n >> 16, (n >> 8) & 255, n & 255];
}
const hexOf = (rgb: number[]) => `#${rgb.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, "0")).join("")}`;

function toHsl(hex: string): Hsl {
  const [r, g, b] = rgbOf(hex).map((v) => v / 255) as [number, number, number];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  let h = (r - g) / d + 4;
  if (max === r) h = ((g - b) / d + 6) % 6;
  else if (max === g) h = (b - r) / d + 2;
  return [h * 60, s, l];
}

function fromHsl([h, s, l]: Hsl): string {
  const hue = ((h % 360) + 360) % 360;
  const a = s * Math.min(l, 1 - l);
  const part = (n: number) => {
    const k = (n + hue / 30) % 12;
    return 255 * (l - a * clamp(Math.min(k - 3, 9 - k), -1, 1));
  };
  return hexOf([part(0), part(8), part(4)]);
}

const mix = (a: string, b: string, share: number) => {
  const to = rgbOf(b);
  return hexOf(rgbOf(a).map((v, at) => v + (to[at]! - v) * share));
};
const alpha = (hex: string, a: number) => `rgba(${rgbOf(hex).join(", ")}, ${Number(clamp(a, 0, 1).toFixed(3))})`;

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((v) => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

/** The colour itself, made lighter or darker only as far as it takes to be
    seen on the page: a yellow accent goes ochre by day. */
function visible(color: string, page: string, dark: boolean): string {
  let [h, s, l] = toHsl(color);
  let out = color;
  for (let step = 0; step < 40 && contrast(out, page) < 3.2; step += 1) {
    l = clamp(l + (dark ? 0.02 : -0.02), 0, 1);
    out = fromHsl([h, s, l]);
  }
  return out;
}

/** What the board reads, out of a recipe. */
export function tokensOf(recipe: Recipe, dark: boolean): Record<string, string> {
  /* A night that is dark and a day that is light, whatever was picked. */
  const [h, s, l] = toHsl(dark ? recipe.night : recipe.day);
  const page = fromHsl([h, s, dark ? Math.min(l, 0.17) : Math.max(l, 0.88)]);
  const ink = dark ? mix("#f1f3fa", recipe.accent, 0.05) : mix("#12151f", recipe.accent, 0.1);
  const accent = visible(recipe.accent, page, dark);
  const solid = 1 - clamp(recipe.glass, 0, 90) / 100;
  const glow = clamp(recipe.glow, 0, 100) / 100;
  const popover = dark ? mix(page, "#ffffff", 0.055) : "#ffffff";
  return {
    "--background": page,
    "--foreground": ink,
    "--card": dark ? alpha(mix(page, "#ffffff", 0.07), solid) : alpha("#ffffff", solid + 0.06),
    "--popover": popover,
    "--popover-foreground": ink,
    "--border": alpha(dark ? "#ffffff" : ink, 0.1),
    "--primary": accent,
    "--primary-foreground": inkOn(accent),
    "--rb-glow-1": alpha(recipe.glows[0], glow),
    "--rb-glow-2": alpha(recipe.glows[1], glow * 0.72),
    "--rb-glow-3": alpha(recipe.glows[2], glow * 0.5),
  };
}

/** The rest of a theme, to go with an accent. */
export function fromAccent(accent: string): Pick<Recipe, "accent" | "glows" | "night" | "day"> {
  const [h, s] = toHsl(accent);
  const grey = s < 0.12;
  const sat = grey ? s : clamp(s, 0.45, 0.85);
  return {
    accent,
    glows: [fromHsl([h, sat, 0.55]), fromHsl([h - 70, sat * 0.85, 0.48]), fromHsl([h + 75, sat * 0.95, 0.62])],
    night: fromHsl([h - 15, grey ? 0.05 : 0.38, 0.07]),
    day: fromHsl([h, grey ? 0.05 : 0.42, 0.955]),
  };
}

export function surprise(): Pick<Recipe, "accent" | "glows" | "night" | "day" | "glow" | "glass"> {
  const between = (low: number, high: number) => low + Math.random() * (high - low);
  const base = fromAccent(fromHsl([between(0, 360), between(0.6, 0.95), between(0.58, 0.7)]));
  return { ...base, glow: Math.round(between(40, 80)), glass: Math.round(between(44, 62)) };
}

/* ---------- what is kept ---------- */

const [look, setLook] = createSignal<Look>({});
const [screen, setScreen] = createSignal<ScreenLook | undefined>();
/** The theme being made, shown on the board while it is. */
const [draft, setDraft] = createSignal<Recipe | undefined>();
const [configTheme, setConfigTheme] = createSignal("aurora");
const [saveFailed, setSaveFailed] = createSignal(false);
export { look, screen, draft, setDraft, saveFailed };

const HEX = /^#[0-9a-f]{6}$/i;
/** A recipe as it was saved, or nothing for one that is not whole. */
function readRecipe(value: unknown): Recipe | undefined {
  const r = value as Partial<Recipe> | undefined;
  const colours = [r?.accent, r?.night, r?.day, ...(Array.isArray(r?.glows) ? r.glows : [])];
  if (!r || typeof r.id !== "string" || colours.length !== 6 || !colours.every((c) => typeof c === "string" && HEX.test(c))) return undefined;
  return { ...(r as Recipe), name: String(r.name || "My theme"), glow: Number(r.glow) || 0, glass: Number(r.glass) || 0 };
}
function readLook(value: unknown): Look {
  const v = (value && typeof value === "object" ? value : {}) as Look;
  return {
    theme: typeof v.theme === "string" ? v.theme : undefined,
    mode: v.mode === "dark" || v.mode === "light" || v.mode === "auto" ? v.mode : undefined,
    themes: (Array.isArray(v.themes) ? v.themes : []).map(readRecipe).filter((r): r is Recipe => !!r),
    settings: v.settings && typeof v.settings === "object" ? v.settings : {},
  };
}

function recall(key: string): unknown {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return undefined;
  }
}
function remember(key: string, value: unknown): void {
  try {
    if (value === undefined) localStorage.removeItem(key);
    else localStorage.setItem(key, JSON.stringify(value));
  } catch {
    /* A browser that keeps nothing: the look lasts until the page reloads. */
  }
}

type Store = { key: string; read: () => Promise<unknown>; write: (value: Look) => Promise<unknown> };
let store: Store | undefined;
let loaded = false;
/** The board whose look is being asked for: one question at a time. */
let asking = "";
let waiting: ((was: Look) => Look)[] = [];

/** Starts keeping the look for a board. What this browser saw last shows at
    once, so a board does not flash in another theme while Home Assistant
    answers. */
export function connectLook(next: Store): void {
  if (store?.key === next.key) {
    store = next;
    if (loaded) return;
  } else {
    setDraft(undefined);
    waiting = [];
    loaded = false;
    store = next;
    setLook(readLook(recall(`${next.key}-seen`)));
    setScreen((recall(`${next.key}-screen`) as ScreenLook | null) ?? undefined);
  }
  void load(next);
}

async function load(from: Store): Promise<void> {
  if (asking === from.key) return;
  asking = from.key;
  try {
    let value = readLook(await from.read());
    if (store?.key !== from.key) return;
    loaded = true;
    const changes = waiting;
    waiting = [];
    for (const change of changes) value = change(value);
    show(value);
    if (changes.length) void write(value);
  } catch (error) {
    console.warn("room-board-card: could not read the look", error);
    if (store?.key === from.key && waiting.length) setSaveFailed(true);
  } finally {
    if (asking === from.key) asking = "";
  }
}

function show(value: Look): void {
  setLook(value);
  if (store) remember(`${store.key}-seen`, value);
}

async function write(value: Look): Promise<void> {
  try {
    await store?.write(value);
    setSaveFailed(false);
  } catch (error) {
    console.warn("room-board-card: could not save the look", error);
    setSaveFailed(true);
  }
}

/* Every change is a step from what was there, so one made before Home
   Assistant has answered is made to what it answers with, and does not
   overwrite the themes saved there. */
function change(step: (was: Look) => Look): void {
  show(step(look()));
  if (loaded) void write(look());
  else {
    waiting.push(step);
    if (store) void load(store);
  }
}

const saveScreen = (next: ScreenLook | undefined) => {
  setScreen(next);
  if (store) remember(`${store.key}-screen`, next);
};

/* ---------- choosing ---------- */

const named = (id: string) => (id === "home-assistant" ? HA_THEME : id === "green" ? "forest" : id);
export const themeId = () => {
  const id = named(screen()?.theme ?? look().theme ?? configTheme());
  return id === HA_THEME || recipeOf(id) ? id : "aurora";
};
export const mode = (): Mode => screen()?.mode ?? look().mode ?? "auto";
export const ownThemes = () => look().themes ?? [];
export const recipeOf = (id: string) => [...PRESETS, ...ownThemes()].find((recipe) => recipe.id === id);

export const chooseTheme = (theme: string) =>
  screen() ? saveScreen({ ...screen(), theme }) : change((was) => ({ ...was, theme }));
export const chooseMode = (next: Mode) =>
  screen() ? saveScreen({ ...screen(), mode: next }) : change((was) => ({ ...was, mode: next }));

/** This screen on its own, or back with the others. */
export const keepToScreen = (on: boolean) => saveScreen(on ? { theme: themeId(), mode: mode() } : undefined);

export function saveTheme(recipe: Recipe): void {
  change((was) => {
    const rest = was.themes ?? [];
    const known = rest.some((one) => one.id === recipe.id);
    return { ...was, themes: known ? rest.map((one) => (one.id === recipe.id ? recipe : one)) : [...rest, recipe] };
  });
  chooseTheme(recipe.id);
}
export function deleteTheme(id: string): void {
  const inUse = themeId() === id;
  change((was) => ({ ...was, theme: was.theme === id ? undefined : was.theme, themes: (was.themes ?? []).filter((one) => one.id !== id) }));
  if (inUse && screen()) saveScreen({ ...screen(), theme: undefined });
}

export const settings = () => look().settings ?? {};
export const setSetting = (key: string, value: unknown) =>
  change((was) => ({ ...was, settings: { ...was.settings, [key]: value } }));
export const resetSettings = () => change((was) => ({ ...was, settings: {} }));

/* ---------- drawing ---------- */

const TOKENS = Object.keys(tokensOf(PRESETS[0]!, true));

/** The theme the card's YAML names. */
export const setYamlTheme = (theme: unknown) => setConfigTheme(typeof theme === "string" && theme ? theme : "aurora");

/**
 * Puts the theme on the card. Before the board hears of it, every time: what
 * it paints itself with it reads off the card, and must find the new colours.
 */
export function paint(host: HTMLElement, homeDark: boolean): void {
  const making = draft();
  const id = making ? making.id : themeId();
  const own = id === HA_THEME;
  /* Home Assistant's theme comes in Home Assistant's own mode only. */
  const wanted = own ? "auto" : mode();
  const dark = wanted === "auto" ? homeDark : wanted === "dark";
  host.setAttribute("data-mode", dark ? "dark" : "light");
  host.setAttribute("data-theme", own ? HA_THEME : "aurora");
  host.toggleAttribute("data-forest", !making && id === "forest");
  const drawn = !making && (own || id === "aurora" || id === "forest");
  const tokens = drawn ? {} : tokensOf(making ?? recipeOf(id)!, dark);
  for (const name of TOKENS) {
    const value = (tokens as Record<string, string>)[name];
    if (value) host.style.setProperty(name, value);
    else host.style.removeProperty(name);
  }
  setDarkOverride(wanted === "auto" ? undefined : dark);
  themeChanged();
}
