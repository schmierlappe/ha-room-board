/**
 * The Plex server itself, asked from the browser with the user's token
 * (`plexToken`, optionally `plexUrl`): the whole library, not just the
 * recently-added sensor's few items.
 *
 * The token goes in the address rather than a header, so every request is a
 * "simple" one and needs no CORS preflight. The server still has to allow
 * the dashboard's origin: Plex answers origins it does not know with
 * `app.plex.tv`, which the browser refuses — a reverse proxy in front of it
 * has to say otherwise (see the README).
 */

export type PlexConn = { base: string; token: string };

export type PlexSection = { key: string; title: string; type: "movie" | "show" | string };

const cache = new Map<string, Promise<any>>();

function url(conn: PlexConn, path: string, params: Record<string, string | number> = {}): string {
  const u = new URL(`${conn.base.replace(/\/+$/, "")}${path}`);
  for (const [k, v] of Object.entries(params)) u.searchParams.set(k, String(v));
  u.searchParams.set("X-Plex-Token", conn.token);
  return u.toString();
}

export class PlexError extends Error {
  constructor(
    message: string,
    readonly kind: "blocked" | "auth" | "http",
  ) {
    super(message);
  }
}

async function get(conn: PlexConn, path: string, params?: Record<string, string | number>, fresh = false): Promise<any> {
  const address = url(conn, path, params);
  let found = fresh ? undefined : cache.get(address);
  if (!found) {
    found = (async () => {
      let response: Response;
      try {
        response = await fetch(address, { headers: { Accept: "application/json" } });
      } catch {
        /* A fetch that never answers here is almost always CORS. */
        throw new PlexError(
          "The browser could not read the Plex server: it does not allow this dashboard's address (CORS).",
          "blocked",
        );
      }
      if (response.status === 401) throw new PlexError("Plex refused the token.", "auth");
      if (!response.ok) throw new PlexError(`Plex answered ${response.status}.`, "http");
      return (await response.json())?.MediaContainer ?? {};
    })();
    found.catch(() => cache.delete(address));
    cache.set(address, found);
  }
  return found;
}

/** An image of the server's, scaled by its own transcoder. */
export function plexImage(conn: PlexConn, path: string | undefined, width: number, height: number): string | undefined {
  if (!path) return undefined;
  if (/^https?:\/\//.test(path)) return path;
  return url(conn, "/photo/:/transcode", { width, height, minSize: 1, upscale: 1, url: path });
}

export async function plexIdentity(conn: PlexConn): Promise<string> {
  return String((await get(conn, "/identity"))?.machineIdentifier ?? "");
}

export async function plexSections(conn: PlexConn): Promise<PlexSection[]> {
  const data = await get(conn, "/library/sections");
  return (data?.Directory ?? [])
    .filter((d: any) => d?.type === "movie" || d?.type === "show")
    .map((d: any) => ({ key: String(d.key), title: String(d.title ?? ""), type: d.type }));
}

/** A page of a library, by title (or the newest first), optionally filtered by title. */
export async function plexSectionItems(
  conn: PlexConn,
  section: string,
  start: number,
  size: number,
  opts: { query?: string; sort?: string } = {},
): Promise<{ items: any[]; total: number }> {
  const params: Record<string, string | number> = {
    "X-Plex-Container-Start": start,
    "X-Plex-Container-Size": size,
    sort: opts.sort ?? "titleSort",
    includeGuids: 1,
  };
  if (opts.query?.trim()) params.title = opts.query.trim();
  const data = await get(conn, `/library/sections/${section}/all`, params);
  return { items: data?.Metadata ?? [], total: Number(data?.totalSize ?? data?.size ?? 0) };
}

export async function plexMetadata(conn: PlexConn, ratingKey: string): Promise<any | undefined> {
  const data = await get(conn, `/library/metadata/${ratingKey}`, { includeGuids: 1 });
  return data?.Metadata?.[0];
}

export async function plexChildren(conn: PlexConn, ratingKey: string, fresh = false): Promise<any[]> {
  const data = await get(conn, `/library/metadata/${ratingKey}/children`, { includeGuids: 1 }, fresh);
  return data?.Metadata ?? [];
}

/** TMDB's id for an item, from the guids Plex keeps ("tmdb://12345"). */
export function tmdbIdOf(meta: any): number | undefined {
  const guid = (meta?.Guid ?? []).map((g: any) => String(g?.id ?? "")).find((id: string) => id.startsWith("tmdb://"));
  return guid ? Number(guid.slice(7)) || undefined : undefined;
}

/** What was started and not finished, newest first: Plex's Continue
    Watching (a show's next episode among it), or On Deck on an older server.
    Fresh, never cached. */
export async function plexContinue(conn: PlexConn, size = 20): Promise<any[]> {
  try {
    const data = await get(conn, "/hubs/continueWatching/items", { "X-Plex-Container-Size": size, includeGuids: 1 }, true);
    if (Array.isArray(data?.Metadata)) return data.Metadata;
  } catch (error) {
    if (error instanceof PlexError && error.kind !== "http") throw error;
  }
  const deck = await get(conn, "/library/onDeck", { "X-Plex-Container-Size": size, includeGuids: 1 }, true);
  return deck?.Metadata ?? [];
}

/** What the server is playing right now, on every client (fresh, never cached). */
export async function plexSessions(conn: PlexConn): Promise<any[]> {
  const data = await get(conn, "/status/sessions", {}, true);
  return data?.Metadata ?? [];
}

/** The players the server can reach right now (Plex apps, Plezy), fresh. */
export async function plexClients(conn: PlexConn): Promise<{ name: string; product: string; id: string }[]> {
  const data = await get(conn, "/clients", {}, true);
  return (data?.Server ?? []).map((c: any) => ({
    name: String(c?.name ?? ""),
    product: String(c?.product ?? ""),
    id: String(c?.machineIdentifier ?? ""),
  }));
}

const CLIENT_ID = "ha-room-board";
let commandId = 0;

/**
 * Play an item on a Plex player, through the server: a play queue for the
 * item, then playMedia sent to the player by the server (it relays to the
 * player named by X-Plex-Target-Client-Identifier). Everything rides in the
 * address, so the requests stay "simple" for CORS — a POST with no body and
 * GETs, with no header of our own but Accept.
 */
export async function plexPlayOn(
  conn: PlexConn,
  server: string,
  clientId: string,
  ratingKey: string,
  offsetMs = 0,
): Promise<void> {
  const uri = `server://${server}/com.plexapp.plugins.library/library/metadata/${ratingKey}`;
  let queue: Response;
  try {
    queue = await fetch(
      url(conn, "/playQueues", { type: "video", uri, shuffle: 0, repeat: 0, continuous: 0, own: 1, "X-Plex-Client-Identifier": CLIENT_ID }),
      { method: "POST", headers: { Accept: "application/json" } },
    );
  } catch {
    throw new PlexError("The browser could not reach the Plex server (CORS).", "blocked");
  }
  if (!queue.ok) throw new PlexError(`Plex answered ${queue.status} for the play queue.`, "http");
  const queueId = (await queue.json())?.MediaContainer?.playQueueID;
  const base = new URL(conn.base);
  const play = await fetch(
    url(conn, "/player/playback/playMedia", {
      key: `/library/metadata/${ratingKey}`,
      offset: Math.max(0, Math.round(offsetMs)),
      machineIdentifier: server,
      address: base.hostname,
      port: base.port || (base.protocol === "https:" ? 443 : 80),
      protocol: base.protocol.replace(":", ""),
      token: conn.token,
      containerKey: `/playQueues/${queueId}?window=100&own=1`,
      type: "video",
      commandID: ++commandId,
      "X-Plex-Target-Client-Identifier": clientId,
      "X-Plex-Client-Identifier": CLIENT_ID,
    }),
    { headers: { Accept: "application/json" } },
  );
  if (!play.ok) throw new PlexError(`The player answered ${play.status}.`, "http");
}
