import { For, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Icon } from "@glasshome/widget-sdk";
import { TILE_CREDIT, labelPath, tilePath } from "./util";

/**
 * A route on a map: the two ends, and the road between them where it is
 * known (else a dashed line), on Esri's quiet dark basemap. Web Mercator,
 * fitted to the route with a margin, drawn as tiles plus an SVG overlay —
 * no map library.
 */

export type Place = { lat: number; lon: number; label: string };

const TILE = 256;

const project = (lat: number, lon: number, zoom: number) => {
  const scale = TILE * 2 ** zoom;
  const s = Math.sin((Math.max(-85, Math.min(85, lat)) * Math.PI) / 180);
  return {
    x: ((lon + 180) / 360) * scale,
    y: (0.5 - Math.log((1 + s) / (1 - s)) / (4 * Math.PI)) * scale,
  };
};

/** A stretch of the road traffic is slowing, as [lon, lat] pairs. */
export type Slow = { points: [number, number][]; level: "slow" | "jam" };
/** Something on the way: a speed camera (with its limit) or a report. */
export type Spot = { lat: number; lon: number; kind: "fixed" | "redlight" | "mobile" | "report"; limit?: number; label?: string };

export function RouteMap(props: {
  from: Place;
  to: Place;
  /** The road as [lon, lat] pairs, when known. */
  line?: [number, number][];
  /** Who drew the road, for the credit line. */
  lineBy?: string;
  slow?: Slow[];
  spots?: Spot[];
  /** Motorway shields along the road. */
  shields?: Shield[];
  /** The start is where one is now: a live location dot, not a pin. */
  live?: boolean;
  /** What the map opens on, when not the whole road. */
  fit?: { lat: number; lon: number }[];
}) {
  let box: HTMLDivElement | undefined;
  const [size, setSize] = createSignal({ w: 640, h: 260 });
  onMount(() => {
    if (!box || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const r = entry?.contentRect;
      if (r && r.width > 0) setSize({ w: r.width, h: r.height });
    });
    observer.observe(box);
    onCleanup(() => observer.disconnect());
  });

  /* Zoom and pan on top of the fitted view: the buttons, a wheel, a drag. */
  const [extra, setExtra] = createSignal(0);
  const [pan, setPan] = createSignal({ x: 0, y: 0 });
  const zoomBy = (step: number) => {
    const next = Math.max(-6, Math.min(8, extra() + step));
    if (next === extra()) return;
    const k = 2 ** (next - extra());
    setPan((p) => ({ x: p.x * k, y: p.y * k }));
    setExtra(next);
  };
  const reset = () => {
    setExtra(0);
    setPan({ x: 0, y: 0 });
  };
  let drag: { id: number; x: number; y: number; from: { x: number; y: number } } | undefined;
  const down = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest("button, a")) return;
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY, from: pan() };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => {
    if (!drag || drag.id !== e.pointerId) return;
    setPan({ x: drag.from.x - (e.clientX - drag.x), y: drag.from.y - (e.clientY - drag.y) });
  };
  const up = (e: PointerEvent) => {
    if (drag?.id === e.pointerId) drag = undefined;
  };
  let wheelAt = 0;
  const wheel = (e: WheelEvent) => {
    e.preventDefault();
    const now = Date.now();
    if (now - wheelAt < 250) return;
    wheelAt = now;
    zoomBy(e.deltaY < 0 ? 1 : -1);
  };

  const view = createMemo(() => {
    const { w, h } = size();
    const points: [number, number][] = props.line?.length
      ? props.line
      : [
          [props.from.lon, props.from.lat],
          [props.to.lon, props.to.lat],
        ];
    const frame: [number, number][] = props.fit?.length ? props.fit.map((p) => [p.lon, p.lat]) : points;
    const lats = frame.map((p) => p[1]);
    const lons = frame.map((p) => p[0]);
    const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    /* The closest zoom, between the whole steps, at which the route fits
       with just room for the pins at its ends; tiles of the step above,
       scaled down to it, so their labels stay sharp. */
    const a0 = project(maxLat, minLon, 0);
    const b0 = project(minLat, maxLon, 0);
    /* Camera signs sit anywhere in the frame, not only at its ends. */
    const [mw, mh] = props.fit?.length ? [96, 120] : [56, 84];
    const fitW = Math.log2(Math.max(1, w - mw) / Math.max(1e-9, b0.x - a0.x));
    const fitH = Math.log2(Math.max(1, h - mh) / Math.max(1e-9, b0.y - a0.y));
    const fitted = Math.max(3, Math.min(15, fitW, fitH));
    const zoom = Math.max(2, Math.min(18, fitted + extra()));
    const z = Math.min(18, Math.ceil(zoom - 0.05));
    const tile = TILE * 2 ** (zoom - z);
    const a = project(maxLat, minLon, zoom);
    const b = project(minLat, maxLon, zoom);
    const left = (a.x + b.x) / 2 - w / 2 + pan().x;
    /* A touch higher than the middle: the names hang under the pins. */
    const top = (a.y + b.y) / 2 - h / 2 + 12 + pan().y;
    const at = (lat: number, lon: number) => {
      const p = project(lat, lon, zoom);
      return { x: p.x - left, y: p.y - top };
    };
    const tiles: { key: string; x: number; y: number; z: number; tx: number; ty: number }[] = [];
    const count = 2 ** z;
    for (let tx = Math.floor(left / tile); tx <= Math.floor((left + w) / tile); tx++) {
      for (let ty = Math.floor(top / tile); ty <= Math.floor((top + h) / tile); ty++) {
        if (ty < 0 || ty >= count) continue;
        const wrapped = ((tx % count) + count) % count;
        tiles.push({ key: `${z}/${tx}/${ty}`, x: tx * tile - left, y: ty * tile - top, z, tx: wrapped, ty });
      }
    }
    const draw = (line: [number, number][]) =>
      line.map(([lon, lat]) => at(lat, lon)).map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    /* No road known: a gentle arc between the ends, not a ruler line. */
    const arc = () => {
      const s0 = at(props.from.lat, props.from.lon);
      const e0 = at(props.to.lat, props.to.lon);
      const dx = e0.x - s0.x;
      const dy = e0.y - s0.y;
      const bend = 0.14;
      const c = { x: (s0.x + e0.x) / 2 - dy * bend, y: (s0.y + e0.y) / 2 + dx * bend };
      return `M${s0.x.toFixed(1)},${s0.y.toFixed(1)} Q${c.x.toFixed(1)},${c.y.toFixed(1)} ${e0.x.toFixed(1)},${e0.y.toFixed(1)}`;
    };
    const path = props.line?.length ? draw(points) : arc();
    const slow = (props.slow ?? []).filter((s) => s.points.length > 1).map((s) => ({ d: draw(s.points), level: s.level }));
    const spots = (props.spots ?? []).map((spot) => ({ ...spot, ...at(spot.lat, spot.lon) })).filter((p) => p.x >= -8 && p.y >= -8 && p.x <= w + 8 && p.y <= h + 8);
    const ends = [at(props.from.lat, props.from.lon), at(props.to.lat, props.to.lon)];
    const shields = (props.shields ?? [])
      .map((sh) => ({ ...sh, ...at(sh.lat, sh.lon) }))
      .filter((p) => p.x >= 16 && p.y >= 12 && p.x <= w - 16 && p.y <= h - 12)
      .filter((p) => ends.every((e) => Math.hypot(e.x - p.x, e.y - p.y) > 48));
    return { tiles, tile, path, shields, slow, spots, start: at(props.from.lat, props.from.lon), end: at(props.to.lat, props.to.lon) };
  });

  return (
    <div class="rb-trip-map" ref={box} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up} onWheel={wheel}>
      <For each={view().tiles}>
        {(t) => (
          <>
            <img class="rb-trip-tile" src={`https://${tilePath(t.z, t.tx, t.ty)}`} alt="" loading="lazy" style={{ left: `${t.x}px`, top: `${t.y}px`, width: `${view().tile}px`, height: `${view().tile}px` }} />
            <img class="rb-trip-tile rb-trip-tile--labels" src={`https://${labelPath(t.z, t.tx, t.ty)}`} alt="" loading="lazy" style={{ left: `${t.x}px`, top: `${t.y}px`, width: `${view().tile}px`, height: `${view().tile}px` }} />
          </>
        )}
      </For>
      <svg class="rb-trip-svg" width={size().w} height={size().h} aria-hidden="true">
        <path d={view().path} class="rb-trip-road-glow" data-dashed={!props.line?.length} />
        <path d={view().path} class="rb-trip-road-casing" data-dashed={!props.line?.length} />
        <path d={view().path} class="rb-trip-road" data-dashed={!props.line?.length} />
        <For each={view().slow}>{(s) => <path d={s.d} class="rb-trip-road-slow" data-level={s.level} />}</For>
      </svg>
      <For each={view().shields}>
        {(sh) => (
          <span class="rb-trip-shield" data-kind={sh.ref.startsWith("A") ? "a" : sh.ref.startsWith("E") ? "e" : "b"} style={{ left: `${sh.x}px`, top: `${sh.y}px` }}>
            {sh.ref}
          </span>
        )}
      </For>
      {/* What is on the way: a speed camera as its sign, a report as a mark. */}
      <For each={view().spots}>
        {(spot) => (
          <span class="rb-trip-spot" data-kind={spot.kind} title={spot.label} style={{ left: `${spot.x}px`, top: `${spot.y}px` }}>
            <Show
              when={spot.kind !== "report" && spot.limit}
              fallback={<Icon icon={spot.kind === "redlight" ? "mdi:traffic-light" : spot.kind === "report" ? "mdi:alert" : "mdi:cctv"} width="12" />}
            >
              {spot.limit}
            </Show>
          </span>
        )}
      </For>
      <span class="rb-trip-pin rb-trip-pin--from" data-live={props.live === true} style={{ left: `${view().start.x}px`, top: `${view().start.y}px` }}>
        <i />
        <small>{props.from.label}</small>
      </span>
      <span class="rb-trip-pin rb-trip-pin--to" style={{ left: `${view().end.x}px`, top: `${view().end.y}px` }}>
        <b>
          <Icon icon={/^home$/i.test(props.to.label) ? "mdi:home-variant" : "mdi:flag-checkered"} width="15" />
        </b>
        <small>{props.to.label}</small>
      </span>
      <Show when={!props.line?.length}>
        <span class="rb-trip-map-note">
          <Icon icon="mdi:map-marker-distance" width="13" />
          As the crow flies
        </span>
      </Show>
      <div class="rb-trip-zoom">
        <button type="button" aria-label="Zoom in" onClick={() => zoomBy(1)}>
          <Icon icon="mdi:plus" width="16" />
        </button>
        <button type="button" aria-label="Zoom out" onClick={() => zoomBy(-1)}>
          <Icon icon="mdi:minus" width="16" />
        </button>
        <Show when={extra() !== 0 || pan().x !== 0 || pan().y !== 0}>
          <button type="button" aria-label="Back to the route" onClick={reset}>
            <Icon icon="mdi:fit-to-screen-outline" width="15" />
          </button>
        </Show>
      </div>
      <span class="rb-trip-credit">{TILE_CREDIT}{props.line?.length ? ` · Route © ${props.lineBy ?? "OSRM"}` : ""}</span>
    </div>
  );
}

/* A road between two places, from the public OSRM router — only when the
   card's `routeRoads` setting says so: it sends both places to that server,
   rounded to about 100 m. With the roads a trip is known to take (Waze's
   "A9 - E51; A6 - E50"), the one of OSRM's choices that takes them wins, and
   the motorways along it get their shields. */
export type Shield = { ref: string; lat: number; lon: number };
export type Road = { line: [number, number][]; shields: Shield[] };

type OsrmStep = { ref?: string; distance?: number; geometry?: { coordinates?: [number, number][] } };
type OsrmRoute = { distance?: number; geometry?: { coordinates?: [number, number][] }; legs?: { steps?: OsrmStep[] }[] };

/** "A 9;E 51" or "A9 - E51" → ["A9", "E51"]. */
export function roadRefs(text: string | undefined): string[] {
  return (text ?? "")
    .split(/[;,/]|\s-\s/)
    .map((part) => part.replace(/\s+/g, "").toUpperCase())
    .filter((ref) => /^[A-Z]{1,2}\d{1,4}[A-Z]?$/.test(ref));
}

function pickRoad(routes: OsrmRoute[], prefer: string[]): Road | undefined {
  const want = new Set(prefer);
  let best: { route: OsrmRoute; score: number } | undefined;
  for (const route of routes) {
    const steps = route.legs?.flatMap((leg) => leg.steps ?? []) ?? [];
    let on = 0;
    let all = 0;
    for (const step of steps) {
      const d = step.distance ?? 0;
      all += d;
      if (roadRefs(step.ref).some((ref) => want.has(ref))) on += d;
    }
    /* The share of the way on the named roads; the first (fastest) breaks ties. */
    const score = want.size && all ? on / all : 0;
    if (!best || score > best.score + 0.05) best = { route, score };
  }
  const line = best?.route.geometry?.coordinates;
  if (!best || !line?.length) return undefined;
  /* One shield per motorway, halfway along its longest stretch. */
  const longest = new Map<string, { d: number; at: [number, number] }>();
  for (const step of best.route.legs?.flatMap((leg) => leg.steps ?? []) ?? []) {
    const ref = roadRefs(step.ref).find((r) => /^A\d/.test(r)) ?? roadRefs(step.ref).find((r) => /^[EM]\d/.test(r));
    const coords = step.geometry?.coordinates;
    if (!ref || !coords?.length) continue;
    const d = step.distance ?? 0;
    if (d < 4000 || (longest.get(ref)?.d ?? 0) >= d) continue;
    longest.set(ref, { d, at: coords[Math.floor(coords.length / 2)]! });
  }
  const shields = [...longest.entries()]
    .sort((x, y) => y[1].d - x[1].d)
    .slice(0, 6)
    .map(([ref, { at }]) => ({ ref, lon: at[0], lat: at[1] }));
  return { line, shields };
}

const roads = new Map<string, Promise<Road | undefined>>();
export function roadBetween(a: Place, b: Place, prefer: string[] = []): Promise<Road | undefined> {
  const key = `${a.lon.toFixed(3)},${a.lat.toFixed(3)};${b.lon.toFixed(3)},${b.lat.toFixed(3)}`;
  const cacheKey = `${key}|${prefer.join(",")}`;
  let found = roads.get(cacheKey);
  if (!found) {
    const more = prefer.length ? "&alternatives=3&steps=true" : "";
    found = fetch(`https://router.project-osrm.org/route/v1/driving/${key}?overview=simplified&geometries=geojson${more}`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d) => (Array.isArray(d?.routes) ? pickRoad(d.routes as OsrmRoute[], prefer) : undefined))
      .catch(() => undefined);
    roads.set(cacheKey, found);
  }
  return found;
}
