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
import { sidebarSwipe } from "./ha/kiosk";
import "./ha/preflight.css";
import { createMemo, createRenderEffect, createSignal, ErrorBoundary, untrack, type JSX } from "solid-js";
import { render } from "solid-js/web";
import widget from "./room-board/index";
import { applyHass, hass, hasHass, state as haState, type Hass } from "./ha/store";
import { connectLook, paint, setYamlTheme, settings } from "./look";
import { WidgetContext } from "./ha/sdk";
import { cardCss } from "./ha/css";
import { setThemeHost } from "./theme";
import { addFont, AURORA_CSS, FOREST_CSS, LITE_CSS } from "./ha/themes";
import { applyPerformance } from "./lite";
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
${LITE_CSS}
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
/* The picture band on a phone gains the status bar's height (styles.css,
   "the cards over the picture", adds --rb-bleed-top to its rows). */
:host([data-bleed]) .rb-board:not([data-narrow="true"]) .rb-panel { padding-top: calc(var(--rb-pad) + var(--rb-bleed-top, 0px)); }
`;

type Config = Record<string, unknown> & { type?: string; storage_key?: string; height?: string; theme?: string; performance?: string };


class RoomBoardCard extends HTMLElement {
  private readonly configSignal = createSignal<Config>({});
  private readonly overridesSignal = createSignal<Record<string, unknown>>({});
  private dispose?: () => void;
  private overridesLoaded = false;
  private readonly readySignal = createSignal(false);
  /** Home Assistant's dark mode, as last heard. */
  private homeDark?: boolean;
  /** Whether this screen has saved a layout of its own. */
  private readonly ownLayoutSignal = createSignal(false);
  private readonly device = deviceId();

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
    /* The theme to start from; the board's settings can choose another
       (src/look.ts). */
    setYamlTheme(config.theme);
    /* Light mode on a Shelly Wall Display and screens like it (src/lite.ts). */
    applyPerformance(config.performance, this);
  }

  set hass(next: Hass) {
    /* Before the state: the board reads the theme's colours when the mode
       changes, and they must be the new mode's by then. */
    const dark = next.themes?.darkMode !== false;
    if (dark !== this.homeDark) {
      this.homeDark = dark;
      if (this.dispose) untrack(() => paint(this, dark));
    }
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

  private stopSwipe?: () => void;

  connectedCallback(): void {
    this.startFitting();
    this.stopSwipe?.();
    this.stopSwipe = sidebarSwipe(this);
    if (hasHass()) this.mount();
  }

  disconnectedCallback(): void {
    this.stopFitting();
    this.stopSwipe?.();
    this.stopSwipe = undefined;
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
    } finally {
      this.readySignal[1](true);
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
    const lookKey = `${this.storageKey}-look`;
    connectLook({
      key: lookKey,
      read: () => this.readUserData(lookKey),
      write: (value) => hass().connection.sendMessagePromise({ type: "frontend/set_user_data", key: lookKey, value }),
    });

    const [config] = this.configSignal;
    const [overrides] = this.overridesSignal;
    const parse = () => {
      const merged = { ...config(), ...settings(), ...overrides() };
      const result = widget.configSchema.safeParse(merged);
      if (!result.success) console.warn("room-board-card: config", result.error);
      return (result.success ? result.data : merged) as never;
    };
    const Board = widget.component;
    const context = {
      updateConfig: (next: Record<string, unknown>) => this.saveOverrides(next),
      ready: () => this.readySignal[0](),
      layout: {
        perDevice: () => this.perDevice,
        own: () => this.ownLayoutSignal[0](),
        reset: () => this.resetDeviceLayout(),
        share: () => this.shareDeviceLayout(),
      },
      get storageKey() {
        return storageKey();
      },
    };
    const storageKey = () => this.storageKey;

    this.dispose = render((): JSX.Element => {
      /* The theme before the board, which reads its colours as it is made. */
      createRenderEffect(() => paint(this, haState.dark));
      /* Once per change: every read of a setting parsed them all again. */
      const parsed = createMemo(parse);
      return (
        <WidgetContext.Provider value={context}>
          <ErrorBoundary fallback={(error) => <div class="ha-rb-error">Room Board: {String(error)}</div>}>
            <Board config={parsed()} />
          </ErrorBoundary>
        </WidgetContext.Provider>
      );
    }, holder);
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
