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

  const view = createMemo(() => {
    const { w, h } = size();
    const points: [number, number][] = props.line?.length
      ? props.line
      : [
          [props.from.lon, props.from.lat],
          [props.to.lon, props.to.lat],
        ];
    const lats = points.map((p) => p[1]);
    const lons = points.map((p) => p[0]);
    const [minLat, maxLat, minLon, maxLon] = [Math.min(...lats), Math.max(...lats), Math.min(...lons), Math.max(...lons)];
    /* The closest zoom at which the route fits with room for the markers. */
    let zoom = 16;
    for (; zoom > 3; zoom--) {
      const a = project(maxLat, minLon, zoom);
      const b = project(minLat, maxLon, zoom);
      if (b.x - a.x <= w - 70 && b.y - a.y <= h - 70) break;
    }
    const a = project(maxLat, minLon, zoom);
    const b = project(minLat, maxLon, zoom);
    const left = (a.x + b.x) / 2 - w / 2;
    const top = (a.y + b.y) / 2 - h / 2;
    const at = (lat: number, lon: number) => {
      const p = project(lat, lon, zoom);
      return { x: p.x - left, y: p.y - top };
    };
    const tiles: { key: string; x: number; y: number; z: number; tx: number; ty: number }[] = [];
    const count = 2 ** zoom;
    for (let tx = Math.floor(left / TILE); tx <= Math.floor((left + w) / TILE); tx++) {
      for (let ty = Math.floor(top / TILE); ty <= Math.floor((top + h) / TILE); ty++) {
        if (ty < 0 || ty >= count) continue;
        const wrapped = ((tx % count) + count) % count;
        tiles.push({ key: `${zoom}/${tx}/${ty}`, x: tx * TILE - left, y: ty * TILE - top, z: zoom, tx: wrapped, ty });
      }
    }
    const draw = (line: [number, number][]) =>
      line.map(([lon, lat]) => at(lat, lon)).map((p, i) => `${i ? "L" : "M"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
    const path = draw(points);
    const slow = (props.slow ?? []).filter((s) => s.points.length > 1).map((s) => ({ d: draw(s.points), level: s.level }));
    const spots = (props.spots ?? []).map((spot) => ({ ...spot, ...at(spot.lat, spot.lon) })).filter((p) => p.x >= -8 && p.y >= -8 && p.x <= w + 8 && p.y <= h + 8);
    return { tiles, path, slow, spots, start: at(props.from.lat, props.from.lon), end: at(props.to.lat, props.to.lon) };
  });

  return (
    <div class="rb-trip-map" ref={box}>
      <For each={view().tiles}>
        {(t) => (
          <>
            <img class="rb-trip-tile" src={`https://${tilePath(t.z, t.tx, t.ty)}`} alt="" loading="lazy" style={{ left: `${t.x}px`, top: `${t.y}px` }} />
            <img class="rb-trip-tile rb-trip-tile--labels" src={`https://${labelPath(t.z, t.tx, t.ty)}`} alt="" loading="lazy" style={{ left: `${t.x}px`, top: `${t.y}px` }} />
          </>
        )}
      </For>
      <svg class="rb-trip-svg" width={size().w} height={size().h} aria-hidden="true">
        <path d={view().path} class="rb-trip-road-casing" />
        <path d={view().path} class="rb-trip-road" data-dashed={!props.line?.length} />
        <For each={view().slow}>{(s) => <path d={s.d} class="rb-trip-road-slow" data-level={s.level} />}</For>
      </svg>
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
      <span class="rb-trip-pin rb-trip-pin--from" style={{ left: `${view().start.x}px`, top: `${view().start.y}px` }}>
        <i />
        <small>{props.from.label}</small>
      </span>
      <span class="rb-trip-pin rb-trip-pin--to" style={{ left: `${view().end.x}px`, top: `${view().end.y}px` }}>
        <Icon icon="mdi:flag-checkered" width="16" />
        <small>{props.to.label}</small>
      </span>
      <Show when={!props.line?.length}>
        <span class="rb-trip-map-note">As the crow flies</span>
      </Show>
      <span class="rb-trip-credit">{TILE_CREDIT}{props.line?.length ? ` · Route © ${props.lineBy ?? "OSRM"}` : ""}</span>
    </div>
  );
}

/* A road between two places, from the public OSRM router — only when the
   card's `routeRoads` setting says so: it sends both places to that server. */
const roads = new Map<string, Promise<[number, number][] | undefined>>();
export function roadBetween(a: Place, b: Place): Promise<[number, number][] | undefined> {
  const key = `${a.lon.toFixed(4)},${a.lat.toFixed(4)};${b.lon.toFixed(4)},${b.lat.toFixed(4)}`;
  let found = roads.get(key);
  if (!found) {
    found = fetch(`https://router.project-osrm.org/route/v1/driving/${key}?overview=simplified&geometries=geojson`)
      .then((r) => (r.ok ? r.json() : undefined))
      .then((d) => d?.routes?.[0]?.geometry?.coordinates as [number, number][] | undefined)
      .catch(() => undefined);
    roads.set(key, found);
  }
  return found;
}
