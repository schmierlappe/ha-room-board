import { createEffect, createSignal, on, onCleanup, Show } from "solid-js";
import { Icon } from "@glasshome/widget-sdk";
import { liveHass } from "../ha/store";

type CardConfig = Record<string, unknown> & { type?: string };
type LovelaceElement = HTMLElement & { hass?: unknown; setConfig?: (config: CardConfig) => void };

/** Whether a custom card (`custom:tomtom-card`) is loaded on this page. */
export const hasCustomCard = (type: string) => !!customElements.get(type.replace(/^custom:/, ""));

/**
 * Any Lovelace card, inside the board: made by Home Assistant's own card
 * helpers where they are there (the dashboard), by its element otherwise,
 * and given every new `hass`. The routes overlay is the TomTom integration's
 * own card this way.
 */
/* Into the card's own shadow root: the card itself and its ha-card without
   a background, border or shadow of their own, so it sits on the overlay. */
const SEE_THROUGH = `:host, ha-card, ha-card > .card, .card-container, .container {
  background: transparent !important;
  background-color: transparent !important;
  box-shadow: none !important;
  border: none !important;
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
}`;

/** Card and every card inside it (a stack), down through their open shadow roots. */
function seeThrough(element: Element, depth = 0): void {
  if (depth > 4) return;
  const root = element.shadowRoot;
  if (!root) return;
  if (!root.querySelector("style[data-rb-see-through]")) {
    const style = document.createElement("style");
    style.dataset.rbSeeThrough = "";
    style.textContent = SEE_THROUGH;
    root.append(style);
  }
  for (const child of root.querySelectorAll("*")) if (child.shadowRoot && child.localName.includes("-")) seeThrough(child, depth + 1);
}

export function LovelaceCard(props: { config: CardConfig; transparent?: boolean }) {
  let host!: HTMLDivElement;
  const [card, setCard] = createSignal<LovelaceElement>();
  const [error, setError] = createSignal<string>();
  /* Home Assistant asks for the card again once a custom card it could not
     make yet has loaded. */
  const [version, setVersion] = createSignal(0);
  const rebuild = (event: Event) => {
    event.stopPropagation();
    setVersion((n) => n + 1);
  };
  let disposed = false;
  onCleanup(() => (disposed = true));

  createEffect(
    on(
      () => [JSON.stringify(props.config), version()],
      async () => {
        setError(undefined);
        const config = props.config;
        const type = String(config.type ?? "");
        try {
          let element: LovelaceElement;
          const helpers = await (window as any).loadCardHelpers?.();
          if (helpers?.createCardElement) {
            element = helpers.createCardElement(config);
          } else {
            const tag = type.startsWith("custom:") ? type.slice(7) : `hui-${type}-card`;
            await Promise.race([
              customElements.whenDefined(tag),
              new Promise((_, fail) => setTimeout(() => fail(new Error(`${type} is not loaded`)), 8000)),
            ]);
            element = document.createElement(tag) as LovelaceElement;
            element.setConfig?.(config);
          }
          if (disposed) return;
          element.hass = liveHass();
          host.replaceChildren(element);
          setCard(element);
        } catch (failure) {
          if (!disposed) setError(failure instanceof Error ? failure.message : String(failure));
        }
      },
    ),
  );
  createEffect(() => {
    const element = card();
    const next = liveHass();
    if (element && next) element.hass = next;
  });
  /* A card draws its shadow root when it first gets hass, and may redraw
     it: made see-through then, and again whenever it changes. */
  createEffect(() => {
    const element = card();
    if (!element || !props.transparent) return;
    const apply = () => seeThrough(element);
    apply();
    const timers = [100, 500, 1500].map((ms) => setTimeout(apply, ms));
    const watch = new MutationObserver(apply);
    if (element.shadowRoot) watch.observe(element.shadowRoot, { childList: true, subtree: true });
    else watch.observe(element, { childList: true });
    onCleanup(() => {
      timers.forEach(clearTimeout);
      watch.disconnect();
    });
  });

  return (
    <div class="rb-lovelace" data-transparent={props.transparent === true}>
      <div ref={host} class="rb-lovelace-host" on:ll-rebuild={rebuild} />
      <Show when={error()}>
        <p class="rb-lovelace-error">
          <Icon icon="mdi:alert-circle-outline" width="18" />
          {error()}
        </p>
      </Show>
    </div>
  );
}
