import { For, Show, createMemo, createResource, createSignal, onCleanup, onMount } from "solid-js";
import type { Accessor, JSX } from "solid-js";
import { Icon, getEntityView } from "@glasshome/widget-sdk";
import { hass, state as haStore } from "../ha/store";

/**
 * The house's energy, read from Home Assistant's own energy setup
 * (`energy/get_prefs`) rather than from settings of the board's own: whatever
 * the energy dashboard knows, this knows.
 *
 * Only the grid source that also exports (or has an import and an export
 * power) counts as the grid. Further "grid" sources with an import meter only
 * are smart plugs someone added to see them in the energy dashboard; they are
 * listed as devices with the device consumption, and kept out of the house's
 * balance so they are not counted twice.
 */

/* ------------------------------------------------------------------ */
/* The plan: which statistics and sensors say what                     */
/* ------------------------------------------------------------------ */

/** A power reading: one net sensor, or one each way. */
type Rate = { from?: string; to?: string; net?: string; invert?: boolean };

export type Device = { name?: string; energy: string; power?: string };

export type Plan = {
  solar: { energy: string[]; power: string[] };
  grid?: { imports: string[]; exports: string[]; power: Rate[] };
  battery?: { charged: string[]; discharged: string[]; power: Rate[]; soc?: string };
  gas?: { energy: string[]; rate: string[] };
  water?: { energy: string[]; rate: string[] };
  devices: Device[];
};

type Source = Record<string, any>;

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

function rateOf(source: Source): Rate | undefined {
  const config = (source.power_config ?? {}) as Record<string, unknown>;
  const from = text(config.stat_rate_from);
  const to = text(config.stat_rate_to);
  if (from || to) return { from, to };
  const net = text(config.stat_rate) ?? text(source.stat_rate);
  return net ? { net, invert: config.stat_rate_inverted === true } : undefined;
}

/** A grid source that is the meter between the house and the street. */
function isMeter(source: Source): boolean {
  if (text(source.stat_energy_to)) return true;
  if (Array.isArray(source.flow_to) && source.flow_to.length) return true;
  const config = (source.power_config ?? {}) as Record<string, unknown>;
  return !!(text(config.stat_rate_from) || text(config.stat_rate_to));
}

/** The battery's charge: the battery sensor on the device its power comes from. */
function socFor(rates: Rate[]): string | undefined {
  const ids = rates.flatMap((rate) => [rate.from, rate.to, rate.net]).filter((id): id is string => !!id);
  const devices = new Set(ids.map((id) => haStore.entityRegistry[id]?.device_id).filter(Boolean));
  if (!devices.size) return undefined;
  for (const [id, entry] of Object.entries(haStore.entityRegistry)) {
    if (!id.startsWith("sensor.") || !entry?.device_id || !devices.has(entry.device_id)) continue;
    const view = getEntityView(id);
    if (view?.deviceClass === "battery" && view.unitOfMeasurement === "%") return id;
  }
  return undefined;
}

export function planOf(prefs: { energy_sources?: Source[]; device_consumption?: Source[] } | null | undefined): Plan | undefined {
  const sources = prefs?.energy_sources ?? [];
  const plan: Plan = { solar: { energy: [], power: [] }, devices: [] };
  const grids = sources.filter((source) => source.type === "grid");
  /* With one grid source there is nothing to tell apart: it is the grid. */
  const meters = grids.length === 1 ? grids : grids.filter(isMeter);

  for (const source of sources) {
    switch (source.type) {
      case "solar": {
        const energy = text(source.stat_energy_from);
        if (energy) plan.solar.energy.push(energy);
        const power = text(source.stat_rate) ?? text(source.power_config?.stat_rate);
        if (power) plan.solar.power.push(power);
        break;
      }
      case "battery": {
        const battery = (plan.battery ??= { charged: [], discharged: [], power: [] });
        const into = text(source.stat_energy_to);
        const out = text(source.stat_energy_from);
        if (into) battery.charged.push(into);
        if (out) battery.discharged.push(out);
        const rate = rateOf(source);
        if (rate) battery.power.push(rate);
        break;
      }
      case "gas":
      case "water": {
        const meter = (plan[source.type as "gas" | "water"] ??= { energy: [], rate: [] });
        const energy = text(source.stat_energy_from);
        if (energy) meter.energy.push(energy);
        const rate = text(source.stat_rate);
        if (rate) meter.rate.push(rate);
        break;
      }
      case "grid": {
        if (meters.includes(source)) {
          const grid = (plan.grid ??= { imports: [], exports: [], power: [] });
          /* The flat form, and the older one with lists of flows. */
          const from = text(source.stat_energy_from);
          const to = text(source.stat_energy_to);
          if (from) grid.imports.push(from);
          if (to) grid.exports.push(to);
          for (const flow of source.flow_from ?? []) if (text(flow?.stat_energy_from)) grid.imports.push(flow.stat_energy_from);
          for (const flow of source.flow_to ?? []) if (text(flow?.stat_energy_to)) grid.exports.push(flow.stat_energy_to);
          const rate = rateOf(source);
          if (rate) grid.power.push(rate);
          for (const power of source.power ?? []) if (text(power?.stat_rate)) grid.power.push({ net: power.stat_rate });
        } else {
          const energy = text(source.stat_energy_from);
          const power = rateOf(source);
          if (energy) plan.devices.push({ energy, power: power?.net ?? power?.from });
        }
        break;
      }
    }
  }
  for (const device of prefs?.device_consumption ?? []) {
    const energy = text(device.stat_consumption);
    if (energy) plan.devices.push({ energy, power: text(device.stat_rate), name: text(device.name) });
  }
  if (plan.battery) plan.battery.soc = socFor(plan.battery.power);

  const anything = plan.solar.energy.length || plan.solar.power.length || plan.grid || plan.battery || plan.gas;
  return anything ? plan : undefined;
}

/* ------------------------------------------------------------------ */
/* Live power                                                          */
/* ------------------------------------------------------------------ */

const POWER_SCALE: Record<string, number> = { mW: 0.001, W: 1, kW: 1000, MW: 1e6, GW: 1e9 };

/** A power sensor in watts, or nothing while it has no reading. */
export function watts(id: string | undefined): number | undefined {
  if (!id) return undefined;
  const view = getEntityView(id);
  const value = view ? Number.parseFloat(view.state) : Number.NaN;
  if (!Number.isFinite(value)) return undefined;
  return value * (POWER_SCALE[view?.unitOfMeasurement ?? "W"] ?? 1);
}

/** Net power through a rate, positive into the house (import, discharge). */
function through(rates: Rate[]): number | undefined {
  let total: number | undefined;
  for (const rate of rates) {
    let value: number | undefined;
    if (rate.net) {
      const net = watts(rate.net);
      value = net === undefined ? undefined : rate.invert ? -net : net;
    } else {
      const from = watts(rate.from);
      const to = watts(rate.to);
      value = from === undefined && to === undefined ? undefined : (from ?? 0) - (to ?? 0);
    }
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}

function sum(ids: string[], read: (id: string) => number | undefined): number | undefined {
  let total: number | undefined;
  for (const id of ids) {
    const value = read(id);
    if (value !== undefined) total = (total ?? 0) + value;
  }
  return total;
}

export type Live = {
  solar?: number;
  /** Positive while drawing from the grid, negative while feeding it. */
  grid?: number;
  /** Positive while the battery gives, negative while it charges. */
  battery?: number;
  soc?: number;
  home?: number;
  gas?: { value: number; unit: string };
};

function flowOf(ids: string[]): Live["gas"] {
  for (const id of ids) {
    const view = getEntityView(id);
    const value = view ? Number.parseFloat(view.state) : Number.NaN;
    if (Number.isFinite(value)) return { value, unit: view?.unitOfMeasurement ?? "" };
  }
  return undefined;
}

export function liveOf(plan: Plan): Live {
  const solar = sum(plan.solar.power, watts);
  const grid = plan.grid ? through(plan.grid.power) : undefined;
  const battery = plan.battery ? through(plan.battery.power) : undefined;
  const socView = plan.battery?.soc ? getEntityView(plan.battery.soc) : undefined;
  const soc = socView ? Number.parseFloat(socView.state) : Number.NaN;
  const known = [solar, grid, battery].some((value) => value !== undefined);
  const home = known ? Math.max(0, (solar ?? 0) + (grid ?? 0) + (battery ?? 0)) : undefined;
  return {
    solar: solar === undefined ? undefined : Math.max(0, solar),
    grid,
    battery,
    soc: Number.isFinite(soc) ? soc : undefined,
    home,
    gas: plan.gas ? flowOf(plan.gas.rate) : undefined,
  };
}

/* ------------------------------------------------------------------ */
/* The model the board keeps                                           */
/* ------------------------------------------------------------------ */

export type Energy = { plan: Accessor<Plan | undefined>; live: Accessor<Live | undefined> };

/** Asks for the energy setup now and then; nothing while there is none. */
export function createEnergy(): Energy {
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 30 * 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const [prefs] = createResource(tick, async () => {
    try {
      return await hass().connection.sendMessagePromise<Record<string, any>>({ type: "energy/get_prefs" });
    } catch {
      /* No energy setup yet: Home Assistant answers with an error. */
      return null;
    }
  });
  const plan = createMemo(() => planOf(prefs.latest));
  const live = createMemo(() => {
    const known = plan();
    return known ? liveOf(known) : undefined;
  });
  return { plan, live };
}

/* ------------------------------------------------------------------ */
/* Today, from the recorder                                            */
/* ------------------------------------------------------------------ */

type Totals = Record<string, number>;

function midnight(): Date {
  const day = new Date();
  day.setHours(0, 0, 0, 0);
  return day;
}

/** What each statistic gathered since midnight, in kWh (and m³). */
function useToday(plan: Accessor<Plan>): Accessor<Totals | undefined> {
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const timer = setInterval(() => setTick((n) => n + 1), 5 * 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const ids = createMemo(() => {
    const known = plan();
    return [
      ...known.solar.energy,
      ...(known.grid?.imports ?? []),
      ...(known.grid?.exports ?? []),
      ...(known.battery?.charged ?? []),
      ...(known.battery?.discharged ?? []),
      ...(known.gas?.energy ?? []),
      ...(known.water?.energy ?? []),
      ...known.devices.map((device) => device.energy),
    ];
  });
  const [totals] = createResource(
    () => ({ ids: ids(), tick: tick() }),
    async ({ ids: wanted }): Promise<Totals> => {
      if (!wanted.length) return {};
      const reply = await hass().connection.sendMessagePromise<Record<string, { change?: number | null }[]>>({
        type: "recorder/statistics_during_period",
        start_time: midnight().toISOString(),
        statistic_ids: wanted,
        period: "hour",
        types: ["change"],
        units: { energy: "kWh", volume: "m³" },
      });
      const out: Totals = {};
      for (const [id, rows] of Object.entries(reply ?? {})) {
        out[id] = rows.reduce((total, row) => total + (typeof row.change === "number" ? row.change : 0), 0);
      }
      return out;
    },
  );
  return () => totals.latest;
}

const total = (totals: Totals | undefined, ids: string[] | undefined) =>
  totals && ids?.length ? ids.reduce((all, id) => all + (totals[id] ?? 0), 0) : undefined;

/* ------------------------------------------------------------------ */
/* Words                                                               */
/* ------------------------------------------------------------------ */

export function powerText(value: number | undefined): string {
  if (value === undefined) return "—";
  const size = Math.abs(value);
  if (size >= 10_000) return `${(value / 1000).toFixed(1)} kW`;
  if (size >= 1000) return `${(value / 1000).toFixed(2)} kW`;
  return `${Math.round(value)} W`;
}

function energyText(value: number | undefined, unit = "kWh"): string {
  if (value === undefined) return "—";
  const size = Math.abs(value);
  return `${size >= 100 ? Math.round(value) : size >= 10 ? value.toFixed(1) : value.toFixed(2)} ${unit}`;
}

/** "Washing machine" from "Washing machine Power". */
function deviceName(device: Device): string {
  if (device.name) return device.name;
  const view = getEntityView(device.power ?? device.energy) ?? getEntityView(device.energy);
  const name = view?.name ?? device.energy;
  return name.replace(/\s+(power|energy|leistung|energie|verbrauch|consumption)$/i, "").trim() || name;
}

/* ------------------------------------------------------------------ */
/* The house, drawn isometric                                          */
/* ------------------------------------------------------------------ */

const UNIT = 22;
const COS = Math.cos(Math.PI / 6);
type Point = readonly [number, number];
/** A point of the scene (x right-back, y left-front, z up) on the screen. */
const at = (x: number, y: number, z = 0): Point => [(x - y) * COS * UNIT, ((x + y) * 0.5 - z) * UNIT];
const poly = (...points: Point[]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/* The house: 4 by 3, walls 2.2 high, the ridge along x at 3.6. */
const RIDGE = { y: 1.5, z: 3.6 };
const EAVE = { y: 3.25, z: 1.97 };
const roofAt = (x: number, v: number): Point => at(x, mix(RIDGE.y, EAVE.y, v), mix(RIDGE.z, EAVE.z, v));

const HOUSE = {
  ground: poly(at(-3.5, -1.5), at(7.5, -1.5), at(7.5, 5.5), at(-3.5, 5.5)),
  backRoof: poly(at(-0.2, -0.25, 1.97), at(4.2, -0.25, 1.97), at(4.2, RIDGE.y, RIDGE.z), at(-0.2, RIDGE.y, RIDGE.z)),
  gable: poly(at(4, 0), at(4, 3), at(4, 3, 2.2), at(4, RIDGE.y, RIDGE.z), at(4, 0, 2.2)),
  front: poly(at(0, 3), at(4, 3), at(4, 3, 2.2), at(0, 3, 2.2)),
  roof: poly(at(-0.2, RIDGE.y, RIDGE.z), at(4.2, RIDGE.y, RIDGE.z), at(4.2, EAVE.y, EAVE.z), at(-0.2, EAVE.y, EAVE.z)),
  door: poly(at(2.7, 3), at(3.4, 3), at(3.4, 3, 1.5), at(2.7, 3, 1.5)),
  windows: [
    poly(at(0.5, 3, 0.9), at(1.4, 3, 0.9), at(1.4, 3, 1.7), at(0.5, 3, 1.7)),
    poly(at(1.7, 3, 0.9), at(2.3, 3, 0.9), at(2.3, 3, 1.7), at(1.7, 3, 1.7)),
    poly(at(4, 0.6, 0.9), at(4, 1.4, 0.9), at(4, 1.4, 1.7), at(4, 0.6, 1.7)),
    poly(at(4, 1.8, 0.9), at(4, 2.5, 0.9), at(4, 2.5, 1.7), at(4, 1.8, 1.7)),
    poly(at(4, 1.2, 2.35), at(4, 1.8, 2.35), at(4, 1.8, 2.85), at(4, 1.2, 2.85)),
  ],
  panels: [0, 1, 2, 3].flatMap((column) =>
    [0, 1].map((row) => {
      const x0 = 0.35 + column * 0.85;
      const x1 = x0 + 0.78;
      const v0 = 0.12 + row * 0.4;
      const v1 = v0 + 0.36;
      return poly(roofAt(x0, v0), roofAt(x1, v0), roofAt(x1, v1), roofAt(x0, v1));
    }),
  ),
};

/* The battery on the ground beside the gable. */
const BOX = { x0: 5.0, x1: 5.9, y0: 1.2, y1: 2.0, z: 1.6 };
const BATTERY = {
  top: poly(at(BOX.x0, BOX.y0, BOX.z), at(BOX.x1, BOX.y0, BOX.z), at(BOX.x1, BOX.y1, BOX.z), at(BOX.x0, BOX.y1, BOX.z)),
  side: poly(at(BOX.x1, BOX.y0), at(BOX.x1, BOX.y1), at(BOX.x1, BOX.y1, BOX.z), at(BOX.x1, BOX.y0, BOX.z)),
  face: (fill: number) =>
    poly(at(BOX.x0, BOX.y1), at(BOX.x1, BOX.y1), at(BOX.x1, BOX.y1, BOX.z * fill), at(BOX.x0, BOX.y1, BOX.z * fill)),
};

/* The gas meter on the front, left of the windows. */
const GAS = {
  front: poly(at(-0.9, 3.7), at(-0.3, 3.7), at(-0.3, 3.7, 1.0), at(-0.9, 3.7, 1.0)),
  side: poly(at(-0.3, 3.3), at(-0.3, 3.7), at(-0.3, 3.7, 1.0), at(-0.3, 3.3, 1.0)),
  top: poly(at(-0.9, 3.3, 1.0), at(-0.3, 3.3, 1.0), at(-0.3, 3.7, 1.0), at(-0.9, 3.7, 1.0)),
};

const [PYLON_X, PYLON_Y] = at(-2.6, 4.6);
const PYLON_H = 96;
const PYLON = {
  legs: `M${PYLON_X - 11} ${PYLON_Y} L${PYLON_X - 2} ${PYLON_Y - PYLON_H} M${PYLON_X + 11} ${PYLON_Y} L${PYLON_X + 2} ${PYLON_Y - PYLON_H}`,
  lattice: [0.2, 0.45, 0.7]
    .map((t) => {
      const y0 = PYLON_Y - PYLON_H * t;
      const y1 = PYLON_Y - PYLON_H * (t + 0.25);
      const w0 = 11 - 9 * t;
      const w1 = 11 - 9 * (t + 0.25);
      return `M${PYLON_X - w0} ${y0} L${PYLON_X + w1} ${y1} M${PYLON_X + w0} ${y0} L${PYLON_X - w1} ${y1}`;
    })
    .join(" "),
  arms: `M${PYLON_X - 20} ${PYLON_Y - PYLON_H + 14} L${PYLON_X + 20} ${PYLON_Y - PYLON_H + 14} M${PYLON_X - 14} ${PYLON_Y - PYLON_H + 30} L${PYLON_X + 14} ${PYLON_Y - PYLON_H + 30}`,
};

/* Where the flows meet: a glow on the front wall. */
const HUB = at(2, 3, 1.1);
const SOLAR_AT = roofAt(2.05, 0.5);
const [GRID_ARM_X, GRID_ARM_Y] = [PYLON_X + 18, PYLON_Y - PYLON_H + 16];
const HOUSE_CORNER = at(0, 3, 2.05);
const BATTERY_AT = at((BOX.x0 + BOX.x1) / 2, (BOX.y0 + BOX.y1) / 2, BOX.z);
const GAS_AT = at(-0.6, 3.5, 1.0);
const SUN: Point = [128, -86];

const curve = (from: Point, to: Point, lift: number) => {
  const mx = (from[0] + to[0]) / 2;
  const my = (from[1] + to[1]) / 2 - lift;
  return `M${from[0].toFixed(1)} ${from[1].toFixed(1)} Q${mx.toFixed(1)} ${my.toFixed(1)} ${to[0].toFixed(1)} ${to[1].toFixed(1)}`;
};

const FLOWS = {
  solar: `M${SUN[0] - 10} ${SUN[1] + 12} Q${SUN[0] - 70} ${SUN[1] + 20} ${SOLAR_AT[0].toFixed(1)} ${SOLAR_AT[1].toFixed(1)} L${HUB[0].toFixed(1)} ${HUB[1].toFixed(1)}`,
  grid: `M${GRID_ARM_X} ${GRID_ARM_Y} Q${(GRID_ARM_X + HOUSE_CORNER[0]) / 2} ${Math.max(GRID_ARM_Y, HOUSE_CORNER[1]) + 22} ${HOUSE_CORNER[0].toFixed(1)} ${HOUSE_CORNER[1].toFixed(1)} L${HUB[0].toFixed(1)} ${HUB[1].toFixed(1)}`,
  battery: curve(BATTERY_AT, HUB, 34),
  gas: curve(GAS_AT, HUB, 14),
};

/** Seconds a dash takes round: quick when much flows, slow when little. */
function pace(value: number | undefined): string {
  const size = Math.abs(value ?? 0);
  return `${Math.max(0.35, 2.4 - Math.log10(Math.max(size, 1)) * 0.55).toFixed(2)}s`;
}
/** A line as thick as what goes through it, within reason. */
function weight(value: number | undefined): string {
  const size = Math.abs(value ?? 0);
  return (1.6 + Math.min(3.4, Math.log10(Math.max(size, 1)) * 0.95)).toFixed(2);
}

const MOVING = 5;

function Flow(props: { kind: string; d: string; value: number | undefined; out?: boolean }) {
  const on = () => Math.abs(props.value ?? 0) >= MOVING;
  return (
    <g class="rb-en-line" data-kind={props.kind} data-on={on()}>
      <path class="rb-en-track" d={props.d} />
      <path
        class="rb-en-flow"
        d={props.d}
        data-dir={props.out ? "out" : "in"}
        style={{ "--rb-en-t": pace(props.value), "stroke-width": weight(props.value) }}
      />
    </g>
  );
}

function Label(props: { x: number; y: number; name: string; value: string; anchor?: "start" | "middle" | "end"; kind: string }) {
  return (
    <text class="rb-en-label" data-kind={props.kind} x={props.x} y={props.y} text-anchor={props.anchor ?? "middle"}>
      <tspan class="rb-en-label-value" x={props.x}>
        {props.value}
      </tspan>
      <tspan class="rb-en-label-name" x={props.x} dy="12">
        {props.name}
      </tspan>
    </text>
  );
}

export function EnergyHouse(props: { plan: Plan; live: Live }) {
  const solarOn = () => (props.live.solar ?? 0) >= MOVING;
  const fill = () => Math.min(1, Math.max(0.04, (props.live.soc ?? 0) / 100));
  const gridLabel = () => {
    const value = props.live.grid;
    if (value === undefined) return "—";
    if (Math.abs(value) < MOVING) return "0 W";
    return `${value < 0 ? "↑" : "↓"} ${powerText(Math.abs(value))}`;
  };
  const batteryLabel = () => {
    const soc = props.live.soc;
    const power = props.live.battery;
    const parts = [soc !== undefined ? `${Math.round(soc)}%` : undefined];
    if (power !== undefined && Math.abs(power) >= MOVING) parts.push(`${power < 0 ? "+" : "−"}${powerText(Math.abs(power))}`);
    return parts.filter(Boolean).join(" · ") || "—";
  };
  return (
    <svg
      class="rb-en-house"
      viewBox="-185 -112 370 262"
      role="img"
      aria-label={`Home uses ${powerText(props.live.home)}`}
      data-solar={solarOn()}
      data-lit={(props.live.home ?? 0) >= MOVING}
    >
      <polygon class="rb-en-ground" points={HOUSE.ground} />

      {/* The sun, lit while the panels make something. */}
      <Show when={props.plan.solar.power.length || props.plan.solar.energy.length}>
        <g class="rb-en-sun" transform={`translate(${SUN[0]} ${SUN[1]})`}>
          <circle class="rb-en-sun-glow" r="24" />
          <circle class="rb-en-sun-core" r="11" />
        </g>
      </Show>

      {/* The grid: a pylon at the back left. */}
      <Show when={props.plan.grid}>
        <g class="rb-en-pylon">
          <path d={PYLON.legs} />
          <path d={PYLON.lattice} />
          <path d={PYLON.arms} />
        </g>
      </Show>

      <polygon class="rb-en-face rb-en-roof-back" points={HOUSE.backRoof} />
      <polygon class="rb-en-face rb-en-wall-side" points={HOUSE.gable} />
      <polygon class="rb-en-face rb-en-wall-front" points={HOUSE.front} />
      <For each={HOUSE.windows}>{(points) => <polygon class="rb-en-window" points={points} />}</For>
      <polygon class="rb-en-door" points={HOUSE.door} />
      <polygon class="rb-en-face rb-en-roof" points={HOUSE.roof} />
      <Show when={props.plan.solar.power.length || props.plan.solar.energy.length}>
        <For each={HOUSE.panels}>{(points) => <polygon class="rb-en-panel" points={points} />}</For>
      </Show>

      <Show when={props.plan.gas}>
        <g class="rb-en-gasmeter">
          <polygon class="rb-en-face rb-en-wall-side" points={GAS.side} />
          <polygon class="rb-en-face rb-en-gas-front" points={GAS.front} />
          <polygon class="rb-en-face rb-en-roof" points={GAS.top} />
        </g>
      </Show>

      <Show when={props.plan.battery}>
        <g class="rb-en-battery">
          <polygon class="rb-en-face rb-en-battery-side" points={BATTERY.side} />
          <polygon class="rb-en-face rb-en-battery-front" points={BATTERY.face(1)} />
          <polygon class="rb-en-battery-fill" points={BATTERY.face(fill())} data-low={(props.live.soc ?? 100) < 20} />
          <polygon class="rb-en-face rb-en-battery-top" points={BATTERY.top} />
        </g>
      </Show>

      {/* What flows, drawn over the house towards the glow on its front. */}
      <Show when={props.plan.solar.power.length}>
        <Flow kind="solar" d={FLOWS.solar} value={props.live.solar} />
      </Show>
      <Show when={props.plan.grid}>
        <Flow kind={(props.live.grid ?? 0) < 0 ? "export" : "grid"} d={FLOWS.grid} value={props.live.grid} out={(props.live.grid ?? 0) < 0} />
      </Show>
      <Show when={props.plan.battery}>
        <Flow kind="battery" d={FLOWS.battery} value={props.live.battery} out={(props.live.battery ?? 0) < 0} />
      </Show>
      <Show when={props.plan.gas}>
        <Flow kind="gas" d={FLOWS.gas} value={props.live.gas?.value ? props.live.gas.value * 1000 : 0} />
      </Show>
      <circle class="rb-en-hub" cx={HUB[0]} cy={HUB[1]} r="5" />

      <Show when={props.plan.solar.power.length}>
        <Label kind="solar" x={SUN[0]} y={SUN[1] + 38} name="Solar" value={powerText(props.live.solar)} />
      </Show>
      <Show when={props.plan.grid}>
        <Label kind="grid" x={PYLON_X} y={PYLON_Y - PYLON_H - 16} name="Grid" value={gridLabel()} />
      </Show>
      <Show when={props.plan.battery}>
        <Label kind="battery" x={BATTERY_AT[0] + 20} y={BATTERY_AT[1] + 4} anchor="start" name="Battery" value={batteryLabel()} />
      </Show>
      <Show when={props.plan.gas && props.live.gas}>
        {(gas) => (
          <Label kind="gas" x={GAS_AT[0] - 26} y={GAS_AT[1] + 30} name="Gas" value={`${gas().value.toFixed(2)} ${gas().unit}`} />
        )}
      </Show>
      <Label kind="home" x={HUB[0] + 18} y={HUB[1] + 62} name="Home" value={powerText(props.live.home)} />
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* The panel                                                           */
/* ------------------------------------------------------------------ */

function Tile(props: { icon: string; kind: string; label: string; value: string; note?: string }) {
  return (
    <div class="rb-en-tile" data-kind={props.kind}>
      <Icon icon={props.icon} width="18" />
      <span class="rb-en-tile-label">{props.label}</span>
      <b class="rb-en-tile-value">{props.value}</b>
      <Show when={props.note}>
        <small class="rb-en-tile-note">{props.note}</small>
      </Show>
    </div>
  );
}

export function EnergyPanel(props: { plan: Plan; live: Live }) {
  const today = useToday(() => props.plan);
  const solar = () => total(today(), props.plan.solar.energy);
  const imported = () => total(today(), props.plan.grid?.imports);
  const exported = () => total(today(), props.plan.grid?.exports);
  const charged = () => total(today(), props.plan.battery?.charged);
  const discharged = () => total(today(), props.plan.battery?.discharged);
  const used = () => {
    if (!today()) return undefined;
    return Math.max(0, (solar() ?? 0) + (imported() ?? 0) - (exported() ?? 0) + (discharged() ?? 0) - (charged() ?? 0));
  };
  /* How much of what the house used came from its own roof and battery. */
  const own = () => {
    const home = used();
    if (!home || imported() === undefined) return undefined;
    return Math.min(100, Math.max(0, Math.round((1 - (imported() ?? 0) / home) * 100)));
  };
  const gasUnit = () => getEntityView(props.plan.gas?.energy[0] ?? "")?.unitOfMeasurement ?? "m³";

  const devices = createMemo(() =>
    props.plan.devices
      .map((device) => ({
        id: device.energy,
        name: deviceName(device),
        icon: getEntityView(device.energy)?.icon ?? getEntityView(device.power ?? "")?.icon ?? undefined,
        power: watts(device.power),
        today: today()?.[device.energy],
      }))
      .sort((a, b) => (b.power ?? -1) - (a.power ?? -1) || (b.today ?? 0) - (a.today ?? 0) || a.name.localeCompare(b.name, "en")),
  );
  const most = () => Math.max(1, ...devices().map((device) => device.power ?? 0));

  return (
    <div class="rb-energy">
      <div class="rb-en-scene">
        <EnergyHouse plan={props.plan} live={props.live} />
      </div>

      <section class="rb-en-section">
        <header class="rb-en-head">
          <h3>Today</h3>
          <Show when={own() !== undefined}>
            <span class="rb-en-own" title="Self-sufficiency">
              <Icon icon="mdi:home-lightning-bolt-outline" width="14" />
              {own()}% own power
            </span>
          </Show>
        </header>
        <div class="rb-en-tiles">
          <Tile kind="home" icon="mdi:home-outline" label="Used" value={energyText(used())} />
          <Show when={props.plan.solar.energy.length}>
            <Tile kind="solar" icon="mdi:solar-power-variant-outline" label="Solar" value={energyText(solar())} />
          </Show>
          <Show when={props.plan.grid}>
            <Tile
              kind="grid"
              icon="mdi:transmission-tower"
              label="From grid"
              value={energyText(imported())}
              note={props.plan.grid?.exports.length ? `${energyText(exported())} fed in` : undefined}
            />
          </Show>
          <Show when={props.plan.battery}>
            <Tile
              kind="battery"
              icon="mdi:home-battery-outline"
              label="Battery"
              value={energyText(discharged())}
              note={`${energyText(charged())} charged`}
            />
          </Show>
          <Show when={props.plan.gas}>
            <Tile kind="gas" icon="mdi:fire" label="Gas" value={energyText(total(today(), props.plan.gas?.energy), gasUnit())} />
          </Show>
          <Show when={props.plan.water}>
            <Tile
              kind="water"
              icon="mdi:water-outline"
              label="Water"
              value={energyText(total(today(), props.plan.water?.energy), getEntityView(props.plan.water?.energy[0] ?? "")?.unitOfMeasurement ?? "m³")}
            />
          </Show>
        </div>
        <Show when={own() !== undefined}>
          <div class="rb-en-own-bar" style={{ "--rb-en-own": `${own()}%` }}>
            <i />
          </div>
        </Show>
      </section>

      <Show when={devices().length}>
        <section class="rb-en-section">
          <header class="rb-en-head">
            <h3>Devices</h3>
            <span class="rb-en-meta">
              {powerText(devices().reduce((all, device) => all + Math.max(0, device.power ?? 0), 0))} now
            </span>
          </header>
          <ul class="rb-en-devices">
            <For each={devices()}>
              {(device) => (
                <li
                  class="rb-en-device"
                  data-on={(device.power ?? 0) >= 1}
                  style={{ "--rb-en-share": `${Math.round((Math.max(0, device.power ?? 0) / most()) * 100)}%` }}
                >
                    <span class="rb-en-device-icon">
                      <Icon icon={device.icon ?? "mdi:power-plug-outline"} width="18" />
                    </span>
                    <span class="rb-en-device-name rb-truncate">{device.name}</span>
                    <span class="rb-en-device-power">{device.power === undefined ? "—" : powerText(device.power)}</span>
                    <span class="rb-en-device-today">{device.today === undefined ? "" : energyText(device.today)}</span>
                    <i class="rb-en-device-bar" />
                </li>
              )}
            </For>
          </ul>
        </section>
      </Show>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The strip over the phone's tab bar                                  */
/* ------------------------------------------------------------------ */

export function EnergyBar(props: { plan: Plan; live: Live; onOpen: () => void }) {
  const item = (kind: string, icon: string, value: JSX.Element) => (
    <span class="rb-enbar-item" data-kind={kind}>
      <Icon icon={icon} width="16" />
      <b>{value}</b>
    </span>
  );
  const grid = () => props.live.grid;
  return (
    <button type="button" class="rb-enbar" onClick={() => props.onOpen()} aria-label="Energy">
      <span class="rb-enbar-items">
        <Show when={props.plan.solar.power.length}>{item("solar", "mdi:solar-power-variant-outline", powerText(props.live.solar))}</Show>
        {item("home", "mdi:home-lightning-bolt-outline", powerText(props.live.home))}
        <Show when={props.plan.grid}>
          {item(
            (grid() ?? 0) < -MOVING ? "export" : "grid",
            (grid() ?? 0) < -MOVING ? "mdi:transmission-tower-export" : "mdi:transmission-tower-import",
            powerText(grid() === undefined ? undefined : Math.abs(grid()!)),
          )}
        </Show>
        <Show when={props.plan.battery}>
          {item(
            "battery",
            (props.live.battery ?? 0) < -MOVING ? "mdi:battery-charging-high" : "mdi:home-battery-outline",
            props.live.soc !== undefined ? `${Math.round(props.live.soc)}%` : powerText(props.live.battery),
          )}
        </Show>
      </span>
      <Icon class="rb-enbar-caret" icon="mdi:chevron-up" width="18" />
    </button>
  );
}
