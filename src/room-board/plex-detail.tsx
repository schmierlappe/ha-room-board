import { For, Show, createEffect, createSignal, on } from "solid-js";
import { Icon, useService } from "@glasshome/widget-sdk";
import { artSrc } from "../artwork";
import { errorMessage } from "../errors";
import type { Media } from "./plex";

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
  /** androidtv (adb) media player, or an Android TV Remote remote entity. */
  entity: string;
  via: "adb" | "remote";
};

type Person = { name: string; role: string; photo?: string };
type Credits = { cast: Person[]; director?: string; tagline?: string; trailer?: string };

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
      return {
        cast,
        director: director || undefined,
        tagline: data?.tagline || undefined,
        trailer: video?.key ? `https://www.youtube.com/watch?v=${video.key}` : undefined,
      };
    })();
    found.catch(() => creditsCache.delete(cacheKey));
    creditsCache.set(cacheKey, found);
  }
  return found;
}

const youtubeId = (url?: string) =>
  url?.match(/(?:youtube\.com\/watch\?v=|youtu\.be\/|youtube\.com\/embed\/)([\w-]{6,})/)?.[1];

/** The link Plex's Android app opens on: its own scheme, server and item. */
const plexAppLink = (item: Media) =>
  item.server && item.ratingKey
    ? `plex://server://${item.server}/com.plexapp.plugins.library/library/metadata/${item.ratingKey}`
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
}) {
  const { callService } = useService();
  const [credits, setCredits] = createSignal<Credits | undefined>();
  const [creditsNote, setCreditsNote] = createSignal("");
  const [playing, setPlaying] = createSignal(false);
  const [status, setStatus] = createSignal<{ text: string; error?: boolean } | undefined>();

  createEffect(
    on(
      () => props.item.id,
      () => {
        setCredits(undefined);
        setPlaying(false);
        setStatus(undefined);
        const key = props.tmdbApiKey?.trim();
        if (!props.item.tmdbId) return setCreditsNote("");
        if (!key) return setCreditsNote("Add a TMDB API key in the card's settings to see the cast.");
        setCreditsNote("Loading the cast…");
        tmdbCredits(props.item, key, props.language)
          .then((c) => {
            setCredits(c);
            setCreditsNote(c.cast.length ? "" : "TMDB lists no cast for this.");
          })
          .catch((error) => setCreditsNote(errorMessage(error, "The cast could not be loaded.")));
      },
    ),
  );

  const trailer = () => props.item.trailer ?? credits()?.trailer;
  const trailerId = () => youtubeId(trailer());
  const poster = () => artSrc(props.item.poster, 480);

  const facts = () =>
    [
      props.item.year,
      props.item.runtime ? `${Math.floor(props.item.runtime / 60) ? `${Math.floor(props.item.runtime / 60)} h ` : ""}${props.item.runtime % 60} min` : "",
      props.item.studio,
    ].filter(Boolean);

  /** Hands a link to a television: adb's VIEW intent, or Android TV Remote's activity. */
  const openOn = async (screen: Screen, link: string, what: string, app?: string) => {
    setStatus({ text: `Starting ${what} on ${screen.label}…` });
    try {
      if (screen.via === "adb") {
        /* A sleeping Shield ignores the intent; woken first, it takes it. */
        await callService("media_player", "turn_on", {}, { entity_id: screen.entity }).catch(() => undefined);
        await callService(
          "androidtv",
          "adb_command",
          { command: `am start -a android.intent.action.VIEW -d '${link.replaceAll("'", "")}'${app ? ` ${app}` : ""}` },
          { entity_id: screen.entity },
        );
      } else {
        await callService("remote", "turn_on", { activity: link }, { entity_id: screen.entity });
      }
      setStatus({ text: `${what[0]!.toUpperCase()}${what.slice(1)} sent to ${screen.label}.` });
    } catch (error) {
      setStatus({ text: errorMessage(error, `${screen.label} did not take it.`), error: true });
    }
  };

  let root: HTMLDivElement | undefined;
  /* Opened from further down the shelf, or another item from the row at the
     foot: the page starts at its top. */
  createEffect(on(() => props.item.id, () => queueMicrotask(() => root?.closest(".rb-sheet-body")?.scrollTo({ top: 0 }))));

  return (
    <div class="rb-px" ref={root}>
      <PlexBackdrop art={props.item.fanart} fallback={props.item.poster} />

      <div class="rb-px-content">
        <button class="rb-px-back" aria-label="Back to the shelf" onClick={() => props.onBack()}>
          <Icon icon="mdi:arrow-left" width="18" />
          <span>Recently added</span>
        </button>

        <section class="rb-px-top">
          <Show when={poster()}>
            <img class="rb-px-poster" src={poster()} alt="" />
          </Show>
          <div class="rb-px-info">
            <Show when={props.item.flag}><span class="rb-plex-new">New</span></Show>
            <h2 class="rb-px-title">{props.item.title}</h2>
            <Show when={props.item.kind === "episode"}>
              <span class="rb-px-episode">{[props.item.number, props.item.episodeName].filter(Boolean).join(" · ")}</span>
            </Show>
            <div class="rb-px-facts">
              <For each={facts()}>{(fact) => <span>{fact}</span>}</For>
              <Show when={props.item.rating}>
                <span class="rb-px-rating"><Icon icon="mdi:star" width="14" />{props.item.rating}</span>
              </Show>
            </div>
            <Show when={props.item.genres}>
              <div class="rb-px-genres">
                <For each={props.item.genres.split(/\s*,\s*/).filter(Boolean)}>{(g) => <span>{g}</span>}</For>
              </div>
            </Show>

            <div class="rb-px-actions">
              <Show when={trailerId()}>
                <button class="rb-px-btn rb-px-btn--primary" onClick={() => setPlaying(!playing())}>
                  <Icon icon={playing() ? "mdi:close" : "mdi:play"} width="20" />
                  {playing() ? "Close trailer" : "Trailer"}
                </button>
              </Show>
              <Show when={props.item.deepLink}>
                <a class="rb-px-btn" href={props.item.deepLink} target="_blank" rel="noopener noreferrer">
                  <Icon icon="mdi:plex" width="18" />
                  Open in Plex
                </a>
              </Show>
            </div>

            <Show when={credits()?.tagline}><em class="rb-px-tagline">{credits()!.tagline}</em></Show>
            <Show when={props.item.summary}>
              <p class="rb-px-summary">{props.item.summary}</p>
            </Show>
            <Show when={credits()?.director}>
              <p class="rb-px-credit">
                <span>{props.item.kind === "movie" ? "Director" : "Created by"}</span> {credits()!.director}
              </p>
            </Show>
          </div>
        </section>

        <Show when={playing() && trailerId()}>
          <div class="rb-px-video">
            <iframe
              src={`https://www.youtube-nocookie.com/embed/${trailerId()}?autoplay=1&rel=0`}
              title={`${props.item.title} trailer`}
              allow="autoplay; encrypted-media; picture-in-picture; fullscreen"
              allowfullscreen
            />
          </div>
        </Show>

        <Show when={props.screens.length && (plexAppLink(props.item) || trailer())}>
          <section class="rb-px-section">
            <h4>Watch on a TV</h4>
            <div class="rb-px-screens">
              <For each={props.screens}>
                {(screen) => (
                  <div class="rb-px-screen">
                    <span class="rb-px-screen-name"><Icon icon="mdi:television-play" width="18" />{screen.label}</span>
                    <Show when={plexAppLink(props.item)}>
                      <button class="rb-px-chip" onClick={() => void openOn(screen, plexAppLink(props.item)!, `${props.item.title} in Plex`, screen.via === "adb" ? "com.plexapp.android" : undefined)}>
                        <Icon icon="mdi:play" width="16" />Play
                      </button>
                    </Show>
                    <Show when={trailer()}>
                      <button class="rb-px-chip" onClick={() => void openOn(screen, trailer()!, "the trailer")}>
                        <Icon icon="mdi:youtube" width="16" />Trailer
                      </button>
                    </Show>
                  </div>
                )}
              </For>
            </div>
            <Show when={status()}>
              <p class="rb-px-status" data-error={!!status()!.error}>{status()!.text}</p>
            </Show>
          </section>
        </Show>

        <Show when={props.item.tmdbId}>
          <section class="rb-px-row">
            <h4>Cast</h4>
            <Show when={credits()?.cast.length} fallback={<p class="rb-px-note">{creditsNote()}</p>}>
              <div class="rb-px-cast">
                <For each={credits()!.cast}>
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
