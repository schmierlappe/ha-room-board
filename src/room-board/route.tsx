import { For, Show, createEffect, createMemo, createSignal, mapArray, on, onCleanup, onMount, type Accessor } from "solid-js";
import { RouteMap, roadBetween, type Place } from "./route-map";
import { Icon, useEntity, type EntityView } from "@glasshome/widget-sdk";
import { state as haStore } from "../ha/store";
import { Spark } from "./spark";
import { openable, sinceLabel } from "./util";

/**
 * TomTom routes (the TomTom custom integration): each route is a device,
 * model "Route", with a travel time, a delay, a length, traffic reports and
 * speed cameras. Found by the device rather than the area, because a route
 * is rarely put in one: the routes of this room's area, and on the house's
 * own room (Home) every route that has no area.
 */
export type Route = {
  key: string;
  name: string;
  /** "Wiesloch - return": the way back. */
  back: boolean;
  travel?: string;
  delay?: string;
  length?: string;
  reports?: string;
  cameras?: string;
  newCameras?: string;
  /** Every entity of the route, kept off the board's own readings. */
  all: string[];
};

const ROLE: [keyof Route, RegExp][] = [
  ["travel", /_travel_time$/],
  ["delay", /_traffic_delay$/],
  ["length", /_route_length$/],
  ["reports", /_reports$/],
  ["newCameras", /_new_speed_cameras$/],
  ["cameras", /_all_speed_cameras$/],
];

const isRoute = (device: { model?: string | null; manufacturer?: string | null }) =>
  /tomtom/i.test(device.manufacturer ?? "") && /^route$/i.test(device.model ?? "");

export function routesFor(areaId: string | undefined, isHome: boolean): Route[] {
  return routesWhere((area) => (area ? area === areaId : isHome));
}

/** Every TomTom route in the house, or those of one area (room-routes-card). */
export function allRoutes(areaId?: string): Route[] {
  return routesWhere((area) => !areaId || area === areaId);
}

function routesWhere(wantArea: (area: string | null | undefined) => boolean): Route[] {
  const devices = haStore.devices;
  const wanted = new Map<string, Route>();
  for (const device of Object.values(devices)) {
    if (!device || !isRoute(device)) continue;
    if (!wantArea(device.area_id)) continue;
    const raw = (device.name_by_user || device.name || "Route").trim();
    const back = /\s*[-–]\s*return$/i.test(raw);
    wanted.set(device.id, { key: device.id, name: raw.replace(/\s*[-–]\s*return$/i, ""), back, all: [] });
  }
  if (!wanted.size) return [];
  for (const [id, entry] of Object.entries(haStore.entityRegistry)) {
    const route = entry?.device_id ? wanted.get(entry.device_id) : undefined;
    if (!route || entry.disabled_by) continue;
    route.all.push(id);
    if (!id.startsWith("sensor.")) continue;
    for (const [role, pattern] of ROLE) if (pattern.test(id) && !route[role]) (route as any)[role] = id;
  }
  /* Out and back side by side: by name, the way there first. */
  return [...wanted.values()]
    .filter((route) => route.travel)
    .sort((a, b) => a.name.localeCompare(b.name) || Number(a.back) - Number(b.back));
}

const num = (entity: EntityView | undefined) => {
  const value = Number(entity?.state);
  return Number.isFinite(value) ? value : undefined;
};

/** How bad the delay is: by the share of the trip it adds, with a floor so a
 *  minute on a ten-minute trip is not an alarm. */
function level(delay: number | undefined, free: number | undefined): "clear" | "slow" | "jam" {
  if (!delay || delay < 2) return "clear";
  const share = free ? delay / free : 0;
  if (delay >= 10 || share >= 0.35) return "jam";
  return "slow";
}

const LEVEL_WORD = { clear: "Free flowing", slow: "Slower", jam: "Heavy traffic" } as const;

function clockIn(minutes: number | undefined, now: number): string {
  if (minutes === undefined) return "";
  return new Date(now + minutes * 60_000).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
}

/** The live reading of a route, shared by the card and the overlay. */
function useRoute(route: () => Route) {
  const travel = useEntity(() => route().travel);
  const delay = useEntity(() => route().delay);
  const length = useEntity(() => route().length);
  const reports = useEntity(() => route().reports);
  const cameras = useEntity(() => route().cameras);
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(tick));

  return createMemo(() => {
    const t = travel();
    const minutes = num(t);
    const free = Number(t?.attributes?.["travel_time_no_traffic_minutes"]);
    const usual = Number(t?.attributes?.["travel_time_historic_minutes"]);
    const late = num(delay()) ?? Number(t?.attributes?.["traffic_delay_minutes"]);
    const km = num(length()) ?? Number(t?.attributes?.["distance_km"]);
    const error = t?.attributes?.["error"];
    const lvl = level(Number.isFinite(late) ? late : undefined, Number.isFinite(free) ? free : undefined);
    return {
      minutes,
      free: Number.isFinite(free) ? free : undefined,
      usual: Number.isFinite(usual) ? usual : undefined,
      delay: Number.isFinite(late) ? late : 0,
      km: Number.isFinite(km) ? km : undefined,
      reports: num(reports()) ?? 0,
      cameras: num(cameras()) ?? 0,
      level: lvl,
      word: LEVEL_WORD[lvl],
      arrive: clockIn(minutes, now()),
      updated: (t?.attributes?.["computed_at"] as string | undefined) ?? t?.lastUpdated,
      down: !t || t.state === "unavailable" || t.state === "unknown" || (typeof error === "string" && !!error),
    };
  });
}

/* ---------- where a route runs, for its map ---------- */

const placeName = (name: string) => name.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();

/**
 * The two ends of a route, from Home Assistant's zones: home, and the zone
 * named like the route ("Work" ends at zone.work). The way back runs the
 * other way. A place with no zone can be given in the card's settings
 * (`routePlaces`: "Wiesloch=49.29,8.70"). Nothing is looked up outside the
 * house — no address leaves it for a geocoder.
 */
export function endsOf(route: Route, zones: EntityView[], extra: string[] = []): { from: Place; to: Place } | undefined {
  const places = new Map<string, Place>();
  for (const zone of zones) {
    const lat = Number(zone.attributes?.["latitude"]);
    const lon = Number(zone.attributes?.["longitude"]);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
    const label = zone.friendlyName ?? zone.id.replace(/^zone\./, "");
    places.set(placeName(label), { lat, lon, label });
    places.set(placeName(zone.id.replace(/^zone\./, "")), { lat, lon, label });
  }
  for (const line of extra) {
    const m = String(line).match(/^\s*(.+?)\s*=\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/);
    if (m) places.set(placeName(m[1]!), { label: m[1]!, lat: Number(m[2]), lon: Number(m[3]) });
  }
  const home = places.get("home");
  const there = places.get(placeName(route.name));
  if (!home || !there) return undefined;
  return route.back ? { from: there, to: home } : { from: home, to: there };
}

function RouteRow(props: { route: Route; zones: EntityView[]; places?: string[]; roads?: boolean }) {
  const r = useRoute(() => props.route);
  const ends = createMemo(() => endsOf(props.route, props.zones, props.places));
  const [road, setRoad] = createSignal<[number, number][] | undefined>();
  createEffect(
    on(
      () => (props.roads && ends() ? JSON.stringify(ends()) : ""),
      (key) => {
        setRoad(undefined);
        const e = ends();
        if (key && e) void roadBetween(e.from, e.to).then((line) => setRoad(line));
      },
    ),
  );
  return (
    <section class="rb-trip-row" data-route={props.route.key} data-level={r().level} data-down={r().down}>
      <header class="rb-trip-row-head">
        <Icon icon={props.route.back ? "mdi:home-import-outline" : "mdi:car-arrow-right"} width="20" />
        <div class="rb-trip-row-titles">
          <h4 class="rb-truncate">{props.route.name}</h4>
          <span class="rb-trip-row-sub">
            {props.route.back ? "Way back" : "Way there"}
            <Show when={r().updated}> · updated {sinceLabel(r().updated)}</Show>
          </span>
        </div>
        <span class="rb-trip-pill">
          <i />
          {r().down ? "No route" : r().word}
        </span>
      </header>

      <div class="rb-trip-stats">
        <div><b>{r().down ? "–" : r().minutes}</b><span>min now</span></div>
        <div><b>{r().delay >= 1 ? `+${Math.round(r().delay)}` : "0"}</b><span>min delay</span></div>
        <div><b>{r().free ?? "–"}</b><span>min free-flow</span></div>
        <div><b>{r().usual ?? "–"}</b><span>min usual</span></div>
        <div><b>{r().km?.toLocaleString(undefined, { maximumFractionDigits: 1 }) ?? "–"}</b><span>km</span></div>
        <div><b>{r().down ? "–" : r().arrive}</b><span>arrival</span></div>
      </div>

      <Show
        when={ends()}
        fallback={
          <p class="rb-trip-map-missing">
            <Icon icon="mdi:map-marker-question-outline" width="16" />
            No map: add a zone named “{props.route.name}” in Home Assistant, or the place in the card's
            routePlaces setting.
          </p>
        }
      >
        {(e) => <RouteMap from={e().from} to={e().to} line={road()} />}
      </Show>

      <Show when={r().reports || r().cameras}>
        <div class="rb-trip-alerts">
          <Show when={r().reports}>
            <span><Icon icon="mdi:car-brake-alert" width="15" />{r().reports} traffic report{r().reports === 1 ? "" : "s"}</span>
          </Show>
          <Show when={r().cameras}>
            <span><Icon icon="mdi:cctv" width="15" />{r().cameras} speed camera{r().cameras === 1 ? "" : "s"}</span>
          </Show>
        </div>
      </Show>

      <Show when={props.route.travel}>
        <div class="rb-trip-chart">
          <Spark entityId={props.route.travel!} hours={24} interactive caption="Travel time, last 24 h" tone="var(--trip-tone)" />
        </div>
      </Show>
    </section>
  );
}

export function RoutesPanel(props: { routes: Route[]; zones?: EntityView[]; places?: string[]; roads?: boolean }) {
  return (
    <div class="rb-trip-panel">
      <For each={props.routes}>
        {(route) => <RouteRow route={route} zones={props.zones ?? []} places={props.places} roads={props.roads} />}
      </For>
    </div>
  );
}

/* ---------- every route on one card ---------- */

type Reading = ReturnType<ReturnType<typeof useRoute>>;
type Leg = { route: Route; read: Accessor<Reading> };
const RANK = { clear: 0, slow: 1, jam: 2 } as const;

/** Worse traffic first, then the longer delay. */
const worse = (a: Leg, b: Leg) =>
  RANK[a.read().level] - RANK[b.read().level] || a.read().delay - b.read().delay;

const km = (value: number | undefined) =>
  value === undefined ? "" : `${value.toLocaleString(undefined, { maximumFractionDigits: value < 10 ? 1 : 0 })} km`;

/** A destination's length; both when the way back is another road ("39 / 31 km"). */
function lengths(there?: Leg, back?: Leg): string {
  const a = there?.read().km;
  const b = back?.read().km;
  if (a !== undefined && b !== undefined && Math.abs(a - b) >= 1) {
    const f = (v: number) => v.toLocaleString(undefined, { maximumFractionDigits: v < 10 ? 1 : 0 });
    return `${f(a)} / ${f(b)} km`;
  }
  return km(a ?? b);
}

/** How a trip compares with the usual time for this hour. */
function versusUsual(read: Reading): string {
  if (read.usual === undefined || read.minutes === undefined) return "";
  const diff = Math.round(read.minutes - read.usual);
  if (diff >= 1) return `${diff} min slower than usual`;
  if (diff <= -1) return `${-diff} min faster than usual`;
  return "as usual";
}

/**
 * One way of a route as a lane: the bar is the trip's time on the scale of
 * the longest trip on the card, so the routes compare at a glance; the part
 * of it that is traffic is the striped tail in the route's colour.
 */
function Lane(props: { leg: Leg; longest: number; onPick?: (route: Route) => void }) {
  const r = () => props.leg.read();
  const back = () => props.leg.route.back;
  const minutes = () => r().minutes ?? 0;
  const span = () => (props.longest ? Math.max(0.06, Math.min(1, minutes() / props.longest)) : 0);
  /* A minute or so is not traffic (level): no tail and no badge for it. */
  const late = () => (minutes() && r().level !== "clear" ? Math.min(1, r().delay / minutes()) : 0);
  return (
    <div
      class="rb-rsum-lane"
      data-level={r().level}
      data-down={r().down}
      data-dir={back() ? "back" : "there"}
      title={`${props.leg.route.name}, ${back() ? "way back" : "way there"}`}
      {...(props.onPick ? openable(() => props.onPick!(props.leg.route), `${props.leg.route.name}, ${back() ? "way back" : "way there"}`) : {})}
    >
      <Icon class="rb-rsum-lane-dir" icon={back() ? "mdi:home-import-outline" : "mdi:arrow-right-thin"} width="16" />
      <Show when={!r().down} fallback={<span class="rb-rsum-track rb-rsum-track--none">No route</span>}>
        <span class="rb-rsum-track" aria-hidden="true">
          <span class="rb-rsum-fill" style={{ width: `${span() * 100}%` }}>
            <i style={{ flex: `${1 - late()} 1 0` }} />
            <Show when={late() > 0}>
              <b style={{ flex: `${late()} 1 0` }} />
            </Show>
          </span>
        </span>
        <span class="rb-rsum-min">
          <b>{r().minutes}</b>
          <small>min</small>
        </span>
        <span class="rb-rsum-chip" data-on={r().level !== "clear"}>
          {r().level !== "clear" ? `+${Math.round(r().delay)}` : ""}
        </span>
      </Show>
    </div>
  );
}

/**
 * All the routes at a glance: the trip that matters now as the headline
 * (the worst while there is traffic, else the way there in the morning and
 * home after noon), and every way of every route as a lane on one scale. The board's Routes
 * card, the head of its Routes overlay, and `custom:room-routes-card`.
 *
 * Landscape (the headline beside the list) where the card is wide enough —
 * a tablet or a desktop — and portrait (the headline above) on a phone;
 * `layout` fixes either.
 */
export function RoutesSummary(props: {
  routes: Route[];
  title?: string;
  layout?: "auto" | "landscape" | "portrait";
  onOpen?: () => void;
  /** In the overlay: a route tapped scrolls to its details. */
  inPanel?: boolean;
  /** The routes' details below it in the overlay: a tapped route jumps there. */
  details?: boolean;
}) {
  const legs = mapArray(
    () => props.routes,
    (route): Leg => ({ route, read: useRoute(() => route) }),
  );
  const groups = createMemo(() => {
    const byName = new Map<string, { name: string; there?: Leg; back?: Leg }>();
    for (const leg of legs()) {
      const group = byName.get(leg.route.name) ?? { name: leg.route.name };
      if (leg.route.back) group.back ??= leg;
      else group.there ??= leg;
      byName.set(leg.route.name, group);
    }
    return [...byName.values()];
  });
  const live = createMemo(() => legs().filter((leg) => !leg.read().down));
  const worst = createMemo(() => live().reduce<Leg | undefined>((w, leg) => (!w || worse(leg, w) > 0 ? leg : w), undefined));

  /* The trip the card leads with: the worst one while there is traffic;
     with every road clear, the way there before noon and the way home
     after it — the trip about to be made. */
  const [hour, setHour] = createSignal(new Date().getHours());
  const hourTick = setInterval(() => setHour(new Date().getHours()), 60_000);
  onCleanup(() => clearInterval(hourTick));
  const focus = createMemo(() => {
    const w = worst();
    if (!w || w.read().level !== "clear") return w;
    const wantBack = hour() >= 12;
    return live().find((leg) => leg.route.back === wantBack) ?? live()[0];
  });
  const level = () => worst()?.read().level ?? "clear";
  const focusTitle = () => {
    const f = focus();
    if (!f) return "No route right now";
    return f.route.back ? `Home from ${f.route.name}` : `To ${f.route.name}`;
  };
  const focusState = () => {
    const f = focus();
    if (!f) return "TomTom has no reading";
    const r = f.read();
    return r.delay >= 1 ? `${r.word} · +${Math.round(r.delay)} min` : r.word;
  };
  const focusEta = () => {
    const f = focus();
    if (!f) return "";
    const r = f.read();
    return [r.arrive && `Arrive ${r.arrive}`, versusUsual(r)].filter(Boolean).join(" · ");
  };
  /* Others with traffic, when the card leads with a clear one. */
  const elsewhere = createMemo(() => live().filter((leg) => leg !== focus() && leg.read().level !== "clear").length);
  const longest = createMemo(() => Math.max(1, ...live().map((leg) => leg.read().minutes ?? 0)));
  /* A destination's way there and back mostly share their road, so its
     cameras and reports count once: the larger of the two, summed over the
     destinations. */
  const totals = createMemo(() => {
    const ok = (leg?: Leg) => (leg && !leg.read().down ? leg.read() : undefined);
    let reports = 0;
    let cameras = 0;
    for (const group of groups()) {
      const there = ok(group.there);
      const back = ok(group.back);
      reports += Math.max(there?.reports ?? 0, back?.reports ?? 0);
      cameras += Math.max(there?.cameras ?? 0, back?.cameras ?? 0);
    }
    return { reports, cameras };
  });

  let el!: HTMLElement;
  const [width, setWidth] = createSignal(0);
  const wide = () => width() >= 480;
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => setWidth(Math.round(entry?.contentRect.width ?? 0)));
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  const shape = () => (props.layout === "landscape" || props.layout === "portrait" ? props.layout : wide() ? "landscape" : "portrait");

  const pick = (route: Route) => {
    const root = el.getRootNode() as ParentNode;
    root.querySelector<HTMLElement>(`.rb-trip-row[data-route="${CSS.escape(route.key)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  return (
    <article
      ref={el}
      class="rb-card rb-card--routes rb-rsum"
      data-card={props.inPanel ? undefined : "routes"}
      data-layout={shape()}
      data-level={level()}
      data-down={!worst()}
      data-panel={props.inPanel === true}
      data-legs={legs().length}
      data-many={legs().length > 2}
      data-fit={width() && width() < 300 ? "tile" : undefined}
      {...(props.onOpen ? openable(props.onOpen, props.title ?? "Routes") : {})}
    >
      <header class="rb-rsum-top">
        <span class="rb-rsum-kicker">
          <Icon icon="mdi:map-marker-path" width="14" />
          {props.title ?? "Routes"}
          <Show when={worst()?.read().updated}>{(when) => <> · {sinceLabel(when())}</>}</Show>
        </span>
        <Show when={totals().reports || totals().cameras}>
          <span class="rb-rsum-flags">
            <Show when={totals().reports}>
              <span title="Traffic reports on the routes"><Icon icon="mdi:car-brake-alert" width="13" />{totals().reports}</span>
            </Show>
            <Show when={totals().cameras}>
              <span title="Speed cameras on the routes"><Icon icon="mdi:cctv" width="13" />{totals().cameras}</span>
            </Show>
          </span>
        </Show>
      </header>

      <section class="rb-rsum-hero" data-level={focus()?.read().level ?? "clear"} data-down={!focus()}>
        <div class="rb-rsum-big">
          <b>{focus()?.read().minutes ?? "–"}</b>
          <small>min</small>
        </div>
        <div class="rb-rsum-what">
          <strong class="rb-truncate">{focusTitle()}</strong>
          <span class="rb-rsum-state">
            <i />
            <span>{focusState()}</span>
          </span>
          <Show when={focusEta() || elsewhere()}>
            <span class="rb-rsum-eta">
              {focusEta()}
              <Show when={elsewhere()}>
                {focusEta() ? " · " : ""}
                {elsewhere()} more with traffic
              </Show>
            </span>
          </Show>
        </div>
      </section>

      <ul class="rb-rsum-list">
        <For each={groups()}>
          {(group) => (
            <li class="rb-rsum-item">
              <div class="rb-rsum-name">
                <span class="rb-truncate">{group.name}</span>
                <small>{lengths(group.there, group.back)}</small>
              </div>
              <Show when={group.there}>
                {(leg) => <Lane leg={leg()} longest={longest()} onPick={props.inPanel && props.details !== false ? pick : undefined} />}
              </Show>
              <Show when={group.back}>
                {(leg) => <Lane leg={leg()} longest={longest()} onPick={props.inPanel && props.details !== false ? pick : undefined} />}
              </Show>
            </li>
          )}
        </For>
      </ul>
    </article>
  );
}
