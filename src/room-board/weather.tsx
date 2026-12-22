import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Icon, useEntity, useService, type EntityView } from "@glasshome/widget-sdk";
/* What the DWD publishes beside the forecast: what it is warning about, and
   what is in the air. Both come off the area's own sensors. */
import { PollenList, WeatherWarnings, pollenOf, warningsOf } from "./dwd";
/* The same bar the light and vacuum overlays use: three views of one sky
   read better as tabs than as one long scroll. */
import { Tabs, type TabItem } from "./tabs";
/* The weather widget's own readers and its animated scenes rather than a
   second set: the same entity, the same conditions, the same drawing. Only
   the layout here is the board's. */
import { WeatherScene } from "../weather/scene";
/* The dial's own cold-to-hot ramp, so a forecast bar and the thermostat agree
   about what twenty-two degrees looks like. */
import { rampAt } from "./dial";
import {
  attr,
  conditionLabel,
  readForecast,
  isNight,
  sceneFor,
  supportsForecast,
  temp,
  type ForecastEntry,
} from "../weather/util";
import { openable } from "./util";
import { startSky, type SkyState } from "./sky-canvas";

/** Mon, Tue — the forecast strip's own labels, from the entry's own stamp. */
const dayLabel = (entry: ForecastEntry) => {
  const date = new Date(entry.datetime);
  return Number.isFinite(date.getTime())
    ? date.toLocaleDateString(undefined, { weekday: "short" })
    : "";
};

/**
 * The forecast, fetched the way Home Assistant expects.
 *
 * The `forecast` attribute was removed in 2024.4, so the days have to be asked
 * for with a response-returning service call. One call on mount and every half
 * hour after: a forecast that refreshes on every state change would call the
 * provider dozens of times an hour for a figure that changes twice a day.
 */
export function useForecast(entityId: () => string) {
  const { callService } = useService();
  const entity = useEntity(entityId);
  const [daily, setDaily] = createSignal<ForecastEntry[]>([]);
  const [hourly, setHourly] = createSignal<ForecastEntry[]>([]);

  const ask = async (kind: "daily" | "hourly") => {
    const id = entityId();
    if (!id || !supportsForecast(entity(), kind)) return [];
    try {
      const response = await callService(
        "weather",
        "get_forecasts",
        { type: kind },
        { entity_id: id },
        { returnResponse: true },
      );
      return readForecast(response, id);
    } catch {
      // A provider that refuses the call simply gets no strip; the card still
      // has the condition and the temperature, which is most of the point.
      return [];
    }
  };

  const load = async () => {
    setDaily(await ask("daily"));
    setHourly(await ask("hourly"));
  };

  /* Again whenever the entity changes (the board holds one of these for
     whichever room is showing) or first says what it can forecast. */
  createEffect(
    on(
      () => `${entityId()}|${supportsForecast(entity(), "daily")}|${supportsForecast(entity(), "hourly")}`,
      () => void load(),
    ),
  );
  onMount(() => {
    const timer = setInterval(() => void load(), 30 * 60_000);
    onCleanup(() => clearInterval(timer));
  });

  return { entity, daily, hourly };
}

const tempOf = (entity: EntityView | undefined) =>
  attr<number | undefined>(entity, "temperature", undefined);

/** Where a temperature sits on the ramp: -5° is cold, 35° is hot. */
const shade = (value: number | undefined) =>
  rampAt(((value ?? 15) + 5) / 40);

/**
 * The week's own span, so every bar is drawn against the same scale.
 *
 * A bar per day scaled to itself says nothing — every day would be a full
 * bar. Scaled to the week, a mild Tuesday between two cold days is a short
 * bar sitting high, which is the whole point of drawing it.
 */
function span(days: ForecastEntry[]) {
  const values = days.flatMap((day) =>
    [day.temperature, day.templow].filter((value): value is number => typeof value === "number"),
  );
  if (!values.length) return { min: 0, max: 1 };
  const min = Math.min(...values);
  const max = Math.max(...values);
  return max - min < 1 ? { min: min - 1, max: max + 1 } : { min, max };
}

/** Rain worth mentioning. */
const rainOdds = (day: ForecastEntry) => {
  const odds = day.precipitation_probability;
  return typeof odds === "number" && odds >= 20 ? Math.round(odds) : undefined;
};

/** A forecast's tooltip: the condition, and the rain where it is likely. */
const forecastTitle = (entry: ForecastEntry) => {
  const odds = rainOdds(entry);
  return odds ? `${conditionLabel(entry.condition)} · ${odds}% rain` : conditionLabel(entry.condition);
};

/**
 * The weather in the room's header, where the photo was: the sky drawn behind
 * it (WeatherSky with `fill`) and this over it — what it is now, today's high
 * and low, what it feels like, the humidity and the wind; on a tablet, where
 * the header is a tall column, the next hours under that as well.
 *
 * One button: a tap anywhere on it opens the forecast, as the card did.
 */
export type Forecast = ReturnType<typeof useForecast>;

export function SceneWeather(props: {
  forecast: Forecast;
  /** All of it (a tablet), without the next hours, or a phone's centred
      reading that folds into one line as the tiles scroll ("hero"). */
  part: "all" | "stack" | "hero";
  /** The room's name, over the place in the hero. */
  room?: string;
  onOpen: () => void;
}) {
  const entity = () => props.forecast.entity();
  const daily = () => props.forecast.daily();
  const hourly = () => props.forecast.hourly();
  const sun = useEntity(() => "sun.sun");
  const night = () => isNight(sun(), entity()?.state);
  const today = () => daily()[0];
  const feels = () => attr<number | undefined>(entity(), "apparent_temperature", undefined);
  const humidity = () => attr<number | undefined>(entity(), "humidity", undefined);
  const wind = () => attr<number | undefined>(entity(), "wind_speed", undefined);
  const windUnit = () => attr<string>(entity(), "wind_speed_unit", "km/h");
  const rain = () => (today() ? rainOdds(today()!) : undefined);
  /* Where this weather is: the entity's own name, which for a DWD or a
     Met.no entry is the place ("Kraichtal-Gochsheim"), without a provider's
     "Forecast" in front of it. */
  const place = () => (entity()?.friendlyName ?? "").replace(/^forecast\s+/i, "").trim();
  /* The tablet's days: today and the four after it. */
  const week = () => daily().slice(0, 5);
  /* From the hour we are in: a provider's list can start an hour back. */
  const hours = () => {
    const from = Date.now() - 60 * 60_000;
    return hourly()
      .filter((entry) => new Date(entry.datetime).getTime() > from)
      .slice(0, 6);
  };

  /* The date under the room's name in the hero, kept current past midnight. */
  const [now, setNow] = createSignal(new Date());
  onMount(() => {
    const timer = setInterval(() => setNow(new Date()), 60_000);
    onCleanup(() => clearInterval(timer));
  });
  /* Short ("Mon, Dec 21"): the line sits beside the temperature chip. */
  const day = () => now().toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  const label = () => `Weather${place() ? ` in ${place()}` : ""}: ${conditionLabel(entity()?.state)}, ${temp(tempOf(entity()))}`;

  /* A phone: the room and the day, the place, the temperature large, the
     condition with today's high and low — centred over the sky. As the tiles
     scroll it fades into a line at the top (styles.css, --rb-c). */
  if (props.part === "hero") {
    return (
      <button
        type="button"
        class="rb-scene-wx"
        data-part="hero"
        aria-label={label()}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={props.onOpen}
      >
        <span class="rb-wxh-big">
          <span class="rb-wxh-label">
            <Icon icon="mdi:navigation-variant" width="12" />
            <span class="rb-truncate">{props.room ? `${props.room} · ${day()}` : day()}</span>
          </span>
          <Show when={place()}>
            <span class="rb-wxh-place rb-truncate">{place()}</span>
          </Show>
          <span class="rb-wxh-temp">{temp(tempOf(entity()))}</span>
          <span class="rb-wxh-cond">
            <span class="rb-truncate">{conditionLabel(entity()?.state)}</span>
            <Show when={today()}>
              <span class="rb-wxh-hilo">
                H:{temp(today()!.temperature)} L:{temp(today()!.templow)}
              </span>
            </Show>
          </span>
        </span>
        <span class="rb-wxh-mini">
          <b class="rb-truncate">{place() || props.room || conditionLabel(entity()?.state)}</b>
          <span class="rb-truncate">
            {temp(tempOf(entity()))} | {conditionLabel(entity()?.state)}
          </span>
        </span>
      </button>
    );
  }

  return (
    <button
      type="button"
      class="rb-scene-wx"
      data-part={props.part}
      aria-label={label()}
      onPointerDown={(event) => event.stopPropagation()}
      onClick={props.onOpen}
    >
      <Show when={place()}>
        <span class="rb-scene-wx-place">
          <Icon icon="mdi:map-marker" width="13" />
          <span class="rb-truncate">{place()}</span>
        </span>
      </Show>

      <span class="rb-scene-wx-now">
        <span class="rb-scene-wx-art">
          <WeatherScene scene={sceneFor(entity()?.state)} size={props.part === "stack" ? "2.2rem" : "3rem"} animate night={night()} />
        </span>
        <span class="rb-scene-wx-temp">{temp(tempOf(entity()))}</span>
        <span class="rb-scene-wx-text">
          <b class="rb-truncate">{conditionLabel(entity()?.state)}</b>
          <Show when={today()}>
            <span class="rb-scene-wx-hilo">
              <Icon icon="mdi:arrow-up" width="11" />
              {temp(today()!.temperature)}
              <Icon icon="mdi:arrow-down" width="11" />
              {temp(today()!.templow)}
            </span>
          </Show>
        </span>
      </span>

      <span class="rb-scene-wx-facts">
        <Show when={feels() !== undefined}>
          <span title="Feels like"><Icon icon="mdi:thermometer" width="12" />{temp(feels())}</span>
        </Show>
        <Show when={humidity() !== undefined}>
          <span title="Humidity"><Icon icon="mdi:water-percent" width="12" />{Math.round(humidity()!)}%</span>
        </Show>
        <Show when={wind() !== undefined}>
          <span title="Wind"><Icon icon="mdi:weather-windy" width="12" />{Math.round(wind()!)} {windUnit()}</span>
        </Show>
        <Show when={rain() !== undefined}>
          <span title="Chance of rain today"><Icon icon="mdi:umbrella-outline" width="12" />{rain()}%</span>
        </Show>
      </span>

      <Show when={props.part === "all" && hours().length}>
        <span class="rb-scene-wx-hours">
          <ForecastColumn
            label="Next hours"
            entries={hours()}
            name={(entry, index) => (index === 0 ? "Now" : hourLabel(entry))}
          />
        </span>
      </Show>

      {/* The days ahead on a tablet, in the same glass as the hours: each day
          its sky, its chance of rain, and its low and high as a bar against
          the whole week, so the rows read together as the week's shape. */}
      <Show when={props.part === "all" && week().length > 1}>
        <span class="rb-scene-wx-days">
          <span class="rb-scene-wx-mod-head">
            <Icon icon="mdi:calendar-month-outline" width="12" />
            {week().length}-day forecast
          </span>
          <For each={week()}>
            {(day, index) => {
              const range = () => span(week());
              const total = () => range().max - range().min || 1;
              const high = () => day.temperature ?? range().max;
              const low = () => day.templow ?? high();
              return (
                <span class="rb-scene-wx-day">
                  <b>{index() === 0 ? "Today" : dayLabel(day)}</b>
                  <span class="rb-scene-wx-day-sky">
                    <WeatherScene scene={sceneFor(day.condition)} size="1.05rem" />
                  </span>
                  <span class="rb-scene-wx-day-wet">{rainOdds(day) ? `${rainOdds(day)}%` : ""}</span>
                  <span class="rb-scene-wx-day-low">{temp(day.templow)}</span>
                  <span class="rb-scene-wx-day-track">
                    <i
                      style={{
                        left: `${((low() - range().min) / total()) * 100}%`,
                        right: `${100 - ((high() - range().min) / total()) * 100}%`,
                        background: `linear-gradient(90deg, ${shade(low())}, ${shade(high())})`,
                      }}
                    />
                  </span>
                  <span class="rb-scene-wx-day-high">{temp(day.temperature)}</span>
                </span>
              );
            }}
          </For>
        </span>
      </Show>
    </button>
  );
}

/** 14, 15 — or 2 PM where the clock is twelve-hour. */
const hourLabel = (entry: ForecastEntry) => {
  const date = new Date(entry.datetime);
  return Number.isFinite(date.getTime())
    ? date.toLocaleTimeString(undefined, { hour: "numeric" })
    : "";
};

/**
 * One forecast of the standing card: a head, and an entry per hour or per
 * day, left to right — when, the sky, and the temperature (the high over the
 * low for a day).
 *
 * The hairline along the foot is the temperatures themselves, each entry's
 * shade from the thermostat's ramp under it, so a cold night coming shows as
 * the line turning blue before any figure is read.
 */
function ForecastColumn(props: {
  label: string;
  entries: ForecastEntry[];
  name: (entry: ForecastEntry, index: number) => string;
  low?: boolean;
}) {
  const spine = () => {
    const stops = props.entries.map((entry) => shade(entry.temperature));
    return stops.length > 1 ? `linear-gradient(90deg, ${stops.join(", ")})` : stops[0] ?? "transparent";
  };

  return (
    <div class="rb-wx-col" data-kind={props.low ? "daily" : "hourly"} style={{ "--rb-wx-spine": spine() }}>
      <span class="rb-wx-col-head">
        {props.label}
      </span>
      <div class="rb-wx-col-rows">
        <For each={props.entries}>
          {(entry, index) => (
            <span
              class="rb-wx-tick"
              data-first={index() === 0}
              title={forecastTitle(entry)}
            >
              <span class="rb-wx-tick-when">{props.name(entry, index())}</span>
              <span class="rb-wx-tick-sky">
                <WeatherScene scene={sceneFor(entry.condition)} size="1rem" />
              </span>
              {/* The chance of rain on a line of its own under the sky, a
                  drop and a figure — kept (empty) on a dry day too, so every
                  column's temperatures stay level. */}
              <span class="rb-wx-tick-wet" data-on={!!rainOdds(entry)}>
                <Show when={rainOdds(entry)}>
                  <Icon icon="mdi:water" width="9" />
                  {rainOdds(entry)}%
                </Show>
              </span>
              <span class="rb-wx-tick-temp">
                <b>{temp(entry.temperature)}</b>
                <Show when={props.low && entry.templow !== undefined}>
                  <span>{temp(entry.templow)}</span>
                </Show>
              </span>
            </span>
          )}
        </For>
      </div>
    </div>
  );
}

/** The overlay: the week, and what the sky is doing beyond its temperature. */
export function WeatherPanel(props: {
  entityId: string;
  title: string;
  entities?: EntityView[];
  /** Leave out the temperature and condition at the top: on a phone the
      board's header right above the sheet already shows them. */
  hideNow?: boolean;
}) {
  const { entity, daily } = useForecast(() => props.entityId);
  const panelSun = useEntity(() => "sun.sun");

  const warnings = createMemo(() => warningsOf(props.entities ?? []));
  const pollen = createMemo(() => pollenOf(props.entities ?? []));

  type View = "week" | "alerts" | "pollen";
  const [tab, setTab] = createSignal<View | "">("");

  const tabs = createMemo(() => {
    const items: TabItem<View>[] = [
      { id: "week", label: "Forecast", icon: "mdi:calendar-week" },
    ];
    if (warnings().length) items.push({ id: "alerts", label: "Warnings", icon: "mdi:alert-outline" });
    if (pollen().length) items.push({ id: "pollen", label: "Pollen", icon: "mdi:flower-pollen" });
    return items;
  });

  /* A warning in force opens on itself: a storm is the reason the panel was
     opened, and making it a tab nobody presses would hide it. Everything else
     opens on the week. */
  const active = (): View => {
    const chosen = tab();
    if (chosen && tabs().some((item) => item.id === chosen)) return chosen;
    return warnings().some((warning) => !warning.advance) ? "alerts" : "week";
  };

  const details = () => {
    const reading = entity();
    return [
      { icon: "mdi:water-percent", name: "Humidity", value: attr<number | undefined>(reading, "humidity", undefined), unit: "%" },
      { icon: "mdi:weather-windy", name: "Wind", value: attr<number | undefined>(reading, "wind_speed", undefined), unit: attr<string>(reading, "wind_speed_unit", "km/h") },
      { icon: "mdi:gauge", name: "Pressure", value: attr<number | undefined>(reading, "pressure", undefined), unit: attr<string>(reading, "pressure_unit", "hPa") },
      { icon: "mdi:thermometer-low", name: "Feels like", value: attr<number | undefined>(reading, "apparent_temperature", undefined), unit: "°" },
    ].filter((row) => row.value !== undefined);
  };

  return (
    <div class="rb-wx-panel">
      <Show when={!props.hideNow}>
        <div class="rb-wx-hero">
          <WeatherScene
            scene={sceneFor(entity()?.state)}
            size="4.5rem"
            animate
            night={isNight(panelSun(), entity()?.state)}
          />

          <div class="rb-wx-hero-meta">
            <span class="rb-wx-hero-temp">{temp(tempOf(entity()))}</span>
            <span class="rb-wx-hero-name">
              {conditionLabel(entity()?.state)}
              <Show when={props.title || entity()?.friendlyName}>
                {` · ${props.title || entity()?.friendlyName}`}
              </Show>
            </span>
          </div>
        </div>
      </Show>

      <Show when={tabs().length > 1}>
        <Tabs items={tabs()} active={active()} onPick={setTab} />
      </Show>

      <Show when={active() === "alerts"}>
        <WeatherWarnings warnings={warnings()} />
      </Show>

      <Show when={active() === "pollen"}>
        <PollenList items={pollen()} />
      </Show>

      <Show when={active() === "week" && details().length}>
        <div class="rb-cam-readings">
          <For each={details()}>
            {(row) => (
              <span class="rb-cam-reading">
                <Icon icon={row.icon} width="14" />
                <span class="rb-truncate">{row.name}</span>
                <b>{row.unit === "°" ? temp(row.value) : `${Math.round(row.value!)} ${row.unit}`}</b>
              </span>
            )}
          </For>
        </div>
      </Show>

      <Show
        when={active() === "week" && daily().length}
        fallback={
          <Show when={active() === "week"}>
            <p class="rb-act-none">This provider publishes no daily forecast.</p>
          </Show>
        }
      >
        <div class="rb-wx-days">
          <For each={daily().slice(0, 7)}>
            {(day) => {
              const week = span(daily().slice(0, 7));
              const total = week.max - week.min || 1;
              const high = day.temperature ?? week.max;
              const low = day.templow ?? high;
              return (
                <div class="rb-wx-row">
                  <span class="rb-wx-row-day">{dayLabel(day)}</span>
                  <WeatherScene scene={sceneFor(day.condition)} size="1.6rem" />
                  <span class="rb-wx-row-cond rb-truncate">
                    {conditionLabel(day.condition)}
                    <Show when={rainOdds(day)}>
                      <b class="rb-wx-row-rain">
                        <Icon icon="mdi:water" width="11" />
                        {rainOdds(day)}%
                      </b>
                    </Show>
                  </span>

                  <span class="rb-wx-row-low">{temp(day.templow)}</span>

                  {/* Every day against the same week, so the row reads as a
                      week rather than as seven unrelated pairs. */}
                  <span class="rb-wx-track">
                    <i
                      style={{
                        left: `${((low - week.min) / total) * 100}%`,
                        right: `${100 - ((high - week.min) / total) * 100}%`,
                        background: `linear-gradient(90deg, ${shade(low)}, ${shade(high)})`,
                      }}
                    />
                  </span>

                  <span class="rb-wx-row-high">{temp(day.temperature)}</span>
                </div>
              );
            }}
          </For>
        </div>
      </Show>
    </div>
  );
}

/**
 * The sky behind the top of the weather overlay, the way the iOS weather app
 * draws it: the colour of the hour and the condition, with what is actually
 * happening moving in it — clouds drifting, rain falling, snow, a flash in a
 * storm, stars at night — fading into the sheet before the forecast starts.
 *
 * Plain elements and CSS rather than a canvas: a dozen layers animated by
 * transform cost the browser next to nothing, keep running when the widget
 * does not, and stop for anyone who asked for less motion.
 */
/* The clouds: three depths — far ones small, high, hazy and slow, near ones
   big, lower and quicker — each at its own height (t, % of the sky) and
   start along its pass (p). The extra ones only fill an overcast sky. */
const CLOUDS: { t: number; d: 0 | 1 | 2; p: number; extra?: boolean }[] = [
  { t: 6, d: 0, p: 0.12 },
  { t: 15, d: 0, p: 0.62 },
  { t: 22, d: 1, p: 0.36 },
  { t: 36, d: 1, p: 0.86 },
  { t: 44, d: 2, p: 0.18 },
  { t: 10, d: 0, p: 0.9, extra: true },
  { t: 28, d: 1, p: 0.58, extra: true },
  { t: 52, d: 2, p: 0.68, extra: true },
];

export function WeatherSky(props: { entityId: string; fill?: boolean }) {
  const weather = useEntity(() => props.entityId);
  const sun = useEntity(() => "sun.sun");
  const scene = () => sceneFor(weather()?.state);
  const night = () => isNight(sun(), weather()?.state);
  const heavy = () => weather()?.state === "pouring" || weather()?.state === "lightning-rainy";
  /* The wind in km/h for the rain's slant, whatever unit the weather uses. */
  const windKmh = () => {
    const raw = Number(weather()?.attributes?.["wind_speed"]);
    if (!Number.isFinite(raw)) return undefined;
    const unit = String(weather()?.attributes?.["wind_speed_unit"] ?? "km/h").toLowerCase();
    return unit === "mph" ? raw * 1.609 : unit === "m/s" ? raw * 3.6 : unit === "kn" ? raw * 1.852 : raw;
  };
  const state = (): SkyState => ({ scene: scene(), night: night(), heavy: heavy(), wind: windKmh() });
  let canvas: HTMLCanvasElement | undefined;
  onMount(() => {
    const sky = startSky(canvas!, state);
    createEffect(on(state, () => sky.refresh(), { defer: true }));
    onCleanup(sky.stop);
  });
  return (
    <div
      class="rb-sky"
      aria-hidden="true"
      data-scene={scene()}
      data-night={night()}
      data-heavy={heavy()}
      data-fill={!!props.fill}
    >
      <i class="rb-sky-orb" />
      <i class="rb-sky-rays" />
      <i class="rb-sky-deck" />
      <For each={CLOUDS}>
        {(cloud) => (
          <i
            class="rb-sky-cloud"
            data-d={cloud.d}
            data-extra={!!cloud.extra}
            style={{ "--t": cloud.t, "--p": cloud.p }}
          />
        )}
      </For>
      <For each={[0, 1, 2]}>{(index) => <i class="rb-sky-fog" style={{ "--i": index }} />}</For>
      {/* Rain, snow, lightning, stars, gusts and glare (sky-canvas.ts). */}
      <canvas ref={canvas} class="rb-sky-canvas" />
    </div>
  );
}
