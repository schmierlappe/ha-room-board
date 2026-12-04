import { artSrc, entityPicture } from "../artwork";
import { For, Index, Show, createEffect, createMemo, createSignal, on, onCleanup } from "solid-js";
import { PlexBackdrop, PlexDetail, type PlexLink, type Screen } from "./plex-detail";
import { plexContinue, plexIdentity, plexImage, plexMetadata, plexSectionItems, plexSections, tmdbIdOf, type PlexConn, type PlexSection } from "./plex-api";
import { attr } from "./util";
import { errorMessage } from "../errors";
import { Icon, useService } from "@glasshome/widget-sdk";
import type { EntityView } from "@glasshome/widget-sdk";
/* The media player's own artwork resolver: a poster is a cover by another
   name, and it has the same two problems — an origin-relative path that needs
   Home Assistant, and an absolute one the dashboard will not load without the
   proxy. */
import { resolveArtwork } from "../media-player/cover";
import { openable, sinceLabel } from "./util";
import { Keyed } from "./keyed";
import { Half } from "./half";

/**
 * What a "recently added" sensor publishes.
 *
 * The Upcoming Media Card schema, which the Plex Recently Added integration
 * and half a dozen others speak: one attribute called `data`, whose first
 * entry is the card's own template configuration and whose remaining entries
 * are the items. Recognising the shape rather than the entity id is what lets
 * the card find it without being told.
 */
export type Media = {
  id: string;
  title: string;
  line1: string;
  line2: string;
  poster?: string;
  /** The wide still, where the library has one — a card is not poster-shaped. */
  fanart?: string;
  added?: Date;
  /** The integration's own "new" marker. */
  flag: boolean;
  /* What the detail page shows; all of it from the same sensor. */
  kind: "movie" | "episode" | "show";
  summary: string;
  rating: string;
  genres: string;
  runtime?: number;
  studio: string;
  year: string;
  episodeName: string;
  number: string;
  /** An episode's place in its show, for the season list. */
  seasonNum?: number;
  episodeNum?: number;
  tmdbId?: number;
  trailer?: string;
  /** Plex Web's page for it, on the user's own server. */
  deepLink?: string;
  /** The server and the item, read from the link: what a TV app is given. */
  server?: string;
  ratingKey?: string;
  /* From the Plex server itself, when the card has a token (plex-api.ts). */
  /** The show an episode belongs to, for its seasons. */
  showKey?: string;
  cast?: { name: string; role: string; photo?: string }[];
  director?: string;
  tagline?: string;
  contentRating?: string;
  watched?: boolean;
  /** 0–1, how far into it the household got. */
  progress?: number;
  /** A show's season count. */
  seasons?: number;
};

/** A Plex library item (movie, show or episode) as the card's own item. */
export function mediaFromPlex(meta: any, conn: PlexConn, server: string): Media {
  const type = meta?.type === "show" ? "show" : meta?.type === "episode" ? "episode" : "movie";
  const key = String(meta?.ratingKey ?? "");
  const duration = Number(meta?.duration) || 0;
  const rating = Number(meta?.audienceRating ?? meta?.rating) || 0;
  const year = meta?.year ? String(meta.year) : String(meta?.originallyAvailableAt ?? "").slice(0, 4);
  const episode = type === "episode";
  const season = Number(meta?.parentIndex) || undefined;
  const number = episode && season !== undefined ? `S${String(season).padStart(2, "0")}E${String(meta?.index ?? 0).padStart(2, "0")}` : "";
  const added = meta?.addedAt ? new Date(Number(meta.addedAt) * 1000) : undefined;
  return {
    id: `plex-${key}`,
    title: String((episode ? meta?.grandparentTitle : meta?.title) ?? ""),
    line1: episode ? String(meta?.title ?? "") : year,
    line2: [number, duration ? `${Math.round(duration / 60000)} min` : ""].filter(Boolean).join(" · "),
    poster: plexImage(conn, episode ? meta?.grandparentThumb ?? meta?.thumb : meta?.thumb, 400, 600),
    fanart: plexImage(conn, episode ? meta?.grandparentArt ?? meta?.art : meta?.art, 1280, 720),
    added,
    flag: false,
    kind: type,
    summary: String(meta?.summary ?? ""),
    rating: rating ? rating.toFixed(1) : "",
    genres: (meta?.Genre ?? []).map((g: any) => g?.tag).filter(Boolean).join(", "),
    runtime: duration ? Math.round(duration / 60000) : undefined,
    studio: String(meta?.studio ?? ""),
    year,
    episodeName: episode ? String(meta?.title ?? "") : "",
    number,
    seasonNum: season,
    episodeNum: episode ? Number(meta?.index) || undefined : undefined,
    tmdbId: tmdbIdOf(meta),
    deepLink: `${conn.base.replace(/\/+$/, "")}/web/index.html#!/server/${server}/details?key=${encodeURIComponent(`/library/metadata/${key}`)}`,
    server,
    ratingKey: key,
    showKey: type === "show" ? key : episode ? String(meta?.grandparentRatingKey ?? "") || undefined : undefined,
    cast: (meta?.Role ?? []).slice(0, 15).map((r: any) => ({ name: String(r?.tag ?? ""), role: String(r?.role ?? ""), photo: r?.thumb ? plexImage(conn, r.thumb, 200, 200) : undefined })),
    director: (meta?.Director ?? []).map((d: any) => d?.tag).filter(Boolean).join(", ") || undefined,
    tagline: meta?.tagline || undefined,
    contentRating: meta?.contentRating || undefined,
    watched: type === "show" ? Number(meta?.viewedLeafCount) > 0 && meta?.viewedLeafCount === meta?.leafCount : Number(meta?.viewCount) > 0,
    progress: duration && Number(meta?.viewOffset) ? Math.min(1, Number(meta.viewOffset) / duration) : undefined,
    seasons: type === "show" ? Number(meta?.childCount) || undefined : undefined,
  };
}

const str = (value: unknown) => (typeof value === "string" ? value.trim() : "");

export function looksLikePlex(entity: EntityView | undefined): boolean {
  if (entity?.domain !== "sensor") return false;
  const data = entity.attributes?.data;
  return (
    Array.isArray(data) &&
    data.length > 1 &&
    typeof data[0] === "object" &&
    data[0] !== null &&
    "title_default" in (data[0] as Record<string, unknown>)
  );
}

export function mediaOf(
  entity: EntityView | undefined,
  opts: { proxy?: string; haBase?: string } = {},
): Media[] {
  const data = entity?.attributes?.data;
  if (!Array.isArray(data)) return [];

  return data
    .slice(1)
    .map((raw: any, index: number): Media | undefined => {
      if (!raw || typeof raw !== "object") return undefined;
      const title = str(raw.title);
      if (!title) return undefined;

      /* A series names the episode, a film names its year — the second line
         is whichever of those the item actually has. */
      const episode = str(raw.episode);
      const number = str(raw.number);
      const aired = str(raw.aired) || str(raw.release);
      const runtime = typeof raw.runtime === "number" ? `${raw.runtime} min` : "";

      const when = str(raw.airdate);
      const added = when ? new Date(when) : undefined;

      return {
        id: `${title}-${number || aired || index}`,
        title,
        line1: episode || aired || str(raw.studio),
        line2: [number, runtime || str(raw.studio)].filter(Boolean).join(" · "),
        /* The sensor's posters are signed paths on Home Assistant that the
           dashboard's media proxy does not serve: Home Assistant fetches them
           by their place in the sensor (src/artwork.ts). The list starts
           after the sensor's own defaults, hence index + 1. */
        poster:
          resolveArtwork(str(raw.poster) || undefined, opts.proxy, opts.haBase) ??
          (str(raw.poster) ? entityPicture(entity?.id, index + 1, "poster") : undefined),
        fanart:
          resolveArtwork(str(raw.fanart) || undefined, opts.proxy, opts.haBase) ??
          (str(raw.fanart) ? entityPicture(entity?.id, index + 1, "fanart") : undefined),
        added: added && Number.isFinite(added.getTime()) ? added : undefined,
        flag: raw.flag === true,
        kind: number ? "episode" : "movie",
        summary: str(raw.summary),
        rating: str(raw.rating).replace(/^★\s*/, ""),
        genres: str(raw.genres),
        runtime: typeof raw.runtime === "number" && raw.runtime > 0 ? raw.runtime : undefined,
        studio: str(raw.studio),
        year: (str(raw.aired).match(/^\d{4}/) ?? [""])[0]!,
        episodeName: episode,
        number,
        seasonNum: Number(raw.season_num ?? number.match(/S(\d+)/i)?.[1]) || undefined,
        episodeNum: Number(raw.episode_num ?? number.match(/E(\d+)/i)?.[1]) || undefined,
        tmdbId: typeof raw.tmdb_id === "number" ? raw.tmdb_id : Number(raw.tmdb_id) || undefined,
        trailer: /^https?:\/\//.test(str(raw.trailer)) ? str(raw.trailer) : undefined,
        deepLink: /^https?:\/\//.test(str(raw.deep_link)) ? str(raw.deep_link) : undefined,
        server: str(raw.deep_link).match(/\/server\/([0-9a-f]+)\//)?.[1],
        ratingKey: decodeURIComponent(str(raw.deep_link)).match(/\/library\/metadata\/(\d+)/)?.[1],
      };
    })
    .filter(Boolean) as Media[];
}


/**
 * The board card: the newest thing, at the size of the card.
 *
 * A row of thumbnails was a contact sheet — six posters too small to read and
 * none of them the point. What the card is actually answering is "what landed
 * last", so that one takes the whole tile: its own artwork behind, its name
 * over it, and the rest of the shelf reduced to a count you can tap.
 */
/** Something to go on with: the item, and its own still (an episode's,
    not the show's) for a wide card. */
export type Continue = { item: Media; still?: string; left?: number };

/**
 * Plex's Continue Watching, kept fresh: read when the server and token are
 * known, again every five minutes and whenever the board comes back into
 * view. Empty without a token — the sensor knows nothing of it.
 */
export function useContinue(conn: () => PlexConn | undefined) {
  const [list, setList] = createSignal<Continue[]>([]);
  let server = "";
  const load = async () => {
    const c = conn();
    if (!c) return setList([]);
    try {
      if (!server) server = await plexIdentity(c);
      const metas = await plexContinue(c, 12);
      setList(
        metas.map((meta: any) => {
          const item = mediaFromPlex(meta, c, server);
          const duration = Number(meta?.duration) || 0;
          const offset = Number(meta?.viewOffset) || 0;
          return {
            item,
            still: plexImage(c, meta?.thumb && meta?.type === "episode" ? meta.thumb : meta?.art ?? meta?.thumb, 640, 360),
            left: duration && offset ? Math.max(1, Math.round((duration - offset) / 60000)) : undefined,
          };
        }),
      );
    } catch {
      /* Not reachable from this browser, or the token refused: the shelf
         alone, as without a token; the overlay says why elsewhere. */
      setList([]);
    }
  };
  createEffect(on(() => conn() && `${conn()!.base}|${conn()!.token}`, () => {
    server = "";
    void load();
  }));
  const timer = setInterval(() => void load(), 5 * 60_000);
  const onVisible = () => document.visibilityState === "visible" && void load();
  document.addEventListener("visibilitychange", onVisible);
  onCleanup(() => {
    clearInterval(timer);
    document.removeEventListener("visibilitychange", onVisible);
  });
  return list;
}

/** The row on the overlay's shelf: wide stills, how far in, what is left. */
function ContinueRow(props: { list: Continue[]; onPick: (item: Media) => void }) {
  return (
    <div class="rb-px-continue">
      <For each={props.list}>
        {(entry) => (
          <div class="rb-px-cont" {...openable(() => props.onPick(entry.item), `Continue ${entry.item.title}`)}>
            <div class="rb-px-cont-art">
              <Show
                when={entry.still}
                fallback={<span class="rb-plex-blank"><Icon icon="mdi:movie-open-outline" width="22" /></span>}
              >
                {(src) => <img src={src()} alt="" loading="lazy" decoding="async" />}
              </Show>
              <span class="rb-px-cont-play" aria-hidden="true"><Icon icon="mdi:play" width="22" /></span>
              <Show when={entry.item.progress}>
                <i class="rb-px-cont-bar"><b style={{ width: `${Math.round((entry.item.progress ?? 0) * 100)}%` }} /></i>
              </Show>
            </div>
            <span class="rb-plex-title rb-truncate">{entry.item.title}</span>
            <span class="rb-plex-sub rb-truncate">
              {[entry.item.kind === "episode" ? entry.item.number : entry.item.year, entry.left ? `${entry.left} min left` : ""]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        )}
      </For>
    </div>
  );
}

export function PlexCard(props: { entity: EntityView; items: Media[]; onOpen: () => void; continueList?: Continue[]; onContinue?: (item: Media) => void }) {
  const lead = createMemo(() => props.items[0]);
  /* The wide still if the library has one, the poster if not: a poster
     stretched across a landscape card is mostly somebody's chin. */
  const art = () => artSrc(lead()?.fanart, 320) || artSrc(lead()?.poster, 320);

  return (
    <article class="rb-card rb-card--plex" {...openable(props.onOpen, "Plex")}>
      <Show when={art()}>
        <div class="rb-plex-bg" style={{ "background-image": `url("${art()}")` }} />
        <div class="rb-plex-scrim" />
      </Show>

      <header class="rb-card-head">
        <div class="rb-card-titles">
          <h3 class="rb-card-name rb-truncate">
            {props.entity.friendlyName ?? "Recently added"}
          </h3>
        </div>

        <Show when={props.items.length > 1}>
          <span class="rb-plex-count">+{props.items.length - 1} more</span>
        </Show>
      </header>

      <Show
        when={lead()}
        fallback={<p class="rb-act-none">Nothing has been added lately.</p>}
      >
        <div class="rb-plex-lead">
          {/* The poster beside the title, small: it is what the thing looks
              like on a shelf, and the still behind is what it looks like. */}
          <Show when={artSrc(lead()!.poster)}>
            {(poster) => <img class="rb-plex-lead-art" src={poster()} alt="" decoding="async" />}
          </Show>

          <div class="rb-plex-lead-meta">
            <Show when={lead()!.flag}>
              <span class="rb-plex-new">New</span>
            </Show>

            <span class="rb-plex-lead-title rb-truncate">{lead()!.title}</span>

            <Show when={lead()!.line1}>
              <span class="rb-plex-lead-sub rb-truncate">{lead()!.line1}</span>
            </Show>

            <span class="rb-plex-lead-foot rb-truncate">
              {[lead()!.line2, lead()!.added ? `added ${sinceLabel(lead()!.added)}` : ""]
                .filter(Boolean)
                .join(" · ")}
            </span>
          </div>
        </div>
      </Show>
      {/* What was being watched, to go on with: one line at the foot. */}
      <Show when={props.continueList?.[0]}>
        {(next) => (
          <button
            type="button"
            class="rb-plex-continue"
            onClick={(event) => {
              event.stopPropagation();
              props.onContinue?.(next().item);
            }}
          >
            <span class="rb-plex-continue-art">
              <Show when={next().still}>{(src) => <img src={src()} alt="" decoding="async" />}</Show>
              <Icon icon="mdi:play" width="14" />
            </span>
            <span class="rb-plex-continue-text">
              <small>Continue{(props.continueList?.length ?? 0) > 1 ? ` · ${props.continueList!.length}` : ""}</small>
              <b class="rb-truncate">
                {next().item.title}
                {next().item.kind === "episode" && next().item.number ? ` · ${next().item.number}` : ""}
              </b>
            </span>
            <Show when={next().item.progress}>
              <i class="rb-plex-continue-bar"><b style={{ width: `${Math.round((next().item.progress ?? 0) * 100)}%` }} /></i>
            </Show>
          </button>
        )}
      </Show>
      <Half art={art() ? <img class="rb-half-poster" src={art()} alt="" /> : undefined} icon="mdi:plex" name={lead()?.title ?? "Plex"} status={lead()?.line1 || "Recently added"} tone="#e5a00d" value={props.items.length > 1 ? `+${props.items.length - 1}` : undefined} />
    </article>
  );
}

/** The overlay: the whole shelf, and each thing on it as a page of its own. */
export function PlexPanel(props: {
  entity: EntityView;
  items: Media[];
  screens?: Screen[];
  tmdbApiKey?: string;
  language?: string;
  /** The Plex server and token, for the whole library (plex-api.ts). */
  plex?: PlexConn;
  /** Plex (and Plezy) clients playing or paused right now. */
  nowPlaying?: EntityView[];
  /** Why what is playing cannot be shown, when it cannot. */
  nowPlayingNote?: string;
  /** Where the page is, for the sheet's head: its title, and its back arrow
      going one page back (an item, the shelf, the board). */
  onNav?: (nav: { title: string; from: string; back: () => void } | undefined) => void;
  /** Plex's Continue Watching (useContinue). */
  continueList?: Continue[];
  /** An item to open as the overlay opens (the board card's Continue). */
  pick?: Media;
}) {
  /* The pages opened, in order: an item, then another from its row or an
     episode of it. Back goes one page back. A shelf item is looked up again
     by id, so its page follows the sensor; a library item is not on it. */
  const [trail, setTrail] = createSignal<Media[]>([]);
  const setOpened = (item: Media | undefined) => setTrail(item ? [...trail(), item] : []);
  const opened = () => trail().at(-1);
  const open = () => {
    const o = opened();
    return o ? props.items.find((item) => item.id === o.id) ?? o : undefined;
  };
  /* "home" is the shelf; otherwise a Plex library's key. */
  const [view, setViewRaw] = createSignal("home");
  const setView = (key: string) => {
    setTrail([]);
    setViewRaw(key);
  };

  /* The server's id, for TV app links: from the sensor's links, else asked. */
  const [server, setServer] = createSignal("");
  const [sections, setSections] = createSignal<PlexSection[]>([]);
  const [plexError, setPlexError] = createSignal("");
  createEffect(
    on(
      () => props.plex && `${props.plex.base}|${props.plex.token}`,
      async () => {
        const conn = props.plex;
        setSections([]);
        setPlexError("");
        if (!conn) return;
        try {
          setServer(props.items.find((i) => i.server)?.server || (await plexIdentity(conn)));
          setSections(await plexSections(conn));
        } catch (error) {
          setPlexError(errorMessage(error, "The Plex library could not be read."));
        }
      },
    ),
  );
  /* One object while the server and token stay the same: a new one on every
     read made the pages below rebuild their season lists, the page shrank
     while they reloaded, and the scroll jumped up. */
  const link = createMemo<PlexLink | undefined>(
    () => (props.plex && server() ? { conn: props.plex, server: server() } : undefined),
    undefined,
    { equals: (a, b) => a?.server === b?.server && a?.conn.base === b?.conn.base && a?.conn.token === b?.conn.token },
  );
  const section = () => sections().find((x) => x.key === view());
  createEffect(on(() => props.pick, (item) => item && setTrail([item])));

  /* The sheet's head follows: an item's title with where back goes above
     it; a library's name; the shelf leaves the head as it is. */
  createEffect(() => {
    const pages = trail();
    const place = view() === "home" ? "Recently added" : section()?.title ?? "Library";
    if (pages.length) {
      const here = open() ?? pages.at(-1)!;
      props.onNav?.({
        title: here.title,
        from: pages.length > 1 ? pages.at(-2)!.title
          : view() === "home" && props.continueList?.some((c) => c.item === pages[0]) ? "Continue watching" : place,
        back: () => setTrail(pages.slice(0, -1)),
      });
    } else if (view() !== "home") {
      props.onNav?.({ title: place, from: "Recently added", back: () => setView("home") });
    } else {
      props.onNav?.(undefined);
    }
  });
  onCleanup(() => props.onNav?.(undefined));

  return (
    <Show
      when={open()}
      fallback={
        <div class="rb-px rb-px--shelf">
          <PlexBackdrop art={props.items[0]?.fanart} fallback={props.items[0]?.poster} dim />
          <div class="rb-px-content">
            <Show when={props.plex}>
              <nav class="rb-px-nav">
                <button data-active={view() === "home"} onClick={() => setView("home")}>
                  <Icon icon="mdi:home-outline" width="16" />Recently added
                </button>
                <For each={sections()}>
                  {(x) => (
                    <button data-active={view() === x.key} onClick={() => setView(x.key)}>
                      <Icon icon={x.type === "show" ? "mdi:television-classic" : "mdi:movie-open-outline"} width="16" />
                      {x.title}
                    </button>
                  )}
                </For>
              </nav>
              <Show when={plexError()}><p class="rb-px-note rb-px-error">{plexError()}</p></Show>
            </Show>

            <Show
              when={view() === "home" || !section() || !link()}
              fallback={<Library link={link()!} section={section()!} onPick={setOpened} />}
            >
              <Show when={!props.nowPlaying?.length && props.nowPlayingNote}>
                <section class="rb-px-row rb-px-now">
                  <h4>Now playing</h4>
                  <p class="rb-px-note rb-px-error">{props.nowPlayingNote}</p>
                </section>
              </Show>
              <Show when={props.nowPlaying?.length}>
                <NowPlaying
                  players={props.nowPlaying!}
                  onOpen={async (player) => {
                    /* The playing item's page: by its key from the library,
                       else the shelf's item of the same title. */
                    const key = String(attr(player, "media_content_id", "") ?? "");
                    const plex = link();
                    if (plex && /^\d+$/.test(key)) {
                      const meta = await plexMetadata(plex.conn, key).catch(() => undefined);
                      if (meta) return setOpened(mediaFromPlex(meta, plex.conn, plex.server));
                    }
                    const title = String(attr(player, "media_series_title", "") || attr(player, "media_title", ""));
                    const found = props.items.find((i) => i.title === title);
                    if (found) setOpened(found);
                  }}
                />
              </Show>
              <Show when={props.items[0]}>
                {(lead) => (
                  <section class="rb-px-feature" data-compact={!!props.nowPlaying?.length}>
                    <Show when={lead().flag}><span class="rb-plex-new">New</span></Show>
                    <h2 class="rb-px-title">{lead().title}</h2>
                    <div class="rb-px-facts">
                      <For each={[lead().kind === "episode" ? lead().number : lead().year, lead().runtime ? `${lead().runtime} min` : "", lead().genres.split(/\s*,\s*/)[0] ?? ""].filter(Boolean)}>
                        {(fact) => <span>{fact}</span>}
                      </For>
                      <Show when={lead().rating}><span class="rb-px-rating">★ {lead().rating}</span></Show>
                    </div>
                    <Show when={lead().summary}><p class="rb-px-feature-plot">{lead().summary}</p></Show>
                    <div class="rb-px-actions">
                      <button class="rb-px-btn rb-px-btn--primary" onClick={() => setOpened(lead())}>
                        <Icon icon="mdi:information-outline" width="18" />
                        More info
                      </button>
                    </div>
                  </section>
                )}
              </Show>
              <Show when={props.continueList?.length}>
                <section class="rb-px-row">
                  <h4>Continue watching</h4>
                  <ContinueRow list={props.continueList!} onPick={setOpened} />
                </section>
              </Show>
              <section class="rb-px-row">
                <h4>Recently added</h4>
                <Shelf items={props.items} onPick={setOpened} />
              </section>
            </Show>
          </div>
        </div>
      }
    >
      {(item) => (
        <PlexDetail
          item={item()}
          screens={props.screens ?? []}
          tmdbApiKey={props.tmdbApiKey}
          language={props.language ?? "en"}
          plex={link()}
          onBack={() => setTrail(trail().slice(0, -1))}
          more={view() === "home" ? props.items.filter((other) => other.id !== item().id).slice(0, 12) : undefined}
          onPick={setOpened}
        />
      )}
    </Show>
  );
}

/**
 * A Plex library as Plex shows it: posters by title, a search, and more on
 * request. Watched films carry a tick, shows the number of episodes left.
 */
function Library(props: { link: PlexLink; section: PlexSection; onPick: (item: Media) => void }) {
  const PAGE = 60;
  const [query, setQuery] = createSignal("");
  const [typed, setTyped] = createSignal("");
  const [items, setItems] = createSignal<any[]>([]);
  const [total, setTotal] = createSignal(0);
  const [loading, setLoading] = createSignal(false);
  const [error, setError] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => clearTimeout(timer));
  /* Only a different library reloads the grid, not every update around it. */
  const sectionKey = createMemo(() => props.section.key);

  const load = async (start: number) => {
    const key = props.section.key;
    const q = query();
    setLoading(true);
    try {
      const page = await plexSectionItems(props.link.conn, key, start, PAGE, { query: q });
      if (key !== props.section.key || q !== query()) return;
      setItems(start ? [...items(), ...page.items] : page.items);
      setTotal(page.total);
      setError("");
    } catch (e) {
      setError(errorMessage(e, "The library could not be read."));
    } finally {
      setLoading(false);
    }
  };
  createEffect(
    on([sectionKey, query], () => {
      setItems([]);
      void load(0);
    }),
  );

  return (
    <section class="rb-px-row rb-px-library">
      <div class="rb-px-lib-head">
        <h4>
          {props.section.title}
          <Show when={total()}><small>{total()} {props.section.type === "show" ? "shows" : "films"}</small></Show>
        </h4>
        <label class="rb-px-search">
          <Icon icon="mdi:magnify" width="18" />
          <input
            type="search"
            placeholder={`Search ${props.section.title}`}
            value={typed()}
            onInput={(e) => {
              const value = e.currentTarget.value;
              setTyped(value);
              clearTimeout(timer);
              timer = setTimeout(() => setQuery(value), 400);
            }}
          />
        </label>
      </div>
      <Show when={!error()} fallback={<p class="rb-px-note rb-px-error">{error()}</p>}>
        <div class="rb-plex-grid rb-px-lib-grid">
          <For each={items()}>
            {(meta) => {
              const left = () => (meta?.type === "show" ? Number(meta?.leafCount) - Number(meta?.viewedLeafCount || 0) : 0);
              const seen = () => (meta?.type === "show" ? left() === 0 && Number(meta?.leafCount) > 0 : Number(meta?.viewCount) > 0);
              const progress = () => (Number(meta?.duration) && Number(meta?.viewOffset) ? Number(meta.viewOffset) / Number(meta.duration) : 0);
              return (
                <div class="rb-plex-card" {...openable(() => props.onPick(mediaFromPlex(meta, props.link.conn, props.link.server)), String(meta?.title ?? ""))}>
                  <div class="rb-plex-art">
                    <Show when={plexImage(props.link.conn, meta?.thumb, 300, 450)} fallback={<span class="rb-plex-blank"><Icon icon="mdi:movie-open-outline" width="22" /></span>}>
                      {(src) => <img src={src()} alt="" loading="lazy" decoding="async" />}
                    </Show>
                    <Show when={seen()}><span class="rb-px-ep-tick"><Icon icon="mdi:check" width="14" /></span></Show>
                    <Show when={!seen() && left() > 0}><span class="rb-px-left">{left()}</span></Show>
                    <Show when={progress()}><span class="rb-px-progress rb-px-progress--ep"><i style={{ width: `${Math.round(progress() * 100)}%` }} /></span></Show>
                  </div>
                  <span class="rb-plex-title rb-truncate">{String(meta?.title ?? "")}</span>
                  <span class="rb-plex-sub rb-truncate">{meta?.year ?? ""}</span>
                </div>
              );
            }}
          </For>
        </div>
        <Show when={loading()}><p class="rb-px-note">Loading…</p></Show>
        <Show when={!loading() && items().length < total()}>
          <button class="rb-px-btn rb-px-more-btn" onClick={() => void load(items().length)}>
            Load more ({total() - items().length})
          </button>
        </Show>
        <Show when={!loading() && !items().length && query()}><p class="rb-px-note">Nothing matches “{query()}”.</p></Show>
      </Show>
    </section>
  );
}

/**
 * What Plex is playing in the house — the Plex app's or Plezy's players —
 * with the cover, the title, the device and how far in, and play/pause and
 * stop. A tap opens the item's page.
 */
function NowPlaying(props: { players: EntityView[]; onOpen: (player: EntityView) => void }) {
  const { callService } = useService();
  const [now, setNow] = createSignal(Date.now());
  const tick = setInterval(() => setNow(Date.now()), 5000);
  onCleanup(() => clearInterval(tick));
  const control = (player: EntityView): string | undefined =>
    String(attr(player, "control_entity", "") || "") ||
    (player.id.startsWith("media_player.plex_session_") ? undefined : player.id);
  const device = (player: EntityView) =>
    (player.friendlyName ?? player.id)
      .replace(/^\s*plex\s*/i, "")
      .replace(/^[(\-\s]*plezy[\s\-]*/i, "")
      .replace(/[()]/g, "")
      .trim() || "Plex";
  const progress = (player: EntityView) => {
    const duration = Number(attr(player, "media_duration", 0));
    let position = Number(attr(player, "media_position", 0));
    const at = Date.parse(String(attr(player, "media_position_updated_at", "")));
    if (player.state === "playing" && Number.isFinite(at)) position += (now() - at) / 1000;
    return duration ? Math.min(1, Math.max(0, position / duration)) : 0;
  };
  return (
    <section class="rb-px-row rb-px-now">
      <h4>Now playing</h4>
      <div class="rb-px-now-list">
        {/* By position: the server is asked every few seconds and each answer
            is a new object; a keyed list rebuilt the cards — covers
            reloading — each time. */}
        <Index each={props.players}>
          {(entry) => {
            const player = new Proxy({} as EntityView, { get: (_t, key) => (entry() as any)[key] });
            const series = () => String(attr(player, "media_series_title", ""));
            const title = () => String(attr(player, "media_title", ""));
            const season = () => attr(player, "media_season", "");
            const episode = () => attr(player, "media_episode", "");
            const picture = () => artSrc(String(attr(player, "entity_picture", "") || ""), 320);
            return (
              <div class="rb-px-now-card" data-state={player.state}>
                <button class="rb-px-now-main" onClick={() => props.onOpen(player)}>
                  <Show when={picture()} fallback={<span class="rb-px-now-art rb-px-more-blank"><Icon icon="mdi:plex" width="22" /></span>}>
                    <img class="rb-px-now-art" src={picture()} alt="" />
                  </Show>
                  <span class="rb-px-now-text">
                    <small class="rb-px-now-device">
                      <i data-state={player.state} />
                      {player.state === "paused" ? "Paused on" : "Playing on"} {device(player)}
                    </small>
                    <b class="rb-truncate">{series() || title()}</b>
                    <Show when={series()}>
                      <span class="rb-truncate">{[season() && episode() ? `S${season()}E${episode()}` : "", title()].filter(Boolean).join(" · ")}</span>
                    </Show>
                    <span class="rb-px-progress"><i style={{ width: `${Math.round(progress(player) * 100)}%` }} /></span>
                  </span>
                </button>
                {/* A session from the server itself has no player of its own in
                    Home Assistant: the TV it plays on takes the keys. */}
                <Show when={control(player)}>
                  {(target) => (
                    <div class="rb-px-now-keys">
                      <button aria-label={player.state === "playing" ? "Pause" : "Play"} onClick={() => void callService("media_player", "media_play_pause", {}, { entity_id: target() })}>
                        <Icon icon={player.state === "playing" ? "mdi:pause" : "mdi:play"} width="22" />
                      </button>
                      <button aria-label="Stop" onClick={() => void callService("media_player", "media_stop", {}, { entity_id: target() })}>
                        <Icon icon="mdi:stop" width="20" />
                      </button>
                    </div>
                  )}
                </Show>
              </div>
            );
          }}
        </Index>
      </div>
    </section>
  );
}

function Shelf(props: { items: Media[]; onPick: (item: Media) => void }) {
  return (
    <div class="rb-plex-panel">
      <Show
        when={props.items.length}
        fallback={<p class="rb-act-none">Nothing has been added lately.</p>}
      >
        <div class="rb-plex-grid">
          {/* Keyed on the item: the shelf is read afresh on every update from
              anything in the room, and a list keyed on those new objects
              rebuilt every card — every poster reloading — each time. */}
          <Keyed each={props.items}>
            {(item) => (
              <div class="rb-plex-card" {...openable(() => props.onPick(item), item.title)}>
                <div class="rb-plex-art">
                  <Show
                    when={artSrc(item.poster)}
                    fallback={
                      <span class="rb-plex-blank">
                        <Icon icon="mdi:movie-open-outline" width="22" />
                      </span>
                    }
                  >
                    {(poster) => <img src={poster()} alt="" loading="lazy" decoding="async" />}
                  </Show>
                  <Show when={item.flag}>
                    <span class="rb-plex-new">New</span>
                  </Show>
                </div>

                <span class="rb-plex-title rb-truncate">{item.title}</span>
                <Show when={item.line1}>
                  <span class="rb-plex-sub rb-truncate">{item.line1}</span>
                </Show>
                <Show when={item.line2 || item.added}>
                  <span class="rb-plex-meta rb-truncate">
                    {[item.line2, item.added ? `added ${sinceLabel(item.added)}` : ""]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </Show>
              </div>
            )}
          </Keyed>
        </div>
      </Show>
    </div>
  );
}
