import { For, Index, Match, Show, Switch, createEffect, createMemo, createSignal, onCleanup, type JSX } from "solid-js";
import { Icon, useWidgetContext } from "@glasshome/widget-sdk";
import { openHomeAssistant, sidebarShown } from "../ha/kiosk";
import { chooseLite, lite, liteChoice } from "../lite";
import {
  HA_THEME, PRESETS, chooseMode, chooseTheme, deleteTheme, draft, fromAccent, keepToScreen, mode, ownThemes, recipeOf,
  resetSettings, saveFailed, saveTheme, screen, setDraft, setSetting, settings, surprise, themeId, tokensOf,
  type Mode, type Recipe,
} from "../look";
import { isDarkTheme } from "../theme";
import { CLOCK_STYLES } from "./clock";
import { Tabs } from "./tabs";

/**
 * The board's settings: how it looks, what this room shows, how the board
 * behaves, and what is kept to this one screen. Everything takes effect as it
 * is touched, so the board behind the sheet is the preview.
 */

type Tab = "look" | "room" | "board" | "screen";
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "look", label: "Look", icon: "mdi:palette-outline" },
  { id: "room", label: "Room", icon: "mdi:door-open" },
  { id: "board", label: "Board", icon: "mdi:view-dashboard-outline" },
  { id: "screen", label: "Screen", icon: "mdi:monitor-cellphone" },
];
/* Where it was left, for the next time. */
const [tab, setTab] = createSignal<Tab>("look");

export function SettingsPanel(props: { config: Record<string, unknown>; room: string; children: JSX.Element }) {
  /* A theme half made is not kept: closing the sheet is the same as Cancel. */
  onCleanup(() => setDraft(undefined));
  return (
    <div class="rb-set">
      <Show when={!draft()} fallback={<ThemeEditor />}>
        <Tabs items={TABS} active={tab()} onPick={setTab} />
        <Show when={saveFailed()}>
          <p class="rb-set-warn"><Icon icon="mdi:cloud-alert-outline" width="16" />Home Assistant did not save this. It holds until the page reloads.</p>
        </Show>
        <Switch>
          <Match when={tab() === "look"}><LookTab /></Match>
          <Match when={tab() === "room"}>
            <p class="rb-set-intro">What {props.room} shows. Switch off what you don't want on its cards. A card taken off in Arrange is off here too, and the other way round.</p>
            {props.children}
          </Match>
          <Match when={tab() === "board"}><BoardTab config={props.config} /></Match>
          <Match when={tab() === "screen"}><ScreenTab /></Match>
        </Switch>
      </Show>
    </div>
  );
}

/* ---------- the parts ---------- */

function Section(props: { title: string; note?: string; children: JSX.Element }) {
  return (
    <section class="rb-set-section">
      <h3>{props.title}</h3>
      <Show when={props.note}><p>{props.note}</p></Show>
      {props.children}
    </section>
  );
}

/** One of a few, side by side. */
function Choice<T extends string | number>(props: { label: string; items: { id: T; label: string; icon?: string }[]; value: T; disabled?: boolean; onPick: (id: T) => void }) {
  return (
    <div class="rb-set-choice" role="radiogroup" aria-label={props.label}>
      <For each={props.items}>
        {(item) => (
          <button type="button" role="radio" aria-checked={props.value === item.id} disabled={props.disabled} onClick={() => props.onPick(item.id)}>
            <Show when={item.icon}><Icon icon={item.icon!} width="16" /></Show>
            <span>{item.label}</span>
          </button>
        )}
      </For>
    </div>
  );
}

function Toggle(props: { icon: string; title: string; note: string; on: boolean; onSet: (on: boolean) => void }) {
  return (
    <button type="button" class="rb-set-row" role="switch" aria-checked={props.on} onClick={() => props.onSet(!props.on)}>
      <span class="rb-set-icon" data-on={props.on}><Icon icon={props.icon} width="18" /></span>
      <span class="rb-set-words"><b>{props.title}</b><small>{props.note}</small></span>
      <span class="rb-switch-track" data-on={props.on} aria-hidden="true"><i /></span>
    </button>
  );
}

/** A button that asks once more before it does what cannot be undone. */
function Twice(props: { label: string; title?: string; class?: string; onDo: () => void }) {
  const [asking, setAsking] = createSignal(false);
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  return (
    <button
      type="button"
      class={props.class ?? "rb-setup-device-btn"}
      data-asking={asking()}
      title={props.title}
      onClick={() => {
        clearTimeout(timer);
        if (asking()) {
          setAsking(false);
          props.onDo();
          return;
        }
        setAsking(true);
        timer = setTimeout(() => setAsking(false), 3000);
      }}
    >
      {asking() ? "Sure?" : props.label}
    </button>
  );
}

/* ---------- look ---------- */

/** The board in small, in a theme's colours: its page and glows, a picture
    beside a few cards, and the accent where the board puts it. */
function Miniature(props: { recipe?: Recipe; dark: boolean }) {
  /* Home Assistant's theme has no recipe: what it is now is the card's own. */
  const colours = createMemo(() => (props.recipe ? tokensOf(props.recipe, props.dark) : {}));
  return (
    <span class="rb-tmini" data-ha={props.recipe ? undefined : ""} style={colours()} aria-hidden="true">
      <span class="rb-tmini-side"><b /><i /></span>
      <span class="rb-tmini-cards">
        <span><i /><b /></span>
        <span><i /><em /></span>
        <span class="rb-tmini-wide"><i /><u /></span>
      </span>
    </span>
  );
}

function LookTab() {
  const dark = () => isDarkTheme();
  const start = () => {
    const base = recipeOf(themeId()) ?? PRESETS[0]!;
    setDraft({ ...base, glows: [...base.glows], id: `own-${Date.now().toString(36)}`, name: "" });
  };
  const edit = (recipe: Recipe) => setDraft({ ...recipe, glows: [...recipe.glows] });
  const Tile = (tile: { id: string; name: string; recipe?: Recipe; own?: boolean }) => (
    <div class="rb-theme" data-on={themeId() === tile.id}>
      <button type="button" class="rb-theme-pick" aria-pressed={themeId() === tile.id} onClick={() => chooseTheme(tile.id)}>
        <Miniature recipe={tile.recipe} dark={dark()} />
        <span class="rb-theme-name">
          <span class="rb-truncate">{tile.name}</span>
          <Show when={themeId() === tile.id}><Icon icon="mdi:check-circle" width="15" /></Show>
        </span>
      </button>
      <Show when={tile.own}>
        <button type="button" class="rb-theme-edit" aria-label={`Edit ${tile.name}`} onClick={() => edit(tile.recipe!)}>
          <Icon icon="mdi:pencil" width="14" />
        </button>
      </Show>
    </div>
  );
  return (
    <div class="rb-set-body">
      <Section title="Dark or light" note={themeId() === HA_THEME ? "Home Assistant's theme follows Home Assistant." : undefined}>
        <Choice<Mode>
          label="Dark or light"
          value={themeId() === HA_THEME ? "auto" : mode()}
          disabled={themeId() === HA_THEME}
          items={[
            { id: "auto", label: "Automatic", icon: "mdi:theme-light-dark" },
            { id: "light", label: "Light", icon: "mdi:weather-sunny" },
            { id: "dark", label: "Dark", icon: "mdi:weather-night" },
          ]}
          onPick={chooseMode}
        />
      </Section>

      <Section title="Theme">
        <div class="rb-themes">
          <For each={PRESETS}>{(recipe) => <Tile id={recipe.id} name={recipe.name} recipe={recipe} />}</For>
          <Tile id={HA_THEME} name="Home Assistant" />
        </div>
      </Section>

      <Section title="Your themes" note={ownThemes().length ? undefined : "Starts from the theme you have now. Pick an accent and the rest follows, or set every colour yourself."}>
        <div class="rb-themes">
          <For each={ownThemes()}>{(recipe) => <Tile id={recipe.id} name={recipe.name} recipe={recipe} own />}</For>
          <button type="button" class="rb-theme-new" onClick={start}>
            <Icon icon="mdi:plus" width="24" />
            <span>Create a theme</span>
          </button>
        </div>
      </Section>

      <Section title="Where it applies">
        <Choice
          label="Where it applies"
          value={screen() ? "one" : "all"}
          items={[
            { id: "all", label: "All my screens", icon: "mdi:devices" },
            { id: "one", label: "Only this screen", icon: "mdi:monitor-cellphone" },
          ]}
          onPick={(id) => keepToScreen(id === "one")}
        />
      </Section>
    </div>
  );
}

const ACCENTS = ["#8b7bff", "#5b8cff", "#38a8ff", "#22c7c7", "#2fd39a", "#8fce3c", "#f0c04a", "#ff8f4c", "#ff6259", "#f472b6", "#c278ff", "#a9b4c6"];

/** A colour as a tile that opens the browser's own picker. */
function Colour(props: { label: string; value: string; onPick: (hex: string) => void }) {
  return (
    <label class="rb-colour">
      <span class="rb-colour-dot" style={{ background: props.value }} />
      <span>{props.label}</span>
      <input type="color" aria-label={props.label} value={props.value} onInput={(event) => props.onPick(event.currentTarget.value)} />
    </label>
  );
}

function Range(props: { label: string; low: string; high: string; value: number; max: number; onPick: (value: number) => void }) {
  return (
    <label class="rb-set-range">
      <span><b>{props.label}</b><small>{props.value}%</small></span>
      <input type="range" min="0" max={props.max} value={props.value} style={{ "--rb-set-range": `${(props.value / props.max) * 100}%` }} onInput={(event) => props.onPick(Number(event.currentTarget.value))} />
      <span class="rb-set-range-ends"><small>{props.low}</small><small>{props.high}</small></span>
    </label>
  );
}

function ThemeEditor() {
  /* Held, so the form keeps its last state while the sheet closes. */
  const recipe = createMemo((was: Recipe) => draft() ?? was, draft()!);
  const known = () => ownThemes().some((one) => one.id === recipe().id);
  const set = (part: Partial<Recipe>) => setDraft({ ...recipe(), ...part });
  const glow = (at: number, hex: string) => set({ glows: recipe().glows.map((old, i) => (i === at ? hex : old)) as Recipe["glows"] });
  let top: HTMLDivElement | undefined;
  /* The editor opens at its head, wherever the gallery was scrolled to. */
  createEffect(() => {
    const sheet = top?.closest(".rb-sheet-body");
    if (sheet) sheet.scrollTop = 0;
  });
  const save = () => {
    const name = recipe().name.trim() || `My theme${ownThemes().length ? ` ${ownThemes().length + 1}` : ""}`;
    saveTheme({ ...recipe(), name });
    setDraft(undefined);
  };
  return (
    <div class="rb-set-body rb-maker" ref={top}>
      <div class="rb-maker-show">
        <figure><Miniature recipe={recipe()} dark /><figcaption>Night</figcaption></figure>
        <figure><Miniature recipe={recipe()} dark={false} /><figcaption>Day</figcaption></figure>
      </div>

      <label class="rb-maker-name">
        <small>Name</small>
        <input type="text" maxLength="24" placeholder="My theme" value={recipe().name} onInput={(event) => set({ name: event.currentTarget.value })} />
      </label>

      <Section title="Accent" note="The glows and backgrounds follow it. Fine-tune them below.">
        <div class="rb-swatches">
          <For each={ACCENTS}>
            {(hex) => (
              <button type="button" aria-label={`Accent ${hex}`} aria-pressed={recipe().accent.toLowerCase() === hex} style={{ "--c": hex }} onClick={() => set(fromAccent(hex))} />
            )}
          </For>
          <label class="rb-swatch-any" title="Any colour">
            <Icon icon="mdi:eyedropper-variant" width="16" />
            <input type="color" aria-label="Any accent colour" value={recipe().accent} onInput={(event) => set(fromAccent(event.currentTarget.value))} />
          </label>
        </div>
        <button type="button" class="rb-maker-dice" onClick={() => set(surprise())}>
          <Icon icon="mdi:dice-multiple-outline" width="17" />Surprise me
        </button>
      </Section>

      <Section title="Glows and backgrounds">
        <div class="rb-colours">
          <Index each={recipe().glows}>{(hex, at) => <Colour label={`Glow ${at + 1}`} value={hex()} onPick={(next) => glow(at, next)} />}</Index>
          <Colour label="Night" value={recipe().night} onPick={(night) => set({ night })} />
          <Colour label="Day" value={recipe().day} onPick={(day) => set({ day })} />
        </div>
      </Section>

      <Section title="Atmosphere">
        <Range label="Glow" low="None" high="Strong" max={100} value={recipe().glow} onPick={(value) => set({ glow: value })} />
        <Range label="Glass" low="Solid cards" high="See-through" max={90} value={recipe().glass} onPick={(value) => set({ glass: value })} />
      </Section>

      <div class="rb-maker-foot">
        <Show when={known()}>
          <Twice class="rb-maker-btn rb-maker-delete" label="Delete" onDo={() => { const { id } = recipe(); setDraft(undefined); deleteTheme(id); }} />
        </Show>
        <button type="button" class="rb-maker-btn" onClick={() => setDraft(undefined)}>Cancel</button>
        <button type="button" class="rb-maker-btn rb-maker-save" onClick={save}>{known() ? "Save" : "Save theme"}</button>
      </div>
    </div>
  );
}

/* ---------- board ---------- */

const CLOCK_NAMES: Record<string, string> = { bold: "Bold", thin: "Thin", hairline: "Hairline", mono: "Mono", frosted: "Frosted", gradient: "Gradient" };

function BoardTab(props: { config: Record<string, unknown> }) {
  const is = (key: string) => props.config[key] !== false;
  const hours = () => Number(props.config.historyHours ?? 6);
  const readings = () => Number(props.config.maxCards ?? 5);
  /* What the YAML asks for stays on offer when it is not one of the usual. */
  const windows = () => [...new Set([3, 6, 12, 24, hours()])].sort((a, b) => a - b);
  return (
    <div class="rb-set-body">
      <Section title="Clock">
        <Choice
          label="Clock"
          value={String(props.config.clock ?? "24h")}
          items={[{ id: "24h", label: "24-hour" }, { id: "12h", label: "12-hour" }, { id: "off", label: "Off" }]}
          onPick={(id) => setSetting("clock", id)}
        />
        <Show when={props.config.clock !== "off"}>
          <div class="rb-clocks" role="radiogroup" aria-label="Clock style">
            <For each={CLOCK_STYLES}>
              {(look) => (
                <button type="button" role="radio" aria-checked={(props.config.clockStyle ?? "bold") === look} onClick={() => setSetting("clockStyle", look)}>
                  <span class="rb-clocks-face" data-face={look}><b>09</b>:<i>41</i></span>
                  <small>{CLOCK_NAMES[look]}</small>
                </button>
              )}
            </For>
          </div>
        </Show>
      </Section>

      <Section title="Charts" note="How far back they reach.">
        <Choice label="Hours on the charts" value={hours()} items={windows().map((id) => ({ id, label: `${id} h` }))} onPick={(id) => setSetting("historyHours", id)} />
      </Section>

      <Section title="Readings" note="How many a room shows before the rest is folded away.">
        <div class="rb-stepper">
          <button type="button" aria-label="Fewer" disabled={readings() <= 1} onClick={() => setSetting("maxCards", readings() - 1)}><Icon icon="mdi:minus" width="18" /></button>
          <b>{readings()}</b>
          <button type="button" aria-label="More" disabled={readings() >= 20} onClick={() => setSetting("maxCards", readings() + 1)}><Icon icon="mdi:plus" width="18" /></button>
        </div>
      </Section>

      <Section title="On the board">
        <div class="rb-set-rows">
          <Toggle icon="mdi:package-up" title="Updates" note="A button when Home Assistant has updates waiting" on={is("updates")} onSet={(on) => setSetting("updates", on)} />
          <Toggle icon="mdi:soccer" title="Match bar" note="On a phone, your team's match on game day" on={is("matchBar")} onSet={(on) => setSetting("matchBar", on)} />
          <Toggle icon="mdi:music-box-multiple-outline" title="Music Assistant" note="Search, queue and library in the media overlay" on={is("musicAssistant")} onSet={(on) => setSetting("musicAssistant", on)} />
          <Toggle icon="mdi:qrcode" title="Wi-Fi QR code" note="For guests, on a tablet or a desktop" on={is("wifiQrShow")} onSet={(on) => setSetting("wifiQrShow", on)} />
        </div>
      </Section>

      <Show when={Object.keys(settings()).length}>
        <div class="rb-set-reset">
          <span>Changed here, over the card's YAML.</span>
          <Twice label="Back to the YAML" onDo={resetSettings} />
        </div>
      </Show>
    </div>
  );
}

/* ---------- this screen ---------- */

function ScreenTab() {
  const layout = useWidgetContext().layout;
  const [done, setDone] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  const say = (what: string) => {
    clearTimeout(timer);
    setDone(what);
    timer = setTimeout(() => setDone(""), 3000);
  };
  const liteNote = () => {
    if (liteChoice() === undefined) return lite() ? "On by itself: this screen looks like a slow one" : "For a slow wall display: no blur, nothing moving";
    return lite() ? "On here: no blur, nothing moving" : "Off here: the full board";
  };
  return (
    <div class="rb-set-body">
      {/* The way out of a kiosk: on a wall screen or a full-screen phone
          there is no sidebar to reach settings by. Only while it is hidden —
          where it is on screen, it is the way already. */}
      <Show when={!sidebarShown()}>
        <button class="rb-setup-ha" onClick={(event) => openHomeAssistant(event.currentTarget)}>
          <span class="rb-setup-ha-icon"><Icon icon="mdi:home-assistant" width="20" /></span>
          <span class="rb-setup-ha-text">
            <b>Home Assistant</b>
            <small>Open the sidebar and settings</small>
          </span>
          <Icon icon="mdi:chevron-right" width="18" />
        </button>
      </Show>

      <div class="rb-set-rows">
        <Toggle icon="mdi:speedometer-slow" title="Simple graphics" note={liteNote()} on={lite()} onSet={chooseLite} />
      </div>

      {/* Where the layout lives. Each screen keeps its own; this says which
          one is showing, with the way back to the shared one and the way to
          make this one what new screens start from. Both ask twice — a layout
          tuned for a wall display is easy to lose and tedious to redo. */}
      <Show when={layout?.perDevice()}>
        <div class="rb-setup-device">
          <span class="rb-setup-ha-icon" data-own={layout!.own()}>
            <Icon icon="mdi:view-quilt-outline" width="20" />
          </span>
          <span class="rb-setup-ha-text">
            <b>{layout!.own() ? "This screen's own layout" : "Shared layout"}</b>
            <small>
              {done() ||
                (layout!.own()
                  ? "Arranging and hiding here change only this screen"
                  : "Arrange or hide something to give this screen its own")}
            </small>
          </span>
          <Show when={layout!.own()}>
            <span class="rb-setup-device-actions">
              <Twice label="Use for new" title="Start new screens from this layout" onDo={() => { layout!.share(); say("New screens start from this layout"); }} />
              <Twice label="Reset" title="Forget this screen's layout and use the shared one" onDo={() => { layout!.reset(); say("Back to the shared layout"); }} />
            </span>
          </Show>
        </div>
      </Show>
    </div>
  );
}
