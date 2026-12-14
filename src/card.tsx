/**
 * Room Board as a Home Assistant card: `custom:room-board-card`.
 *
 * Home Assistant gives the card its YAML (setConfig) and a new `hass` object on
 * every change. The board itself is the GlassHome widget's code, unchanged;
 * src/ha/sdk.tsx gives it the SDK it was written for, on `hass`.
 *
 * What the board changes by itself — the cards hidden in a room, their order
 * and sizes — is kept per Home Assistant user (frontend user data), so it
 * follows you from the desktop to the tablet and the phone. Everything else
 * is the card's YAML.
 */
/* First: the base styles the widgets were drawn with (Tailwind's preflight). */
import "./ha/preflight.css";
import { createSignal, ErrorBoundary, type JSX } from "solid-js";
import { render } from "solid-js/web";
import widget from "./room-board/index";
import { applyHass, hass, hasHass, type Hass } from "./ha/store";
import { WidgetContext } from "./ha/sdk";
import { cardCss } from "./ha/css";
import { setThemeHost } from "./theme";
import { addFont, AURORA_CSS, FOREST_CSS } from "./ha/themes";
/* The second card in this file: every TomTom route on one card. */
import "./routes-card";

const CARD_VERSION = "0.1.0";
/* For what the card loads beside itself (the channel logos, src/media-player/picons.ts),
   which falls back to this release's copy when the file is not next to the card. */
(globalThis as { __ROOM_BOARD_VERSION__?: string }).__ROOM_BOARD_VERSION__ = CARD_VERSION;

/** Room left under the board at the bottom of the screen. */
const BOTTOM_GAP_PX = 8;
/** How far the card may start from the status bar's edge and still be taken
    to sit right under it. */
const BLEED_SLACK_PX = 6;

/** The board's own changes to its config, kept per user. */
const USER_KEYS = ["hidden", "layout"] as const;

/**
 * This browser's own name for itself, kept in its local storage.
 *
 * Home Assistant's user data is per user, not per screen, so a phone, a tablet
 * and a wall display signed in as the same person shared one arrangement —
 * and what fits a phone does not fit a tablet. Each screen keeps its layout
 * under this id instead. Lost with the browser's storage, the screen simply
 * starts again from the shared layout.
 */
function deviceId(): string {
  const KEY = "ha-room-board-device";
  try {
    const found = localStorage.getItem(KEY);
    if (found) return found;
    const made =
      typeof crypto !== "undefined" && "randomUUID" in crypto
        ? crypto.randomUUID()
        : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
    localStorage.setItem(KEY, made);
    return made;
  } catch {
    /* No storage (a private window): one shared layout, as before. */
    return "";
  }
}


/* Home Assistant's theme, in the tokens the widgets read (src/theme.ts). The
   card is the theme root, so getComputedStyle on it resolves these. */
const HOST_CSS = `
:host {
  display: block;
  --default-font-family: "Geist Variable", var(--paper-font-body1_-_font-family, Roboto), system-ui, sans-serif;
  height: var(--room-board-height, var(--room-board-fit, calc(100vh - var(--header-height, 56px) - 16px)));
  min-height: 420px;
  --background: var(--card-background-color, var(--primary-background-color, #1c1c1c));
  --foreground: var(--primary-text-color, #e1e1e1);
  --popover: var(--card-background-color, var(--primary-background-color, #1c1c1c));
  --popover-foreground: var(--primary-text-color, #e1e1e1);
  --card: var(--ha-card-background, var(--card-background-color, var(--background)));
  --border: var(--divider-color, rgba(127, 127, 127, 0.2));
  --primary: var(--primary-color, #03a9f4);
  --primary-foreground: var(--text-primary-color, #fff);
}
.ha-rb-widget, .ha-rb-content { position: relative; width: 100%; height: 100%; box-sizing: border-box; }
.ha-rb-widget {
  border-radius: var(--ha-card-border-radius, 12px);
  overflow: hidden;
  color: var(--primary-text-color);
}
.ha-rb-empty {
  height: 100%; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 6px;
  color: var(--secondary-text-color); text-align: center;
}
.ha-rb-error { padding: 16px; color: var(--error-color, #db4437); }
${AURORA_CSS}
${FOREST_CSS}
/* Lite: for a slow screen (a wall display's small chip). Frosted glass
   re-blurs whatever is behind it on every frame anything there moves, and
   the looping animations keep the screen redrawing while nothing happens;
   measured with the CPU slowed to a wall display's, the idle board drew 20
   frames a second and kept the main thread a fifth busy. Without both it
   drew 60 and idled at 2%. Surfaces keep their tint; animations play once,
   so what appears still eases in. */
:host([data-lite]) *, :host([data-lite]) *::before, :host([data-lite]) *::after {
  backdrop-filter: none !important;
  -webkit-backdrop-filter: none !important;
  animation-iteration-count: 1 !important;
}
/* The aurora's glow: a screen-sized layer blurred by 18px and drifting for
   46 seconds a pass, the most expensive thing on the board. Held still and
   unblurred — its radial gradients are soft on their own. */
:host([data-lite]) .ha-rb-widget::before { animation: none !important; filter: none !important; }
/* Reads the safe-area insets for the card (--rb-safe-* stand in for them in
   a test page). */
.ha-rb-safe {
  position: absolute; visibility: hidden; pointer-events: none; width: 0; height: 0;
  padding-top: var(--rb-safe-top, env(safe-area-inset-top, 0px));
  padding-bottom: var(--rb-safe-bottom, env(safe-area-inset-bottom, 0px));
}
/* Under the status bar: square corners, the picture behind the bar, and the
   clock and the panel's heading below it. */
:host(:is([data-bleed], [data-screen])) .ha-rb-widget { border-radius: 0; }
:host([data-bleed]) .rb-scene { padding-top: calc(1rem + var(--rb-bleed-top, 0px)); }
/* On a phone the clock, date and temperature sit as high as they can: right
   under the status bar, the digits' own leading trimmed off. */
:host([data-bleed]) .rb-board[data-narrow="true"] .rb-scene { padding-top: calc(0.2rem + var(--rb-bleed-top, 0px)); }
:host(:is([data-bleed], [data-screen])) .rb-board[data-narrow="true"] .rb-clock-time { line-height: 0.9; }
/* With the status bar hidden, up into its strip: the clock on one side of
   the camera, the temperature on the other, kept clear of the screen's
   rounded corners. The photo band keeps the strip's height. */
:host([data-statusbar-hidden][data-bleed]) .rb-board[data-narrow="true"] .rb-scene { padding-top: 1.75rem; }
/* The photo band on a phone gains the status bar's height rather than
   losing it from what is under the clock. */
:host([data-bleed]) .rb-board[data-narrow="true"]:has(.rb-scene-photo) {
  grid-template-rows: calc(clamp(11rem, 28%, 16rem) + var(--rb-bleed-top, 0px)) 1fr;
}
:host([data-bleed]) .rb-board:not([data-narrow="true"]) .rb-panel { padding-top: calc(var(--rb-pad) + var(--rb-bleed-top, 0px)); }
`;

type Config = Record<string, unknown> & { type?: string; storage_key?: string; height?: string; theme?: string };

/* Where Auto remembers what it measured on this screen. Per browser, so the
   wall display and the phone that share a dashboard each keep their own. */
const PERF_KEY = "ha-room-board-perf";
function readPerf(): string {
  try {
    return localStorage.getItem(PERF_KEY) ?? "";
  } catch {
    return "";
  }
}
function writePerf(value: string): void {
  try {
    if (value) localStorage.setItem(PERF_KEY, value);
    else localStorage.removeItem(PERF_KEY);
  } catch {
    /* No storage: Auto measures again next time. */
  }
}
/* Chosen on this screen in the room's menu (Lite or Full), over Auto and
   over the card's own setting: the one wall display that is slow gets Lite
   without every screen sharing the dashboard getting it too. */
const SCREEN_KEY = "ha-room-board-perf-screen";
function readScreen(): "lite" | "full" | "" {
  try {
    const value = localStorage.getItem(SCREEN_KEY);
    return value === "lite" || value === "full" ? value : "";
  } catch {
    return "";
  }
}
function writeScreen(value: "lite" | "full" | ""): void {
  try {
    if (value) localStorage.setItem(SCREEN_KEY, value);
    else localStorage.removeItem(SCREEN_KEY);
  } catch {
    /* No storage: the choice lasts until the page reloads. */
  }
}
/** A median frame slower than this (about 35 fps) at rest is a slow screen. */
const SLOW_FRAME_MS = 28;

class RoomBoardCard extends HTMLElement {
  private readonly configSignal = createSignal<Config>({});
  private readonly overridesSignal = createSignal<Record<string, unknown>>({});
  private dispose?: () => void;
  private overridesLoaded = false;
  /** Whether this screen has saved a layout of its own. */
  private readonly ownLayoutSignal = createSignal(false);
  private readonly device = deviceId();
  /** Lite on this screen, for the board (the room picker), as the attribute is for the styles. */
  private readonly liteSignal = createSignal(false);
  private readonly screenSignal = createSignal<"lite" | "full" | "">(readScreen());
  private setLite(on: boolean): void {
    this.toggleAttribute("data-lite", on);
    this.liteSignal[1](on);
  }
  private chooseScreen(value: "lite" | "full" | ""): void {
    writeScreen(value);
    this.screenSignal[1](value);
    this.applyPerformance();
  }

  /** Each screen its own layout, unless the card says to share one. */
  private get perDevice(): boolean {
    return this.configSignal[0]().layout_per_device !== false && this.device !== "";
  }

  private get deviceKey(): string {
    return `${this.storageKey}-device-${this.device}`;
  }

  /** Where this card's own changes are kept: one per board, by its key. */
  private get storageKey(): string {
    const key = this.configSignal[0]().storage_key;
    return `ha-room-board${typeof key === "string" && key ? `-${key}` : ""}`;
  }

  setConfig(config: Config): void {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    this.configSignal[1]({ ...config });
    if (typeof config.height === "string") this.style.setProperty("--room-board-height", config.height);
    else this.style.removeProperty("--room-board-height");
    /* Aurora unless Home Assistant's own theme is asked for. */
    const theme = config.theme === "home_assistant" || config.theme === "home-assistant" ? "home_assistant" : "aurora";
    this.setAttribute("data-theme", theme);
    /* Forest is Aurora's glass and glow in greens, on a deep blue-green
       night: the same theme, another palette. */
    this.toggleAttribute("data-forest", config.theme === "forest" || config.theme === "green");
    /* The status bar hidden (the companion app's full screen): nothing of the
       system's is drawn at the top, so the clock may go up into that strip.
       A page cannot tell on its own — the safe area is the same either way. */
    this.toggleAttribute("data-statusbar-hidden", config.statusBar === "hidden" || config.statusBar === false);
    this.applyPerformance();
  }

  /* `performance`: lite, full, or auto (the default) — auto measures the
     frame rate once the board has settled and keeps the answer. */
  private perfTimer?: ReturnType<typeof setTimeout>;
  private slowOnce = false;
  private get perfMode(): string {
    const mode = this.configSignal[0]().performance;
    return mode === "lite" || mode === "full" ? mode : "auto";
  }

  private applyPerformance(): void {
    clearTimeout(this.perfTimer);
    const screen = this.screenSignal[0]();
    if (screen) {
      this.setLite(screen === "lite");
      return;
    }
    const mode = this.perfMode;
    if (mode !== "auto") {
      // Chosen outright; going back to Auto measures afresh.
      writePerf("");
      this.setLite(mode === "lite");
      return;
    }
    const remembered = readPerf();
    this.setLite(remembered === "lite");
    if (!remembered && this.isConnected) this.perfTimer = setTimeout(this.measure, 6000);
  }

  private readonly measure = () => {
    if (!this.isConnected || this.perfMode !== "auto") return;
    // A screen that is off draws no frames; ask again when it is on.
    if (document.visibilityState !== "visible") {
      this.perfTimer = setTimeout(this.measure, 15000);
      return;
    }
    const gaps: number[] = [];
    let last = performance.now();
    const end = last + 2000;
    const step = (now: number) => {
      gaps.push(now - last);
      last = now;
      if (now < end) requestAnimationFrame(step);
      else this.judge(gaps);
    };
    requestAnimationFrame(step);
  };

  private judge(gaps: number[]): void {
    if (gaps.length < 8 || document.visibilityState !== "visible") {
      this.perfTimer = setTimeout(this.measure, 15000);
      return;
    }
    const sorted = [...gaps].sort((a, b) => a - b);
    const slow = sorted[sorted.length >> 1] > SLOW_FRAME_MS;
    /* Slow once may be Home Assistant still loading around the card: slow
       twice, 20 seconds apart, is the screen. */
    if (slow && !this.slowOnce) {
      this.slowOnce = true;
      this.perfTimer = setTimeout(this.measure, 20000);
      return;
    }
    this.slowOnce = false;
    writePerf(slow ? "lite" : "full");
    if (this.perfMode === "auto" && !this.screenSignal[0]()) this.setLite(slow);
  }

  set hass(next: Hass) {
    /* Before the state: the board reads the theme's colours when the mode
       changes, and they must be the new mode's by then. */
    this.setAttribute("data-mode", next.themes?.darkMode === false ? "light" : "dark");
    applyHass(next);
    if (!this.overridesLoaded) {
      this.overridesLoaded = true;
      void this.loadOverrides();
    }
    this.mount();
  }

  /* The board fills the screen from where it starts down to the bottom:
     measured, as it may sit under Home Assistant's header or, in a kiosk
     view, at the very top. An explicit `height` in the config wins. */
  private readonly fit = () => {
    const viewport = window.visualViewport?.height ?? window.innerHeight;
    const { top: safeTop, bottom: safeBottom } = this.safeArea();
    /* Where the card would start without the bleed below. */
    const natural = Math.max(0, this.getBoundingClientRect().top + this.bleedTop);
    /* Right under the status bar, with nothing of Home Assistant's above it
       (a kiosk view on a phone): the card takes the status bar's strip as
       well, the picture running up behind it and the clock below it. */
    const bleed = safeTop > 0 && Math.abs(natural - safeTop) <= BLEED_SLACK_PX ? natural : 0;
    if (bleed !== this.bleedTop) {
      this.bleedTop = bleed;
      this.style.marginTop = bleed ? `${-bleed}px` : "";
      this.toggleAttribute("data-bleed", bleed > 0);
      this.style.setProperty("--rb-bleed-top", `${bleed}px`);
    }
    /* Down to the screen's edge where there is a home indicator to sit
       above (the bar keeps its words clear of it), a little short of it
       otherwise. */
    /* So does a card that starts at the very top of the screen (a kiosk
       view, the companion app in full screen): it is the whole screen, and
       the few pixels short left Home Assistant's background as a strip under
       it. */
    const atTop = natural - bleed <= BLEED_SLACK_PX;
    const gap = bleed > 0 || safeBottom > 0 || atTop ? 0 : BOTTOM_GAP_PX;
    this.toggleAttribute("data-screen", atTop);
    this.style.marginBottom = safeBottom > 0 ? `${-safeBottom}px` : "";
    this.style.setProperty("--room-board-fit", `${Math.max(420, Math.round(viewport - (natural - bleed) - gap))}px`);
  };
  private bleedTop = 0;

  /** The screen's safe-area insets (the status bar, the home indicator), as
      the page is given them. */
  private safeArea(): { top: number; bottom: number } {
    const root = this.shadowRoot;
    if (!root) return { top: 0, bottom: 0 };
    let probe = root.querySelector<HTMLElement>(".ha-rb-safe");
    if (!probe) {
      probe = document.createElement("div");
      probe.className = "ha-rb-safe";
      root.append(probe);
    }
    const style = getComputedStyle(probe);
    return { top: Number.parseFloat(style.paddingTop) || 0, bottom: Number.parseFloat(style.paddingBottom) || 0 };
  }
  private fitTimer?: ReturnType<typeof setTimeout>;

  private startFitting(): void {
    window.addEventListener("resize", this.fit);
    window.visualViewport?.addEventListener("resize", this.fit);
    requestAnimationFrame(this.fit);
    /* Again once Home Assistant's own layout (header, sidebar) has settled. */
    this.fitTimer = setTimeout(this.fit, 500);
  }

  private stopFitting(): void {
    window.removeEventListener("resize", this.fit);
    window.visualViewport?.removeEventListener("resize", this.fit);
    clearTimeout(this.fitTimer);
  }

  connectedCallback(): void {
    this.startFitting();
    this.applyPerformance();
    if (hasHass()) this.mount();
  }

  disconnectedCallback(): void {
    this.stopFitting();
    clearTimeout(this.perfTimer);
    this.dispose?.();
    this.dispose = undefined;
  }

  getCardSize(): number {
    return 12;
  }

  getGridOptions() {
    return { columns: "full", rows: 8, min_rows: 4 };
  }

  static getStubConfig() {
    return { rooms: [] };
  }

  private async readUserData(key: string): Promise<Record<string, unknown> | undefined> {
    const reply = await hass().connection.sendMessagePromise<{ value?: Record<string, unknown> | null }>({
      type: "frontend/get_user_data",
      key,
    });
    return reply?.value ?? undefined;
  }

  private writeUserData(key: string, value: Record<string, unknown> | null): void {
    void hass()
      .connection.sendMessagePromise({ type: "frontend/set_user_data", key, value })
      .catch((error) => console.warn("room-board-card: could not save the layout", error));
  }

  /* The screen's own layout where it has one, the shared one otherwise —
     which is where every screen starts, and what the board had before
     layouts were kept per screen. */
  private async loadOverrides(): Promise<void> {
    try {
      const own = this.perDevice ? await this.readUserData(this.deviceKey) : undefined;
      this.ownLayoutSignal[1](!!own);
      const value = own ?? (await this.readUserData(this.storageKey));
      this.overridesSignal[1](value ?? {});
    } catch (error) {
      console.warn("room-board-card: could not read the saved layout", error);
    }
  }

  private saveOverrides(config: Record<string, unknown>): void {
    const value: Record<string, unknown> = {};
    for (const key of USER_KEYS) if (key in config) value[key] = config[key];
    this.overridesSignal[1](value);
    if (this.perDevice) {
      this.ownLayoutSignal[1](true);
      this.writeUserData(this.deviceKey, value);
    } else {
      this.writeUserData(this.storageKey, value);
    }
  }

  /** Back to the shared layout: this screen's own is forgotten. */
  private resetDeviceLayout(): void {
    if (!this.perDevice) return;
    this.writeUserData(this.deviceKey, null);
    this.ownLayoutSignal[1](false);
    void this.loadOverrides();
  }

  /** This screen's layout becomes the one new screens start from. */
  private shareDeviceLayout(): void {
    this.writeUserData(this.storageKey, this.overridesSignal[0]());
  }

  private mount(): void {
    if (this.dispose || !this.isConnected) return;
    addFont();
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.replaceChildren();
    const style = document.createElement("style");
    style.textContent = HOST_CSS + cardCss();
    const holder = document.createElement("div");
    holder.style.height = "100%";
    root.append(style, holder);
    setThemeHost(this);

    const [config] = this.configSignal;
    const [overrides] = this.overridesSignal;
    const parsed = () => {
      const merged = { ...config(), ...overrides() };
      const result = widget.configSchema.safeParse(merged);
      if (!result.success) console.warn("room-board-card: config", result.error);
      return (result.success ? result.data : merged) as never;
    };
    const Board = widget.component;
    const context = {
      updateConfig: (next: Record<string, unknown>) => this.saveOverrides(next),
      layout: {
        perDevice: () => this.perDevice,
        own: () => this.ownLayoutSignal[0](),
        reset: () => this.resetDeviceLayout(),
        share: () => this.shareDeviceLayout(),
      },
      performance: {
        lite: () => this.liteSignal[0](),
        screen: () => this.screenSignal[0](),
        choose: (value: "lite" | "full" | "") => this.chooseScreen(value),
      },
      get storageKey() {
        return storageKey();
      },
    };
    const storageKey = () => this.storageKey;

    this.dispose = render(
      (): JSX.Element => (
        <WidgetContext.Provider value={context}>
          <ErrorBoundary fallback={(error) => <div class="ha-rb-error">Room Board: {String(error)}</div>}>
            <Board config={parsed()} />
          </ErrorBoundary>
        </WidgetContext.Provider>
      ),
      holder,
    );
  }
}

if (!customElements.get("room-board-card")) customElements.define("room-board-card", RoomBoardCard);

declare global {
  interface Window {
    customCards?: { type: string; name: string; description: string; preview?: boolean; documentationURL?: string }[];
  }
}

window.customCards ??= [];
window.customCards.push({
  type: "room-board-card",
  name: "Room Board",
  description: "A room at a glance: its photo and clock, and everything it measures and controls, for desktop, tablet and phone.",
  preview: false,
  documentationURL: "https://github.com/schmierlappe/ha-room-board",
});

console.info(
  `%c ROOM-BOARD-CARD %c ${CARD_VERSION} `,
  "color:#fff;background:#3a7bd5;font-weight:700;border-radius:3px 0 0 3px",
  "color:#3a7bd5;background:#fff;font-weight:700;border-radius:0 3px 3px 0",
);
