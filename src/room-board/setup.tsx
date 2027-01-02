import { For, Show, createMemo, createSignal } from "solid-js";
import { Icon } from "@glasshome/widget-sdk";
import type { EntityView } from "@glasshome/widget-sdk";
import { kindOf } from "./openings";
import { isPollenSensor, isWarningSensor } from "./dwd";
import { looksLikePlex } from "./plex";
import { looksLikeTeamTracker } from "./sport";
import { looksLikeWaste } from "./waste";
import { numeric, safeIcon } from "./util";

/** Why the board draws no card for a sensor, or nothing when it does. */
function skipReason(entity: EntityView, onCards: ReadonlySet<string>): string {
  if (entity.domain !== "sensor") return "";
  if (entity.entityCategory) return `Not on the board: marked ${entity.entityCategory} in Home Assistant`;
  if (entity.isHidden) return "Not on the board: hidden in Home Assistant";
  /* Drawn on a card of its own — Plex, a match, the bins, the weather
     service's warnings and pollen, a washer: there a text state is what is
     shown, not a reading without a number. */
  if (
    onCards.has(entity.id) ||
    looksLikePlex(entity) ||
    looksLikeTeamTracker(entity) ||
    looksLikeWaste(entity) ||
    isWarningSensor(entity) ||
    isPollenSensor(entity)
  )
    return "";
  if (numeric(entity) === undefined)
    return `Not on the board: no number right now (${entity.state || "empty"})`;
  return "";
}
import { Keyed } from "./keyed";

/** What each domain is called and what it looks like in the list. */
const DOMAINS: Record<string, { label: string; icon: string }> = {
  sensor: { label: "Sensors", icon: "mdi:gauge" },
  binary_sensor: { label: "Detectors", icon: "mdi:motion-sensor" },
  light: { label: "Lights", icon: "mdi:lightbulb-outline" },
  switch: { label: "Switches", icon: "mdi:toggle-switch-outline" },
  media_player: { label: "Media players", icon: "mdi:speaker" },
  climate: { label: "Climate", icon: "mdi:thermostat" },
  vacuum: { label: "Vacuums", icon: "mdi:robot-vacuum" },
  cover: { label: "Covers", icon: "mdi:window-shutter" },
  scene: { label: "Scenes", icon: "mdi:palette-outline" },
  button: { label: "Buttons", icon: "mdi:gesture-tap-button" },
  fan: { label: "Fans", icon: "mdi:fan" },
  lock: { label: "Locks", icon: "mdi:lock-outline" },
  todo: { label: "Lists", icon: "mdi:format-list-checks" },
};

const domainOf = (domain: string) =>
  DOMAINS[domain] ?? { label: domain.replaceAll("_", " "), icon: "mdi:shape-outline" };

/**
 * Binary sensors, split by what they actually watch.
 *
 * "Detectors" as one heading put the front door, the leak sensor and the
 * hallway motion in the same bucket — and now that doors and windows have a
 * card of their own, the menu is where you choose which of them it counts.
 * The device class already says which is which.
 */
const BINARY_GROUPS: { id: string; label: string; icon: string; classes: string[] }[] = [
  {
    id: "binary_sensor:opening",
    label: "Doors & windows",
    icon: "mdi:door-open",
    classes: ["door", "window", "garage_door", "opening"],
  },
  {
    id: "binary_sensor:motion",
    label: "Motion",
    icon: "mdi:motion-sensor",
    classes: ["motion", "occupancy", "presence"],
  },
  {
    id: "binary_sensor:safety",
    label: "Safety",
    icon: "mdi:smoke-detector-variant",
    classes: ["smoke", "gas", "carbon_monoxide", "moisture", "problem", "safety"],
  },
];

/** Which bucket an entity belongs to — its domain, or a finer one for
 *  binary sensors. */
function groupOf(entity: EntityView): { id: string; label: string; icon: string } {
  /* A team followed with TeamTracker is a sensor, but a match card, not a
     reading. */
  if (looksLikeTeamTracker(entity)) return { id: "sport", label: "Sports", icon: "mdi:soccer" };
  if (entity.domain === "binary_sensor") {
    /* Asked of the card's own reader, so a sensor the card counts as a window
       is filed under windows here — including the ones that carry no device
       class and are recognised by name. */
    if (kindOf(entity)) {
      const opening = BINARY_GROUPS[0]!;
      return { id: opening.id, label: opening.label, icon: opening.icon };
    }
    const match = BINARY_GROUPS.find((group) =>
      group.classes.includes(entity.deviceClass ?? ""),
    );
    if (match) return { id: match.id, label: match.label, icon: match.icon };
  }
  return { id: entity.domain, ...domainOf(entity.domain) };
}

/**
 * What this room shows.
 *
 * An area can hold eighty entities and a board has space for a dozen, so the
 * choice has to be somewhere: a tab of its own in the settings, as it is a
 * question about the room, not about the board. The list is
 * everything the area holds, grouped the way Home Assistant groups it, with
 * one switch each.
 *
 * Hidden ids are kept in the widget's own config, so the choice follows the
 * dashboard rather than the browser it was made in.
 */
export function SetupPanel(props: {
  entities: EntityView[];
  /** Sensors the board draws on cards of their own (a washer's state). */
  onCards?: ReadonlySet<string>;
  /** What is off here, by itself or with its card (shown.ts). */
  off: ReadonlySet<string>;
  /** Cards not made of the room's entities, a switch each. */
  cards: { key: string; name: string; icon: string; on: boolean; note: string }[];
  onSwitch: (entities: string[], cards: string[], on: boolean) => void;
}) {
  const [filter, setFilter] = createSignal("");
  const onCards = () => props.onCards ?? new Set<string>();

  const isShown = (id: string) => !props.off.has(id);

  const matching = createMemo(() => {
    const needle = filter().trim().toLowerCase();
    if (!needle) return props.entities;
    return props.entities.filter((entity) =>
      `${entity.friendlyName ?? ""} ${entity.id}`.toLowerCase().includes(needle),
    );
  });

  const matchingCards = createMemo(() => {
    const needle = filter().trim().toLowerCase();
    return needle ? props.cards.filter((card) => card.name.toLowerCase().includes(needle)) : props.cards;
  });
  /* What either button would change: with a filter, only what it finds. */
  const anyOn = () => matching().some((entity) => isShown(entity.id)) || matchingCards().some((card) => card.on);
  const anyOff = () => matching().some((entity) => !isShown(entity.id)) || matchingCards().some((card) => !card.on);
  const switchAll = (on: boolean) =>
    props.onSwitch(
      matching().map((entity) => entity.id),
      matchingCards().map((card) => card.key),
      on,
    );

  /* Grouped by what a thing is, in the order the groups are worth reading —
     the ones the board can actually draw a card for first. */
  const groups = createMemo(() => {
    const order = [
      "sensor",
      "binary_sensor:opening",
      "binary_sensor:motion",
      "binary_sensor:safety",
      ...Object.keys(DOMAINS).filter((id) => id !== "sensor"),
    ];
    const buckets = new Map<string, { label: string; icon: string; list: EntityView[] }>();

    for (const entity of matching()) {
      const group = groupOf(entity);
      const bucket = buckets.get(group.id) ?? { label: group.label, icon: group.icon, list: [] };
      bucket.list.push(entity);
      buckets.set(group.id, bucket);
    }
    for (const bucket of buckets.values()) {
      bucket.list.sort((a, b) => (a.friendlyName ?? a.id).localeCompare(b.friendlyName ?? b.id));
    }

    return [...buckets.entries()]
      .map(([id, bucket]) => ({
        domain: id,
        label: bucket.label,
        icon: bucket.icon,
        list: bucket.list,
      }))
      .sort((a, b) => {
        const left = order.indexOf(a.domain);
        const right = order.indexOf(b.domain);
        return (left < 0 ? 99 : left) - (right < 0 ? 99 : right) || a.domain.localeCompare(b.domain);
      });
  });

  const shownCount = () =>
    props.entities.filter((entity) => isShown(entity.id)).length + props.cards.filter((card) => card.on).length;

  return (
    <div class="rb-setup">
      <header class="rb-setup-head">
        <span class="rb-setup-count">
          {shownCount()} of {props.entities.length + props.cards.length} shown
        </span>

        {/* Both ways, because a room with eighty entities is quicker to build
            up from nothing than to whittle down one switch at a time — and the
            filter narrows what either button acts on, so "hide all" on a
            search for "battery" hides exactly those. */}
        <div class="rb-setup-actions">
          <Show when={anyOn()}>
            <button
              class="rb-setup-reset"
              onClick={() => switchAll(false)}
            >
              <Icon icon="mdi:eye-off-outline" width="14" />
              <span>{filter().trim() ? "Hide these" : "Hide all"}</span>
            </button>
          </Show>

          <Show when={anyOff()}>
            <button
              class="rb-setup-reset"
              onClick={() => switchAll(true)}
            >
              <Icon icon="mdi:eye-outline" width="14" />
              <span>{filter().trim() ? "Show these" : "Show all"}</span>
            </button>
          </Show>
        </div>
      </header>

      <label class="rb-setup-search">
        <Icon icon="mdi:magnify" width="16" />
        <input
          type="search"
          placeholder="Find a device or sensor"
          value={filter()}
          onInput={(event) => setFilter(event.currentTarget.value)}
        />
      </label>

      <div class="rb-setup-groups">
        <Show when={matchingCards().length}>
          <section class="rb-setup-group">
            <h3 class="rb-setup-group-name">
              <Icon icon="mdi:view-dashboard-outline" width="15" />
              <span>Cards</span>
              <b>{matchingCards().length}</b>
            </h3>
            <div class="rb-setup-rows">
              <Keyed each={matchingCards()} by={(card) => card.key}>
                {(card) => (
                  <button
                    class="rb-setup-row"
                    role="switch"
                    aria-checked={card.on}
                    data-on={card.on}
                    onClick={() => props.onSwitch([], [card.key], !card.on)}
                  >
                    <Icon icon={card.icon} width="17" />
                    <span class="rb-setup-meta">
                      <span class="rb-setup-name rb-truncate">{card.name}</span>
                      <Show when={card.note}>
                        <span class="rb-setup-id rb-truncate">{card.note}</span>
                      </Show>
                    </span>
                    <span class="rb-switch-track" aria-hidden="true">
                      <i />
                    </span>
                  </button>
                )}
              </Keyed>
            </div>
          </section>
        </Show>
        {/* Keyed on the group and the entity: both are worked out afresh on
            every update from anything in the room, and lists keyed on those
            new objects rebuilt every row, icons and all — the flicker. */}
        <Keyed each={groups()} by={(group) => group.label}>
          {(group) => (
            <section class="rb-setup-group">
              <h3 class="rb-setup-group-name">
                <Icon icon={group.icon} width="15" />
                <span>{group.label}</span>
                <b>{group.list.length}</b>
              </h3>

              <div class="rb-setup-rows">
                <Keyed each={group.list}>
                  {(entity) => (
                    <button
                      class="rb-setup-row"
                      role="switch"
                      aria-checked={isShown(entity.id)}
                      data-on={isShown(entity.id)}
                      onClick={() => props.onSwitch([entity.id], [], !isShown(entity.id))}
                    >
                      {/* Drawn straight away: the icon otherwise waits until
                          it scrolls into view, and a long list filled in its
                          icons a beat behind the finger. */}
                      <Icon icon={safeIcon(entity.icon, group.icon)} width="17" />

                      <span class="rb-setup-meta">
                        <span class="rb-setup-name rb-truncate">
                          {entity.friendlyName ?? entity.id}
                        </span>
                        <span class="rb-setup-id rb-truncate">{entity.id}</span>
                        {/* Why a sensor switched on here still has no card:
                            the board draws a reading only from a sensor with
                            a number, and leaves out what Home Assistant
                            itself marks diagnostic or hidden. Said here, so
                            "on" never quietly means "not shown". */}
                        <Show when={isShown(entity.id) && skipReason(entity, onCards())}>
                          <span class="rb-setup-why rb-truncate">{skipReason(entity, onCards())}</span>
                        </Show>
                      </span>

                      <span class="rb-switch-track" aria-hidden="true">
                        <i />
                      </span>
                    </button>
                  )}
                </Keyed>
              </div>
            </section>
          )}
        </Keyed>

        <Show when={!groups().length && !matchingCards().length}>
          <p class="rb-setup-none">Nothing in this area matches that.</p>
        </Show>
      </div>
    </div>
  );
}
