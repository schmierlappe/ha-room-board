import { artSrc } from "../artwork";
import { Index, Show, createEffect, createSignal, on, onCleanup } from "solid-js";
import { Icon, useService } from "@glasshome/widget-sdk";
import type { EntityView } from "@glasshome/widget-sdk";
import { resolveArtwork } from "../media-player/cover";
import { attr, openable } from "./util";
/* The football widget's own matchday, table and news views, reused as they
   are — the same data from the same ESPN endpoints, so one place to fix. */
import { Panels as FootballPanels } from "../soccer/panels";
import {
  NEEDS_INTEGRATION,
  canFetch,
  fetchScoreboard,
  fetchStandings,
  sportService,
  matchdayFor,
  pickFeatured,
  pollInterval,
  type Match,
  type StandingRow,
} from "../soccer/util";

/**
 * A team's next, live or last match, from the TeamTracker integration
 * (HACS: vasqued2/ha-teamtracker). One sensor per team; the sensor keeps the
 * fixture up to date through Home Assistant — ESPN's data, polled faster
 * while the match is on — so the card needs no feed of its own.
 */

/** A TeamTracker sensor: a sport, a team and ESPN's event, all as attributes. */
export const looksLikeTeamTracker = (entity: EntityView) =>
  entity.domain === "sensor" &&
  typeof entity.attributes?.sport === "string" &&
  "team_abbr" in (entity.attributes ?? {}) &&
  "opponent_abbr" in (entity.attributes ?? {});

type Side = {
  name: string;
  abbr: string;
  logo?: string;
  colour?: string;
  score?: string;
  winner: boolean;
};

/** "Adolfo Daniel Vallejo" is "Vallejo", "Alex de Minaur" is "de Minaur". A
 *  doubles pair stays as it is. */
const surnameOf = (name: string) => {
  const words = name.trim().split(/\s+/);
  if (words.length < 2 || name.includes("/")) return name.trim();
  let from = words.length - 1;
  while (from > 1 && /^(de|del|der|den|di|da|dos|la|le|van|von)$/i.test(words[from - 1]!)) from -= 1;
  return words.slice(from).join(" ");
};

/** A team by its short name, KSC for the Karlsruher SC; a player by surname. */
const shortName = (entity: EntityView, who: Side) => (isTennis(entity) ? surnameOf(who.name) : who.abbr || who.name);

/** The competition in few words: the tournament for tennis without its
 *  sponsor, a league without its country, the NBA as NBA. */
const competition = (entity: EntityView) => {
  const name = attr<string>(entity, "league_name", "");
  const code = attr<string>(entity, "league", "");
  if (isTennis(entity)) return attr<string>(entity, "event_name", "").replace(/\s+(presented|powered) by\b.*$/i, "") || name || code;
  if (name.length > 22 && code && code !== "XXX") return code;
  return name.replace(/^(German|Spanish|English|Italian|French)\s+(?!Cup)/, "") || code;
};

const side = (entity: EntityView, who: "team" | "opponent"): Side => {
  const colours = attr<string[] | null>(entity, `${who}_colors`, null);
  const score = attr<string | number | null>(entity, `${who}_score`, null);
  return {
    name: attr<string>(entity, `${who}_name`, "") || attr<string>(entity, `${who}_abbr`, ""),
    /* A player's is the whole name again, in capitals. */
    abbr: isTennis(entity)
      ? surnameOf(attr<string>(entity, `${who}_name`, "")).replace(/^.*\s/, "").slice(0, 3).toUpperCase()
      : attr<string>(entity, `${who}_abbr`, ""),
    logo: attr<string | undefined>(entity, `${who}_logo`, undefined) ?? undefined,
    colour: Array.isArray(colours) ? colours[0] : undefined,
    score: score === null || score === undefined || score === "" ? undefined : String(score),
    winner: attr<boolean>(entity, `${who}_winner`, false),
  };
};

/* ---------- tennis sets ----------
 * TeamTracker gives the games of the set being played as the score, and the
 * sets so far only as text in last_play: "Set 1: A. Zverev 2 C. Alcaraz 6;
 * Set 2: A. Zverev 6 C. Alcaraz 6;". The finished ones are read from there. */
type SetScore = { n: number; us: string; them: string };

const surname = (name: string) => name.trim().split(/\s+/).pop()?.toLowerCase() ?? "";

export const isTennis = (entity: EntityView) =>
  attr<string>(entity, "sport_path", attr<string>(entity, "sport", "")) === "tennis";

/** The sets finished so far, from our side: all of them once the match is over. */
export function finishedSets(entity: EntityView): SetScore[] {
  if (!isTennis(entity)) return [];
  const text = attr<string>(entity, "last_play", "") || "";
  const ours = surname(attr<string>(entity, "team_long_name", "") || attr<string>(entity, "team_name", ""));
  const theirs = surname(attr<string>(entity, "opponent_long_name", "") || attr<string>(entity, "opponent_name", ""));
  const state = String(entity.state ?? "").toUpperCase();
  const current = Number(attr<number | string>(entity, "quarter", 0)) || 0;
  const sets: SetScore[] = [];
  for (const m of text.matchAll(/Set\s*(\d+)\s*:\s*(.+?)\s+(\d+(?:\s*\(\d+\))?)\s+(.+?)\s+(\d+(?:\s*\(\d+\))?)\s*(?:;|$)/gi)) {
    const n = Number(m[1]);
    if (state === "IN" && current && n >= current) continue;
    if (state !== "IN" && state !== "POST") continue;
    const first = m[2].toLowerCase();
    /* Whichever name is ours; the feed has listed the players either way round. */
    const firstIsUs = ours ? first.includes(ours) : theirs ? !first.includes(theirs) : true;
    const [a, b] = [m[3].replace(/\s+/g, ""), m[5].replace(/\s+/g, "")];
    sets.push(firstIsUs ? { n, us: a, them: b } : { n, us: b, them: a });
  }
  return sets.sort((x, y) => x.n - y.n);
}

/** "2:6 6:4", written from the left side of the card. */
const setsText = (sets: SetScore[], weAreLeft: boolean) =>
  sets.map((set) => (weAreLeft ? `${set.us}:${set.them}` : `${set.them}:${set.us}`)).join(" ");

/** Kick-off as a person says it: today's time, a weekday this week, or the date. */
function kickoff(raw: string): { day: string; short: string; time: string } {
  const date = new Date(raw);
  if (Number.isNaN(date.getTime())) return { day: "", short: "", time: "" };
  const start = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((start(date) - start(new Date())) / 86_400_000);
  const time = date.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  let day = date.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" });
  if (days === 0) day = "Today";
  else if (days === 1) day = "Tomorrow";
  else if (days === -1) day = "Yesterday";
  else if (days > 1 && days < 7) day = date.toLocaleDateString(undefined, { weekday: "long" });
  const short =
    Math.abs(days) < 7
      ? days === 0 ? "Today" : date.toLocaleDateString(undefined, { weekday: "short" })
      : date.toLocaleDateString(undefined, { day: "numeric", month: "short" });
  return { day, short, time };
}

function Crest(props: { side: Side; proxy: string; haBase: string }) {
  const [failed, setFailed] = createSignal(false);
  const url = () => artSrc(resolveArtwork(props.side.logo, props.proxy, props.haBase));
  return (
    <span class="rb-sport-crest" data-flag={/\/countries\//.test(props.side.logo ?? "") && !!url() && !failed()} style={{ "--rb-team": props.side.colour ?? "#64748b" }}>
      <Show
        when={url() && !failed()}
        fallback={<b class="rb-sport-initials">{props.side.abbr.slice(0, 3)}</b>}
      >
        <img src={url()} alt="" decoding="async" draggable={false} onError={() => setFailed(true)} />
      </Show>
    </span>
  );
}

/**
 * The match in one small tile: a scoreboard, a row for each team with its
 * crest, its name and its score at the right. Side by side, as the larger
 * sizes have it, the crests covered the time and the names were two letters.
 */
function SmallMatch(props: {
  entity: EntityView;
  rows: { side: Side; us: boolean }[];
  sets: SetScore[];
  chip: string;
  when: { day: string; short: string; time: string };
  proxy: string;
  haBase: string;
}) {
  const state = () => String(props.entity.state ?? "").toUpperCase();
  const pre = () => state() === "PRE";
  const hasMatch = () => pre() || state() === "IN" || state() === "POST";
  const own = () => props.rows.find((row) => row.us)!.side;
  /* A player by surname: "A. Zverev" beside three sets was "A. Z…". */
  const rowName = (who: Side) => shortName(props.entity, who) || "To be decided";
  /* Players have no colours: the court's green and blue. */
  const tint = (who: Side, court: string) => (hasMatch() ? who : own()).colour ?? (isTennis(props.entity) ? court : "#64748b");
  /* Under a player's match, the round; under a club's, the ground. */
  const place = () => (isTennis(props.entity) && attr<string>(props.entity, "down_distance_text", "")) || attr<string>(props.entity, "venue", "");
  return (
    <div
      class="rb-sport-small"
      data-pre={pre()}
      style={{ "--rb-side-a": tint(props.rows[0]!.side, "#3f9b5f"), "--rb-side-b": tint(props.rows[1]!.side, "#2f7dc4") }}
    >
      <div class="rb-sport-small-top">
        <span class="rb-truncate">{competition(props.entity)}</span>
        {/* Half a tile has no foot: the kick-off is up here. */}
        <b class="rb-sport-small-when">{props.when.short} {props.when.time}</b>
        <span class="rb-sport-chip">
          <Show when={state() === "IN"}>
            <i class="rb-sport-live" />
          </Show>
          {props.chip}
        </span>
      </div>
      <Show
        when={hasMatch()}
        fallback={
          <div class="rb-sport-small-idle">
            <Crest side={own()} proxy={props.proxy} haBase={props.haBase} />
            <b class="rb-truncate">{attr<string>(props.entity, "team_name", "") || (props.entity.friendlyName ?? "").replace(/ National Team$/i, "")}</b>
            <small>{state() === "BYE" ? "Free this round" : "No match planned"}</small>
          </div>
        }
      >
        <div class="rb-sport-small-rows">
          <Index each={props.rows}>
            {(row) => (
              <div class="rb-sport-row" data-us={row().us} data-lost={state() === "POST" && props.rows.some((other) => other.side.winner) && !row().side.winner}>
                <Crest side={row().side} proxy={props.proxy} haBase={props.haBase} />
                <span class="rb-sport-row-name rb-truncate" title={row().side.name}>{rowName(row().side)}</span>
                <Show when={!pre()}>
                  {/* Tennis: the sets so far, each in its column. */}
                  <Index each={props.sets}>
                    {(set) => <i>{(row().us ? set().us : set().them).replace(/\(.*/, "")}</i>}
                  </Index>
                  <b>{row().side.score ?? "0"}</b>
                </Show>
              </div>
            )}
          </Index>
        </div>
        <div class="rb-sport-small-foot">
          <Show when={pre()} fallback={<span class="rb-truncate">{state() === "POST" ? props.when.day : place()}</span>}>
            <span class="rb-truncate">{props.when.day}</span>
            <b>{props.when.time}</b>
          </Show>
        </div>
      </Show>
    </div>
  );
}

/** Football only: the overlay's matchday, table and news are ESPN's soccer feeds. */
/** The sport's ball, for the card and the match bar. */
export function sportIcon(entity: EntityView): string {
  const sport = attr<string>(entity, "sport_path", attr<string>(entity, "sport", ""));
  const icons: Record<string, string> = {
    basketball: "mdi:basketball",
    tennis: "mdi:tennis",
    football: "mdi:football",
    hockey: "mdi:hockey-puck",
    baseball: "mdi:baseball",
    volleyball: "mdi:volleyball",
  };
  return icons[sport] ?? "mdi:soccer";
}

/** What a finished game is called: "Full time" in football, "Final" elsewhere. */
export const finalWord = (entity: EntityView) =>
  attr<string>(entity, "sport_path", attr<string>(entity, "sport", "soccer")) === "soccer" ? "Full time" : "Final";

export const isFootball = (entity: EntityView) =>
  attr<string>(entity, "sport_path", attr<string>(entity, "sport", "")) === "soccer";

export function SportCard(props: {
  entity: EntityView;
  proxy: string;
  haBase: string;
  onOpen?: () => void;
}) {
  const state = () => String(props.entity.state ?? "").toUpperCase();
  const live = () => state() === "IN";
  const done = () => state() === "POST";
  const pre = () => state() === "PRE";

  const us = () => side(props.entity, "team");
  const them = () => side(props.entity, "opponent");
  /* Home on the left, the way a fixture is written. */
  const weAreHome = () => attr<string>(props.entity, "team_homeaway", "home") !== "away";
  const left = () => (weAreHome() ? us() : them());
  const right = () => (weAreHome() ? them() : us());

  const shown = (who: Side) => shortName(props.entity, who);
  const league = () => competition(props.entity);
  const venue = () => attr<string>(props.entity, "venue", "");
  const when = () => kickoff(attr<string>(props.entity, "date", ""));
  const clock = () => attr<string>(props.entity, "clock", "");

  /* The chip: the minute while it is on, the result once it is over, the
     kick-off before. */
  const chip = () => {
    if (live()) return clock() || "Live";
    if (done()) {
      if (us().winner) return "Won";
      if (them().winner) return "Lost";
      return finalWord(props.entity);
    }
    /* How far off, in TeamTracker's own words ("in a week", "tomorrow") —
       the day and time are written large already. */
    if (pre()) return attr<string>(props.entity, "kickoff_in", "") || "Next match";
    if (state() === "BYE") return "No match";
    return "No fixture";
  };

  const hasMatch = () => live() || done() || pre();
  /* Tennis: the sets already played, under the games of this one. */
  const sets = () => finishedSets(props.entity);
  /* A finished match, from our side. */
  const result = () => {
    if (!done()) return undefined;
    if (us().winner) return "won";
    return them().winner ? "lost" : "draw";
  };

  return (
    <article
      class="rb-card rb-card--sport"
      data-card={`sport:${props.entity.id}`}
      data-state={state().toLowerCase()}
      data-result={result()}
      data-open={!!props.onOpen}
      data-long={`${us().score ?? ""}${them().score ?? ""}`.length > 4}
      {...(props.onOpen ? openable(props.onOpen, "Match") : {})}
    >
      <SmallMatch
        entity={props.entity}
        rows={[
          { side: left(), us: weAreHome() },
          { side: right(), us: !weAreHome() },
        ]}
        /* Once it is over the last set can be the score itself. */
        sets={sets().filter((set, i, all) => !(done() && i === all.length - 1 && set.us === us().score && set.them === them().score))}
        chip={chip()}
        when={when()}
        proxy={props.proxy}
        haBase={props.haBase}
      />
      {/* Big only: both clubs' crests, large and faded, behind the fixture —
          each on its own side, reaching past the card's edge. */}
      <Show when={hasMatch()}>
        <div class="rb-sport-bg" aria-hidden="true">
          <Show when={artSrc(resolveArtwork(left().logo, props.proxy, props.haBase))}>
            {(url) => <img class="rb-sport-bg-left" src={url()} alt="" draggable={false} />}
          </Show>
          <Show when={artSrc(resolveArtwork(right().logo, props.proxy, props.haBase))}>
            {(url) => <img class="rb-sport-bg-right" src={url()} alt="" draggable={false} />}
          </Show>
        </div>
      </Show>

      <header class="rb-card-head rb-sport-head">
        <div class="rb-card-titles">
          <h3 class="rb-card-name rb-truncate">{props.entity.friendlyName ?? us().name}</h3>
          <span class="rb-card-verdict rb-truncate">{league()}</span>
        </div>
        <span class="rb-sport-chip">
          <Show when={live()}>
            <i class="rb-sport-live" />
          </Show>
          {chip()}
        </span>
      </header>

      <Show
        when={hasMatch()}
        fallback={
          <p class="rb-sport-none">
            <Icon icon={sportIcon(props.entity)} width="18" />
            {state() === "BYE" ? "Nothing scheduled this round." : "No upcoming match found."}
          </p>
        }
      >
        <div class="rb-sport-fixture">
          <div class="rb-sport-side">
            <Crest side={left()} proxy={props.proxy} haBase={props.haBase} />
            <span class="rb-sport-name rb-truncate" data-us={weAreHome()}>
              {shown(left())}
            </span>
          </div>

          <div class="rb-sport-mid">
            <Show
              when={!pre()}
              fallback={
                <>
                  <b class="rb-sport-time">{when().time}</b>
                  <small>{when().day}</small>
                </>
              }
            >
              <b class="rb-sport-score">
                {left().score ?? "0"}
                <i>:</i>
                {right().score ?? "0"}
              </b>
              <Show when={sets().length}>
                <span class="rb-sport-sets" title="Sets so far">
                  {sets().map((set) => (
                    <span data-won={Number.parseInt(set.us) > Number.parseInt(set.them)}>
                      {weAreHome() ? `${set.us}:${set.them}` : `${set.them}:${set.us}`}
                    </span>
                  ))}
                </span>
              </Show>
            </Show>
          </div>

          <div class="rb-sport-side">
            <Crest side={right()} proxy={props.proxy} haBase={props.haBase} />
            <span class="rb-sport-name rb-truncate" data-us={!weAreHome()}>
              {shown(right())}
            </span>
          </div>
        </div>

        <Show when={venue()}>
          <span class="rb-sport-venue rb-truncate">
            <Icon icon="mdi:stadium-variant" width="13" />
            {venue()}
          </span>
        </Show>
      </Show>
    </article>
  );
}

/* News for a league, from kicker — the feed the football widget suggests —
   by ESPN's league code; anything else gets kicker's general football news. */
const KICKER: Record<string, string> = {
  "ger.1": "bundesliga",
  "ger.2": "2bundesliga",
  "ger.3": "3liga",
  "ger.dfb_pokal": "dfb-pokal",
  "eng.1": "premier-league",
  "esp.1": "la-liga",
  "ita.1": "serie-a",
  "fra.1": "ligue-1",
  "uefa.champions": "champions-league",
  "uefa.europa": "europa-league",
};

const feedFor = (league: string) =>
  `https://newsfeed.kicker.de/news/${KICKER[league] ?? "fussball"}`;

/**
 * The match card's overlay: the whole matchday of the team's league, the
 * table, and the league's news — the football widget's three views, for the
 * league the sensor's team plays in, with that team picked out.
 */
export function MatchPanel(props: { entity: EntityView; proxy: string }) {
  const league = () => attr<string>(props.entity, "league_path", "");
  const favourite = () =>
    attr<string>(props.entity, "team_long_name", "") || attr<string>(props.entity, "team_abbr", "");

  const [matches, setMatches] = createSignal<Match[]>([]);
  const [standings, setStandings] = createSignal<StandingRow[]>([]);
  const [error, setError] = createSignal<string | undefined>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  /* ESPN through the GlassHome Artwork integration, where there is no fetch. */
  const sport = sportService(useService().callService);

  const load = async (code: string) => {
    clearTimeout(timer);
    if (!code) return;
    try {
      const board = await fetchScoreboard(code, props.proxy, sport);
      setMatches(board.matches);
      setError(undefined);
    } catch {
      if (!canFetch()) setError(NEEDS_INTEGRATION);
      else
        setError(
          props.proxy
            ? "The matchday could not be loaded through the artwork proxy."
            : "The matchday needs the artwork proxy (Settings) to reach ESPN.",
        );
    }
    try {
      setStandings(await fetchStandings(code, props.proxy, sport));
    } catch {
      setStandings([]);
    }
    /* Faster while a match is on, as the football widget does. */
    timer = setTimeout(() => void load(code), pollInterval(matches()));
  };

  createEffect(on(league, (code) => void load(code)));
  onCleanup(() => clearTimeout(timer));

  const matchday = () => matchdayFor(matches(), pickFeatured(matches(), favourite(), 3));

  return (
    <div class="rb-match-panel">
      <FootballPanels
        matchday={matchday()}
        standings={standings()}
        favourite={favourite()}
        proxyBase={props.proxy}
        feeds={[feedFor(league())]}
        sport={sport}
        error={error()}
      />
    </div>
  );
}

/* ---------- the match bar ----------
 *
 * On game day, on a phone, the match rides in the bar at the foot of the
 * screen with the activity line: the score live while it is on, the kick-off
 * before, the result after — in whichever room you are, since a match is the
 * house's news rather than a room's. */

const sameDay = (a: Date, b: Date) =>
  a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate();

/** Playing now, or kicking off or finished today. */
export const gameDay = (entity: EntityView, now = new Date()) => {
  const state = String(entity.state ?? "").toUpperCase();
  if (state === "IN") return true;
  if (state !== "PRE" && state !== "POST") return false;
  const date = new Date(attr<string>(entity, "date", ""));
  return !Number.isNaN(date.getTime()) && sameDay(date, now);
};

/** The one match the bar shows: a live one first, then the next to kick off, then the last to end. */
export const barMatch = (teams: EntityView[], now = new Date()) => {
  const today = teams.filter((team) => gameDay(team, now));
  const order = (team: EntityView) => ({ IN: 0, PRE: 1, POST: 2 })[String(team.state).toUpperCase()] ?? 3;
  return today.sort((a, b) => order(a) - order(b))[0];
};

export function MatchBar(props: { entity: EntityView; proxy: string; haBase: string; onOpen?: () => void }) {
  const state = () => String(props.entity.state ?? "").toUpperCase();
  const live = () => state() === "IN";
  const done = () => state() === "POST";
  const us = () => side(props.entity, "team");
  const them = () => side(props.entity, "opponent");
  const weAreHome = () => attr<string>(props.entity, "team_homeaway", "home") !== "away";
  const left = () => (weAreHome() ? us() : them());
  const right = () => (weAreHome() ? them() : us());
  const clock = () => attr<string>(props.entity, "clock", "");
  const when = () => kickoff(attr<string>(props.entity, "date", ""));
  const result = () => {
    if (!done()) return undefined;
    if (us().winner) return "won";
    return them().winner ? "lost" : "draw";
  };

  /* A goal: the score lights up for a few seconds when it changes while the
     match is on — the one moment worth catching from across the room. */
  const [goal, setGoal] = createSignal(false);
  let goalTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(goalTimer));
  createEffect(
    on(
      () => `${left().score ?? ""}:${right().score ?? ""}`,
      () => {
        if (!live()) return;
        setGoal(true);
        clearTimeout(goalTimer);
        goalTimer = setTimeout(() => setGoal(false), 6000);
      },
      { defer: true },
    ),
  );

  const sets = () => finishedSets(props.entity);
  const status = () => {
    if (live()) return setsText(sets(), weAreHome()) || clock() || "Live";
    if (done()) return result() === "won" ? "Won" : result() === "lost" ? "Lost" : finalWord(props.entity);
    return when().time;
  };

  return (
    <button
      class="rb-matchbar"
      data-state={state().toLowerCase()}
      data-result={result()}
      data-goal={goal()}
      aria-label={`${left().name} ${left().score ?? ""} ${right().name} ${right().score ?? ""}, ${status()}`}
      onClick={() => props.onOpen?.()}
    >
      <span class="rb-matchbar-status">
        <Show when={live()} fallback={<Icon icon={done() ? "mdi:flag-checkered" : sportIcon(props.entity)} width="13" />}>
          <i class="rb-sport-live" />
        </Show>
        <span>{status()}</span>
      </span>

      <span class="rb-matchbar-fixture">
        <span class="rb-matchbar-side" data-us={weAreHome()}>
          <span class="rb-truncate">{left().abbr || left().name}</span>
          <Crest side={left()} proxy={props.proxy} haBase={props.haBase} />
        </span>
        <Show when={state() !== "PRE"} fallback={<span class="rb-matchbar-vs">vs</span>}>
          <b class="rb-matchbar-score">
            {left().score ?? "0"}
            <i>:</i>
            {right().score ?? "0"}
          </b>
        </Show>
        <span class="rb-matchbar-side" data-us={!weAreHome()}>
          <Crest side={right()} proxy={props.proxy} haBase={props.haBase} />
          <span class="rb-truncate">{right().abbr || right().name}</span>
        </span>
      </span>

      <Icon class="rb-matchbar-caret" icon="mdi:chevron-up" width="16" />
    </button>
  );
}
