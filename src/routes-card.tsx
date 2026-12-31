/**
 * Every TomTom route on one card: `custom:room-routes-card`.
 *
 * (Not tomtom-card: the TomTom integration registers that name for its own card.)
 *
 * The Room Board's Routes card on a card of its own, for any dashboard: the
 * worst of the routes as the headline and each destination with its way
 * there and back. A tap opens the routes overlay — the same summary on top,
 * then each route with its map, its numbers and its last 24 hours.
 *
 * Landscape (the headline beside the routes) where the card is wide — a
 * tablet or a desktop — and portrait (the headline above them) on a phone.
 *
 *   type: custom:room-routes-card
 *   title: Commute           # optional, "Routes"
 *   area: office             # optional: only the routes of this area
 *   routes: [Work, Gym]      # optional: only these, in this order
 *   layout: auto             # auto | landscape | portrait
 *   routePlaces: ["Gym=49.41,8.69"]   # map ends with no zone, as on the board
 *   routeRoads: false        # draw the road (asks router.project-osrm.org)
 *   routeLead: Work          # the place shown large by default
 *   routeDays: ["Wiesloch=thu"]       # a place only on these weekdays (it leads then)
 *   theme: aurora            # aurora | forest | home_assistant
 */
import { createMemo, createSignal, ErrorBoundary, onCleanup, onMount, Show, type JSX } from "solid-js";
import { render } from "solid-js/web";
import { Icon } from "@glasshome/widget-sdk";
import { applyHass, hasHass, type Hass } from "./ha/store";
import { WidgetContext } from "./ha/sdk";
import { cardCss } from "./ha/css";
import { addFont, AURORA_CSS, FOREST_CSS } from "./ha/themes";
import { allRoutes, RoutesPanel, RoutesSummary, type Route } from "./room-board/route";
import { useZones } from "./room-board/people";

type TomTomConfig = {
  title?: string;
  area?: string;
  routes?: string[];
  layout?: "auto" | "landscape" | "portrait";
  routePlaces?: string[];
  routeRoads?: boolean;
  routeLead?: string;
  routeDays?: string[];
  theme?: string;
};

const HOST_CSS = `
:host {
  display: block;
  --default-font-family: "Geist Variable", var(--paper-font-body1_-_font-family, Roboto), system-ui, sans-serif;
  --background: var(--card-background-color, var(--primary-background-color, #1c1c1c));
  --foreground: var(--primary-text-color, #e1e1e1);
  --card: var(--ha-card-background, var(--card-background-color, var(--background)));
  --border: var(--divider-color, rgba(127, 127, 127, 0.2));
  --primary: var(--primary-color, #03a9f4);
  --primary-foreground: var(--text-primary-color, #fff);
}
.ha-rb-widget { position: relative; overflow: hidden; border-radius: var(--ha-card-border-radius, 12px); }
:host(:not([data-theme="aurora"])) .ha-rb-widget { background: var(--card); box-shadow: var(--ha-card-box-shadow, none); border: var(--ha-card-border-width, 1px) solid var(--ha-card-border-color, var(--border)); }
/* The board's colour tokens, from the host's: the board reads them off the
   theme with themeVars, this card simply inherits them. */
.tt-root {
  color-scheme: light dark;
  --rb-fg: var(--foreground);
  --rb-card: var(--card);
  --rb-page: var(--background);
  --rb-border: var(--border);
  --rb-primary: var(--primary);
  --rb-ink: var(--rb-fg, #e8ecf4);
  --rb-dim: color-mix(in srgb, var(--rb-ink) 58%, transparent);
  --rb-surface: color-mix(in srgb, var(--rb-ink) 5%, transparent);
  --rb-edge: color-mix(in srgb, var(--rb-border, var(--rb-ink)) 12%, transparent);
  --rb-radius: 1.35rem;
  color: var(--rb-ink);
  font-family: var(--default-font-family);
}
:host([data-mode="light"]) .tt-root { color-scheme: light; }
:host([data-mode="dark"]) .tt-root { color-scheme: dark; }
.tt-root > .rb-rsum { border-radius: inherit; background: transparent; box-shadow: none; padding: 1rem; }
.tt-root > .rb-rsum[data-layout="landscape"] { padding: 1.1rem 1.2rem; }
.tt-empty { display: flex; align-items: center; gap: 0.6rem; padding: 1rem; color: var(--rb-dim); font-size: 0.9rem; }

/* The overlay over the whole screen: a sheet up from the bottom on a phone,
   a window in the middle on anything wider. */
.tt-overlay { position: fixed; inset: 0; z-index: 9999; display: flex; align-items: flex-end; justify-content: center; }
.tt-overlay > .rb-overlay-scrim { position: absolute; inset: 0; background: rgb(6 8 14 / 0.55); -webkit-backdrop-filter: blur(6px); backdrop-filter: blur(6px); border-radius: 0; }
.tt-overlay > .rb-sheet {
  width: 100%;
  max-width: 100%;
  height: calc(100% - env(safe-area-inset-top, 0px) - 2.5rem);
  border-radius: var(--rb-radius) var(--rb-radius) 0 0;
  box-shadow: 0 -20px 60px -20px rgb(0 0 0 / 0.7);
  animation: tt-up 0.34s cubic-bezier(0.16, 0.84, 0.24, 1);
}
.tt-overlay .rb-sheet-body { padding-bottom: calc(1.2rem + env(safe-area-inset-bottom, 0px)); }
@media (min-width: 640px) {
  .tt-overlay { align-items: center; padding: 1.5rem; }
  .tt-overlay > .rb-sheet { width: min(56rem, 100%); height: min(92vh, 64rem); border-radius: var(--rb-radius); animation-name: tt-in; }
}
@keyframes tt-up { from { transform: translateY(6%); opacity: 0; } to { transform: none; opacity: 1; } }
@keyframes tt-in { from { transform: scale(0.97); opacity: 0; } to { transform: none; opacity: 1; } }
`;

const nameKey = (name: string) => name.normalize("NFD").replace(/[̀-ͯ]/g, "").toLowerCase().trim();

/** The routes the card asks for: all, an area's, or those named, in that order. */
function chosen(config: TomTomConfig): Route[] {
  const found = allRoutes(config.area || undefined);
  const names = (config.routes ?? []).map((name) => nameKey(String(name)));
  if (!names.length) return found;
  return found
    .filter((route) => names.includes(nameKey(route.name)))
    .sort((a, b) => names.indexOf(nameKey(a.name)) - names.indexOf(nameKey(b.name)) || Number(a.back) - Number(b.back));
}

function TomTomView(props: { config: TomTomConfig }) {
  const routes = createMemo(() => chosen(props.config));
  const zones = useZones();
  const [open, setOpen] = createSignal(false);
  const close = () => setOpen(false);
  const onKey = (event: KeyboardEvent) => {
    if (event.key === "Escape" && open()) close();
  };
  onMount(() => window.addEventListener("keydown", onKey));
  onCleanup(() => window.removeEventListener("keydown", onKey));
  const title = () => props.config.title || "Routes";

  return (
    <div class="ha-rb-widget tt-root">
      <Show
        when={routes().length}
        fallback={
          <div class="tt-empty">
            <Icon icon="mdi:map-marker-off-outline" width="20" />
            <span>No TomTom routes{props.config.area || props.config.routes?.length ? " match this card" : " found"}.</span>
          </div>
        }
      >
        <RoutesSummary routes={routes()} title={title()} layout={props.config.layout} lead={props.config.routeLead} days={props.config.routeDays} onOpen={() => setOpen(true)} />
      </Show>

      <Show when={open() && routes().length}>
        <div class="tt-overlay" role="dialog" aria-modal="true" aria-label={title()}>
          <button type="button" class="rb-overlay-scrim" tabIndex={-1} aria-label="Close" onClick={close} />
          <section class="rb-sheet" data-panel="routes">
            <header class="rb-sheet-head">
              <button class="rb-sheet-back" aria-label="Close" onClick={close}>
                <Icon icon="mdi:arrow-left" width="18" />
              </button>
              <h2 class="rb-sheet-title rb-truncate">{title()}</h2>
            </header>
            <div class="rb-sheet-body">
              <RoutesSummary routes={routes()} title={title()} layout={props.config.layout} lead={props.config.routeLead} days={props.config.routeDays} inPanel />
              <RoutesPanel
                routes={routes()}
                zones={zones()}
                places={props.config.routePlaces ?? []}
                roads={props.config.routeRoads === true}
              />
            </div>
          </section>
        </div>
      </Show>
    </div>
  );
}

class TomTomCard extends HTMLElement {
  private readonly configSignal = createSignal<TomTomConfig>({});
  private dispose?: () => void;

  setConfig(config: TomTomConfig): void {
    if (!config || typeof config !== "object") throw new Error("Invalid configuration");
    if (config.routes !== undefined && !Array.isArray(config.routes)) throw new Error("routes: a list of route names");
    this.configSignal[1]({ ...config });
    const theme = config.theme === "home_assistant" || config.theme === "home-assistant" ? "home_assistant" : "aurora";
    this.setAttribute("data-theme", theme);
    this.toggleAttribute("data-forest", config.theme === "forest" || config.theme === "green");
  }

  set hass(next: Hass) {
    this.setAttribute("data-mode", next.themes?.darkMode === false ? "light" : "dark");
    applyHass(next);
    this.mount();
  }

  connectedCallback(): void {
    if (hasHass()) this.mount();
  }

  disconnectedCallback(): void {
    this.dispose?.();
    this.dispose = undefined;
  }

  getCardSize(): number {
    return 3 + Math.ceil(chosen(this.configSignal[0]()).length / 2) * 2;
  }

  /* The whole width of a section: landscape on a tablet or a desktop. */
  getGridOptions() {
    return { columns: 12, rows: "auto", min_columns: 6 };
  }

  static getStubConfig() {
    return { title: "Routes" };
  }

  private mount(): void {
    if (this.dispose || !this.isConnected) return;
    addFont();
    const root = this.shadowRoot ?? this.attachShadow({ mode: "open" });
    root.replaceChildren();
    const style = document.createElement("style");
    style.textContent = HOST_CSS + AURORA_CSS + FOREST_CSS + cardCss();
    const holder = document.createElement("div");
    root.append(style, holder);
    const [config] = this.configSignal;
    /* Nothing of the card's is saved: the overlay's map and chart only read. */
    const context = {
      updateConfig: () => {},
      storageKey: "room-routes-card",
    };
    this.dispose = render(
      (): JSX.Element => (
        <WidgetContext.Provider value={context}>
          <ErrorBoundary fallback={(error) => <div class="ha-rb-error">TomTom card: {String(error)}</div>}>
            <TomTomView config={config()} />
          </ErrorBoundary>
        </WidgetContext.Provider>
      ),
      holder,
    );
  }
}

if (!customElements.get("room-routes-card")) customElements.define("room-routes-card", TomTomCard);

window.customCards ??= [];
window.customCards.push({
  type: "room-routes-card",
  name: "Room Board routes",
  description: "Every TomTom route on one card: the worst first, each destination there and back; tap for maps and history.",
  preview: false,
  documentationURL: "https://github.com/schmierlappe/ha-room-board#room-routes-card",
});
