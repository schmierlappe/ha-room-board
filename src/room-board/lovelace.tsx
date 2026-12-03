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
export function LovelaceCard(props: { config: CardConfig }) {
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

  return (
    <div class="rb-lovelace">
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
