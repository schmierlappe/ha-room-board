import { For, Show, createEffect, createMemo, createSignal, on, onCleanup, onMount } from "solid-js";
import { Icon, useEntities, useService } from "@glasshome/widget-sdk";
import { artSrc } from "../artwork";
import { errorMessage } from "../errors";
import { mediaFromPlex, type Media } from "./plex";
import { plexChildren, plexClients, plexImage, plexMetadata, plexPlayOn, type PlexConn } from "./plex-api";
import { nameScore } from "../media-player/plex-twin";

/**
 * One item off the shelf, as a page: its backdrop and poster, what it is, the
 * plot, the cast, the trailer, and buttons to open it in Plex or start it on
 * a television.
 *
 * Everything but the cast comes from the recently-added sensor itself. The
 * cast is TMDB's, by the id the sensor already carries, and only with a TMDB
 * key in the card's settings (`tmdbApiKey`) — TMDB answers browsers directly.
 */

/** A television the card can hand a link to. */
export type Screen = {
  label: string;
  /** androidtv (adb) media player, an Android TV Remote remote entity, or —
   *  via "plex" — only a Plex client (Plezy on an iPhone). */
  entity: string;
  via: "adb" | "remote" | "plex" | "appletv";
  /** The Plex app's or Plezy's player on the same device (Plex integration):
   *  Play goes through it while it is there, which is Plex's own way in. */
  plexClient?: string;
  /** How the TV is switched on: a Harmony activity on its hub, or its ADB
   *  player woken (media_player.turn_on). */
  power?:
    | { kind: "activity"; hub: string; activity: string }
    | { kind: "player"; entity: string }
    /* An Android TV woken by its Android TV Remote entity, which stays
       connected in standby where ADB drops off. */
    | { kind: "remote"; entity: string }
    /* An Apple TV on a TV's HDMI input: the TV switched on by its Android
       TV Remote (or ADB), then set to that input. */
    | { kind: "input"; remote?: string; adb?: string; input: number };
  /** An androidtv (adb) player on the same TV, for a screen reached by
   *  Android TV Remote: apps are opened through it, since Android TV Remote
   *  opens only Play Store apps. */
  adb?: string;
};

type Person = { name: string; role: string; photo?: string };
type SeasonInfo = {
  number: number;
  name: string;
  episodes: number;
  year?: string;
  poster?: string;
  /** Plex's key for the season, to list its episodes. */
  key?: string;
  /** Episodes of it the household has seen (Plex). */
  watched?: number;
};
/** A show's own facts, from TMDB, for an episode's page. */
type ShowInfo = {
  name: string;
  overview: string;
  status?: string;
  network?: string;
  firstYear?: string;
  lastYear?: string;
  seasons: SeasonInfo[];
};
type Credits = { cast: Person[]; director?: string; tagline?: string; trailer?: string; show?: ShowInfo };

export type Episode = {
  number: number;
  name: string;
  overview: string;
  still?: string;
  airDate?: string;
  runtime?: number;
  rating?: number;
  /** The episode as an item of its own (Plex): its page, Play. */
  item?: Media;
  watched?: boolean;
  progress?: number;
};

const TMDB = "https://api.themoviedb.org/3";
const creditsCache = new Map<string, Promise<Credits>>();

function tmdbCredits(item: Media, key: string, language: string): Promise<Credits> {
  const kind = item.kind === "movie" ? "movie" : "tv";
  const cacheKey = `${kind}/${item.tmdbId}/${language}`;
  let found = creditsCache.get(cacheKey);
  if (!found) {
    found = (async () => {
      /* A v4 read token is long and goes in a header; a v3 key is short and
         goes in the address. */
      const bearer = key.length > 40;
      const url = new URL(`${TMDB}/${kind}/${item.tmdbId}`);
      url.searchParams.set("append_to_response", kind === "movie" ? "credits,videos" : "aggregate_credits,videos");
      url.searchParams.set("language", language);
      if (!bearer) url.searchParams.set("api_key", key);
      const response = await fetch(url, bearer ? { headers: { Authorization: `Bearer ${key}` } } : undefined);
      if (!response.ok) throw new Error(response.status === 401 ? "TMDB refused the key" : `TMDB answered ${response.status}`);
      const data = await response.json();
      const credits = kind === "movie" ? data?.credits : data?.aggregate_credits;
      const cast: Person[] = (credits?.cast ?? []).slice(0, 15).map((c: any) => ({
        name: c?.name ?? "",
        role: c?.character ?? c?.roles?.[0]?.character ?? "",
        photo: c?.profile_path ? `https://image.tmdb.org/t/p/w185${c.profile_path}` : undefined,
      }));
      const director =
        kind === "movie"
          ? (credits?.crew ?? []).filter((c: any) => c?.job === "Director").map((c: any) => c.name).join(", ")
          : (data?.created_by ?? []).map((c: any) => c?.name).filter(Boolean).join(", ");
      const video = (data?.videos?.results ?? []).find((v: any) => v?.site === "YouTube" && v?.type === "Trailer");
      const year = (date?: string) => date?.match(/^\d{4}/)?.[0];
      return {
        cast,
        director: director || undefined,
        tagline: data?.tagline || undefined,
        trailer: video?.key ? `https://www.youtube.com/watch?v=${video.key}` : undefined,
        show:
          kind === "tv"
            ? {
                name: data?.name ?? "",
                overview: data?.overview ?? "",
                status: data?.status,
                network: data?.networks?.[0]?.name,
                firstYear: year(data?.first_air_date),
                lastYear: year(data?.last_air_date),
                /* Specials (season 0) last, as Plex lists them. */
                seasons: (data?.seasons ?? [])
                  .filter((x: any) => Number(x?.episode_count) > 0)
                  .map((x: any) => ({
                    number: Number(x.season_number) || 0,
                    name: x?.name ?? `Season ${x.season_number}`,
                    episodes: Number(x.episode_count) || 0,
                    year: year(x?.air_date),
                    poster: x?.poster_path ? `https://image.tmdb.org/t/p/w342${x.poster_path}` : undefined,
                  }))
                  .sort((a: SeasonInfo, b: SeasonInfo) => (a.number || 999) - (b.number || 999)),
              }
            : undefined,
      };
    })();
    found.catch(() => creditsCache.delete(cacheKey));
    creditsCache.set(cacheKey, found);
  }
  return found;
}

const seasonCache = new Map<string, Promise<Episode[]>>();

/** A season's episodes, from TMDB: names, plots, stills and air dates. */
export function tmdbSeason(showId: number, season: number, key: string, language: string): Promise<Episode[]> {
  const cacheKey = `${showId}/${season}/${language}`;
  let found = seasonCache.get(cacheKey);
  if (!found) {
    found = (async () => {
      const bearer = key.length > 40;
      const url = new URL(`${TMDB}/tv/${showId}/season/${season}`);
      url.searchParams.set("language", language);
      if (!bearer) url.searchParams.set("api_key", key);
      const response = await fetch(url, bearer ? { headers: { Authorization: `Bearer ${key}` } } : undefined);
      if (!response.ok) throw new Error(`TMDB answered ${response.status}`);
      const data = await response.json();
      return (data?.episodes ?? []).map((e: any) => ({
        number: Number(e?.episode_number) || 0,
        name: e?.name ?? "",
        overview: e?.overview ?? "",
        still: e?.still_path ? `https://image.tmdb.org/t/p/w300${e.still_path}` : undefined,
        airDate: e?.air_date || undefined,
        runtime: Number(e?.runtime) || undefined,
        rating: Number(e?.vote_average) || undefined,
      }));
    })();
    found.catch(() => seasonCache.delete(cacheKey));
    seasonCache.set(cacheKey, found);
  }
  return found;
}

const youtubeId = (url?: string) =>
  url?.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/)?.[1];

/** The link Plex's Android app opens on: its own scheme, server and item. */
/** Which phone the card is on, for "Open in Plex". iPadOS says Macintosh, with touch. */
function phoneOs(): "ios" | "android" | undefined {
  if (typeof navigator === "undefined") return undefined;
  const ua = navigator.userAgent || "";
  if (/Android/i.test(ua)) return "android";
  if (/iPhone|iPad|iPod/i.test(ua) || (/Macintosh/i.test(ua) && (navigator.maxTouchPoints ?? 0) > 1)) return "ios";
  return undefined;
}

/**
 * Where "Open in Plex" goes. On a phone, the Plex app when it is installed:
 * iOS by Plex's own scheme (plex://preplay, the item on its server); Android
 * by an app.plex.tv address, which the installed app claims and the browser
 * opens otherwise. Elsewhere, Plex Web on the user's own server.
 */
function openInPlex(item: Media): { href: string; app?: string } | undefined {
  const web = item.deepLink;
  if (!item.server || !item.ratingKey) return web ? { href: web } : undefined;
  const key = encodeURIComponent(`/library/metadata/${item.ratingKey}`);
  switch (phoneOs()) {
    case "ios":
      return { href: web ?? `https://app.plex.tv/desktop/#!/server/${item.server}/details?key=${key}`, app: `plex://preplay/?metadataKey=${key}&server=${item.server}` };
    case "android":
      return { href: `https://app.plex.tv/desktop/#!/server/${item.server}/details?key=${key}` };
    default:
      return web ? { href: web } : undefined;
  }
}


/**
 * The Plex app's own link to start an item: plex://server://…/metadata/<key>
 * with autoPlay=1 and the resume point. Plex's apps have changed what they
 * accept more than once (a 2026 Android TV release opens to Home whatever it
 * is given), so this is the fallback — playback through the server is the
 * way that holds.
 */
const plexAppLink = (item: Media, offsetMs = 0) =>
  item.server && item.ratingKey
    ? `plex://server://${item.server}/com.plexapp.plugins.library/library/metadata/${item.ratingKey}?viewOffset=${Math.max(0, Math.round(offsetMs))}&autoPlay=1`
    : undefined;

export function PlexDetail(props: {
  item: Media;
  screens: Screen[];
  tmdbApiKey?: string;
  language: string;
  onBack: () => void;
  /** The rest of the shelf, for the row at the foot. */
  more?: Media[];
  onPick?: (item: Media) => void;
  /** The Plex server, when the card has a token (plex-api.ts). */
  plex?: PlexLink;
}) {
  const { callService } = useService();
  const [credits, setCredits] = createSignal<Credits | undefined>();
  const [creditsNote, setCreditsNote] = createSignal("");
  const [playing, setPlaying] = createSignal(false);
  const [status, setStatus] = createSignal<{ text: string; error?: boolean } | undefined>();
  /* The same item as Plex knows it — cast, director, watched — and its show. */
  const [fromPlex, setFromPlex] = createSignal<Media | undefined>();
  const [show, setShow] = createSignal<Media | undefined>();
  const [plexNote, setPlexNote] = createSignal("");

  /** The page's item: the sensor's (or library's), filled in from Plex. */
  const item = (): Media => {
    const own = props.item;
    const full = fromPlex();
    if (!full) return own;
    /* The sensor's pictures load already; Plex's need the token in them. */
    return { ...full, id: own.id, flag: own.flag, added: own.added ?? full.added, trailer: own.trailer, poster: own.poster ?? full.poster, fanart: own.fanart ?? full.fanart };
  };

  /* The item's id as a memo: it tells only when the id itself changes. Read
     straight from props, an effect ran on every update of the shelf — every
     state change in the room — and each run scrolled the page to the top
     and loaded the item's details and cast again. */
  const itemId = createMemo(() => props.item.id);

  createEffect(
    on(
      itemId,
      () => {
        setCredits(undefined);
        setFromPlex(undefined);
        setShow(undefined);
        setPlexNote("");
        setPlaying(false);
        setStatus(undefined);
        const plex = props.plex;
        const own = props.item;
        if (plex && own.ratingKey) {
          plexMetadata(plex.conn, own.ratingKey)
            .then((meta) => {
              if (!meta || props.item.id !== own.id) return;
              const full = mediaFromPlex(meta, plex.conn, plex.server);
              setFromPlex(full);
              if (full.kind === "episode" && full.showKey)
                plexMetadata(plex.conn, full.showKey).then((m) => m && props.item.id === own.id && setShow(mediaFromPlex(m, plex.conn, plex.server)));
            })
            .catch((error) => setPlexNote(errorMessage(error, "Plex could not be asked.")));
        }
        const key = props.tmdbApiKey?.trim();
        if (!own.tmdbId) return setCreditsNote("");
        if (!key) return setCreditsNote(plex ? "" : "Add a TMDB API key in the card's settings to see the cast.");
        setCreditsNote("Loading the cast…");
        tmdbCredits(own, key, props.language)
          .then((c) => {
            setCredits(c);
            setCreditsNote(c.cast.length ? "" : "TMDB lists no cast for this.");
          })
          .catch((error) => setCreditsNote(errorMessage(error, "The cast could not be loaded.")));
      },
    ),
  );

  const trailer = () => item().trailer ?? credits()?.trailer;
  const trailerId = () => youtubeId(trailer());
  const poster = () => artSrc(item().poster, 480);
  /** Plex's own cast where it has one, TMDB's otherwise. */
  const cast = () => (item().cast?.length ? item().cast! : credits()?.cast ?? []);
  const director = () => item().director ?? credits()?.director;
  const tagline = () => item().tagline ?? credits()?.tagline;
  const series = () => item().kind === "episode" || item().kind === "show";

  const facts = () => {
    const own = item();
    /* A series' page says what the series is: its years, studio, seasons. */
    const s = own.kind === "show" ? own : show();
    if (series() && s) {
      return [s.year, s.contentRating ?? "", s.studio, s.seasons ? `${s.seasons} season${s.seasons === 1 ? "" : "s"}` : ""].filter(Boolean);
    }
    const tv = credits()?.show;
    if (own.kind === "episode" && tv) {
      const years = tv.firstYear ? (tv.lastYear && tv.lastYear !== tv.firstYear ? `${tv.firstYear}–${tv.lastYear}` : tv.firstYear) : "";
      return [years, tv.network ?? "", tv.seasons.filter((x) => x.number > 0).length ? `${tv.seasons.filter((x) => x.number > 0).length} seasons` : ""].filter(Boolean);
    }
    return [
      own.year,
      own.contentRating ?? "",
      own.runtime ? `${Math.floor(own.runtime / 60) ? `${Math.floor(own.runtime / 60)} h ` : ""}${own.runtime % 60} min` : "",
      own.studio,
    ].filter(Boolean);
  };
  const plot = () => item().summary || show()?.summary || credits()?.show?.overview || "";

  /* The show's episodes on the shelf: marked New in the season list. */
  const onShelf = () =>
    [props.item, ...(props.more ?? [])].filter(
      (other) => other.kind === "episode" && other.tmdbId === props.item.tmdbId && other.seasonNum !== undefined,
    );

  /** Where the seasons come from: Plex (the library itself), else TMDB. */
  /* By what it is, not by object: the item, credits and server are read
     afresh on every update, and a new source each time rebuilt the season
     list — the page shrank while it reloaded and the scroll jumped up. */
  const seasonKey = () => {
    const plex = props.plex;
    const showKey = item().showKey;
    if (plex && showKey) return `plex|${plex.conn.base}|${plex.server}|${showKey}`;
    const key = props.tmdbApiKey?.trim();
    const id = item().tmdbId;
    if (key && id && item().kind === "episode" && credits()?.show?.seasons) return `tmdb|${id}|${props.language}`;
    return "";
  };
  const seasonSource = createMemo<SeasonSource | undefined>(
    on(seasonKey, (key) => {
      if (!key) return undefined;
      const plex = props.plex;
      const showKey = item().showKey;
      if (key.startsWith("plex|") && plex && showKey) return plexSeasonSource(plex, showKey);
      const tmdbKey = props.tmdbApiKey!.trim();
      const id = item().tmdbId!;
      const list = credits()!.show!.seasons;
      return {
        library: false,
        seasons: async () => list,
        episodes: (season: SeasonInfo) => tmdbSeason(id, season.number, tmdbKey, props.language),
      };
    }),
  );

  /* Plezy, the Plex client that takes remote commands on Android TV. */
  const PLEZY = "com.edde746.plezy";
  /* The Plex clients of the screens, live: Play goes through one while it is there. */
  const clients = useEntities(() => props.screens.map((x) => x.plexClient).filter((id): id is string => !!id));
  const clientReady = (screen: Screen) => {
    const client = clients().find((c) => c.id === screen.plexClient);
    return !!client && client.state !== "unavailable" && client.state !== "unknown";
  };

  /**
   * Play on a screen. Through its Plex client when Plex (or Plezy) is open
   * there — media_player.play_media with the item's plex:// address, resumed
   * where it was left (a show at its next episode). Otherwise the Plex app's
   * link, by adb or Android TV Remote; a screen that is only a Plex client
   * says to open the app first.
   */
  /* What switches each TV on, live: the Harmony hubs and the ADB players. */
  const powerEntities = useEntities(() =>
    props.screens.flatMap((x) => {
      const power = x.power;
      if (!power) return [];
      if (power.kind === "activity") return [power.hub];
      if (power.kind === "input") return [power.remote, power.adb].filter((id): id is string => !!id);
      return [power.entity];
    }).concat(props.screens.flatMap((x) => (x.adb ? [x.adb] : []))),
  );
  /** Is the TV on: its activity running on the hub, or its player awake. */
  const tvOn = (screen: Screen) => {
    const power = screen.power;
    if (!power) return true;
    if (power.kind === "activity") {
      const hub = powerEntities().find((e) => e.id === power.hub);
      return String(hub?.attributes?.current_activity ?? "") === power.activity;
    }
    if (power.kind === "input") {
      const ids = [power.remote, power.adb].filter(Boolean);
      return powerEntities().some((e) => ids.includes(e.id) && !["off", "standby", "unavailable", "unknown"].includes(e.state));
    }
    const state = powerEntities().find((e) => e.id === power.entity)?.state ?? "off";
    return !["off", "standby", "unavailable", "unknown"].includes(state);
  };
  /** Is an entity there to take a command (ADB drops off while a TV sleeps). */
  const reachable = (id: string | undefined) => {
    if (!id) return false;
    const state = powerEntities().find((e) => e.id === id)?.state;
    return !!state && state !== "unavailable" && state !== "unknown";
  };
  /** Waits up to `ms` for an entity to become reachable. */
  const reachableWithin = async (id: string | undefined, ms: number) => {
    const end = Date.now() + ms;
    while (!reachable(id) && Date.now() < end) await new Promise((r) => setTimeout(r, 1000));
    return reachable(id);
  };
  /** Is anything of the screen's awake: the TV, or Plezy on it. */
  const screenOn = (screen: Screen) => (screen.power ? tvOn(screen) : false) || (!!screen.plexClient && clientReady(screen));
  const screenState = (screen: Screen) => {
    const ready = !!screen.plexClient && clientReady(screen);
    if (screen.via === "plex") return ready ? "Plezy open" : "Phone";
    if (ready) return "Plezy ready";
    if (!screen.power) return "TV";
    return tvOn(screen) ? "On" : "Off";
  };
  /* The screen chosen to watch on: as picked, else the first one that is
     on, else the first. Kept by its name, the screens being rebuilt. */
  const [chosenScreen, setChosenScreen] = createSignal<string>();
  /* The list of screens, open under Play. */
  const [picking, setPicking] = createSignal(false);
  const playable = () => !!(item().server && item().ratingKey);
  const watchable = () => props.screens.length > 0 && (playable() || !!trailer());
  let onMenu: HTMLDivElement | undefined;
  const dismiss = (event: Event) => {
    if (picking() && onMenu && !event.composedPath().includes(onMenu)) setPicking(false);
  };
  const escape = (event: KeyboardEvent) => {
    if (event.key === "Escape" && picking()) {
      event.stopPropagation();
      setPicking(false);
    }
  };
  onMount(() => {
    document.addEventListener("pointerdown", dismiss, true);
    document.addEventListener("keydown", escape, true);
  });
  onCleanup(() => {
    document.removeEventListener("pointerdown", dismiss, true);
    document.removeEventListener("keydown", escape, true);
  });
  const target = () =>
    props.screens.find((x) => x.label === chosenScreen()) ?? props.screens.find((x) => screenOn(x)) ?? props.screens[0];

  /** Switches the TV on: the hub's activity (TV, receiver, inputs), or the ADB player. */
  const powerOn = async (screen: Screen) => {
    const power = screen.power;
    if (!power) return;
    setStatus({ text: `Switching on ${screen.label}${power.kind === "activity" ? ` (${power.activity})` : ""}…` });
    try {
      if (power.kind === "activity") await callService("remote", "turn_on", { activity: power.activity }, { entity_id: power.hub });
      else if (power.kind === "remote") await callService("remote", "turn_on", {}, { entity_id: power.entity });
      else if (power.kind === "input") {
        if (power.remote) await callService("remote", "turn_on", {}, { entity_id: power.remote });
        else if (power.adb) await callService("media_player", "turn_on", {}, { entity_id: power.adb });
      } else await callService("media_player", "turn_on", {}, { entity_id: power.entity });
      setStatus({ text: `${screen.label} is on${power.kind === "activity" ? ` (${power.activity})` : ""}.` });
    } catch (error) {
      setStatus({ text: errorMessage(error, `${screen.label} did not switch on.`), error: true });
      throw error;
    }
  };

  /**
   * Play on a screen, in Plezy: the official Plex app for Android TV takes no
   * remote commands, Plezy takes a link — plezy://play?server=…&id=… opens
   * the item and plays it, replacing whatever plays (a show at its next
   * episode). Sent by adb (or Android TV Remote) after the TV is switched on.
   * A phone, with only its Plex client, goes through Home Assistant's Plex
   * integration or the Plex server.
   */
  const playOn = async (screen: Screen) => {
    const it = item();
    if (!it.server || !it.ratingKey) return;
    /* A TV that is off is switched on first, and given a moment: a Harmony
       activity powers the TV and the receiver and sets the inputs. */
    if (screen.via === "appletv") {
      await playOnAppleTv(screen);
      return;
    }
    if (screen.power && !tvOn(screen)) {
      try {
        await powerOn(screen);
      } catch {
        return;
      }
      await new Promise((r) => setTimeout(r, screen.power?.kind === "activity" ? 8000 : 4000));
    }
    if (screen.via !== "plex") {
      const link = `plezy://play?server=${encodeURIComponent(it.server)}&id=${encodeURIComponent(it.ratingKey)}${it.kind === "show" ? "&mode=next" : ""}`;
      if (await openOn(screen, link, `${it.title} in Plezy`, PLEZY)) setStatus({ text: `${it.title} is starting on ${screen.label} (Plezy).` });
      return;
    }
    if (await playThroughPlex(screen)) return;
    setStatus({ text: `Open Plezy on ${screen.label} first, then press Play again.`, error: true });
  };

  /**
   * Plays the item on the screen's Plex client: through Home Assistant's
   * Plex integration while it shows the client, else through the Plex
   * server when it lists a player by the screen's name. False when neither
   * knows the screen's player (Plezy not open there).
   */
  const playThroughPlex = async (screen: Screen, quiet = false): Promise<boolean> => {
    const it = item();
    if (!it.server || !it.ratingKey) return false;
    if (screen.plexClient && clientReady(screen)) {
      const resume = it.kind === "show" || !!it.progress;
      setStatus({ text: `Starting ${it.title} on ${screen.label}…` });
      try {
        await callService(
          "media_player",
          "play_media",
          {
            media_content_type: it.kind === "movie" ? "movie" : it.kind === "show" ? "show" : "episode",
            media_content_id: `plex://${it.server}/${it.ratingKey}${resume ? "?resume=1" : ""}`,
          },
          { entity_id: screen.plexClient },
        );
        setStatus({ text: `${it.title} is playing on ${screen.label}.` });
      } catch (error) {
        setStatus({ text: errorMessage(error, `${screen.label} did not take it.`), error: true });
      }
      return true;
    }
    const plex = props.plex;
    if (plex) {
      try {
        const offset = it.progress && it.runtime ? it.progress * it.runtime * 60_000 : 0;
        const client = (await plexClients(plex.conn))
          .map((c) => ({ c, score: nameScore(`${screen.label} ${screen.entity}`, c.name) + (/plezy/i.test(`${c.product} ${c.name}`) ? 0.5 : 0) }))
          .filter((x) => x.score >= 1)
          .sort((a, b) => b.score - a.score)[0]?.c;
        if (client) {
          await plexPlayOn(plex.conn, plex.server, client.id, it.ratingKey, offset);
          setStatus({ text: `${it.title} is playing on ${screen.label} (${client.product || "Plex"}).` });
          return true;
        }
      } catch (error) {
        if (!quiet) setStatus({ text: errorMessage(error, `${screen.label} did not take it.`), error: true });
      }
    }
    return false;
  };

  /**
   * An Apple TV on a TV's input, woken: the Apple TV first (woken, it
   * usually switches the TV on and over to itself by HDMI-CEC), then the TV
   * by its Android TV Remote and set to the Apple TV's input, to make sure.
   * The Turn on button in the screen list, and the start of Play.
   */
  const wakeAppleTv = async (screen: Screen, wakeBox = true) => {
    const power = screen.power?.kind === "input" ? screen.power : undefined;
    /* The Apple TV first: woken, it usually switches the TV on and over
       to itself (HDMI-CEC), and the steps after it only make sure. */
    if (wakeBox) {
      setStatus({ text: `Waking ${screen.label}…` });
      await callService("media_player", "turn_on", {}, { entity_id: screen.entity }).catch(() => undefined);
    }
    if (power) {
      if (!tvOn(screen)) {
        await powerOn(screen).catch(() => undefined);
        await new Promise((r) => setTimeout(r, 4000));
      }
      /* Every time: the TV may be on its own tuner or another input. By
         Android TV Remote, which is there as soon as the TV is; ADB only
         where it has come back. A TV that will not take the key is no
         reason to stop: CEC may have done it already. */
      const key = `TV_INPUT_HDMI_${power.input}`;
      setStatus({ text: `Switching the TV to HDMI ${power.input}…` });
      let switched = false;
      if (power.remote && reachable(power.remote)) {
        switched = await callService("remote", "send_command", { command: key }, { entity_id: power.remote }).then(() => true, () => false);
      }
      if (!switched && power.adb && (await reachableWithin(power.adb, 6000))) {
        await callService("androidtv", "adb_command", { command: `input keyevent KEYCODE_${key}` }, { entity_id: power.adb }).catch(() => undefined);
      }
    }
    setStatus({ text: `${screen.label} is on.` });
  };

  /**
   * An Apple TV: woken, the TV it is plugged into switched on and set to its
   * HDMI input, and the item handed to Plezy as a plezy:// link through the
   * Apple TV integration. Refused, Plezy is opened instead and the item
   * played through Plex once Plezy shows up there as a player.
   */
  const playOnAppleTv = async (screen: Screen) => {
    const it = item();
    await wakeAppleTv(screen, !(screen.plexClient && clientReady(screen)));
    /* Plezy's own link, as on Android: Plezy for tvOS takes plezy:// links
       (its README), and the Apple TV integration opens a URL with
       play_media. Plezy on the Apple TV does not show up in Plex as a
       player it can be told to play on, so this is the way in; Plex is
       only the fallback for a link the Apple TV refuses. */
    if (it.server && it.ratingKey) {
      const link = `plezy://play?server=${encodeURIComponent(it.server)}&id=${encodeURIComponent(it.ratingKey)}${it.kind === "show" ? "&mode=next" : ""}`;
      setStatus({ text: `Starting ${it.title} in Plezy on ${screen.label}…` });
      const sent = await callService(
        "media_player",
        "play_media",
        { media_content_type: "url", media_content_id: link },
        { entity_id: screen.entity },
      ).then(
        () => true,
        () => false,
      );
      if (sent) {
        setStatus({ text: `${it.title} is starting on ${screen.label} (Plezy).` });
        return;
      }
    }
    if (await playThroughPlex(screen, true)) return;
    setStatus({ text: `Opening Plezy on ${screen.label}…` });
    try {
      await callService("media_player", "select_source", { source: "Plezy" }, { entity_id: screen.entity });
    } catch (error) {
      setStatus({ text: errorMessage(error, `Plezy did not open on ${screen.label}.`), error: true });
      return;
    }
    /* Plezy announces itself to the Plex server a few seconds after it opens. */
    const until = Date.now() + 30_000;
    while (Date.now() < until) {
      await new Promise((r) => setTimeout(r, 2000));
      setStatus({ text: `Waiting for Plezy on ${screen.label}…` });
      if (await playThroughPlex(screen, true)) return;
    }
    setStatus({ text: `Plezy is open on ${screen.label}, but Plex does not list it yet. Press Play again in a moment to start ${it.title}.`, error: true });
  };

  /** Hands a link to a television: adb's VIEW intent, or Android TV Remote's activity. */
  const openOn = async (screen: Screen, link: string, what: string, app?: string) => {
    setStatus({ text: `Starting ${what} on ${screen.label}…` });
    try {
      /* ADB where it is connected — given a few seconds to come back after
         the TV has just woken; else Android TV Remote's link. */
      const adb =
        screen.via === "adb" ? screen.entity : screen.adb && (reachable(screen.adb) || (await reachableWithin(screen.adb, 3000))) ? screen.adb : undefined;
      if (adb) {
        /* A sleeping Shield ignores the intent; woken first, it takes it. */
        await callService("media_player", "turn_on", {}, { entity_id: adb }).catch(() => undefined);
        await callService(
          "androidtv",
          "adb_command",
          { command: `am start -a android.intent.action.VIEW -d '${link.replaceAll("'", "")}'${app ? ` ${app}` : ""}` },
          { entity_id: adb },
        );
      } else if (screen.via === "remote") {
        await callService("remote", "turn_on", { activity: link }, { entity_id: screen.entity });
      } else {
        throw new Error(`${screen.label} can only be reached through Plex.`);
      }
      setStatus({ text: `${what[0]!.toUpperCase()}${what.slice(1)} sent to ${screen.label}.` });
      return true;
    } catch (error) {
      setStatus({ text: errorMessage(error, `${screen.label} did not take it.`), error: true });
      return false;
    }
  };


  let root: HTMLDivElement | undefined;
  /* Opened from further down the shelf, or another item from the row at the
     foot: the page starts at its top. */
  createEffect(on(itemId, () => queueMicrotask(() => root?.closest(".rb-sheet-body")?.scrollTo({ top: 0 }))));

  return (
    <div class="rb-px" ref={root}>
      <PlexBackdrop art={item().fanart} fallback={item().poster} />

      <div class="rb-px-content">
        <section class="rb-px-top">
          <Show when={poster()}>
            <div class="rb-px-poster-wrap">
              <img class="rb-px-poster" src={poster()} alt="" />
              <Show when={item().progress}>
                <span class="rb-px-progress"><i style={{ width: `${Math.round(item().progress! * 100)}%` }} /></span>
              </Show>
            </div>
          </Show>
          <div class="rb-px-info">
            <div class="rb-px-badges">
              <Show when={item().flag}><span class="rb-plex-new">New</span></Show>
              <Show when={item().watched}><span class="rb-px-watched"><Icon icon="mdi:check" width="13" />Watched</span></Show>
              <Show when={!item().watched && item().progress}><span class="rb-px-watched" data-partly="true">{Math.round(item().progress! * 100)}% watched</span></Show>
            </div>
            <h2 class="rb-px-title">{item().title}</h2>
            <Show when={item().kind === "episode"}>
              <span class="rb-px-episode">{[item().number, item().episodeName].filter(Boolean).join(" · ")}</span>
            </Show>
            <div class="rb-px-facts">
              <For each={facts()}>{(fact) => <span>{fact}</span>}</For>
              <Show when={item().rating}>
                <span class="rb-px-rating"><Icon icon="mdi:star" width="14" />{item().rating}</span>
              </Show>
            </div>
            <Show when={item().genres || show()?.genres}>
              <div class="rb-px-genres">
                <For each={(item().genres || show()?.genres || "").split(/\s*,\s*/).filter(Boolean)}>{(g) => <span>{g}</span>}</For>
              </div>
            </Show>

            <div class="rb-px-actions">
              {/* Play on a screen: one button, the screen named on it; the
                  arrow beside it lists the screens, as a cast menu does. */}
              <Show when={watchable() && target()}>
                {(screen) => (
                  <div class="rb-px-on" ref={onMenu} data-open={picking()}>
                    <div class="rb-px-on-split">
                      <Show
                        when={playable()}
                        fallback={
                          <button type="button" class="rb-px-on-main" onClick={() => setPicking(!picking())}>
                            <Icon icon="mdi:cast" width="20" />
                            <span>Watch on <small>{screen().label}</small></span>
                          </button>
                        }
                      >
                        <button type="button" class="rb-px-on-main" onClick={() => void playOn(screen())}>
                          <Icon icon="mdi:play" width="22" />
                          <span>
                            {item().progress || item().kind === "show" ? "Resume" : "Play"} <small>on {screen().label}</small>
                          </span>
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="rb-px-on-pick"
                        aria-label="Choose the screen"
                        aria-haspopup="menu"
                        aria-expanded={picking()}
                        onClick={() => setPicking(!picking())}
                      >
                        <Icon icon="mdi:chevron-down" width="22" />
                      </button>
                    </div>
                    <Show when={picking()}>
                      <div class="rb-px-on-menu" role="menu">
                        <span class="rb-px-on-head">Watch on</span>
                        <For each={props.screens}>
                          {(each) => (
                            <div class="rb-px-on-row" data-chosen={each === screen()} data-on={screenOn(each)}>
                              <button
                                type="button"
                                role="menuitemradio"
                                aria-checked={each === screen()}
                                class="rb-px-on-choose"
                                onClick={() => {
                                  setChosenScreen(each.label);
                                  setPicking(false);
                                }}
                              >
                                <span class="rb-px-on-icon">
                                  <Icon icon={each.via === "plex" ? "mdi:cellphone" : "mdi:television"} width="20" />
                                </span>
                                <span class="rb-px-on-text">
                                  <b class="rb-truncate">{each.label}</b>
                                  <small class="rb-truncate">{screenState(each)}</small>
                                </span>
                                <Show when={each === screen()}>
                                  <Icon icon="mdi:check" width="20" />
                                </Show>
                              </button>
                              <Show when={each.power && !screenOn(each)}>
                                <button
                                  type="button"
                                  class="rb-px-on-power"
                                  aria-label={`Turn on ${each.label}`}
                                  title={`Turn on ${each.label}`}
                                  onClick={() => void (each.via === "appletv" ? wakeAppleTv(each) : powerOn(each).catch(() => undefined))}
                                >
                                  <Icon icon="mdi:power" width="18" />
                                </button>
                              </Show>
                            </div>
                          )}
                        </For>
                        <Show when={trailer() && screen().via !== "plex" && screen().via !== "appletv"}>
                          <button
                            type="button"
                            class="rb-px-on-extra"
                            onClick={() => {
                              setPicking(false);
                              void openOn(screen(), trailer()!, "the trailer");
                            }}
                          >
                            <Icon icon="mdi:youtube" width="18" />
                            Trailer on {screen().label}
                          </button>
                        </Show>
                      </div>
                    </Show>
                  </div>
                )}
              </Show>
              <Show when={trailerId()}>
                <button class="rb-px-btn" classList={{ "rb-px-btn--primary": !watchable() }} onClick={() => setPlaying(!playing())}>
                  <Icon icon={playing() ? "mdi:close" : "mdi:play"} width="20" />
                  {playing() ? "Close trailer" : "Trailer"}
                </button>
              </Show>
              <Show when={openInPlex(item())}>
                {(link) => (
                  <>
                    {/* On iOS the app's own link, opened as a new window: the
                        Home Assistant app hands those to iOS, which opens
                        Plex; a page jumping to plex:// in place was dropped.
                        Plex Web beside it, for a phone without the app. */}
                    <a class="rb-px-btn" href={link().app ?? link().href} target="_blank" rel="noopener noreferrer">
                      <Icon icon="mdi:plex" width="18" />
                      Open in Plex
                    </a>
                    <Show when={link().app}>
                      <a class="rb-px-weblink" href={link().href} target="_blank" rel="noopener noreferrer">
                        Plex Web
                      </a>
                    </Show>
                  </>
                )}
              </Show>
            </div>
            <Show when={status()}>
              <p class="rb-px-status" data-error={!!status()!.error}>{status()!.text}</p>
            </Show>

            <Show when={tagline()}><em class="rb-px-tagline">{tagline()}</em></Show>
            <Show when={plot()}>
              <p class="rb-px-summary">{plot()}</p>
            </Show>
            <Show when={director()}>
              <p class="rb-px-credit">
                <span>{item().kind === "movie" ? "Director" : "Created by"}</span> {director()}
              </p>
            </Show>
            <Show when={plexNote()}><p class="rb-px-note">{plexNote()}</p></Show>
          </div>
        </section>

        <Show when={playing() && trailerId()}>
          <div class="rb-px-video">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${trailerId()}?autoplay=1&rel=0`}
              title={`${item().title} trailer`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowfullscreen
            />
          </div>
        </Show>

        <Show when={series()}>
          <Show
            when={seasonSource()}
            keyed
            fallback={
              <section class="rb-px-row rb-px-seasons">
                <h4>Seasons</h4>
                <p class="rb-px-note">
                  {props.plex || props.tmdbApiKey?.trim()
                    ? creditsNote() || plexNote() || "Loading the seasons…"
                    : "Add a Plex token (or a TMDB key) in the card's settings to see every season and episode."}
                </p>
              </section>
            }
          >
            {(source) => (
              <Seasons
                source={source}
                current={item()}
                onShelf={onShelf()}
                onPick={(other) => props.onPick?.(other)}
              />
            )}
          </Show>
        </Show>

        <Show when={cast().length || creditsNote()}>
          <section class="rb-px-row">
            <h4>Cast</h4>
            <Show when={cast().length} fallback={<p class="rb-px-note">{creditsNote()}</p>}>
              <div class="rb-px-cast">
                <For each={cast()}>
                  {(person) => (
                    <div class="rb-px-person">
                      <Show when={person.photo} fallback={<span class="rb-px-face rb-px-face--none"><Icon icon="mdi:account" width="30" /></span>}>
                        <img class="rb-px-face" src={person.photo} alt="" loading="lazy" />
                      </Show>
                      <span class="rb-px-person-name">{person.name}</span>
                      <small>{person.role}</small>
                    </div>
                  )}
                </For>
              </div>
            </Show>
          </section>
        </Show>

        <Show when={props.more?.length}>
          <section class="rb-px-row">
            <h4>More recently added</h4>
            <div class="rb-px-more">
              <For each={props.more}>
                {(other) => (
                  <button class="rb-px-more-item" onClick={() => props.onPick?.(other)}>
                    <Show when={artSrc(other.poster, 320)} fallback={<span class="rb-px-more-blank"><Icon icon="mdi:movie-open-outline" width="22" /></span>}>
                      <img src={artSrc(other.poster, 320)} alt="" loading="lazy" />
                    </Show>
                    <span class="rb-truncate">{other.title}</span>
                  </button>
                )}
              </For>
            </div>
          </section>
        </Show>
      </div>
    </div>
  );
}

/**
 * The artwork behind a page, Plex's way: the still itself, sharp, across the
 * top and fading into the page, over a blurred and saturated copy that tints
 * the whole sheet in its colours. Absolutely placed against the sheet — the
 * body scrolls, the picture stays.
 */
export function PlexBackdrop(props: { art?: string; fallback?: string; dim?: boolean }) {
  const src = () => artSrc(props.art, 960) || artSrc(props.fallback, 640);
  return (
    <div class="rb-px-backdrop" data-dim={props.dim} aria-hidden="true">
      <Show when={src()}>
        <div class="rb-px-ambient" style={{ "background-image": `url("${src()}")` }} />
        <div class="rb-px-still" style={{ "background-image": `url("${src()}")` }} />
      </Show>
      <div class="rb-px-shade" />
    </div>
  );
}

/** The Plex server and its id, for the library and for TV app links. */
export type PlexLink = { conn: PlexConn; server: string };

/** Where a show's seasons and episodes come from. */
type SeasonSource = {
  /** Plex's own library: every episode playable, watched marks. */
  library: boolean;
  seasons: () => Promise<SeasonInfo[]>;
  episodes: (season: SeasonInfo) => Promise<Episode[]>;
};

function plexSeasonSource(plex: PlexLink, showKey: string): SeasonSource {
  return {
    library: true,
    seasons: async () =>
      (await plexChildren(plex.conn, showKey))
        .map((x: any) => ({
          number: Number(x?.index) || 0,
          name: String(x?.title ?? ""),
          episodes: Number(x?.leafCount) || 0,
          year: x?.year ? String(x.year) : undefined,
          poster: plexImage(plex.conn, x?.thumb, 300, 450),
          key: String(x?.ratingKey ?? ""),
          watched: Number(x?.viewedLeafCount) || 0,
        }))
        .sort((a: SeasonInfo, b: SeasonInfo) => (a.number || 999) - (b.number || 999)),
    episodes: async (season) =>
      (await plexChildren(plex.conn, season.key!)).map((e: any) => {
        const item = mediaFromPlex(e, plex.conn, plex.server);
        return {
          number: Number(e?.index) || 0,
          name: String(e?.title ?? ""),
          overview: String(e?.summary ?? ""),
          still: plexImage(plex.conn, e?.thumb, 480, 270),
          airDate: e?.originallyAvailableAt || undefined,
          runtime: item.runtime,
          rating: Number(e?.audienceRating ?? e?.rating) || undefined,
          item,
          watched: item.watched,
          progress: item.progress,
        };
      }),
  };
}

/**
 * A show's seasons and their episodes, as Plex lays them out: the seasons as
 * a row of tabs, the episodes as stills with their number, name, air date
 * and plot. The season of the episode the page is about opens first, with
 * that episode marked. From Plex, every episode is the library's own —
 * watched ticks, progress, and a tap opens its page with Play; from TMDB,
 * the episodes on the shelf are marked New and open theirs.
 */
function Seasons(props: {
  source: SeasonSource;
  current: Media;
  onShelf: Media[];
  onPick: (item: Media) => void;
}) {
  const [seasons, setSeasons] = createSignal<SeasonInfo[] | undefined>();
  const [season, setSeason] = createSignal<SeasonInfo | undefined>();
  const [episodes, setEpisodes] = createSignal<Episode[] | undefined>();
  const [error, setError] = createSignal("");
  const [open, setOpen] = createSignal<number | undefined>();

  createEffect(
    on(
      () => props.source,
      async (source) => {
        setSeasons(undefined);
        try {
          const list = await source.seasons();
          setSeasons(list);
          const own = props.current.seasonNum;
          setSeason(list.find((x) => x.number === own) ?? list.find((x) => x.number > 0) ?? list[0]);
        } catch (e) {
          setError(errorMessage(e, "The seasons could not be loaded."));
        }
      },
    ),
  );

  createEffect(
    on(season, async (x) => {
      setEpisodes(undefined);
      setOpen(undefined);
      if (!x) return;
      try {
        const list = await props.source.episodes(x);
        if (season() !== x) return;
        setEpisodes(list);
        setError("");
        if (props.current.seasonNum === x.number) setOpen(props.current.episodeNum);
      } catch (e) {
        setError(errorMessage(e, "The episodes could not be loaded."));
      }
    }),
  );

  const showArt = () => artSrc(props.current.fanart, 320) || artSrc(props.current.poster, 320);
  const shelfItem = (n: number) =>
    props.onShelf.find((item) => item.seasonNum === season()?.number && item.episodeNum === n);
  const isCurrent = (n: number) =>
    props.current.kind === "episode" && props.current.seasonNum === season()?.number && props.current.episodeNum === n;
  const fmtDate = (date?: string) =>
    date ? new Date(`${date.slice(0, 10)}T12:00:00`).toLocaleDateString([], { day: "numeric", month: "short", year: "numeric" }) : "";

  return (
    <section class="rb-px-row rb-px-seasons">
      <h4>
        Seasons
        <Show when={props.source.library}><small>from your Plex library</small></Show>
      </h4>
      <Show when={seasons()?.length} fallback={<p class="rb-px-note">{error() || (seasons() ? "No seasons." : "Loading the seasons…")}</p>}>
        <div class="rb-px-season-tabs">
          <For each={seasons()}>
            {(x) => (
              <button data-active={season() === x} data-done={!!x.watched && x.watched >= x.episodes} onClick={() => setSeason(x)}>
                <span>{x.number === 0 ? "Specials" : x.name}</span>
                <small>
                  {[x.year, x.watched !== undefined && props.source.library ? `${x.watched}/${x.episodes} seen` : `${x.episodes} ep.`].filter(Boolean).join(" · ")}
                </small>
              </button>
            )}
          </For>
        </div>
        <Show when={episodes()} fallback={<p class="rb-px-note">{error() || "Loading the episodes…"}</p>}>
          <div class="rb-px-episodes">
            <For each={episodes()}>
              {(e) => {
                const target = () => e.item ?? shelfItem(e.number);
                const isNew = () => !!shelfItem(e.number);
                return (
                  <div class="rb-px-ep" data-current={isCurrent(e.number)} data-open={open() === e.number} data-watched={!!e.watched}>
                    <button
                      class="rb-px-ep-main"
                      onClick={() =>
                        target() && !isCurrent(e.number) ? props.onPick(target()!) : setOpen(open() === e.number ? undefined : e.number)
                      }
                    >
                      <span class="rb-px-ep-still">
                        {/* Without a still of its own, the show's artwork, dimmed. */}
                        <Show
                          when={e.still}
                          fallback={
                            <Show when={showArt()} fallback={<Icon icon="mdi:television-classic" width="26" />}>
                              <img class="rb-px-ep-art" src={showArt()} alt="" loading="lazy" />
                            </Show>
                          }
                        >
                          <img src={e.still} alt="" loading="lazy" />
                        </Show>
                        <Show when={isCurrent(e.number) || isNew()}>
                          <span class="rb-plex-new">{isCurrent(e.number) ? "This one" : "New"}</span>
                        </Show>
                        <Show when={e.watched}><span class="rb-px-ep-tick"><Icon icon="mdi:check" width="14" /></span></Show>
                        <Show when={!e.watched && e.progress}>
                          <span class="rb-px-progress rb-px-progress--ep"><i style={{ width: `${Math.round(e.progress! * 100)}%` }} /></span>
                        </Show>
                      </span>
                      <span class="rb-px-ep-text">
                        <span class="rb-px-ep-title">
                          <b>{e.number}.</b> {e.name || `Episode ${e.number}`}
                        </span>
                        <small>{[fmtDate(e.airDate), e.runtime ? `${e.runtime} min` : "", e.rating ? `★ ${e.rating.toFixed(1)}` : ""].filter(Boolean).join(" · ")}</small>
                        <Show when={e.overview}>
                          <span class="rb-px-ep-plot">{e.overview}</span>
                        </Show>
                      </span>
                    </button>
                  </div>
                );
              }}
            </For>
          </div>
        </Show>
      </Show>
    </section>
  );
}
