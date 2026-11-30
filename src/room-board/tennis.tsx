import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { EntityView } from "@glasshome/widget-sdk";
import { Tabs } from "./tabs";
import { attr } from "./util";

/**
 * The tennis overlay: a TeamTracker player's tournament, profile, the tour's
 * rankings and the calendar ahead, from ESPN's public APIs (the browser asks
 * ESPN itself, as the basketball overlay does — basketball.tsx).
 *
 * TeamTracker follows a player by name and, between tournaments, reports
 * NOT_FOUND with no ids at all; the player is then found in the rankings by
 * that name, and the tournament shown is the one they played last.
 */

const SITE = "https://site.api.espn.com/apis/site/v2/sports/tennis";
const CORE = "https://sports.core.api.espn.com/v2/sports/tennis/leagues";

export const isTennisPlayer = (entity: EntityView) =>
  attr<string>(entity, "sport_path", attr<string>(entity, "sport", "")) === "tennis";

async function getJson(url: string): Promise<any> {
  const response = await fetch(url.replace(/^http:/, "https:"));
  if (!response.ok) throw new Error(`ESPN answered ${response.status}`);
  return response.json();
}

/* Asked once a session: rankings move weekly, tournaments not at all. */
const cache = new Map<string, Promise<any>>();
function cached(url: string): Promise<any> {
  let found = cache.get(url);
  if (!found) {
    found = getJson(url);
    found.catch(() => cache.delete(url));
    cache.set(url, found);
  }
  return found;
}

const norm = (name: string) =>
  name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z ]/g, "")
    .trim();

/* ---------- rankings ---------- */

type Ranked = {
  id: string;
  name: string;
  short: string;
  rank: number;
  previous: number;
  points: number;
  flag?: string;
  country?: string;
  headshot?: string;
  age?: number;
};

function parseRankings(data: any): Ranked[] {
  const list = data?.rankings?.[0]?.ranks ?? [];
  return list.map((r: any) => ({
    id: String(r?.athlete?.id ?? ""),
    name: r?.athlete?.displayName ?? "",
    short: r?.athlete?.shortname ?? r?.athlete?.displayName ?? "",
    rank: Number(r?.current) || 0,
    previous: Number(r?.previous) || 0,
    points: Number(r?.points) || 0,
    flag: r?.athlete?.flag,
    country: r?.athlete?.citizenshipCountry,
    headshot: r?.athlete?.headshot,
    age: Number(r?.athlete?.age) || undefined,
  }));
}

/* ---------- a tournament ---------- */

type Side = {
  id: string;
  name: string;
  short: string;
  flag?: string;
  seed?: number;
  winner: boolean;
  sets: { games: string; tiebreak?: number; won: boolean }[];
};

type TennisMatch = {
  id: string;
  round: string;
  roundId: number;
  state: "pre" | "in" | "post";
  status: string;
  date: Date;
  court?: string;
  sides: Side[];
};

type Tournament = {
  id: string;
  name: string;
  place?: string;
  start?: Date;
  end?: Date;
  major: boolean;
  matches: TennisMatch[];
};

function parseTournament(event: any, grouping = "mens-singles"): Tournament {
  const group =
    (event?.groupings ?? []).find((g: any) => g?.grouping?.slug === grouping) ??
    (event?.groupings ?? []).find((g: any) => /singles/i.test(g?.grouping?.displayName ?? "")) ??
    event?.groupings?.[0];
  const matches: TennisMatch[] = (group?.competitions ?? []).map((c: any) => {
    const type = c?.status?.type ?? {};
    return {
      id: String(c?.id ?? ""),
      round: c?.round?.displayName ?? "",
      roundId: Number(c?.round?.id) || 0,
      state: type.state === "in" || type.state === "post" ? type.state : "pre",
      status: type.shortDetail ?? "",
      date: new Date(c?.date ?? c?.startDate ?? Date.now()),
      court: c?.venue?.court,
      /* The ESPN "home" side is listed second; the seeded or ranked one
         first reads better, so by order as ESPN numbers them. */
      sides: [...(c?.competitors ?? [])]
        .sort((a: any, b: any) => (Number(a?.order) || 0) - (Number(b?.order) || 0))
        .map((p: any) => ({
          id: String(p?.id ?? p?.athlete?.id ?? ""),
          name: p?.athlete?.displayName ?? "",
          short: p?.athlete?.shortName ?? p?.athlete?.displayName ?? "",
          flag: p?.athlete?.flag?.href,
          seed: Number(p?.curatedRank?.current) || undefined,
          winner: !!p?.winner,
          sets: (p?.linescores ?? []).map((l: any) => ({
            games: String(l?.value ?? "").replace(/\.0$/, ""),
            tiebreak: l?.tiebreak !== undefined && l?.tiebreak !== null ? Number(l.tiebreak) : undefined,
            won: !!l?.winner,
          })),
        })),
    };
  });
  return {
    id: String(event?.id ?? ""),
    name: event?.name ?? "",
    place: event?.venue?.displayName ?? event?.venue?.fullName,
    start: event?.date ? new Date(event.date) : undefined,
    end: event?.endDate ? new Date(event.endDate) : undefined,
    major: !!event?.major,
    matches,
  };
}

const yyyymmdd = (date: Date) =>
  `${date.getUTCFullYear()}${String(date.getUTCMonth() + 1).padStart(2, "0")}${String(date.getUTCDate()).padStart(2, "0")}`;

/** A tournament by its event id ("339-2026"): any day of it returns all of it. */
async function tournamentById(league: string, eventId: string): Promise<Tournament | undefined> {
  const meta = await cached(`${CORE}/${league}/events/${eventId}`);
  const start = meta?.date ? new Date(meta.date) : undefined;
  if (!start) return undefined;
  /* A day into it: the first day's date is late evening the day before in UTC. */
  const day = new Date(start.getTime() + 36 * 3600_000);
  const board = await getJson(`${SITE}/${league}/scoreboard?dates=${yyyymmdd(day)}`);
  const event = (board?.events ?? []).find((e: any) => String(e?.id) === eventId) ?? board?.events?.[0];
  if (!event) return undefined;
  const t = parseTournament(event);
  if (!t.place && meta?.location) t.place = [meta.location.city, meta.location.country?.trim()].filter(Boolean).join(", ");
  return t;
}

/* ---------- the player ---------- */

type Profile = {
  name: string;
  headshot?: string;
  flag?: string;
  country?: string;
  age?: number;
  height?: string;
  hand?: string;
  birthPlace?: string;
  debut?: number;
  won?: number;
  lost?: number;
  titles?: number;
  doublesTitles?: number;
  prize?: number;
  recentEvents: string[];
};

async function profileOf(league: string, season: number, id: string): Promise<Profile> {
  const [athlete, stats, log] = await Promise.all([
    cached(`${CORE}/${league}/seasons/${season}/athletes/${id}`),
    cached(`${CORE}/${league}/seasons/${season}/types/2/athletes/${id}/statistics`).catch(() => undefined),
    cached(`${CORE}/${league}/seasons/${season}/athletes/${id}/eventlog`).catch(() => undefined),
  ]);
  const general = new Map<string, number>(
    (stats?.splits?.categories ?? [])
      .flatMap((c: any) => c?.stats ?? [])
      .map((s: any) => [s.name, Number(s.value)]),
  );
  /* Newest first; each match is an item, so a tournament repeats. */
  const recentEvents = [
    ...new Set<string>(
      (log?.events?.items ?? [])
        .map((i: any) => String(i?.event?.$ref ?? "").match(/events\/([\d]+-\d{4})/)?.[1])
        .filter(Boolean),
    ),
  ];
  return {
    name: athlete?.displayName ?? "",
    headshot: athlete?.headshot?.href,
    flag: athlete?.flag?.href,
    country: athlete?.flag?.alt ?? athlete?.citizenshipCountry,
    age: Number(athlete?.age) || undefined,
    height: athlete?.displayHeight,
    hand: athlete?.hand?.displayValue,
    birthPlace: athlete?.birthPlace?.summary,
    debut: Number(athlete?.debutYear) || undefined,
    won: general.get("singlesWon"),
    lost: general.get("singlesLost"),
    titles: general.get("singlesTitles"),
    doublesTitles: general.get("doublesTitles"),
    prize: general.get("prize"),
    recentEvents,
  };
}

/* ---------- the calendar ---------- */

type Upcoming = { id: string; name: string; start: Date; end?: Date; place?: string };

async function calendar(league: string, year: number, part: "start" | "rest"): Promise<Upcoming[]> {
  const list = await cached(`${CORE}/${league}/events?dates=${year}&limit=100`);
  const refs: string[] = (list?.items ?? []).map((i: any) => i?.$ref).filter(Boolean);
  /* ESPN lists a season in order, and each tournament is a request of its
     own. Where the season has started, the part still ahead — found by
     where today falls among the refs — and otherwise its first dozen. */
  let pick = refs.slice(0, 12);
  if (part === "rest") {
    const share = Math.min(1, Math.max(0, (Date.now() - Date.UTC(year, 0, 1)) / (365 * 864e5)));
    const from = Math.max(0, Math.floor(refs.length * share) - 3);
    pick = refs.slice(from, from + 12);
  }
  const events = await Promise.all(pick.map((ref) => cached(ref).catch(() => undefined)));
  return events
    .filter(Boolean)
    .map((e: any) => ({
      id: String(e?.id ?? ""),
      name: e?.name ?? "",
      start: new Date(e?.date),
      end: e?.endDate ? new Date(e.endDate) : undefined,
      place: e?.location ? [e.location.city, e.location.country?.trim()].filter(Boolean).join(", ") : undefined,
    }))
    .filter((e) => !Number.isNaN(e.start.getTime()))
    .sort((a, b) => a.start.getTime() - b.start.getTime());
}

/* ---------- the overlay ---------- */

type Tab = "tournament" | "player" | "rankings" | "calendar";

const fmtDay = (date?: Date) => (date ? date.toLocaleDateString([], { day: "numeric", month: "short" }) : "");
const fmtRange = (a?: Date, b?: Date) => {
  if (!a) return "";
  /* ESPN ends a tournament at 04:59 UTC the morning after its last day. */
  const last = b ? new Date(b.getTime() - 6 * 3600_000) : undefined;
  return last ? `${fmtDay(a)} – ${fmtDay(last)}` : fmtDay(a);
};

function Flag(props: { src?: string; alt?: string }) {
  return (
    <Show when={props.src} fallback={<span class="rb-tn-flag rb-tn-flag--none" />}>
      <img class="rb-tn-flag" src={props.src} alt={props.alt ?? ""} loading="lazy" />
    </Show>
  );
}

function MatchRow(props: { match: TennisMatch; ours: (id: string, name: string) => boolean }) {
  const setCount = () => Math.max(0, ...props.match.sides.map((s) => s.sets.length));
  return (
    <div class="rb-tn-match" data-state={props.match.state} data-ours={props.match.sides.some((s) => props.ours(s.id, s.name))}>
      <div class="rb-tn-match-meta">
        <span class="rb-bb-status" data-state={props.match.state}>
          <Show when={props.match.state === "in"}><i /></Show>
          {props.match.state === "pre"
            ? props.match.date.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })
            : props.match.status}
        </span>
        <Show when={props.match.court}><small>{props.match.court}</small></Show>
      </div>
      <For each={props.match.sides}>
        {(side) => (
          <div class="rb-tn-side" data-won={side.winner} data-ours={props.ours(side.id, side.name)}>
            <Flag src={side.flag} />
            <span class="rb-tn-name">
              {side.name}
              <Show when={side.seed}><small> ({side.seed})</small></Show>
            </span>
            <span class="rb-tn-sets">
              <For each={Array.from({ length: setCount() }, (_, i) => i)}>
                {(i) => {
                  const set = () => side.sets[i];
                  return (
                    <span class="rb-tn-set" data-won={set()?.won}>
                      {set()?.games ?? ""}
                      <Show when={set()?.tiebreak !== undefined && !set()?.won}><sup>{set()!.tiebreak}</sup></Show>
                    </span>
                  );
                }}
              </For>
            </span>
          </div>
        )}
      </For>
    </div>
  );
}

export function TennisPanel(props: { entity: EntityView }) {
  const league = () => attr<string>(props.entity, "league_path", "atp") || "atp";
  const followed = () =>
    attr<string>(props.entity, "team_long_name", "") ||
    props.entity.friendlyName ||
    attr<string>(props.entity, "team_abbr", "");
  const eventFromSensor = () => {
    const id = attr<string | number>(props.entity, "event_id", "");
    return id ? String(id) : "";
  };
  const season = () => {
    const raw = attr<string>(props.entity, "date", "");
    const at = raw ? new Date(raw) : new Date();
    return (Number.isNaN(at.getTime()) ? new Date() : at).getFullYear();
  };

  const [tab, setTab] = createSignal<Tab>("tournament");
  const [rankings, setRankings] = createSignal<Ranked[] | undefined>();
  const [rankingsError, setRankingsError] = createSignal("");
  const [profile, setProfile] = createSignal<Profile | undefined>();
  const [tournament, setTournament] = createSignal<Tournament | undefined>();
  const [tournamentNote, setTournamentNote] = createSignal("Loading the tournament…");
  const [round, setRound] = createSignal<string | undefined>();
  const [upcoming, setUpcoming] = createSignal<Upcoming[] | undefined>();
  const [rankLimit, setRankLimit] = createSignal(20);

  /* The player: in the rankings by name, as TeamTracker follows them. */
  const me = createMemo(() => {
    const want = norm(followed());
    const id = String(attr<string | number>(props.entity, "team_id", "") || "");
    return (rankings() ?? []).find((r) => (id && r.id === id) || norm(r.name) === want);
  });
  const ours = (id: string, name: string) => (!!me() && id === me()!.id) || norm(name) === norm(followed());

  createEffect(
    on(league, async (code) => {
      try {
        setRankings(parseRankings(await cached(`${SITE}/${code}/rankings`)));
        setRankingsError("");
      } catch (error) {
        setRankings([]);
        setRankingsError(error instanceof Error ? error.message : "The rankings could not be loaded.");
      }
    }),
  );

  createEffect(
    on([() => me()?.id, season], async ([id, year]) => {
      if (!id) return;
      try {
        setProfile(await profileOf(league(), year, id));
      } catch {
        /* The tab says so. */
      }
    }),
  );

  /* The tournament: the sensor's while it has one, the player's last one
     otherwise; asked again every minute while a match in it is on. */
  let timer: ReturnType<typeof setTimeout> | undefined;
  const loadTournament = async (eventId: string) => {
    clearTimeout(timer);
    try {
      const found = await tournamentById(league(), eventId);
      if (!found) return setTournamentNote("No tournament found.");
      setTournament(found);
      if (found.matches.some((m) => m.state === "in")) timer = setTimeout(() => void loadTournament(eventId), 60_000);
    } catch (error) {
      setTournamentNote(error instanceof Error ? error.message : "The tournament could not be loaded.");
    }
  };
  createEffect(
    on([eventFromSensor, () => profile()?.recentEvents[0]], ([fromSensor, last]) => {
      const id = fromSensor || last;
      if (id && id !== tournament()?.id) void loadTournament(id);
      else if (!id && profile()) setTournamentNote("No tournament this season yet.");
    }),
  );
  onCleanup(() => clearTimeout(timer));

  createEffect(
    on(tab, async (open) => {
      if (open !== "calendar" || upcoming()) return;
      const now = Date.now();
      try {
        const year = new Date().getFullYear();
        let list = (await calendar(league(), year, "rest")).filter((e) => (e.end ?? e.start).getTime() > now);
        if (list.length < 8) list = [...list, ...(await calendar(league(), year + 1, "start").catch(() => []))];
        setUpcoming(list.filter((e) => (e.end ?? e.start).getTime() > now).slice(0, 10));
      } catch {
        setUpcoming([]);
      }
    }),
  );

  /* The tournament's rounds, latest first; the player's last round open. */
  const rounds = createMemo(() => {
    const byRound = new Map<string, { name: string; last: number; matches: TennisMatch[] }>();
    for (const m of tournament()?.matches ?? []) {
      const key = m.round || "Matches";
      const entry = byRound.get(key) ?? { name: key, last: 0, matches: [] };
      entry.matches.push(m);
      entry.last = Math.max(entry.last, m.date.getTime());
      byRound.set(key, entry);
    }
    /* By when they are played, the latest first: ESPN's round ids are not
       in order (a group stage numbers above its final). */
    return [...byRound.values()].sort((a, b) => b.last - a.last);
  });
  createEffect(
    on(tournament, (t) => {
      if (!t) return;
      const mine = [...t.matches].filter((m) => m.sides.some((s) => ours(s.id, s.name))).sort((a, b) => b.date.getTime() - a.date.getTime());
      setRound(mine[0]?.round ?? rounds()[0]?.name);
    }),
  );
  const shownMatches = () => {
    const r = rounds().find((x) => x.name === round()) ?? rounds()[0];
    return [...(r?.matches ?? [])].sort(
      (a, b) =>
        Number(b.sides.some((s) => ours(s.id, s.name))) - Number(a.sides.some((s) => ours(s.id, s.name))) ||
        a.date.getTime() - b.date.getTime(),
    );
  };
  const playerRun = () => {
    const t = tournament();
    if (!t) return "";
    const mine = t.matches.filter((m) => m.sides.some((s) => ours(s.id, s.name)));
    if (!mine.length) return "";
    const won = mine.filter((m) => m.sides.find((s) => ours(s.id, s.name))?.winner).length;
    const lost = mine.filter((m) => m.state === "post" && !m.sides.find((s) => ours(s.id, s.name))?.winner).length;
    const last = [...mine].sort((a, b) => b.date.getTime() - a.date.getTime())[0]!;
    const final = /^final$/i.test(last.round) && last.state === "post";
    const wonLast = !!last.sides.find((s) => ours(s.id, s.name))?.winner;
    const lostLast = last.state === "post" && !wonLast;
    let stage = `in the ${last.round}`;
    if (final) stage = wonLast ? "Champion" : "Runner-up";
    else if (lostLast) stage = `out in the ${last.round}`;
    return `${stage} · ${won}–${lost}`;
  };

  const shownRankings = () => {
    const all = rankings() ?? [];
    const top = all.slice(0, rankLimit());
    const mine = me();
    return mine && !top.some((r) => r.id === mine.id) ? [...top, mine] : top;
  };

  const money = (value?: number) =>
    value === undefined ? "–" : value >= 1e6 ? `$${(value / 1e6).toFixed(1)}M` : `$${Math.round(value / 1000)}K`;

  return (
    <div class="rb-bb rb-tn">
      <Tabs
        items={[
          { id: "tournament", label: "Tournament", icon: "mdi:tournament" },
          { id: "player", label: "Player", icon: "mdi:account-outline" },
          { id: "rankings", label: "Rankings", icon: "mdi:format-list-numbered" },
          { id: "calendar", label: "Calendar", icon: "mdi:calendar-month-outline" },
        ]}
        active={tab()}
        onPick={setTab}
      />

      {/* ---------- Tournament ---------- */}
      <Show when={tab() === "tournament"}>
        <Show when={tournament()} fallback={<p class="rb-bb-note">{rankingsError() || tournamentNote()}</p>}>
          {(t) => (
            <>
              <section class="rb-tn-head">
                <div>
                  <h3>{t().name}</h3>
                  <small>
                    {[t().place, fmtRange(t().start, t().end)].filter(Boolean).join(" · ")}
                  </small>
                </div>
                <Show when={t().major}><span class="rb-tn-badge">Grand Slam</span></Show>
                <Show when={playerRun()}>
                  <span class="rb-tn-run">{me()?.short ?? followed()}: {playerRun()}</span>
                </Show>
              </section>
              <Show when={rounds().length > 1}>
                <div class="rb-tn-rounds">
                  <For each={rounds()}>
                    {(r) => (
                      <button data-active={round() === r.name} onClick={() => setRound(r.name)}>
                        {r.name}
                      </button>
                    )}
                  </For>
                </div>
              </Show>
              <div class="rb-tn-matches">
                <For each={shownMatches()}>{(m) => <MatchRow match={m} ours={ours} />}</For>
              </div>
            </>
          )}
        </Show>
      </Show>

      {/* ---------- Player ---------- */}
      <Show when={tab() === "player"}>
        <Show when={me()} fallback={<p class="rb-bb-note">{rankings() ? `${followed()} is not in the ${league().toUpperCase()} rankings.` : "Loading…"}</p>}>
          {(r) => (
            <>
              <section class="rb-tn-profile">
                <Show when={profile()?.headshot ?? r().headshot}>
                  <img class="rb-tn-photo" src={profile()?.headshot ?? r().headshot} alt="" />
                </Show>
                <div class="rb-tn-who">
                  <h3>{r().name}</h3>
                  <span class="rb-tn-country">
                    <Flag src={r().flag} />
                    {profile()?.country ?? r().country}
                  </span>
                  <div class="rb-tn-rank">
                    <b>#{r().rank}</b>
                    <span>{r().points.toLocaleString()} points</span>
                    <Show when={r().previous && r().previous !== r().rank}>
                      <span data-move={r().previous > r().rank ? "up" : "down"}>
                        {r().previous > r().rank ? "▲" : "▼"} {Math.abs(r().previous - r().rank)}
                      </span>
                    </Show>
                  </div>
                </div>
              </section>
              <div class="rb-tn-facts">
                <div><b>{profile()?.won ?? "–"}–{profile()?.lost ?? "–"}</b><span>{season()} singles</span></div>
                <div><b>{profile()?.titles ?? "–"}</b><span>titles</span></div>
                <div><b>{money(profile()?.prize)}</b><span>prize money</span></div>
                <div>
                  <b>
                    {profile()?.won !== undefined && profile()?.lost !== undefined && profile()!.won! + profile()!.lost! > 0
                      ? `${Math.round((profile()!.won! / (profile()!.won! + profile()!.lost!)) * 100)}%`
                      : "–"}
                  </b>
                  <span>matches won</span>
                </div>
                <Show when={profile()?.doublesTitles}>
                  <div><b>{profile()!.doublesTitles}</b><span>doubles titles</span></div>
                </Show>
              </div>
              <section class="rb-bb-card rb-tn-bio">
                <Show when={profile()?.age ?? r().age}><div><span>Age</span><b>{profile()?.age ?? r().age}</b></div></Show>
                <Show when={profile()?.height}><div><span>Height</span><b>{profile()!.height}</b></div></Show>
                <Show when={profile()?.hand}><div><span>Plays</span><b>{profile()!.hand}-handed</b></div></Show>
                <Show when={profile()?.birthPlace}><div><span>Born in</span><b>{profile()!.birthPlace}</b></div></Show>
                <Show when={profile()?.debut}><div><span>Tour debut</span><b>{profile()!.debut}</b></div></Show>
              </section>
            </>
          )}
        </Show>
      </Show>

      {/* ---------- Rankings ---------- */}
      <Show when={tab() === "rankings"}>
        <Show when={rankings()?.length} fallback={<p class="rb-bb-note">{rankingsError() || "Loading the rankings…"}</p>}>
          <div class="rb-bb-switch">
            <For each={[10, 20, 50, 100]}>
              {(n) => (
                <button data-active={rankLimit() === n} onClick={() => setRankLimit(n)}>
                  Top {n}
                </button>
              )}
            </For>
          </div>
          <table class="rb-bb-table rb-tn-table">
            <thead>
              <tr>
                <th>#</th>
                <th />
                <th class="rb-bb-team-col">Player</th>
                <th>Points</th>
              </tr>
            </thead>
            <tbody>
              <For each={shownRankings()}>
                {(r) => (
                  <tr data-ours={r.id === me()?.id}>
                    <td class="rb-bb-seed">{r.rank}</td>
                    <td class="rb-tn-move" data-move={!r.previous || r.previous === r.rank ? "same" : r.previous > r.rank ? "up" : "down"}>
                      {!r.previous || r.previous === r.rank ? "–" : `${r.previous > r.rank ? "▲" : "▼"}${Math.abs(r.previous - r.rank)}`}
                    </td>
                    <td class="rb-bb-team-col">
                      <Flag src={r.flag} />
                      <span>{r.name}</span>
                    </td>
                    <td>{r.points.toLocaleString()}</td>
                  </tr>
                )}
              </For>
            </tbody>
          </table>
        </Show>
      </Show>

      {/* ---------- Calendar ---------- */}
      <Show when={tab() === "calendar"}>
        <Show when={upcoming()} fallback={<p class="rb-bb-note">Loading the calendar…</p>}>
          <Show when={upcoming()!.length} fallback={<p class="rb-bb-note">No tournaments found ahead.</p>}>
            <div class="rb-tn-calendar">
              <For each={upcoming()}>
                {(e) => {
                  const live = () => e.start.getTime() <= Date.now();
                  return (
                    <div class="rb-tn-event" data-live={live()}>
                      <div class="rb-tn-date">
                        <b>{e.start.toLocaleDateString([], { day: "numeric" })}</b>
                        <span>{e.start.toLocaleDateString([], { month: "short" })}</span>
                      </div>
                      <div class="rb-tn-event-what">
                        <span class="rb-tn-event-name">{e.name}</span>
                        <small>{[e.place, fmtRange(e.start, e.end)].filter(Boolean).join(" · ")}</small>
                      </div>
                      <Show when={live()}><span class="rb-bb-status" data-state="in"><i />On now</span></Show>
                    </div>
                  );
                }}
              </For>
            </div>
          </Show>
        </Show>
      </Show>
    </div>
  );
}
