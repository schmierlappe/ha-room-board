import { For, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import type { EntityView } from "@glasshome/widget-sdk";
import { Tabs } from "./tabs";
import { attr } from "./util";

/**
 * The basketball overlay: a TeamTracker team's game, the night's scores, the
 * conference tables and the team's leaders, from ESPN's public APIs.
 *
 * The card runs in Home Assistant's own frontend, which sets no policy on
 * where a page may connect, and ESPN answers every endpoint used here with
 * `access-control-allow-origin: *` — so the browser asks ESPN itself. Works
 * for any league TeamTracker follows under basketball (nba, wnba, college).
 */

const SITE = "https://site.api.espn.com/apis/site/v2/sports/basketball";
const STANDINGS = "https://site.api.espn.com/apis/v2/sports/basketball";
const CORE = "https://sports.core.api.espn.com/v2/sports/basketball/leagues";

export const isBasketball = (entity: EntityView) =>
  attr<string>(entity, "sport_path", attr<string>(entity, "sport", "")) === "basketball";

async function getJson(url: string): Promise<any> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`ESPN answered ${response.status}`);
  return response.json();
}

const num = (value: unknown) => {
  const n = Number(value);
  return Number.isFinite(n) ? n : undefined;
};

/* ---------- the game ---------- */

type Leader = { category: string; label: string; name: string; value: string; headshot?: string };

type GameTeam = {
  id: string;
  abbr: string;
  name: string;
  logo?: string;
  score?: string;
  record?: string;
  winner: boolean;
  home: boolean;
  quarters: string[];
  leaders: Leader[];
  box: { labels: string[]; players: { name: string; starter: boolean; stats: string[]; dnp: boolean }[] };
};

type Game = {
  state: "pre" | "in" | "post";
  status: string;
  date?: Date;
  venue?: string;
  teams: GameTeam[];
  /** Label, then the two teams' values in `teams` order. */
  stats: { label: string; values: [string, string]; numbers: [number, number] }[];
  season?: number;
};

const LEADER_LABEL: Record<string, string> = { points: "PTS", rebounds: "REB", assists: "AST" };

const TEAM_STATS: [string, string][] = [
  ["fieldGoalPct", "FG %"],
  ["threePointFieldGoalPct", "3P %"],
  ["freeThrowPct", "FT %"],
  ["totalRebounds", "Rebounds"],
  ["assists", "Assists"],
  ["steals", "Steals"],
  ["blocks", "Blocks"],
  ["turnovers", "Turnovers"],
];

function parseGame(data: any): Game {
  const competition = data?.header?.competitions?.[0] ?? {};
  const type = competition?.status?.type ?? {};
  const leadersByTeam = new Map<string, Leader[]>();
  for (const block of data?.leaders ?? []) {
    const id = String(block?.team?.id ?? "");
    leadersByTeam.set(
      id,
      (block?.leaders ?? [])
        .filter((c: any) => LEADER_LABEL[c?.name])
        .map((c: any) => ({
          category: c.name,
          label: LEADER_LABEL[c.name]!,
          name: c?.leaders?.[0]?.athlete?.shortName ?? c?.leaders?.[0]?.athlete?.displayName ?? "",
          value: c?.leaders?.[0]?.displayValue ?? "",
          headshot: c?.leaders?.[0]?.athlete?.headshot?.href,
        })),
    );
  }
  const boxByTeam = new Map<string, GameTeam["box"]>();
  for (const block of data?.boxscore?.players ?? []) {
    const group = block?.statistics?.[0];
    if (!group) continue;
    boxByTeam.set(String(block?.team?.id ?? ""), {
      labels: group.labels ?? [],
      players: (group.athletes ?? []).map((a: any) => ({
        name: a?.athlete?.shortName ?? a?.athlete?.displayName ?? "",
        starter: !!a?.starter,
        stats: a?.stats ?? [],
        dnp: !!a?.didNotPlay || !(a?.stats ?? []).length,
      })),
    });
  }
  const teamStats = new Map<string, Map<string, string>>();
  for (const block of data?.boxscore?.teams ?? []) {
    teamStats.set(
      String(block?.team?.id ?? ""),
      new Map((block?.statistics ?? []).map((s: any) => [s.name, String(s.displayValue ?? "")])),
    );
  }

  /* Away first, as ESPN and every scoreboard writes a game: "ORL @ DET". */
  const teams: GameTeam[] = (competition?.competitors ?? [])
    .map((c: any) => {
      const id = String(c?.team?.id ?? "");
      return {
        id,
        abbr: c?.team?.abbreviation ?? "",
        name: c?.team?.shortDisplayName ?? c?.team?.displayName ?? "",
        logo: c?.team?.logos?.[0]?.href ?? c?.team?.logo,
        score: c?.score,
        record: c?.record?.find?.((r: any) => r?.type === "total")?.summary ?? c?.record?.[0]?.summary,
        winner: !!c?.winner,
        home: c?.homeAway === "home",
        quarters: (c?.linescores ?? []).map((l: any) => String(l?.displayValue ?? l?.value ?? "")),
        leaders: leadersByTeam.get(id) ?? [],
        box: boxByTeam.get(id) ?? { labels: [], players: [] },
      } satisfies GameTeam;
    })
    .sort((a: GameTeam, b: GameTeam) => Number(a.home) - Number(b.home));

  const [a, b] = teams;
  const stats: Game["stats"] = [];
  if (a && b) {
    for (const [key, label] of TEAM_STATS) {
      const va = teamStats.get(a.id)?.get(key);
      const vb = teamStats.get(b.id)?.get(key);
      if (va === undefined || vb === undefined) continue;
      stats.push({ label, values: [va, vb], numbers: [num(va) ?? 0, num(vb) ?? 0] });
    }
  }

  return {
    state: type.state === "in" || type.state === "post" ? type.state : "pre",
    status: type.shortDetail ?? type.detail ?? "",
    date: competition?.date ? new Date(competition.date) : undefined,
    venue: data?.gameInfo?.venue?.fullName,
    teams,
    stats,
    season: num(data?.header?.season?.year),
  };
}

/* ---------- the night's scores ---------- */

type Score = {
  id: string;
  state: "pre" | "in" | "post";
  status: string;
  date: Date;
  teams: { id: string; abbr: string; logo?: string; score?: string; winner: boolean; top?: { name: string; value: string } }[];
};

function parseScores(data: any): Score[] {
  return (data?.events ?? []).map((event: any) => {
    const competition = event?.competitions?.[0] ?? {};
    const type = event?.status?.type ?? {};
    const teams = (competition?.competitors ?? [])
      .map((c: any) => {
        const points = (c?.leaders ?? []).find((l: any) => l?.name === "points")?.leaders?.[0];
        return {
          id: String(c?.team?.id ?? ""),
          abbr: c?.team?.abbreviation ?? "",
          logo: c?.team?.logo,
          score: c?.score,
          winner: !!c?.winner,
          home: c?.homeAway === "home",
          top: points ? { name: points?.athlete?.shortName ?? "", value: points?.displayValue ?? "" } : undefined,
        };
      })
      .sort((a: any, b: any) => Number(a.home) - Number(b.home));
    return {
      id: String(event?.id ?? ""),
      state: type.state === "in" || type.state === "post" ? type.state : "pre",
      status: type.shortDetail ?? "",
      date: new Date(event?.date ?? Date.now()),
      teams,
    } satisfies Score;
  });
}

/** ESPN's game days are US days: a game at 01:00 in Europe is the evening before. */
function espnDay(date: Date): string {
  const us = new Date(date.getTime() - 5 * 3600_000);
  return `${us.getUTCFullYear()}${String(us.getUTCMonth() + 1).padStart(2, "0")}${String(us.getUTCDate()).padStart(2, "0")}`;
}

/* ---------- the tables ---------- */

type Standing = {
  id: string;
  name: string;
  logo?: string;
  seed: number;
  wins: string;
  losses: string;
  pct: string;
  gb: string;
  streak: string;
  last10: string;
};

type Conference = { name: string; short: string; rows: Standing[] };

function parseStandings(data: any): Conference[] {
  const groups: any[] = data?.children?.length ? data.children : [data];
  return groups.map((group) => {
    const rows: Standing[] = (group?.standings?.entries ?? []).map((entry: any) => {
      const stats = new Map<string, any>((entry?.stats ?? []).map((s: any) => [s.name ?? s.type, s]));
      const shown = (name: string) => String(stats.get(name)?.displayValue ?? "");
      return {
        id: String(entry?.team?.id ?? ""),
        name: entry?.team?.shortDisplayName ?? entry?.team?.displayName ?? "",
        logo: entry?.team?.logos?.[0]?.href,
        seed: num(stats.get("playoffSeed")?.value) ?? 0,
        wins: shown("wins"),
        losses: shown("losses"),
        pct: shown("winPercent"),
        gb: shown("gamesBehind"),
        streak: shown("streak"),
        last10: String([...stats.values()].find((s: any) => s?.type === "lasttengames" || s?.name === "Last Ten Games")?.displayValue ?? ""),
      };
    });
    rows.sort((a, b) => (a.seed || 99) - (b.seed || 99) || Number(b.pct) - Number(a.pct));
    const name = group?.name ?? "";
    return { name, short: group?.abbreviation ?? name.replace(/\s*Conference$/i, ""), rows };
  });
}

/* ---------- the team's leaders ---------- */

type TeamLeader = { label: string; players: { name: string; value: string; headshot?: string; position?: string }[] };

const LEADER_CATEGORIES: [string, string][] = [
  ["pointsPerGame", "Points"],
  ["reboundsPerGame", "Rebounds"],
  ["assistsPerGame", "Assists"],
  ["stealsPerGame", "Steals"],
  ["blocksPerGame", "Blocks"],
  ["3PointMadePerGame", "3-pointers"],
];

/* Asked once a session per team and season: the leaders move once a night. */
const leaderCache = new Map<string, Promise<TeamLeader[]>>();
const athleteCache = new Map<string, Promise<any>>();

const https = (ref: string) => ref.replace(/^http:/, "https:");

function athlete(ref: string): Promise<any> {
  const key = https(ref).split("?")[0]!;
  let found = athleteCache.get(key);
  if (!found) {
    found = getJson(https(ref)).catch(() => ({}));
    athleteCache.set(key, found);
  }
  return found;
}

function teamLeaders(league: string, season: number, teamId: string): Promise<TeamLeader[]> {
  const key = `${league}/${season}/${teamId}`;
  let found = leaderCache.get(key);
  if (!found) {
    found = (async () => {
      const data = await getJson(`${CORE}/${league}/seasons/${season}/types/2/teams/${teamId}/leaders`);
      const categories = new Map<string, any>((data?.categories ?? []).map((c: any) => [c.name, c]));
      return Promise.all(
        LEADER_CATEGORIES.filter(([name]) => categories.has(name)).map(async ([name, label]) => ({
          label,
          players: await Promise.all(
            (categories.get(name)?.leaders ?? []).slice(0, 3).map(async (l: any) => {
              const person = l?.athlete?.$ref ? await athlete(l.athlete.$ref) : {};
              return {
                name: person?.shortName ?? person?.displayName ?? "",
                value: String(l?.displayValue ?? ""),
                headshot: person?.headshot?.href,
                position: person?.position?.abbreviation,
              };
            }),
          ),
        })),
      );
    })();
    found.catch(() => leaderCache.delete(key));
    leaderCache.set(key, found);
  }
  return found;
}

/* ---------- the overlay ---------- */

type Tab = "game" | "scores" | "table" | "leaders";

function Logo(props: { src?: string; alt: string; size?: "sm" | "lg" }) {
  const [failed, setFailed] = createSignal(false);
  return (
    <Show when={props.src && !failed()} fallback={<span class="rb-bb-logo rb-bb-logo--none" data-size={props.size}>{props.alt.slice(0, 3)}</span>}>
      <img class="rb-bb-logo" data-size={props.size} src={props.src} alt="" loading="lazy" onError={() => setFailed(true)} />
    </Show>
  );
}

export function BasketballPanel(props: { entity: EntityView }) {
  const league = () => attr<string>(props.entity, "league_path", "nba") || "nba";
  const teamId = () => String(attr<string | number>(props.entity, "team_id", ""));
  const eventId = () => String(attr<string | number>(props.entity, "event_id", ""));
  const gameDate = () => {
    const raw = attr<string>(props.entity, "date", "");
    const at = raw ? new Date(raw) : new Date();
    return Number.isNaN(at.getTime()) ? new Date() : at;
  };

  const [tab, setTab] = createSignal<Tab>("game");
  const [game, setGame] = createSignal<Game | undefined>();
  const [gameError, setGameError] = createSignal("");
  const [day, setDay] = createSignal(espnDay(gameDate()));
  const [scores, setScores] = createSignal<Score[] | undefined>();
  const [scoresError, setScoresError] = createSignal("");
  const [tables, setTables] = createSignal<Conference[] | undefined>();
  const [conference, setConference] = createSignal(0);
  const [leaders, setLeaders] = createSignal<TeamLeader[] | undefined>();
  const [leadersError, setLeadersError] = createSignal("");
  const [boxSide, setBoxSide] = createSignal(0);

  /* The game: asked again every 30 seconds while it is on. */
  let gameTimer: ReturnType<typeof setTimeout> | undefined;
  const loadGame = async (id: string) => {
    clearTimeout(gameTimer);
    if (!id) return setGameError("The sensor names no game right now.");
    try {
      const next = parseGame(await getJson(`${SITE}/${league()}/summary?event=${id}`));
      /* The box score opens on our side, the first time only. */
      const ours = next.teams.findIndex((t) => t.id === teamId());
      if (!game() && ours >= 0) setBoxSide(ours);
      setGame(next);
      setGameError("");
      if (next.state === "in") gameTimer = setTimeout(() => void loadGame(id), 30_000);
    } catch (error) {
      setGameError(error instanceof Error ? error.message : "The game could not be loaded.");
    }
  };
  createEffect(on(eventId, (id) => void loadGame(id)));

  /* The scores of a day, every minute while one of them is on. */
  let scoresTimer: ReturnType<typeof setTimeout> | undefined;
  const loadScores = async (date: string) => {
    clearTimeout(scoresTimer);
    try {
      const list = parseScores(await getJson(`${SITE}/${league()}/scoreboard?dates=${date}`));
      if (date !== day()) return;
      setScores(list);
      setScoresError("");
      if (list.some((s) => s.state === "in")) scoresTimer = setTimeout(() => void loadScores(date), 60_000);
    } catch (error) {
      setScoresError(error instanceof Error ? error.message : "The scores could not be loaded.");
    }
  };
  createEffect(
    on([tab, day], ([open, date]) => {
      if (open !== "scores") return;
      setScores(undefined);
      void loadScores(date);
    }),
  );

  createEffect(
    on(tab, async (open) => {
      if (open !== "table" || tables()) return;
      try {
        const list = parseStandings(await getJson(`${STANDINGS}/${league()}/standings`));
        setTables(list);
        const ours = list.findIndex((c) => c.rows.some((r) => r.id === teamId()));
        if (ours >= 0) setConference(ours);
      } catch {
        setTables([]);
      }
    }),
  );

  createEffect(
    on([tab, () => game()?.season], async ([open, season]) => {
      if (open !== "leaders" || leaders()) return;
      const year = season ?? (gameDate().getMonth() >= 7 ? gameDate().getFullYear() + 1 : gameDate().getFullYear());
      try {
        setLeaders(await teamLeaders(league(), year, teamId()));
        setLeadersError("");
      } catch (error) {
        setLeadersError(error instanceof Error ? error.message : "The leaders could not be loaded.");
      }
    }),
  );

  onCleanup(() => {
    clearTimeout(gameTimer);
    clearTimeout(scoresTimer);
  });

  const shiftDay = (by: number) => {
    const d = day();
    const at = new Date(Date.UTC(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)) + by, 12));
    setDay(espnDay(new Date(at.getTime() + 5 * 3600_000)));
  };
  const dayLabel = () => {
    const d = day();
    const at = new Date(Number(d.slice(0, 4)), Number(d.slice(4, 6)) - 1, Number(d.slice(6, 8)));
    return at.toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
  };

  const quarterCount = createMemo(() => Math.max(4, ...(game()?.teams ?? []).map((t) => t.quarters.length)));
  const quarterLabel = (i: number) => (i < 4 ? `Q${i + 1}` : i === 4 ? "OT" : `OT${i - 3}`);

  /* The box score's columns: the ones a tile can hold. */
  const BOX = ["MIN", "PTS", "REB", "AST", "3PT", "+/-"];
  const boxRows = () => {
    const side = game()?.teams[boxSide()];
    if (!side) return { cols: [] as string[], rows: [] as { name: string; starter: boolean; values: string[] }[] };
    const index = BOX.map((label) => side.box.labels.indexOf(label));
    return {
      cols: BOX.filter((_, i) => index[i]! >= 0),
      rows: side.box.players
        .filter((p) => !p.dnp)
        .map((p) => ({ name: p.name, starter: p.starter, values: index.filter((i) => i >= 0).map((i) => p.stats[i] ?? "") })),
    };
  };

  return (
    <div class="rb-bb">
      <Tabs
        items={[
          { id: "game", label: "Game", icon: "mdi:basketball" },
          { id: "scores", label: "Scores", icon: "mdi:scoreboard-outline" },
          { id: "table", label: "Table", icon: "mdi:format-list-numbered" },
          { id: "leaders", label: "Leaders", icon: "mdi:account-star-outline" },
        ]}
        active={tab()}
        onPick={setTab}
      />

      {/* ---------- Game ---------- */}
      <Show when={tab() === "game"}>
        <Show when={game()} fallback={<p class="rb-bb-note">{gameError() || "Loading the game…"}</p>}>
          {(g) => (
            <div class="rb-bb-game">
              <section class="rb-bb-score" data-state={g().state}>
                <For each={g().teams}>
                  {(team, i) => (
                    <>
                      <Show when={i() === 1}>
                        <div class="rb-bb-mid">
                          <span class="rb-bb-status" data-state={g().state}>
                            <Show when={g().state === "in"}><i /></Show>
                            {g().state === "pre" && g().date
                              ? g().date!.toLocaleString([], { weekday: "short", hour: "2-digit", minute: "2-digit" })
                              : g().status}
                          </span>
                          <Show when={g().venue}><small>{g().venue}</small></Show>
                        </div>
                      </Show>
                      <div class="rb-bb-team" data-ours={team.id === teamId()} data-won={team.winner} data-side={i() === 0 ? "away" : "home"}>
                        <Logo src={team.logo} alt={team.abbr} size="lg" />
                        <span class="rb-bb-team-name">{team.name}</span>
                        <Show when={team.record}><small>{team.record}</small></Show>
                        <Show when={g().state !== "pre"}><b class="rb-bb-points">{team.score}</b></Show>
                      </div>
                    </>
                  )}
                </For>
              </section>

              <Show when={g().state !== "pre"}>
                <section class="rb-bb-card">
                  <table class="rb-bb-lines">
                    <thead>
                      <tr>
                        <th />
                        <For each={Array.from({ length: quarterCount() }, (_, i) => i)}>{(i) => <th>{quarterLabel(i)}</th>}</For>
                        <th>T</th>
                      </tr>
                    </thead>
                    <tbody>
                      <For each={g().teams}>
                        {(team) => (
                          <tr data-ours={team.id === teamId()}>
                            <th>{team.abbr}</th>
                            <For each={Array.from({ length: quarterCount() }, (_, i) => i)}>{(i) => <td>{team.quarters[i] ?? ""}</td>}</For>
                            <td class="rb-bb-total">{team.score}</td>
                          </tr>
                        )}
                      </For>
                    </tbody>
                  </table>
                </section>

                <Show when={g().teams.some((t) => t.leaders.length)}>
                  <section class="rb-bb-card">
                    <h4 class="rb-bb-h">Game leaders</h4>
                    <div class="rb-bb-leaders">
                      <For each={["points", "rebounds", "assists"]}>
                        {(category) => (
                          <div class="rb-bb-leader-row">
                            <For each={g().teams}>
                              {(team, i) => {
                                const leader = () => team.leaders.find((l) => l.category === category);
                                return (
                                  <>
                                    <Show when={i() === 1}><span class="rb-bb-leader-cat">{LEADER_LABEL[category]}</span></Show>
                                    <div class="rb-bb-leader" data-side={i() === 0 ? "away" : "home"} data-ours={team.id === teamId()}>
                                      <Show when={leader()?.headshot}><img src={leader()!.headshot} alt="" loading="lazy" /></Show>
                                      <span class="rb-bb-leader-name">{leader()?.name ?? "–"}</span>
                                      <b>{leader()?.value ?? ""}</b>
                                    </div>
                                  </>
                                );
                              }}
                            </For>
                          </div>
                        )}
                      </For>
                    </div>
                  </section>
                </Show>

                <Show when={g().stats.length}>
                  <section class="rb-bb-card">
                    <h4 class="rb-bb-h">
                      <span>{g().teams[0]?.abbr}</span>
                      <span>Team stats</span>
                      <span>{g().teams[1]?.abbr}</span>
                    </h4>
                    <For each={g().stats}>
                      {(row) => {
                        const total = row.numbers[0] + row.numbers[1] || 1;
                        /* Fewer turnovers is the better side. */
                        const better = row.label === "Turnovers" ? row.numbers[0] < row.numbers[1] : row.numbers[0] > row.numbers[1];
                        return (
                          <div class="rb-bb-stat">
                            <b data-better={better}>{row.values[0]}</b>
                            <div class="rb-bb-stat-mid">
                              <span>{row.label}</span>
                              <div class="rb-bb-stat-bar">
                                <i style={{ width: `${(row.numbers[0] / total) * 100}%` }} />
                                <i style={{ width: `${(row.numbers[1] / total) * 100}%` }} />
                              </div>
                            </div>
                            <b data-better={!better && row.numbers[0] !== row.numbers[1]}>{row.values[1]}</b>
                          </div>
                        );
                      }}
                    </For>
                  </section>
                </Show>

                <Show when={g().teams.some((t) => t.box.players.length)}>
                  <section class="rb-bb-card">
                    <div class="rb-bb-switch">
                      <For each={g().teams}>
                        {(team, i) => (
                          <button data-active={boxSide() === i()} onClick={() => setBoxSide(i())}>
                            <Logo src={team.logo} alt={team.abbr} size="sm" />
                            {team.name}
                          </button>
                        )}
                      </For>
                    </div>
                    <table class="rb-bb-box">
                      <thead>
                        <tr>
                          <th>Player</th>
                          <For each={boxRows().cols}>{(col) => <th>{col}</th>}</For>
                        </tr>
                      </thead>
                      <tbody>
                        <For each={boxRows().rows}>
                          {(row) => (
                            <tr data-starter={row.starter}>
                              <th>{row.name}</th>
                              <For each={row.values}>{(value, i) => <td data-col={boxRows().cols[i()]}>{value}</td>}</For>
                            </tr>
                          )}
                        </For>
                      </tbody>
                    </table>
                  </section>
                </Show>
              </Show>
            </div>
          )}
        </Show>
      </Show>

      {/* ---------- Scores ---------- */}
      <Show when={tab() === "scores"}>
        <div class="rb-bb-day">
          <button aria-label="Day before" onClick={() => shiftDay(-1)}>‹</button>
          <span>{dayLabel()}</span>
          <button aria-label="Day after" onClick={() => shiftDay(1)}>›</button>
        </div>
        <Show when={scores()} fallback={<p class="rb-bb-note">{scoresError() || "Loading the scores…"}</p>}>
          <Show when={scores()!.length} fallback={<p class="rb-bb-note">No games that day.</p>}>
            <div class="rb-bb-scores">
              <For each={scores()}>
                {(s) => (
                  <div class="rb-bb-game-row" data-state={s.state} data-ours={s.teams.some((t) => t.id === teamId())}>
                    <span class="rb-bb-status" data-state={s.state}>
                      <Show when={s.state === "in"}><i /></Show>
                      {s.state === "pre" ? s.date.toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" }) : s.status}
                    </span>
                    <For each={s.teams}>
                      {(t) => (
                        <div class="rb-bb-line" data-won={t.winner} data-ours={t.id === teamId()}>
                          <Logo src={t.logo} alt={t.abbr} size="sm" />
                          <span class="rb-bb-abbr">{t.abbr}</span>
                          <Show when={t.top && s.state !== "pre"}>
                            <small class="rb-bb-top">{t.top!.name} {t.top!.value}</small>
                          </Show>
                          <b>{s.state === "pre" ? "" : t.score}</b>
                        </div>
                      )}
                    </For>
                  </div>
                )}
              </For>
            </div>
          </Show>
        </Show>
      </Show>

      {/* ---------- Table ---------- */}
      <Show when={tab() === "table"}>
        <Show when={tables()} fallback={<p class="rb-bb-note">Loading the standings…</p>}>
          <Show when={tables()!.length} fallback={<p class="rb-bb-note">No standings for this league.</p>}>
            <Show when={tables()!.length > 1}>
              <div class="rb-bb-switch">
                <For each={tables()}>
                  {(c, i) => (
                    <button data-active={conference() === i()} onClick={() => setConference(i())}>
                      {c.short || c.name}
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <table class="rb-bb-table">
              <thead>
                <tr>
                  <th>#</th>
                  <th class="rb-bb-team-col">Team</th>
                  <th>W</th>
                  <th>L</th>
                  <th>PCT</th>
                  <th>GB</th>
                  <th class="rb-bb-opt">L10</th>
                  <th class="rb-bb-opt">STRK</th>
                </tr>
              </thead>
              <tbody>
                <For each={tables()![conference()]?.rows ?? []}>
                  {(row, i) => (
                    <tr data-ours={row.id === teamId()} data-band={i() < 6 ? "playoff" : i() < 10 ? "playin" : undefined}>
                      <td class="rb-bb-seed">{row.seed || i() + 1}</td>
                      <td class="rb-bb-team-col">
                        <Logo src={row.logo} alt={row.name} size="sm" />
                        <span>{row.name}</span>
                      </td>
                      <td>{row.wins}</td>
                      <td>{row.losses}</td>
                      <td>{row.pct}</td>
                      <td>{row.gb}</td>
                      <td class="rb-bb-opt">{row.last10}</td>
                      <td class="rb-bb-opt" data-streak={row.streak.charAt(0)}>{row.streak}</td>
                    </tr>
                  )}
                </For>
              </tbody>
            </table>
            <p class="rb-bb-legend">
              <span data-band="playoff">Playoffs</span>
              <span data-band="playin">Play-in</span>
            </p>
          </Show>
        </Show>
      </Show>

      {/* ---------- Leaders ---------- */}
      <Show when={tab() === "leaders"}>
        <Show when={leaders()} fallback={<p class="rb-bb-note">{leadersError() || "Loading the leaders…"}</p>}>
          <p class="rb-bb-sub">{attr<string>(props.entity, "team_long_name", "")} · per game this season</p>
          <div class="rb-bb-leaderboard">
            <For each={leaders()}>
              {(category) => (
                <section class="rb-bb-card">
                  <h4 class="rb-bb-h">{category.label}</h4>
                  <For each={category.players}>
                    {(player, i) => (
                      <div class="rb-bb-person" data-first={i() === 0}>
                        <Show when={player.headshot} fallback={<span class="rb-bb-face rb-bb-face--none" />}>
                          <img class="rb-bb-face" src={player.headshot} alt="" loading="lazy" />
                        </Show>
                        <span class="rb-bb-person-name">
                          {player.name}
                          <Show when={player.position}><small>{player.position}</small></Show>
                        </span>
                        <b>{player.value}</b>
                      </div>
                    )}
                  </For>
                </section>
              )}
            </For>
          </div>
        </Show>
      </Show>
    </div>
  );
}
