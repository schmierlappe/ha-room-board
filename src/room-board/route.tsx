import { For, Show, createEffect, createMemo, createResource, createSignal, mapArray, on, onCleanup, onMount, type Accessor } from "solid-js";
import { RouteMap, roadBetween, roadRefs, type Place, type Road, type Slow, type Spot } from "./route-map";
import { Icon, getEntityView, useEntities, useEntity, type EntityView } from "@glasshome/widget-sdk";
import { hass, state as haStore } from "../ha/store";
import { Half } from "./half";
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
  /** The way home from wherever one is: a Waze or Google travel time whose
      start follows a person, shown only while away. */
  here?: boolean;
  /** The TomTom config entry, for the road it runs along (tomtom/route). */
  entry?: string;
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
  const fixed = routesWhere((area) => (area ? area === areaId : isHome));
  return isHome ? [...hereRoutes(), ...fixed] : fixed;
}

/** Every TomTom route in the house, or those of one area (room-routes-card). */
export function allRoutes(areaId?: string): Route[] {
  const fixed = routesWhere((area) => !areaId || area === areaId);
  return areaId ? fixed : [...hereRoutes(), ...fixed];
}

/* Travel times that start where a person is (Waze Travel Time and Google
   Travel Time take a person or a tracker as their origin): the way home
   from here, on holiday or anywhere away. */
const HERE_PLATFORMS = /^(waze_travel_time|google_travel_time)$/;

function hereRoutes(): Route[] {
  const out: Route[] = [];
  for (const [id, entry] of Object.entries(haStore.entityRegistry)) {
    if (!entry || entry.disabled_by || !id.startsWith("sensor.") || !HERE_PLATFORMS.test(entry.platform ?? "")) continue;
    out.push({ key: id, name: "From here", back: true, here: true, travel: id, all: [id, ...trackerSpots()] });
  }
  return out.sort((a, b) => a.key.localeCompare(b.key));
}

/* The speed cameras around wherever one is: TomTom's tracker search (a
   radius that follows a person or phone) puts them on a "Tracker" device. */
function trackerSpots(): string[] {
  const trackers = new Set(
    Object.values(haStore.devices)
      .filter((d) => d && /tomtom/i.test(d.manufacturer ?? "") && /^tracker$/i.test(d.model ?? ""))
      .map((d) => d!.id),
  );
  if (!trackers.size) return [];
  return Object.entries(haStore.entityRegistry)
    .filter(([id, e]) => id.startsWith("geo_location.") && e && !e.disabled_by && e.device_id && trackers.has(e.device_id))
    .map(([id]) => id);
}

/** A way home from here counts only while one is away from home. */
const AWAY_KM = 2;

function routesWhere(wantArea: (area: string | null | undefined) => boolean): Route[] {
  const devices = haStore.devices;
  const wanted = new Map<string, Route>();
  for (const device of Object.values(devices)) {
    if (!device || !isRoute(device)) continue;
    if (!wantArea(device.area_id)) continue;
    const raw = (device.name_by_user || device.name || "Route").trim();
    const back = /\s*[-–]\s*return$/i.test(raw);
    wanted.set(device.id, {
      key: device.id,
      name: raw.replace(/\s*[-–]\s*return$/i, ""),
      back,
      all: [],
      entry: device.primary_config_entry ?? device.config_entries?.[0] ?? undefined,
    });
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

/** "49.99,11.78" (Waze's resolved start or end) as a place. */
function coordsOf(value: unknown): { lat: number; lon: number } | undefined {
  const m = typeof value === "string" ? value.match(/^\s*(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)\s*$/) : null;
  return m ? { lat: Number(m[1]), lon: Number(m[2]) } : undefined;
}

/** "A9 - E51; A9 - E45; A6 - E50" as the roads one would name: A9 · A6. */
export function shortVia(via: string | undefined): string | undefined {
  if (!via) return undefined;
  const roads: string[] = [];
  for (const part of via.split(";")) {
    const road = part.trim().split(/\s+-\s+|\s*,\s*/)[0]?.trim();
    if (road && !roads.includes(road)) roads.push(road);
  }
  return roads.slice(0, 3).join(" · ") || undefined;
}

/** Minutes as the card says them: 13 min, or 2 h 57 for a long way. */
function Duration(props: { minutes: number | undefined }) {
  const m = () => (props.minutes === undefined ? undefined : Math.round(props.minutes));
  return (
    <Show when={m() !== undefined} fallback={<><b>–</b><small>min</small></>}>
      <Show when={m()! >= 60} fallback={<><b>{m()}</b><small>min</small></>}>
        <b>{Math.floor(m()! / 60)}</b>
        <small>h</small>
        <b>{String(m()! % 60).padStart(2, "0")}</b>
        <small>min</small>
      </Show>
    </Show>
  );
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
    const km = num(length()) ?? Number(t?.attributes?.["distance_km"] ?? t?.attributes?.["distance"]);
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
      word: route().here ? "With traffic" : LEVEL_WORD[lvl],
      via: typeof t?.attributes?.["route"] === "string" ? (t.attributes["route"] as string) : undefined,
      reportsNew: Number(reports()?.attributes?.["new"]) || 0,
      fixed: Number(cameras()?.attributes?.["camera_fixed"] ?? reports()?.attributes?.["camera_fixed"]) || 0,
      redlight: Number(cameras()?.attributes?.["camera_redlight"] ?? reports()?.attributes?.["camera_redlight"]) || 0,
      changed: t?.attributes?.["route_changed_at"] as string | undefined,
      origin: coordsOf(t?.attributes?.["origin"]),
      destination: coordsOf(t?.attributes?.["destination"]),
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
        if (key && e) void roadBetween(e.from, e.to).then((found) => setRoad(found?.line));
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
      {/* A way home from here has no fixed ends to draw a map between. */}
      <For each={props.routes.filter((route) => !route.here)}>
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

/**
 * One way of a route as a figure: the minutes, tinted only when there is
 * traffic, with how much it adds as a small "+6". A way with no reading is
 * a dash.
 */
function Way(props: { leg: Leg; onPick?: (route: Route) => void }) {
  const r = () => props.leg.read();
  const back = () => props.leg.route.back;
  const label = () => `${props.leg.route.name}, ${back() ? "way back" : "way there"}`;
  return (
    <span
      class="rb-rsx-way"
      data-level={r().down ? "down" : r().level}
      data-dir={back() ? "back" : "there"}
      title={label()}
      {...(props.onPick ? openable(() => props.onPick!(props.leg.route), label()) : {})}
    >
      <Icon class="rb-rsx-dir" icon={back() ? "mdi:home-outline" : "mdi:arrow-right"} width="14" />
      <b>{r().down ? "–" : r().minutes}</b>
      <Show when={!r().down && r().level !== "clear"}>
        <sup>+{Math.round(r().delay)}</sup>
      </Show>
    </span>
  );
}

/* ---------- which routes a day has ---------- */

const WEEKDAY: Record<string, number> = {
  sun: 0, sunday: 0, so: 0, sonntag: 0,
  mon: 1, monday: 1, mo: 1, montag: 1,
  tue: 2, tuesday: 2, di: 2, dienstag: 2,
  wed: 3, wednesday: 3, mi: 3, mittwoch: 3,
  thu: 4, thursday: 4, do: 4, donnerstag: 4,
  fri: 5, friday: 5, fr: 5, freitag: 5,
  sat: 6, saturday: 6, sa: 6, samstag: 6,
};

/** "Wiesloch=thu" or "Gym=mon,wed,fri": a place's weekdays, by its name. */
export function routeDays(entries: readonly string[] | undefined): Map<string, Set<number>> {
  const out = new Map<string, Set<number>>();
  for (const entry of entries ?? []) {
    const at = entry.lastIndexOf("=");
    if (at <= 0) continue;
    const days = new Set(
      entry
        .slice(at + 1)
        .split(/[\s,;/]+/)
        .map((day) => WEEKDAY[day.trim().toLowerCase()])
        .filter((day): day is number => day !== undefined),
    );
    if (days.size) out.set(placeName(entry.slice(0, at)), days);
  }
  return out;
}

/** The routes a day has: the way home from here only while away, a place
    kept to some weekdays only on them. */
export function routesToday(routes: Route[], schedule: Map<string, Set<number>>, today: number): Route[] {
  return routes.filter((route) => {
    if (route.here) {
      const view = getEntityView(route.travel!);
      const km = Number(view?.attributes?.["distance"] ?? view?.attributes?.["distance_km"]);
      return Number.isFinite(km) && km > AWAY_KM;
    }
    const days = schedule.get(placeName(route.name));
    return !days || days.has(today);
  });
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
  /** Tapped: with the route the card shows, for the overlay to open on. */
  onOpen?: (route?: Route) => void;
  /** In the overlay: a route tapped scrolls to its details. */
  inPanel?: boolean;
  /** The routes' details below it in the overlay: a tapped route jumps there. */
  details?: boolean;
  /** The place the card leads with by default ("Work"). */
  lead?: string;
  /** Places kept to some weekdays ("Wiesloch=thu"): shown, and leading, only then. */
  days?: readonly string[];
}) {
  /* Today's weekday, kept up past midnight. */
  const [today, setToday] = createSignal(new Date().getDay());
  const dayTick = setInterval(() => setToday(new Date().getDay()), 60_000);
  onCleanup(() => clearInterval(dayTick));
  const schedule = createMemo(() => routeDays(props.days));
  /* A place kept to some days is on the card only on them. */
  const shown = createMemo(() => routesToday(props.routes, schedule(), today()));
  /* The place the day is for: one kept to today, else the standard one. */
  const leadName = createMemo(() => {
    const own = shown().find((route) => schedule().get(placeName(route.name))?.has(today()));
    if (own) return placeName(own.name);
    return props.lead ? placeName(props.lead) : undefined;
  });
  const legs = mapArray(
    () => shown(),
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
    /* Away from home, the way back is the trip, whatever the day. */
    const home = live().find((leg) => leg.route.here);
    if (home) return home;
    const wantBack = hour() >= 12;
    /* A day's place leads whatever the traffic elsewhere: that is the trip. */
    const name = leadName();
    if (name) {
      const mine = live().filter((leg) => placeName(leg.route.name) === name);
      const pick = mine.find((leg) => leg.route.back === wantBack) ?? mine[0];
      if (pick) return pick;
    }
    const w = worst();
    if (!w || w.read().level !== "clear") return w;
    return live().find((leg) => leg.route.back === wantBack) ?? live()[0];
  });
  const level = () => worst()?.read().level ?? "clear";
  /* Under the time: the roads and the distance for the way home from here,
     how it flows for a TomTom route. */
  const heroLine = () => {
    const f = focus();
    if (!f) return "TomTom has no reading";
    const r = f.read();
    const km = r.km !== undefined ? `${Math.round(r.km)} km` : "";
    if (f.route.here) return [shortVia(r.via) ? `via ${shortVia(r.via)}` : "", km].filter(Boolean).join(" · ");
    const how = r.delay >= 1 && r.level !== "clear" ? `${r.word} +${Math.round(r.delay)} min` : r.word;
    return [how, km].filter(Boolean).join(" · ");
  };
  const far = () => {
    const km = focus()?.read().km;
    return km === undefined ? "" : `${Math.round(km)} km`;
  };
  /* How it goes, and by how much. */
  const flow = () => {
    const r = focus()?.read();
    if (!r) return "TomTom has no reading";
    return r.delay >= 1 && r.level !== "clear" ? `${r.word} +${Math.round(r.delay)} min` : r.word;
  };
  /* The signs a small tile has the width for. */
  const signs = () => {
    const f = focus();
    const roads = f?.route.here ? (shortVia(f.read().via)?.split(" · ") ?? []) : [];
    let room = 9;
    return roads.filter((road) => (room -= road.length + 1) >= 0);
  };
  const focusTitle = () => {
    const f = focus();
    if (!f) return "No route right now";
    if (f.route.here) return "Home from here";
    return f.route.back ? `Home from ${f.route.name}` : `To ${f.route.name}`;
  };
  const focusState = () => {
    const f = focus();
    if (!f) return "TomTom has no reading";
    const r = f.read();
    return r.delay >= 1 ? `${r.word} · +${Math.round(r.delay)} min` : r.word;
  };
  let el!: HTMLElement;
  const [width, setWidth] = createSignal(0);
  const [height, setHeight] = createSignal(0);
  /* On the board a short card of two columns puts the places beside the trip. */
  const low = () => width() >= 260 && height() > 0 && height() < 230;
  const wide = () => width() >= 480;
  onMount(() => {
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.round(entry?.contentRect.width ?? 0));
      setHeight(Math.round(entry?.contentRect.height ?? 0));
    });
    observer.observe(el);
    onCleanup(() => observer.disconnect());
  });
  /* Half a tile: how long, the place, and when you are there. Which way it is
     the icon says, and the traffic its colour: there is no room for words. */
  const halfTime = () => {
    const m = focus()?.read().minutes;
    if (m === undefined) return undefined;
    const all = Math.round(m);
    return all < 60 ? `${all} min` : `${Math.floor(all / 60)}:${String(all % 60).padStart(2, "0")} h`;
  };
  const halfName = () => {
    const route = focus()?.route;
    if (!route) return props.title ?? "Routes";
    return route.here ? "Home" : route.name;
  };
  const shape = () => (props.layout === "landscape" || props.layout === "portrait" ? props.layout : wide() ? "landscape" : "portrait");

  const pick = (route: Route) => {
    const root = el.getRootNode() as ParentNode;
    root.querySelector<HTMLElement>(`.rb-trip-row[data-route="${CSS.escape(route.key)}"]`)?.scrollIntoView({ behavior: "smooth", block: "start" });
  };

  const picker = () => (props.inPanel && props.details !== false ? pick : undefined);
  return (
    <article
      ref={el}
      class="rb-card rb-card--routes rb-rsx"
      data-card={props.inPanel ? undefined : "routes"}
      data-layout={shape()}
      data-level={level()}
      data-down={!worst()}
      data-panel={props.inPanel === true}
      data-legs={legs().length}
      data-many={legs().length > 4}
      data-fit={width() && width() < 300 ? "tile" : undefined}
      data-slim={width() > 0 && width() < 240}
      data-low={low() ? "true" : undefined}
      {...(props.onOpen ? openable(() => props.onOpen!(focus()?.route), props.title ?? "Routes") : {})}
    >
      <header class="rb-rsx-top">
        <span>{props.title ?? "Routes"}</span>
        <Show when={worst()?.read().updated}>{(when) => <small>{sinceLabel(when())}</small>}</Show>
      </header>

      {/* The trip that matters now, plainly: where to, how long, when you
          would be there, and one quiet line under it. */}
      <section
        class="rb-rsx-hero"
        data-level={focus()?.read().level ?? "clear"}
        data-down={!focus()}
        data-here={focus()?.route.here === true}
      >
        <div class="rb-rsx-head">
          <span class="rb-rsx-icon">
            <Icon icon={focus()?.route.back ? "mdi:home-variant-outline" : "mdi:car-outline"} width="16" />
          </span>
          <strong class="rb-truncate">{focusTitle()}</strong>
        </div>
        {/* A small tile's way from end to end: its motorways as their signs,
            or how far it is, on a line in the traffic's colour. */}
        <Show when={focus()}>
          {(leg) => (
            <span class="rb-rsx-track" aria-hidden="true">
              <Icon icon={leg().route.back && !leg().route.here ? "mdi:map-marker" : leg().route.here ? "mdi:navigation-variant" : "mdi:home-variant"} width="15" />
              <i />
              <For each={signs()} fallback={<Show when={far()}>{(km) => <small>{km()}</small>}</Show>}>
                {(road) => <span class="rb-tdx-road">{road}</span>}
              </For>
              <i />
              <Icon icon={leg().route.back ? "mdi:home-variant" : "mdi:map-marker"} width="15" />
            </span>
          )}
        </Show>
        <div class="rb-rsx-figures">
          <div class="rb-rsx-big">
            <Duration minutes={focus()?.read().minutes} />
          </div>
          <Show when={focus() && !focus()!.read().down && focus()!.read().arrive}>
            <div class="rb-rsx-arrive">
              <small>Arrive</small>
              <b>{focus()!.read().arrive}</b>
            </div>
          </Show>
        </div>
        <span class="rb-rsx-line rb-truncate">
          <i />
          {heroLine()}
        </span>
        <span class="rb-rsx-line rb-rsx-line--small rb-truncate">
          <i />
          {signs().length ? [flow(), far()].filter(Boolean).join(" · ") : flow()}
        </span>
        {/* The way home: its motorways as their signs. */}
        <Show when={focus()?.route.here && shortVia(focus()!.read().via)}>
          {(roads) => (
            <span class="rb-rsx-shields">
              <For each={roads().split(" · ")}>{(road) => <span class="rb-tdx-road">{road}</span>}</For>
            </span>
          )}
        </Show>
      </section>

      {/* Every place as one plain row: there and back. */}
      {/* Away from home only the way back matters, and it is the panel
          above: the everyday places come back once home again. */}
      <ul class="rb-rsx-list">
        <For each={focus()?.route.here ? [] : groups().filter((group) => !(group.there ?? group.back)?.route.here)}>
          {(group) => (
            <li class="rb-rsx-row" data-lead={placeName(group.name) === leadName()}>
              <span class="rb-rsx-name">
                <span class="rb-truncate">{group.name}</span>
                <Show when={schedule().get(placeName(group.name))}>
                  {(days) => (
                    <small class="rb-rsx-days">
                      {[...days()]
                        .sort((a, b) => ((a + 6) % 7) - ((b + 6) % 7))
                        .map((day) => new Date(2024, 0, 7 + day).toLocaleDateString(undefined, { weekday: "short" }))
                        .join(" · ")}
                    </small>
                  )}
                </Show>
              </span>
              <span class="rb-rsx-ways">
                <Show when={group.there}>{(leg) => <Way leg={leg()} onPick={picker()} />}</Show>
                <Show when={group.back}>{(leg) => <Way leg={leg()} onPick={picker()} />}</Show>
              </span>
            </li>
          )}
        </For>
      </ul>
      <Show when={!props.inPanel}>
        <Half
          icon={focus()?.route.back ? "mdi:home-variant-outline" : "mdi:car-outline"}
          name={halfName()}
          status={focus()?.read().arrive ?? focus()?.read().word ?? "No reading"}
          value={halfTime()}
          tone={{ clear: "#22c55e", slow: "#f59e0b", jam: "#ef4444" }[focus()?.read().level ?? "clear"] ?? "#22c55e"}
          lit={!!focus() && focus()!.read().level !== "clear"}
        />
      </Show>
    </article>
  );
}

/* ---------- one route, in full: the overlay ---------- */

const routeTitle = (route: Route) =>
  route.here ? "Home from here" : route.back ? `Home from ${route.name}` : `To ${route.name}`;

/**
 * The overlay the Routes card opens: the route it was showing, in full —
 * how long now and when you would arrive, the map, the times against free
 * roads and the usual, the roads Waze takes or what TomTom reports on the
 * way (traffic, speed cameras), and the last day of travel times — with the
 * day's other routes as chips to look at instead.
 */
export function RouteDetail(props: {
  routes: Route[];
  /** The route to open on (the card's), by key. */
  start?: string;
  zones?: EntityView[];
  places?: string[];
  roads?: boolean;
  days?: readonly string[];
}) {
  const today = new Date().getDay();
  const list = createMemo(() => routesToday(props.routes, routeDays(props.days), today));
  const [picked, setPicked] = createSignal<string | undefined>(props.start);
  const route = createMemo(() => list().find((r) => r.key === picked()) ?? list()[0] ?? props.routes[0]);
  return (
    <div class="rb-tdx-panel">
      <Show when={list().length > 1}>
        <div class="rb-tdx-chips" role="tablist" aria-label="Routes">
          <For each={list()}>
            {(entry) => (
              <button
                type="button"
                role="tab"
                class="rb-tdx-chip"
                data-on={entry.key === route()?.key}
                aria-selected={entry.key === route()?.key}
                onClick={() => setPicked(entry.key)}
              >
                <Icon icon={entry.back ? "mdi:home-variant-outline" : "mdi:car-outline"} width="15" />
                <span class="rb-truncate">{routeTitle(entry)}</span>
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={route()} keyed>
        {(current) => <TripDetail route={current} zones={props.zones ?? []} places={props.places} roads={props.roads} />}
      </Show>
    </div>
  );
}

/* What tomtom/route answers: the line the route runs along and, for a
   live route, the stretches traffic is slowing (lat, lon pairs). */
type TomTomRoute = {
  points?: [number, number][] | null;
  start?: { latitude?: number; longitude?: number; label?: string };
  destination?: { latitude?: number; longitude?: number; label?: string };
  live?: { sections?: { points?: [number, number][]; magnitude?: number | null; delay?: number | null }[] };
};

const CAMERA = /camera/i;

function TripDetail(props: { route: Route; zones: EntityView[]; places?: string[]; roads?: boolean }) {
  const r = useRoute(() => props.route);
  /* TomTom's own road for the route, asked again when it recomputes. */
  const [tomtom] = createResource(
    () => (!props.route.here && props.route.entry ? { entry: props.route.entry, at: r().changed ?? r().updated } : false),
    async ({ entry }) => {
      try {
        return await hass().connection.sendMessagePromise<TomTomRoute>({ type: "tomtom/route", config_entry_id: entry });
      } catch {
        return undefined;
      }
    },
  );
  const ttLine = () => {
    const points = tomtom.latest?.points;
    return points?.length ? points.map(([lat, lon]) => [lon, lat] as [number, number]) : undefined;
  };
  const slow = (): Slow[] =>
    (tomtom.latest?.live?.sections ?? [])
      .filter((s) => (s.points?.length ?? 0) > 1)
      .map((s) => ({
        points: s.points!.map(([lat, lon]) => [lon, lat] as [number, number]),
        level: (s.magnitude ?? 0) >= 3 || (s.delay ?? 0) >= 300 ? "jam" : "slow",
      }));
  /* The speed cameras and reports TomTom found on the way: its geo
     locations on the route's own device, nearest first. */
  const found = useEntities(() => props.route.all.filter((id) => id.startsWith("geo_location.")));
  const along = createMemo(() =>
    found()
      .map((e) => {
        const a = e.attributes ?? {};
        const type = String(a["type"] ?? "");
        return {
          id: e.id,
          lat: Number(a["latitude"]),
          lon: Number(a["longitude"]),
          camera: CAMERA.test(type),
          kind: (/redlight/i.test(type) ? "redlight" : /mobile/i.test(type) ? "mobile" : CAMERA.test(type) ? "fixed" : "report") as Spot["kind"],
          type: String(a["type_name"] ?? type),
          place: String(a["place"] ?? a["from"] ?? ""),
          note: String(a["description"] ?? ""),
          summary: String(a["summary"] ?? e.friendlyName ?? ""),
          limit: Number(a["speed_limit"]) || undefined,
          url: typeof a["url"] === "string" ? (a["url"] as string) : undefined,
          provider: String(a["provider"] ?? ""),
          km: Number(e.state),
        };
      })
      .filter((s) => Number.isFinite(s.lat) && Number.isFinite(s.lon))
      .sort((a, b) => (Number.isFinite(a.km) ? a.km : 1e9) - (Number.isFinite(b.km) ? b.km : 1e9)),
  );
  const cameras = () => along().filter((s) => s.camera);
  const incidents = () => along().filter((s) => !s.camera);
  /* The ends: Waze's own start and end, else home and the zone of the name. */
  const ends = createMemo((): { from: Place; to: Place } | undefined => {
    if (props.route.here) {
      const from = r().origin;
      const to = r().destination;
      return from && to ? { from: { ...from, label: "Here" }, to: { ...to, label: "Home" } } : undefined;
    }
    const t = tomtom.latest;
    if (t?.start?.latitude !== undefined && t?.destination?.latitude !== undefined) {
      return {
        from: { lat: t.start.latitude!, lon: t.start.longitude!, label: t.start.label || (props.route.back ? props.route.name : "Home") },
        to: { lat: t.destination.latitude!, lon: t.destination.longitude!, label: t.destination.label || (props.route.back ? "Home" : props.route.name) },
      };
    }
    return endsOf(props.route, props.zones, props.places);
  });
  /* The road from OSRM where TomTom has none: for the way home, the one of
     its choices that takes Waze's roads, with their shields. Kept while the
     next one loads, so a moving "here" does not blink the line away. */
  const [road, setRoad] = createSignal<Road | undefined>();
  createEffect(
    on(
      () => (props.roads && !ttLine() && ends() ? `${JSON.stringify(ends())}|${r().via ?? ""}` : ""),
      (key) => {
        const e = ends();
        if (!key || !e) return setRoad(undefined);
        const prefer = props.route.here ? roadRefs(r().via) : [];
        void roadBetween(e.from, e.to, prefer).then((found) => {
          if (found) setRoad(found);
        });
      },
    ),
  );
  const roadsList = () =>
    (r().via ?? "")
      .split(";")
      .map((part) => part.trim())
      .filter(Boolean);
  const speed = () => (r().km && r().minutes ? Math.round(r().km! / (r().minutes! / 60)) : undefined);
  const clock = (when: string | undefined) =>
    when ? new Date(when).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : undefined;

  return (
    <section class="rb-tdx" data-level={r().down ? "down" : r().level} data-here={props.route.here === true}>
      <header class="rb-tdx-head">
        <span class="rb-tdx-icon">
          <Icon icon={props.route.back ? "mdi:home-variant-outline" : "mdi:car-outline"} width="20" />
        </span>
        <div class="rb-tdx-titles">
          <h3 class="rb-truncate">{routeTitle(props.route)}</h3>
          <span>
            {props.route.here ? "From where you are, live" : props.route.back ? "Way back" : "Way there"}
            <Show when={r().updated}> · updated {sinceLabel(r().updated)}</Show>
          </span>
        </div>
        <span class="rb-tdx-pill">
          <i />
          {r().down ? "No route" : r().word}
        </span>
      </header>

      <div class="rb-tdx-hero">
        <div class="rb-rsx-big">
          <Duration minutes={r().down ? undefined : r().minutes} />
        </div>
        <div class="rb-tdx-when">
          <div>
            <small>Arrive</small>
            <b>{r().down ? "–" : r().arrive || "–"}</b>
          </div>
          <div>
            <small>Distance</small>
            <b>{r().km !== undefined ? `${r().km!.toLocaleString(undefined, { maximumFractionDigits: 1 })} km` : "–"}</b>
          </div>
        </div>
      </div>

      <div class="rb-tdx-map">
        <Show
          when={ends()}
          fallback={
            <p class="rb-trip-map-missing">
              <Icon icon="mdi:map-marker-question-outline" width="16" />
              No map: add a zone named “{props.route.name}” in Home Assistant, or the place in the card's routePlaces setting.
            </p>
          }
        >
          {(e) => (
            <RouteMap
              from={e().from}
              to={e().to}
              line={ttLine() ?? road()?.line}
              shields={ttLine() ? undefined : road()?.shields}
              lineBy={ttLine() ? "TomTom" : undefined}
              live={props.route.here === true}
              slow={slow()}
              spots={along().map((s) => ({ lat: s.lat, lon: s.lon, kind: s.kind, limit: s.limit, label: s.summary }))}
              /* The way home is long and the cameras are around you: open on
                 you and them, the whole way a zoom-out away. */
              fit={props.route.here && along().length ? [e().from, ...along().map((s) => ({ lat: s.lat, lon: s.lon }))] : undefined}
            />
          )}
        </Show>
      </div>

      {/* The times: against free roads and the usual for a TomTom route, the
          pace for the way home from here. */}
      <div class="rb-tdx-grid">
        <Show
          when={!props.route.here}
          fallback={
            <>
              <div><small>Average</small><b>{speed() ? `${speed()} km/h` : "–"}</b></div>
              <div><small>Roads</small><b>{roadsList().length || "–"}</b></div>
            </>
          }
        >
          <div><small>Free roads</small><b>{r().free !== undefined ? `${Math.round(r().free!)} min` : "–"}</b></div>
          <div><small>Usual</small><b>{r().usual !== undefined ? `${Math.round(r().usual!)} min` : "–"}</b></div>
          <div data-tone={r().delay >= 1 ? r().level : undefined}><small>Delay</small><b>{r().delay >= 1 ? `+${Math.round(r().delay)} min` : "None"}</b></div>
          <div><small>Average</small><b>{speed() ? `${speed()} km/h` : "–"}</b></div>
        </Show>
      </div>

      {/* Waze's roads, in the order driven. */}
      <Show when={props.route.here && roadsList().length}>
        <div class="rb-tdx-section">
          <h4>The way</h4>
          <ol class="rb-tdx-roads">
            <For each={roadsList()}>
              {(part, index) => (
                <li>
                  <span class="rb-tdx-road">{part}</span>
                  <Show when={index() < roadsList().length - 1}>
                    <Icon icon="mdi:chevron-right" width="16" />
                  </Show>
                </li>
              )}
            </For>
          </ol>
        </div>
      </Show>

      {/* What TomTom sees on the way. */}
      <Show when={!props.route.here}>
        <div class="rb-tdx-section">
          <h4>On the way</h4>
          <div class="rb-tdx-alerts">
            <div data-on={r().reports > 0}>
              <Icon icon="mdi:car-brake-alert" width="18" />
              <b>{r().reports}</b>
              <span>
                traffic report{r().reports === 1 ? "" : "s"}
                <Show when={r().reportsNew > 0}> · {r().reportsNew} new</Show>
              </span>
            </div>
            <div data-on={r().cameras > 0}>
              <Icon icon="mdi:cctv" width="18" />
              <b>{r().cameras}</b>
              <span>
                speed camera{r().cameras === 1 ? "" : "s"}
                <Show when={r().fixed || r().redlight}>
                  {" · "}
                  {[r().fixed ? `${r().fixed} fixed` : "", r().redlight ? `${r().redlight} red light` : ""].filter(Boolean).join(", ")}
                </Show>
              </span>
            </div>
          </div>
        </div>
      </Show>

      <Show
        when={cameras().length}
        fallback={
          <Show when={props.route.here}>
            <p class="rb-tdx-hint">
              <Icon icon="mdi:cctv" width="16" />
              <span>For speed cameras on the way home, add a TomTom search in tracker mode that follows you, with a radius of a few kilometres.</span>
            </p>
          </Show>
        }
      >
        <div class="rb-tdx-section">
          <h4>{props.route.here ? "Speed cameras around you" : "Speed cameras"}</h4>
          <ul class="rb-tdx-cams">
            <For each={cameras()}>
              {(cam) => (
                <li>
                  <span class="rb-tdx-sign" data-kind={cam.kind}>
                    <Show when={cam.limit} fallback={<Icon icon={cam.kind === "redlight" ? "mdi:traffic-light" : "mdi:cctv"} width="16" />}>
                      {cam.limit}
                    </Show>
                  </span>
                  <span class="rb-tdx-cam-text">
                    <b class="rb-truncate">{cam.place || cam.type}</b>
                    <small class="rb-truncate">
                      {cam.type}
                      <Show when={cam.note}> · {cam.note}</Show>
                    </small>
                  </span>
                  <span class="rb-tdx-cam-at">
                    <Show when={Number.isFinite(cam.km)}>
                      <b>{cam.km.toLocaleString(undefined, { maximumFractionDigits: 1 })}</b>
                      <small>km</small>
                    </Show>
                  </span>
                  <Show when={cam.url}>
                    <a class="rb-tdx-cam-link" href={cam.url} target="_blank" rel="noopener noreferrer" aria-label={`${cam.place} on ${cam.provider || "the map"}`}>
                      <Icon icon="mdi:open-in-new" width="15" />
                    </a>
                  </Show>
                </li>
              )}
            </For>
          </ul>
          <small class="rb-tdx-source">Speed cameras from blitzer.de, through TomTom</small>
        </div>
      </Show>

      <Show when={incidents().length}>
        <div class="rb-tdx-section">
          <h4>Traffic</h4>
          <ul class="rb-tdx-cams">
            <For each={incidents()}>
              {(item) => (
                <li>
                  <span class="rb-tdx-sign" data-kind="report">
                    <Icon icon="mdi:alert" width="16" />
                  </span>
                  <span class="rb-tdx-cam-text">
                    <b class="rb-truncate">{item.type || "Report"}</b>
                    <small class="rb-truncate">{item.summary}</small>
                  </span>
                  <span class="rb-tdx-cam-at">
                    <Show when={Number.isFinite(item.km)}>
                      <b>{item.km.toLocaleString(undefined, { maximumFractionDigits: 1 })}</b>
                      <small>km</small>
                    </Show>
                  </span>
                </li>
              )}
            </For>
          </ul>
        </div>
      </Show>

      <Show when={props.route.travel}>
        <div class="rb-tdx-section">
          <h4>Last 24 hours</h4>
          <div class="rb-trip-chart">
            <Spark entityId={props.route.travel!} hours={24} interactive caption="Travel time" tone="var(--tdx-tone)" />
          </div>
        </div>
      </Show>

      <footer class="rb-tdx-foot">
        <Show when={r().changed}>
          <span>Route changed {clock(r().changed)}</span>
        </Show>
        <span>{props.route.here ? "Powered by Waze" : "TomTom"}</span>
      </footer>
    </section>
  );
}
