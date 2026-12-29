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
  battery?: { charged: string[]; discharged: string[]; power: Rate[]; soc?: string; name?: string };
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

/** What the battery's device is called, for its reading. */
function deviceOf(ids: (string | undefined)[]): string | undefined {
  for (const id of ids) {
    const device = id ? haStore.devices[haStore.entityRegistry[id]?.device_id ?? ""] : undefined;
    const name = device?.name_by_user || device?.name;
    if (name) return name;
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
  if (plan.battery) {
    plan.battery.soc = socFor(plan.battery.power);
    plan.battery.name = deviceOf([plan.battery.soc, ...plan.battery.power.flatMap((rate) => [rate.from, rate.to, rate.net])]);
  }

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
/* A day, and the week up to it, from the recorder                     */
/* ------------------------------------------------------------------ */

type Totals = Record<string, number>;
const DAY_MS = 86_400_000;

/** Midnight at the start of a day, local time. */
export function dayOf(when: Date | number): Date {
  const day = new Date(when);
  day.setHours(0, 0, 0, 0);
  return day;
}
const addDays = (day: Date, by: number) => new Date(day.getFullYear(), day.getMonth(), day.getDate() + by);
const sameDay = (a: Date, b: Date) => a.getTime() === b.getTime();

/** The statistics the house's balance is made of. */
function balanceIds(plan: Plan): string[] {
  return [
    ...plan.solar.energy,
    ...(plan.grid?.imports ?? []),
    ...(plan.grid?.exports ?? []),
    ...(plan.battery?.charged ?? []),
    ...(plan.battery?.discharged ?? []),
  ];
}

type Rows = Record<string, { start: number | string; change?: number | null }[]>;

async function statistics(ids: string[], start: Date, end: Date, period: "hour" | "day"): Promise<Rows> {
  if (!ids.length) return {};
  return (
    (await hass().connection.sendMessagePromise<Rows>({
      type: "recorder/statistics_during_period",
      start_time: start.toISOString(),
      end_time: end.toISOString(),
      statistic_ids: ids,
      period,
      types: ["change"],
      units: { energy: "kWh", volume: "m³" },
    })) ?? {}
  );
}
const startOf = (row: { start: number | string }) => (typeof row.start === "number" ? row.start : Date.parse(row.start));
const changeOf = (row: { change?: number | null }) => (typeof row.change === "number" ? row.change : 0);

/** Every few minutes while the panel is open, so today keeps up. */
function useTick(minutes: number): Accessor<number> {
  const [tick, setTick] = createSignal(0);
  onMount(() => {
    const timer = setInterval(() => setTick((n) => n + 1), minutes * 60_000);
    onCleanup(() => clearInterval(timer));
  });
  return tick;
}

export type DayData = { totals: Totals; hours: Record<string, number[]> };

/** What each statistic gathered over a day, in all and hour by hour. */
function useDay(plan: Accessor<Plan>, day: Accessor<Date>): Accessor<DayData | undefined> {
  const tick = useTick(5);
  const ids = createMemo(() => [
    ...balanceIds(plan()),
    ...(plan().gas?.energy ?? []),
    ...(plan().water?.energy ?? []),
    ...plan().devices.map((device) => device.energy),
  ]);
  const [data] = createResource(
    () => ({ ids: ids(), start: day().getTime(), tick: sameDay(day(), dayOf(Date.now())) ? tick() : 0 }),
    async ({ ids: wanted, start }): Promise<DayData> => {
      const from = new Date(start);
      const rows = await statistics(wanted, from, addDays(from, 1), "hour");
      const totals: Totals = {};
      const hours: Record<string, number[]> = {};
      for (const [id, list] of Object.entries(rows)) {
        const hourly = new Array<number>(24).fill(0);
        let all = 0;
        for (const row of list) {
          const hour = new Date(startOf(row)).getHours();
          hourly[hour] += changeOf(row);
          all += changeOf(row);
        }
        totals[id] = all;
        hours[id] = hourly;
      }
      return { totals, hours };
    },
  );
  return () => data.latest;
}

export type WeekData = { days: Date[]; totals: Record<string, number[]> };

/** The seven days up to and with a day, a total a day. */
function useWeek(plan: Accessor<Plan>, day: Accessor<Date>): Accessor<WeekData | undefined> {
  const tick = useTick(15);
  const [data] = createResource(
    () => ({ ids: balanceIds(plan()), start: day().getTime(), tick: sameDay(day(), dayOf(Date.now())) ? tick() : 0 }),
    async ({ ids, start }): Promise<WeekData> => {
      const last = new Date(start);
      const days = Array.from({ length: 7 }, (_, i) => addDays(last, i - 6));
      const rows = await statistics(ids, days[0]!, addDays(last, 1), "day");
      const totals: Record<string, number[]> = {};
      for (const [id, list] of Object.entries(rows)) {
        const each = new Array<number>(7).fill(0);
        for (const row of list) {
          const at = days.findIndex((d) => sameDay(d, dayOf(startOf(row))));
          if (at >= 0) each[at] += changeOf(row);
        }
        totals[id] = each;
      }
      return { days, totals };
    },
  );
  return () => data.latest;
}

const total = (totals: Totals | undefined, ids: string[] | undefined) =>
  totals && ids?.length ? ids.reduce((all, id) => all + (totals[id] ?? 0), 0) : undefined;

type Balance = { solar: number; imported: number; exported: number; charged: number; discharged: number; used: number; own: number };

/** The house's balance from a way of reading each statistic. */
function balanceOf(plan: Plan, read: (id: string) => number): Balance {
  const add = (ids: string[] | undefined) => (ids ?? []).reduce((all, id) => all + read(id), 0);
  const solar = add(plan.solar.energy);
  const imported = add(plan.grid?.imports);
  const exported = add(plan.grid?.exports);
  const charged = add(plan.battery?.charged);
  const discharged = add(plan.battery?.discharged);
  const used = Math.max(0, solar + imported - exported + discharged - charged);
  return { solar, imported, exported, charged, discharged, used, own: Math.max(0, used - imported) };
}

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
/** A device's name: the one the energy setup gives it, else its device's in
    Home Assistant (a plug's sensors are all called "Power" on their own),
    else the sensor's full name without "power" on the end. */
function deviceName(device: Device): string {
  if (device.name) return device.name;
  const owner = deviceOf([device.power, device.energy]);
  if (owner) return owner;
  const view = getEntityView(device.power ?? device.energy) ?? getEntityView(device.energy);
  const name = view?.friendlyName || view?.name || device.energy;
  return name.replace(/\s+(power|energy|leistung|energie|verbrauch|consumption)$/i, "").trim() || name;
}

/* ------------------------------------------------------------------ */
/* The house: a soft render of a home under its sky                    */
/* ------------------------------------------------------------------ */

/* Drawn in an oblique view from the front left: x runs along the long
   wall (to the right, rising a little), z comes towards the viewer (down
   and right), y is up. One unit is about a third of a metre's drawing. */
const UNIT = 25;
const ORIGIN = { x: 40, y: 306 };
const EX = { x: 0.92, y: -0.2 };
const EZ = { x: 0.55, y: 0.32 };
type Point = readonly [number, number];
const at = (x: number, y: number, z: number): Point => [
  ORIGIN.x + (x * EX.x + z * EZ.x) * UNIT,
  ORIGIN.y + (x * EX.y + z * EZ.y - y) * UNIT,
];
const poly = (...points: Point[]) => points.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(" ");
const line = (...points: Point[]) => points.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
const mix = (a: number, b: number, t: number) => a + (b - a) * t;

/* The main house: 10 long, 5 deep, walls 3.2 high, the ridge at 5.6
   over the middle, the roof reaching 0.4 past the walls. */
const L = 10;
const D = 5;
const WALL = 3.2;
const RIDGE = { y: 5.6, z: D / 2 };
const EAVE = { y: 3.0, z: D + 0.4 };
const BACK_EAVE = { y: 3.0, z: -0.4 };
/** A point on the front slope: v 0 at the ridge, 1 at the eave. */
const roof = (x: number, v: number): Point => at(x, mix(RIDGE.y, EAVE.y, v), mix(RIDGE.z, EAVE.z, v));
/** The roof's height over a depth on the front slope. */
const roofY = (z: number) => RIDGE.y - ((z - RIDGE.z) / (EAVE.z - RIDGE.z)) * (RIDGE.y - EAVE.y);

const clapboards = (from: number, to: number, face: (y: number) => [Point, Point]) => {
  const out: string[] = [];
  for (let y = from; y < to; y += 0.32) {
    const [a, b] = face(y);
    out.push(line(a, b));
  }
  return out.join(" ");
};

/* The garage at the right end, lower, with a flat roof. */
const GARAGE = { x0: L, x1: L + 4.2, z0: 1, z1: D, h: 2.6 };
/* The dormer on the front slope, over the meter. */
const DORMER = { x0: 6.1, x1: 7.9, z: 4.3, top: 5.0 };
const DORMER_BACK = RIDGE.z + ((RIDGE.y - DORMER.top) / (RIDGE.y - EAVE.y)) * (EAVE.z - RIDGE.z);
/* The battery on the ground in front, the meter box on the wall. */
const BATTERY = { x0: 3.2, x1: 4.5, z0: 5.3, z1: 5.95, h: 0.6 };
const METER = { x0: 6.75, x1: 7.55, y0: 1.15, y1: 2.15, z: D + 0.12 };
/* The gas meter, low on the gable by the front corner, under the balcony. */
const GAS = { x: -0.06, y0: 0.3, y1: 0.95, z0: 4.46, z1: 4.94 };

const SCENE = {
  terrace: poly(at(-2.6, 0, 0.2), at(0, 0, 0.2), at(0, 0, D + 0.7), at(-2.6, 0, D + 0.7)),
  terraceEdge: poly(at(-2.6, 0, D + 0.7), at(0, 0, D + 0.7), at(0, -0.3, D + 0.7), at(-2.6, -0.3, D + 0.7)),
  garageFront: poly(at(GARAGE.x0, 0, GARAGE.z1), at(GARAGE.x1, 0, GARAGE.z1), at(GARAGE.x1, GARAGE.h, GARAGE.z1), at(GARAGE.x0, GARAGE.h, GARAGE.z1)),
  garageTop: poly(
    at(GARAGE.x0, GARAGE.h, GARAGE.z0 - 0.2),
    at(GARAGE.x1 + 0.2, GARAGE.h, GARAGE.z0 - 0.2),
    at(GARAGE.x1 + 0.2, GARAGE.h, GARAGE.z1 + 0.25),
    at(GARAGE.x0, GARAGE.h, GARAGE.z1 + 0.25),
  ),
  garageFascia: poly(
    at(GARAGE.x0, GARAGE.h, GARAGE.z1 + 0.25),
    at(GARAGE.x1 + 0.2, GARAGE.h, GARAGE.z1 + 0.25),
    at(GARAGE.x1 + 0.2, GARAGE.h - 0.3, GARAGE.z1 + 0.25),
    at(GARAGE.x0, GARAGE.h - 0.3, GARAGE.z1 + 0.25),
  ),
  garageDoor: poly(at(GARAGE.x0 + 0.7, 0, GARAGE.z1), at(GARAGE.x1 - 0.3, 0, GARAGE.z1), at(GARAGE.x1 - 0.3, 2.0, GARAGE.z1), at(GARAGE.x0 + 0.7, 2.0, GARAGE.z1)),
  garageSlats: clapboards(0.25, 2.0, (y) => [at(GARAGE.x0 + 0.7, y, GARAGE.z1), at(GARAGE.x1 - 0.3, y, GARAGE.z1)]),
  garageLamp: at(GARAGE.x0 + 1.6, 2.2, GARAGE.z1),

  gable: poly(at(0, 0, 0), at(0, 0, D), at(0, WALL, D), at(0, RIDGE.y, RIDGE.z), at(0, WALL, 0)),
  front: poly(at(0, 0, D), at(L, 0, D), at(L, WALL, D), at(0, WALL, D)),
  frontBoards: clapboards(0.3, WALL, (y) => [at(0, y, D), at(L, y, D)]),
  gableBoards: clapboards(0.3, WALL, (y) => [at(0, y, 0), at(0, y, D)]),
  /* The glass of the gable, two floors high, under the roof. */
  glass: poly(at(0, 0.25, 0.6), at(0, 0.25, D - 0.6), at(0, 3.6, D - 0.6), at(0, 4.75, RIDGE.z), at(0, 3.6, 0.6)),
  mullions: [
    ...[1.6, 2.5, 3.4].map((z) => line(at(0, 0.25, z), at(0, Math.min(4.75, 3.6 + (1.15 * (RIDGE.z - Math.abs(z - RIDGE.z) - 0.6)) / (RIDGE.z - 0.6)), z))),
    line(at(0, 1.75, 0.6), at(0, 1.75, D - 0.6)),
  ].join(" "),
  balcony: poly(at(-0.5, 1.6, 0.4), at(0, 1.6, 0.4), at(0, 1.6, D + 0.3), at(-0.5, 1.6, D + 0.3)),
  balconyEdge: poly(at(-0.5, 1.6, D + 0.3), at(0, 1.6, D + 0.3), at(0, 1.42, D + 0.3), at(-0.5, 1.42, D + 0.3)),
  rail: line(at(-0.5, 2.4, 0.4), at(-0.5, 2.4, D + 0.3)),
  railGlass: poly(at(-0.5, 1.6, 0.4), at(-0.5, 1.6, D + 0.3), at(-0.5, 2.4, D + 0.3), at(-0.5, 2.4, 0.4)),
  /* The ground floor along the front: a darker band under the boards. */
  plinth: poly(at(0, 0, D), at(L, 0, D), at(L, 0.3, D), at(0, 0.3, D)),
  door: poly(at(1.0, 0.3, D), at(1.9, 0.3, D), at(1.9, 2.4, D), at(1.0, 2.4, D)),
  windows: [
    poly(at(2.6, 1.0, D), at(3.6, 1.0, D), at(3.6, 2.5, D), at(2.6, 2.5, D)),
    poly(at(8.3, 1.0, D), at(9.4, 1.0, D), at(9.4, 2.5, D), at(8.3, 2.5, D)),
  ],

  roof: poly(at(-0.35, RIDGE.y, RIDGE.z), at(L + 0.35, RIDGE.y, RIDGE.z), at(L + 0.35, EAVE.y, EAVE.z), at(-0.35, EAVE.y, EAVE.z)),
  /* The roof's edge over the gable, back and front, with some thickness. */
  verge: poly(
    at(-0.35, BACK_EAVE.y, BACK_EAVE.z),
    at(-0.35, RIDGE.y, RIDGE.z),
    at(-0.35, EAVE.y, EAVE.z),
    at(-0.35, EAVE.y - 0.32, EAVE.z),
    at(-0.35, RIDGE.y - 0.32, RIDGE.z),
    at(-0.35, BACK_EAVE.y - 0.32, BACK_EAVE.z),
  ),
  eave: poly(at(-0.35, EAVE.y, EAVE.z), at(L + 0.35, EAVE.y, EAVE.z), at(L + 0.35, EAVE.y - 0.3, EAVE.z), at(-0.35, EAVE.y - 0.3, EAVE.z)),
  ridgeCap: line(at(-0.35, RIDGE.y, RIDGE.z), at(L + 0.35, RIDGE.y, RIDGE.z)),
  /* The panels: two rows left of the dormer, two right of it. */
  panels: [
    ...[0, 1, 2, 3, 4, 5].flatMap((column) => [0, 1].map((row) => [0.3 + column * 0.95, row] as const)),
    ...[0].flatMap((column) => [0, 1].map((row) => [8.35 + column * 0.95, row] as const)),
  ].map(([x0, row]) => {
    const x1 = x0 + 0.88;
    const v0 = 0.08 + row * 0.44;
    const v1 = v0 + 0.4;
    return poly(roof(x0, v0), roof(x1, v0), roof(x1, v1), roof(x0, v1));
  }),

  dormerFront: poly(at(DORMER.x0, roofY(DORMER.z), DORMER.z), at(DORMER.x1, roofY(DORMER.z), DORMER.z), at(DORMER.x1, DORMER.top, DORMER.z), at(DORMER.x0, DORMER.top, DORMER.z)),
  dormerSide: poly(at(DORMER.x0, roofY(DORMER.z), DORMER.z), at(DORMER.x0, DORMER.top, DORMER.z), at(DORMER.x0, DORMER.top, DORMER_BACK)),
  dormerTop: poly(
    at(DORMER.x0 - 0.2, DORMER.top, DORMER_BACK),
    at(DORMER.x1 + 0.2, DORMER.top, DORMER_BACK),
    at(DORMER.x1 + 0.2, DORMER.top, DORMER.z + 0.3),
    at(DORMER.x0 - 0.2, DORMER.top, DORMER.z + 0.3),
  ),
  dormerFascia: poly(
    at(DORMER.x0 - 0.2, DORMER.top, DORMER.z + 0.3),
    at(DORMER.x1 + 0.2, DORMER.top, DORMER.z + 0.3),
    at(DORMER.x1 + 0.2, DORMER.top - 0.22, DORMER.z + 0.3),
    at(DORMER.x0 - 0.2, DORMER.top - 0.22, DORMER.z + 0.3),
  ),
  dormerWindow: poly(
    at(DORMER.x0 + 0.3, roofY(DORMER.z) + 0.12, DORMER.z),
    at(DORMER.x1 - 0.3, roofY(DORMER.z) + 0.12, DORMER.z),
    at(DORMER.x1 - 0.3, DORMER.top - 0.3, DORMER.z),
    at(DORMER.x0 + 0.3, DORMER.top - 0.3, DORMER.z),
  ),
  dormerBars: line(at((DORMER.x0 + DORMER.x1) / 2, roofY(DORMER.z) + 0.12, DORMER.z), at((DORMER.x0 + DORMER.x1) / 2, DORMER.top - 0.3, DORMER.z)),

  meterFront: poly(at(METER.x0, METER.y0, METER.z), at(METER.x1, METER.y0, METER.z), at(METER.x1, METER.y1, METER.z), at(METER.x0, METER.y1, METER.z)),
  meterSide: poly(at(METER.x0, METER.y0, D), at(METER.x0, METER.y0, METER.z), at(METER.x0, METER.y1, METER.z), at(METER.x0, METER.y1, D)),
  junction: poly(at(5.7, 1.45, D + 0.06), at(6.05, 1.45, D + 0.06), at(6.05, 1.8, D + 0.06), at(5.7, 1.8, D + 0.06)),

  batteryFront: poly(at(BATTERY.x0, 0, BATTERY.z1), at(BATTERY.x1, 0, BATTERY.z1), at(BATTERY.x1, BATTERY.h, BATTERY.z1), at(BATTERY.x0, BATTERY.h, BATTERY.z1)),
  batterySide: poly(at(BATTERY.x0, 0, BATTERY.z0), at(BATTERY.x0, 0, BATTERY.z1), at(BATTERY.x0, BATTERY.h, BATTERY.z1), at(BATTERY.x0, BATTERY.h, BATTERY.z0)),
  batteryTop: poly(at(BATTERY.x0, BATTERY.h, BATTERY.z0), at(BATTERY.x1, BATTERY.h, BATTERY.z0), at(BATTERY.x1, BATTERY.h, BATTERY.z1), at(BATTERY.x0, BATTERY.h, BATTERY.z1)),
  batteryLight: at(BATTERY.x1 - 0.35, BATTERY.h / 2, BATTERY.z1),
  batteryStripe: line(at(BATTERY.x0 + 0.05, 0.08, BATTERY.z1), at(BATTERY.x0 + 0.05, BATTERY.h - 0.08, BATTERY.z1)),

  gasFront: poly(at(GAS.x, GAS.y0, GAS.z0), at(GAS.x, GAS.y0, GAS.z1), at(GAS.x, GAS.y1, GAS.z1), at(GAS.x, GAS.y1, GAS.z0)),
  gasDial: at(GAS.x, GAS.y1 - 0.2, (GAS.z0 + GAS.z1) / 2),
};

/* The cables, each drawn from where its power comes from. */
const SOLAR_DROP = 3.85;
const CABLES = {
  solar: line(at(SOLAR_DROP, EAVE.y - 0.3, EAVE.z - 0.05), at(SOLAR_DROP, BATTERY.h, EAVE.z - 0.05)),
  /* From the battery to the meter, along the foot of the wall. */
  battery: line(at(BATTERY.x1, 0.3, D + 0.08), at((METER.x0 + METER.x1) / 2, 0.3, D + 0.08), at((METER.x0 + METER.x1) / 2, METER.y0, D + 0.08)),
  /* From the meter up into the house, to the dormer. */
  home: line(at((METER.x0 + METER.x1) / 2, METER.y1, D + 0.08), at((METER.x0 + METER.x1) / 2, EAVE.y - 0.3, D + 0.08), at((DORMER.x0 + DORMER.x1) / 2, roofY(DORMER.z), DORMER.z)),
  /* The grid comes in under the ground from the front right. */
  grid: line(at(9.0, 0, D + 3.4), at((METER.x0 + METER.x1) / 2 + 0.3, 0, D + 0.35), at((METER.x0 + METER.x1) / 2 + 0.3, METER.y0, D + 0.12)),
  junction: line(at(6.05, 1.62, D + 0.06), at(METER.x0, 1.62, D + 0.08)),
  /* Gas comes in under the terrace from the front, up into its meter. */
  gas: line(at(-1.9, 0, D + 1.2), at(-0.3, 0, GAS.z0 + 0.24), at(-0.3, GAS.y0, GAS.z0 + 0.24)),
};

/* Where each reading's dotted line points. */
const POINT = {
  solar: roof(3.4, 0.28),
  home: at((DORMER.x0 + DORMER.x1) / 2, DORMER.top + 0.05, DORMER.z - 0.2),
  battery: at(BATTERY.x0 + 0.2, 0, BATTERY.z1),
  grid: at(9.0, 0, D + 3.4),
  gas: at(GAS.x, GAS.y1 + 0.05, (GAS.z0 + GAS.z1) / 2),
};
const TOP = 92;
const FOOT = 392;

/* The clouds: soft white puffs, drifting while motion is welcome. */
const CLOUDS = [
  { x: 60, y: 140, r: 58, k: 0.62 },
  { x: 118, y: 120, r: 46, k: 0.55 },
  { x: 250, y: 50, r: 70, k: 0.5 },
  { x: 318, y: 78, r: 52, k: 0.58 },
  { x: 360, y: 150, r: 44, k: 0.42 },
];

/** Seconds a dash takes round: quick when much flows, slow when little. */
function pace(value: number | undefined): string {
  const size = Math.abs(value ?? 0);
  return `${Math.max(0.35, 2.4 - Math.log10(Math.max(size, 1)) * 0.55).toFixed(2)}s`;
}
/** A line as thick as what goes through it, within reason. */
function weight(value: number | undefined): string {
  const size = Math.abs(value ?? 0);
  return (1.8 + Math.min(2.6, Math.log10(Math.max(size, 1)) * 0.75)).toFixed(2);
}

const MOVING = 5;

function Cable(props: { kind: string; d: string; value: number | undefined; out?: boolean }) {
  const on = () => Math.abs(props.value ?? 0) >= MOVING;
  return (
    <g class="rb-en-line" data-kind={props.kind} data-on={on()}>
      <path class="rb-en-track" d={props.d} />
      <path
        class="rb-en-flow"
        d={props.d}
        data-dir={props.out ? "out" : "in"}
        style={{ "--rb-en-t": pace(props.value), "--rb-en-w": weight(props.value) }}
      />
    </g>
  );
}

/** A reading with its dotted line down (or up) to what it reads. */
function Reading(props: { kind: string; to: Point; name: string; value: string; foot?: boolean; side?: "left" | "right" }) {
  const x = () => props.to[0];
  const textX = () => (props.side === "left" ? x() - 10 : x() + 10);
  const anchor = () => (props.side === "left" ? "end" : "start");
  return (
    <g class="rb-en-reading" data-kind={props.kind}>
      <path class="rb-en-leader" d={props.foot ? line([x(), props.to[1] + 6], [x(), FOOT + 4]) : line([x(), TOP - 26], [x(), props.to[1] - 4])} />
      <circle class="rb-en-leader-dot" cx={x()} cy={props.foot ? FOOT + 4 : TOP - 26} r="2.6" />
      <text class="rb-en-reading-name" x={textX()} y={props.foot ? FOOT - 18 : TOP - 22} text-anchor={anchor()}>
        {props.name}
      </text>
      <text class="rb-en-reading-value" x={textX()} y={props.foot ? FOOT + 8 : TOP + 6} text-anchor={anchor()}>
        {props.value}
      </text>
    </g>
  );
}

/** The house with what flows through it. `bare` draws it as a room's
    picture, anchored to its foot, with no home load on it (the header
    says it); `flow` keeps the solar, battery and grid readings on their
    dotted lines; `crop` draws only the house and those readings. */
export function EnergyHouse(props: { plan: Plan; live: Live; bare?: boolean; crop?: boolean; flow?: boolean }) {
  const hasSolar = () => !!(props.plan.solar.power.length || props.plan.solar.energy.length);
  const solarOn = () => (props.live.solar ?? 0) >= MOVING;
  const grid = () => props.live.grid;
  const gridName = () => ((grid() ?? 0) < -MOVING ? "To grid" : "From grid");
  const batteryValue = () => {
    const soc = props.live.soc;
    const power = props.live.battery;
    const parts: string[] = [];
    if (soc !== undefined) parts.push(`${Math.round(soc)}%`);
    if (power !== undefined) parts.push(powerText(Math.abs(power) < MOVING ? 0 : Math.abs(power)));
    return parts.join(" · ") || "—";
  };
  const batteryName = () => {
    const power = props.live.battery ?? 0;
    const name = props.plan.battery?.name ?? "Battery";
    return power <= -MOVING && !props.plan.battery?.name ? "Battery charging" : name;
  };
  /* The sun shows through as much as the panels make, up to a bright day. */
  const sun = () => Math.min(1, (props.live.solar ?? 0) / 1500);
  return (
    <svg
      class="rb-en-house"
      viewBox={props.bare ? (props.crop ? (props.flow ? "-30 52 470 360" : "-30 102 470 300") : "0 -25 400 410") : "0 0 400 430"}
      preserveAspectRatio={props.bare ? "xMidYMax meet" : undefined}
      data-crop={!!props.crop}
      data-flow={!!props.flow}
      role="img"
      aria-label={`Home uses ${powerText(props.live.home)}`}
      data-solar={solarOn()}
      data-lit={(props.live.home ?? 0) >= MOVING}
    >
      <defs>
        <radialGradient id="rb-en-sun" cx="0.5" cy="0.5" r="0.5">
          <stop offset="0" stop-color="#fff6d6" />
          <stop offset="0.25" stop-color="#ffe08a" stop-opacity="0.9" />
          <stop offset="1" stop-color="#ffd166" stop-opacity="0" />
        </radialGradient>
        <radialGradient id="rb-en-ground" cx="0.55" cy="0.35" r="0.6">
          <stop offset="0" class="rb-en-ground-in" />
          <stop offset="1" class="rb-en-ground-out" />
        </radialGradient>
        <linearGradient id="rb-en-glass" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" class="rb-en-glass-top" />
          <stop offset="1" class="rb-en-glass-foot" />
        </linearGradient>
        <filter id="rb-en-soft" x="-50%" y="-50%" width="200%" height="200%">
          <feGaussianBlur stdDeviation="14" />
        </filter>
        <filter id="rb-en-shadow" x="-20%" y="-20%" width="140%" height="160%">
          <feGaussianBlur stdDeviation="6" />
        </filter>
      </defs>

      <Show when={hasSolar()}>
        <circle class="rb-en-sun" cx="330" cy="70" r="90" fill="url(#rb-en-sun)" style={{ opacity: String(sun()) }} />
      </Show>
      <g class="rb-en-clouds" filter="url(#rb-en-soft)">
        <For each={CLOUDS}>
          {(cloud) => <ellipse cx={cloud.x} cy={cloud.y} rx={cloud.r * 1.5} ry={cloud.r * cloud.k} />}
        </For>
      </g>

      {/* The ground, fading out at its edges so it has none. */}
      <ellipse class="rb-en-ground" cx="210" cy="330" rx="240" ry="96" fill="url(#rb-en-ground)" />
      <polygon class="rb-en-contact" points={poly(at(-1, 0, D + 1.6), at(GARAGE.x1 + 0.4, 0, D + 1.6), at(GARAGE.x1 + 0.4, 0, -0.6), at(-1, 0, -0.6))} filter="url(#rb-en-shadow)" />

      <polygon class="rb-en-terrace" points={SCENE.terrace} />
      <polygon class="rb-en-terrace-edge" points={SCENE.terraceEdge} />

      <polygon class="rb-en-roof-flat" points={SCENE.garageTop} />
      <polygon class="rb-en-wall rb-en-wall-front" points={SCENE.garageFront} />
      <polygon class="rb-en-fascia" points={SCENE.garageFascia} />
      <polygon class="rb-en-garage-door" points={SCENE.garageDoor} />
      <path class="rb-en-slats" d={SCENE.garageSlats} />
      <circle class="rb-en-lamp" cx={SCENE.garageLamp[0]} cy={SCENE.garageLamp[1]} r="2.4" />

      <polygon class="rb-en-wall rb-en-wall-side" points={SCENE.gable} />
      <path class="rb-en-boards" d={SCENE.gableBoards} />
      <polygon class="rb-en-glass" points={SCENE.glass} />
      <path class="rb-en-mullions" d={SCENE.mullions} />
      <Show when={props.plan.gas}>
        <polygon class="rb-en-gas-meter" points={SCENE.gasFront} />
        <circle class="rb-en-gas-dial" cx={SCENE.gasDial[0]} cy={SCENE.gasDial[1]} r="2.6" />
      </Show>
      <polygon class="rb-en-wall rb-en-wall-front" points={SCENE.front} />
      <path class="rb-en-boards" d={SCENE.frontBoards} />
      <polygon class="rb-en-plinth" points={SCENE.plinth} />
      <polygon class="rb-en-door" points={SCENE.door} />
      <For each={SCENE.windows}>{(points) => <polygon class="rb-en-window" points={points} />}</For>
      <polygon class="rb-en-slab" points={SCENE.balcony} />
      <polygon class="rb-en-slab-edge" points={SCENE.balconyEdge} />
      <polygon class="rb-en-rail-glass" points={SCENE.railGlass} />
      <path class="rb-en-rail" d={SCENE.rail} />

      <polygon class="rb-en-roof" points={SCENE.roof} />
      <Show when={hasSolar()}>
        <For each={SCENE.panels}>{(points) => <polygon class="rb-en-panel" points={points} />}</For>
      </Show>
      <path class="rb-en-ridge" d={SCENE.ridgeCap} />
      <polygon class="rb-en-fascia" points={SCENE.eave} />
      <polygon class="rb-en-verge" points={SCENE.verge} />

      <polygon class="rb-en-wall rb-en-wall-side" points={SCENE.dormerSide} />
      <polygon class="rb-en-wall rb-en-wall-front" points={SCENE.dormerFront} />
      <polygon class="rb-en-window rb-en-dormer-window" points={SCENE.dormerWindow} />
      <path class="rb-en-mullions" d={SCENE.dormerBars} />
      <polygon class="rb-en-roof-flat" points={SCENE.dormerTop} />
      <polygon class="rb-en-fascia" points={SCENE.dormerFascia} />

      <Show when={props.plan.grid}>
        <polygon class="rb-en-box-side" points={SCENE.meterSide} />
        <polygon class="rb-en-box" points={SCENE.meterFront} />
        <polygon class="rb-en-box" points={SCENE.junction} />
        <path class="rb-en-wire" d={CABLES.junction} />
      </Show>

      <Show when={props.plan.battery}>
        <polygon class="rb-en-bank-side" points={SCENE.batterySide} />
        <polygon class="rb-en-bank" points={SCENE.batteryFront} />
        <polygon class="rb-en-bank-top" points={SCENE.batteryTop} />
        <path class="rb-en-bank-stripe" d={SCENE.batteryStripe} />
        <circle
          class="rb-en-bank-light"
          cx={SCENE.batteryLight[0]}
          cy={SCENE.batteryLight[1]}
          r="4.2"
          data-low={(props.live.soc ?? 100) < 20}
        />
      </Show>

      {/* The cables, lit and running while power moves along them. */}
      <Show when={hasSolar()}>
        <Cable kind="solar" d={CABLES.solar} value={props.live.solar} />
      </Show>
      <Show when={props.plan.battery}>
        <Cable kind="battery" d={CABLES.battery} value={props.live.battery} out={(props.live.battery ?? 0) < 0} />
      </Show>
      <Cable kind="home" d={CABLES.home} value={props.live.home} />
      <Show when={props.plan.grid}>
        <Cable kind={(grid() ?? 0) < 0 ? "export" : "grid"} d={CABLES.grid} value={grid()} out={(grid() ?? 0) < 0} />
      </Show>
      {/* A thousandth of a cubic metre an hour taken as a watt, for the pace
          and the weight of the line: a boiler running reads like a kettle. */}
      <Show when={props.plan.gas}>
        <Cable kind="gas" d={CABLES.gas} value={(props.live.gas?.value ?? 0) * 1000} />
      </Show>

      <Show when={!props.bare || props.flow}>
      <Show when={hasSolar()}>
        <Reading kind="solar" to={POINT.solar} name="Solar" value={powerText(props.live.solar)} />
      </Show>
      <Show when={!props.bare}>
        <Reading kind="home" to={POINT.home} name="Home load" value={powerText(props.live.home)} />
      </Show>
      <Show when={props.bare && props.plan.gas}>
        <Reading
          kind="gas"
          to={POINT.gas}
          name="Gas"
          value={props.live.gas ? `${props.live.gas.value.toFixed(2)} ${props.live.gas.unit}`.trim() : "—"}
          side="left"
        />
      </Show>
      <Show when={props.plan.battery}>
        <Reading kind="battery" to={POINT.battery} name={batteryName()} value={batteryValue()} foot side="left" />
      </Show>
      <Show when={props.plan.grid}>
        <Reading
          kind="grid"
          to={POINT.grid}
          name={gridName()}
          value={grid() === undefined ? "—" : powerText(Math.abs(grid()!) < MOVING ? 0 : Math.abs(grid()!))}
          foot
          side="left"
        />
      </Show>
      <Show when={!props.bare && props.plan.gas && props.live.gas}>
        {(gas) => (
          <g class="rb-en-pill" transform={`translate(${((POINT.battery[0] + POINT.grid[0]) / 2).toFixed(1)} ${(POINT.grid[1] + 16).toFixed(1)})`}>
            <rect x="-38" y="-13" width="76" height="26" rx="13" />
            <text y="4.5" text-anchor="middle">{`${gas().value.toFixed(2)} ${gas().unit}`}</text>
          </g>
        )}
      </Show>
      </Show>
    </svg>
  );
}

/* ------------------------------------------------------------------ */
/* The panel                                                           */
/* ------------------------------------------------------------------ */

function Tile(props: { icon: string; kind: string; label: string; value: string; note?: string }) {
  return (
    <div class="rb-card rb-en-tile" data-kind={props.kind}>
      <Icon icon={props.icon} width="18" />
      <span class="rb-en-tile-label">{props.label}</span>
      <b class="rb-en-tile-value">{props.value}</b>
      <Show when={props.note}>
        <small class="rb-en-tile-note">{props.note}</small>
      </Show>
    </div>
  );
}

const pad = (n: number) => String(n).padStart(2, "0");
const isoDay = (day: Date) => `${day.getFullYear()}-${pad(day.getMonth() + 1)}-${pad(day.getDate())}`;

function dayName(day: Date): string {
  const today = dayOf(Date.now());
  if (sameDay(day, today)) return "Today";
  if (sameDay(day, addDays(today, -1))) return "Yesterday";
  return day.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
}

/** Back a day, forward a day, or any day from the calendar under the name. */
function DayPicker(props: { day: Date; onPick: (day: Date) => void }) {
  const today = () => dayOf(Date.now());
  const isToday = () => sameDay(props.day, today());
  return (
    <div class="rb-en-day">
      <button type="button" class="rb-en-day-step" aria-label="The day before" onClick={() => props.onPick(addDays(props.day, -1))}>
        <Icon icon="mdi:chevron-left" width="20" />
      </button>
      <label class="rb-en-day-name">
        <Icon icon="mdi:calendar-month-outline" width="16" />
        <span>{dayName(props.day)}</span>
        <input
          type="date"
          aria-label="Pick a day"
          max={isoDay(today())}
          value={isoDay(props.day)}
          onInput={(event) => {
            const [y, m, d] = event.currentTarget.value.split("-").map(Number);
            if (y && m && d) {
              const picked = new Date(y, m - 1, d);
              props.onPick(picked > today() ? today() : picked);
            }
          }}
        />
      </label>
      <button type="button" class="rb-en-day-step" aria-label="The day after" disabled={isToday()} onClick={() => props.onPick(addDays(props.day, 1))}>
        <Icon icon="mdi:chevron-right" width="20" />
      </button>
      <Show when={!isToday()}>
        <button type="button" class="rb-en-day-today" onClick={() => props.onPick(today())}>
          Today
        </button>
      </Show>
    </div>
  );
}

const CHART = { w: 340, h: 150, left: 4, right: 4, top: 14, foot: 18 };

/** A round step for an axis: 0.1, 0.2, 0.25, 0.5, 1, 2 … kWh. */
function niceTop(value: number): number {
  if (value <= 0) return 0.1;
  const scale = 10 ** Math.floor(Math.log10(value));
  for (const step of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (value <= step * scale) return step * scale;
  return 10 * scale;
}

/** The day hour by hour: what the house used, by where it came from, and
    what went out to the grid below the line. */
function HourChart(props: { plan: Plan; hours: Record<string, number[]>; today: boolean }) {
  const rows = createMemo(() =>
    Array.from({ length: 24 }, (_, hour) => {
      const b = balanceOf(props.plan, (id) => props.hours[id]?.[hour] ?? 0);
      return { hour, solar: Math.max(0, b.used - b.imported - b.discharged), battery: Math.min(b.discharged, b.used), grid: Math.min(b.imported, b.used), out: b.exported, used: b.used };
    }),
  );
  const up = () => niceTop(Math.max(...rows().map((row) => row.used)));
  const down = () => {
    const most = Math.max(...rows().map((row) => row.out));
    return most > 0 ? Math.min(up() * 0.6, niceTop(most)) : 0;
  };
  const plot = CHART.h - CHART.top - CHART.foot;
  const scale = () => plot / (up() + down());
  const axis = () => CHART.top + up() * scale();
  const slot = (CHART.w - CHART.left - CHART.right) / 24;
  const now = () => (props.today ? new Date().getHours() : -1);
  const [picked, setPicked] = createSignal<number>();
  const shown = () => rows()[picked() ?? -1];
  return (
    <div class="rb-card rb-en-chart">
      <div class="rb-en-chart-read">
        <Show
          when={shown()}
          fallback={
            <span>
              Up to <b>{energyText(up())}</b> an hour
            </span>
          }
        >
          {(row) => (
            <span>
              <b>
                {pad(row().hour)}:00–{pad(row().hour + 1)}:00
              </b>{" "}
              {energyText(row().used)} used
              <Show when={row().out > 0.005}> · {energyText(row().out)} fed in</Show>
            </span>
          )}
        </Show>
      </div>
      <svg class="rb-en-chart-svg" viewBox={`0 0 ${CHART.w} ${CHART.h}`} role="img" aria-label="Use through the day, hour by hour" onPointerLeave={() => setPicked(undefined)}>
        <line class="rb-en-grid-line" x1={CHART.left} x2={CHART.w - CHART.right} y1={CHART.top} y2={CHART.top} />
        <line class="rb-en-grid-line" x1={CHART.left} x2={CHART.w - CHART.right} y1={(CHART.top + axis()) / 2} y2={(CHART.top + axis()) / 2} />
        <For each={rows()}>
          {(row) => {
            const x = CHART.left + row.hour * slot + 1.2;
            const w = slot - 2.4;
            const h = (value: number) => Math.max(0, value * scale());
            return (
              <g
                class="rb-en-bar"
                data-now={row.hour === now()}
                data-picked={row.hour === picked()}
                data-later={props.today && row.hour > now()}
                onPointerEnter={() => setPicked(row.hour)}
                onClick={() => setPicked(row.hour)}
              >
                <rect class="rb-en-bar-hit" x={x - 1.2} y={CHART.top} width={slot} height={plot} />
                <rect class="rb-en-bar-grid" x={x} y={axis() - h(row.grid)} width={w} height={h(row.grid)} rx="1.5" />
                <rect class="rb-en-bar-battery" x={x} y={axis() - h(row.grid) - h(row.battery)} width={w} height={h(row.battery)} rx="1.5" />
                <rect class="rb-en-bar-solar" x={x} y={axis() - h(row.grid) - h(row.battery) - h(row.solar)} width={w} height={h(row.solar)} rx="1.5" />
                <rect class="rb-en-bar-out" x={x} y={axis()} width={w} height={h(row.out)} rx="1.5" />
              </g>
            );
          }}
        </For>
        <line class="rb-en-axis" x1={CHART.left} x2={CHART.w - CHART.right} y1={axis()} y2={axis()} />
        <For each={[0, 6, 12, 18]}>
          {(hour) => (
            <text class="rb-en-tick" x={CHART.left + hour * slot + 1} y={CHART.h - 4}>
              {pad(hour)}:00
            </text>
          )}
        </For>
      </svg>
      <div class="rb-en-legend">
        <Show when={props.plan.solar.energy.length}>
          <span data-kind="solar">Solar</span>
        </Show>
        <Show when={props.plan.battery}>
          <span data-kind="battery">Battery</span>
        </Show>
        <Show when={props.plan.grid}>
          <span data-kind="grid">Grid</span>
        </Show>
        <Show when={props.plan.grid?.exports.length}>
          <span data-kind="export">Fed in</span>
        </Show>
      </div>
    </div>
  );
}

/** The week up to the day: what the house used each day, its own power
    over the grid's; a day's bar picks that day. */
function WeekChart(props: { plan: Plan; week: WeekData; day: Date; onPick: (day: Date) => void }) {
  const days = createMemo(() =>
    props.week.days.map((day, i) => ({ day, ...balanceOf(props.plan, (id) => props.week.totals[id]?.[i] ?? 0) })),
  );
  const top = () => niceTop(Math.max(...days().map((d) => d.used)));
  const H = 96;
  return (
    <div class="rb-card rb-en-week">
      <For each={days()}>
        {(entry) => (
          <button
            type="button"
            class="rb-en-week-day"
            data-on={sameDay(entry.day, props.day)}
            onClick={() => props.onPick(entry.day)}
            aria-label={`${dayName(entry.day)}: ${energyText(entry.used)}`}
          >
            <span class="rb-en-week-value">{entry.used >= 10 ? Math.round(entry.used) : entry.used.toFixed(1)}</span>
            <span class="rb-en-week-bar" style={{ height: `${H}px` }}>
              <i class="rb-en-week-grid" style={{ height: `${(Math.min(entry.imported, entry.used) / top()) * 100}%` }} />
              <i class="rb-en-week-own" style={{ height: `${(entry.own / top()) * 100}%` }} />
            </span>
            <span class="rb-en-week-name">{entry.day.toLocaleDateString(undefined, { weekday: "narrow" })}</span>
          </button>
        )}
      </For>
    </div>
  );
}

/** The energy page: the house (unless the board draws it in its own
    picture), the day picked with its charts, and the devices. */
export function EnergyPanel(props: { plan: Plan; live: Live; house?: boolean }) {
  const [day, setDay] = createSignal(dayOf(Date.now()));
  const isToday = () => sameDay(day(), dayOf(Date.now()));
  const data = useDay(() => props.plan, day);
  const week = useWeek(() => props.plan, day);
  const totals = () => data()?.totals;
  const sum = () => {
    const known = totals();
    return known ? balanceOf(props.plan, (id) => known[id] ?? 0) : undefined;
  };
  /* How much of what the house used came from its own roof and battery. */
  const own = () => {
    const b = sum();
    if (!b?.used || !props.plan.grid) return undefined;
    return Math.min(100, Math.max(0, Math.round((b.own / b.used) * 100)));
  };
  const gasUnit = () => getEntityView(props.plan.gas?.energy[0] ?? "")?.unitOfMeasurement ?? "m³";

  const devices = createMemo(() => {
    const live = isToday();
    return props.plan.devices
      .map((device) => ({
        id: device.energy,
        name: deviceName(device),
        icon: getEntityView(device.energy)?.icon ?? getEntityView(device.power ?? "")?.icon ?? undefined,
        power: live ? watts(device.power) : undefined,
        energy: totals()?.[device.energy],
      }))
      .sort((a, b) =>
        live
          ? (b.power ?? -1) - (a.power ?? -1) || (b.energy ?? 0) - (a.energy ?? 0) || a.name.localeCompare(b.name, "en")
          : (b.energy ?? 0) - (a.energy ?? 0) || a.name.localeCompare(b.name, "en"),
      );
  });
  const most = () => Math.max(isToday() ? 1 : 0.01, ...devices().map((device) => (isToday() ? (device.power ?? 0) : (device.energy ?? 0))));

  return (
    <div class="rb-energy" data-house={props.house !== false}>
      <Show when={props.house !== false}>
        <div class="rb-en-scene">
          <EnergyHouse plan={props.plan} live={props.live} />
        </div>
      </Show>

      <section class="rb-en-section rb-en-section--day">
        <DayPicker day={day()} onPick={setDay} />
        <header class="rb-en-head">
          <h3>{isToday() ? "So far today" : dayName(day())}</h3>
          <Show when={own() !== undefined}>
            <span class="rb-en-own" title="Self-sufficiency">
              <Icon icon="mdi:home-lightning-bolt-outline" width="14" />
              {own()}% own power
            </span>
          </Show>
        </header>
        <div class="rb-en-tiles">
          <Tile kind="home" icon="mdi:home-outline" label="Used" value={energyText(sum()?.used)} />
          <Show when={props.plan.solar.energy.length}>
            <Tile kind="solar" icon="mdi:solar-power-variant-outline" label="Solar" value={energyText(sum()?.solar)} />
          </Show>
          <Show when={props.plan.grid}>
            <Tile
              kind="grid"
              icon="mdi:transmission-tower"
              label="From grid"
              value={energyText(sum()?.imported)}
              note={props.plan.grid?.exports.length ? `${energyText(sum()?.exported)} fed in` : undefined}
            />
          </Show>
          <Show when={props.plan.battery}>
            <Tile
              kind="battery"
              icon="mdi:home-battery-outline"
              label="Battery"
              value={energyText(sum()?.discharged)}
              note={`${energyText(sum()?.charged)} charged`}
            />
          </Show>
          <Show when={props.plan.gas}>
            <Tile kind="gas" icon="mdi:fire" label="Gas" value={energyText(total(totals(), props.plan.gas?.energy), gasUnit())} />
          </Show>
          <Show when={props.plan.water}>
            <Tile
              kind="water"
              icon="mdi:water-outline"
              label="Water"
              value={energyText(total(totals(), props.plan.water?.energy), getEntityView(props.plan.water?.energy[0] ?? "")?.unitOfMeasurement ?? "m³")}
            />
          </Show>
        </div>
        <Show when={own() !== undefined}>
          <div class="rb-en-own-bar" style={{ "--rb-en-own": `${own()}%` }}>
            <i />
          </div>
        </Show>
      </section>

      <section class="rb-en-section rb-en-section--charts">
        <header class="rb-en-head">
          <h3>Hour by hour</h3>
        </header>
        <Show when={data()} fallback={<div class="rb-en-chart rb-en-chart--wait" />}>
          {(known) => <HourChart plan={props.plan} hours={known().hours} today={isToday()} />}
        </Show>
      </section>

      <section class="rb-en-section rb-en-section--week">
        <header class="rb-en-head">
          <h3>Seven days</h3>
          <span class="rb-en-meta">kWh used · own power over grid</span>
        </header>
        <Show when={week()}>{(known) => <WeekChart plan={props.plan} week={known()} day={day()} onPick={setDay} />}</Show>
      </section>

      <Show when={devices().length}>
        <section class="rb-en-section rb-en-section--devices">
          <header class="rb-en-head">
            <h3>Devices</h3>
            <span class="rb-en-meta">
              {isToday()
                ? `${powerText(devices().reduce((all, device) => all + Math.max(0, device.power ?? 0), 0))} now`
                : `${energyText(devices().reduce((all, device) => all + (device.energy ?? 0), 0))} ${dayName(day()).toLowerCase() === "yesterday" ? "yesterday" : "that day"}`}
            </span>
          </header>
          <ul class="rb-en-devices">
            <For each={devices()}>
              {(device) => {
                const share = () => (isToday() ? Math.max(0, device.power ?? 0) : Math.max(0, device.energy ?? 0)) / most();
                return (
                  <li
                    class="rb-card rb-en-device"
                    data-on={isToday() ? (device.power ?? 0) >= 1 : (device.energy ?? 0) >= 0.01}
                    style={{ "--rb-en-share": `${Math.round(share() * 100)}%` }}
                  >
                    <span class="rb-en-device-icon">
                      <Icon icon={device.icon ?? "mdi:power-plug-outline"} width="18" />
                    </span>
                    <span class="rb-en-device-name rb-truncate">{device.name}</span>
                    <span class="rb-en-device-power">
                      {isToday() ? (device.power === undefined ? "—" : powerText(device.power)) : energyText(device.energy)}
                    </span>
                    <span class="rb-en-device-today">{isToday() && device.energy !== undefined ? energyText(device.energy) : ""}</span>
                    <i class="rb-en-device-bar" />
                  </li>
                );
              }}
            </For>
          </ul>
        </section>
      </Show>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* The board's header on the energy page, as the weather's on Home      */
/* ------------------------------------------------------------------ */

/** What the house draws, large, in the weather's place: the date over it,
    where the power comes from under it. A phone's folds into a line as the
    page scrolls, as the weather's does (the same classes, styles.css). */
export function SceneEnergy(props: { plan: Plan; live: Live; part: "hero" | "figures" }) {
  const [now, setNow] = createSignal(new Date());
  onMount(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  const day = () => now().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const grid = () => props.live.grid;
  const gridWords = () => {
    const value = grid();
    if (value === undefined) return undefined;
    if (value <= -MOVING) return `Feeding in ${powerText(-value)}`;
    return `From grid ${powerText(Math.max(0, value))}`;
  };
  const battery = () => {
    const soc = props.live.soc;
    const power = props.live.battery ?? 0;
    if (soc === undefined && !props.plan.battery) return undefined;
    const state = power <= -MOVING ? ` +${powerText(-power)}` : power >= MOVING ? ` −${powerText(power)}` : "";
    return `${soc !== undefined ? `${Math.round(soc)}%` : "—"}${state}`;
  };
  /* Where the load comes from, for the phone: the house draws the grid's
     and the battery's watts already, so the line under the load says the
     share rather than a third copy of a number. */
  const share = () => {
    const home = props.live.home;
    const value = grid();
    if (!home || home < MOVING || value === undefined) return undefined;
    if (value <= -MOVING) return "All own power · feeding in";
    const own = Math.min(1, Math.max(0, 1 - Math.max(0, value) / home));
    if (own >= 0.995) return "All own power";
    if (own <= 0.005) return "All from the grid";
    return `${Math.round(own * 100)}% own power · ${Math.round((1 - own) * 100)}% grid`;
  };
  const label = () => `Energy: home ${powerText(props.live.home)}${gridWords() ? `, ${gridWords()!.toLowerCase()}` : ""}`;

  if (props.part === "figures") {
    const cells = () =>
      [
        (props.plan.solar.power.length || props.plan.solar.energy.length) && { icon: "mdi:solar-power-variant-outline", label: "Solar", value: powerText(props.live.solar) },
        props.plan.battery && { icon: "mdi:home-battery-outline", label: props.plan.battery.name ?? "Battery", value: battery() ?? "—" },
        props.plan.grid && {
          icon: (grid() ?? 0) <= -MOVING ? "mdi:transmission-tower-export" : "mdi:transmission-tower-import",
          label: (grid() ?? 0) <= -MOVING ? "To grid" : "From grid",
          value: powerText(grid() === undefined ? undefined : Math.abs(grid()!)),
        },
        props.plan.gas && props.live.gas && { icon: "mdi:fire", label: "Gas", value: `${props.live.gas.value.toFixed(2)} ${props.live.gas.unit}` },
      ].filter(Boolean) as { icon: string; label: string; value: string }[];
    return (
      <Show when={cells().length}>
        <div class="rb-wxf rb-en-figures" data-count={cells().length} aria-label={label()}>
          <For each={cells()}>
            {(cell) => (
              <span class="rb-wxf-cell">
                <small>
                  <Icon icon={cell.icon} width="13" />
                  <span class="rb-truncate">{cell.label}</span>
                </small>
                <b>{cell.value}</b>
              </span>
            )}
          </For>
        </div>
      </Show>
    );
  }

  return (
    <div class="rb-scene-wx rb-en-wx" data-part="hero" role="group" aria-label={label()}>
      <span class="rb-wxh-big">
        <span class="rb-wxh-label">
          <Icon icon="mdi:lightning-bolt" width="12" />
          <span class="rb-truncate">{`Energy · ${day()}`}</span>
        </span>
        <span class="rb-wxh-place rb-truncate">Home load</span>
        <span class="rb-wxh-temp">{powerText(props.live.home)}</span>
        <span class="rb-wxh-cond">
          <Show when={gridWords()}>
            <span class="rb-truncate rb-en-gridwords">{gridWords()}</span>
          </Show>
          <Show when={share()}>
            <span class="rb-truncate rb-en-share">{share()}</span>
          </Show>
          <span class="rb-wxh-hilo">
            <Show when={props.plan.solar.power.length}>
              <Icon icon="mdi:white-balance-sunny" width="14" />
              {powerText(props.live.solar)}
            </Show>
            <Show when={battery()}>
              <Icon icon="mdi:home-battery-outline" width="14" />
              {battery()}
            </Show>
          </span>
        </span>
      </span>
      <span class="rb-wxh-mini">
        <b class="rb-truncate">Energy</b>
        <span class="rb-truncate">
          {powerText(props.live.home)}
          <Show when={gridWords()}> | {gridWords()}</Show>
        </span>
      </span>
    </div>
  );
}
