/**
 * Saved camera clips, read through Home Assistant's media browser.
 *
 * Blink's `save_recent_clips` writes each camera's clips as MP4 files into a
 * folder of their own; the board looks for them under one folder (by default
 * /media/blink) in a sub-folder named after the camera's entity, e.g.
 * /media/blink/back_entrance for camera.back_entrance. Listing and playing go
 * through the media source — the same way the media browser shows them — so
 * no file path is opened directly and the URL is signed for the session.
 */
import { hass } from "../ha/store";

export type Clip = { id: string; title: string; at?: Date };

type BrowseItem = {
  media_content_id: string;
  title: string;
  media_class?: string;
  media_content_type?: string;
  can_play?: boolean;
  can_expand?: boolean;
};

/** The media-source id for a folder: "/media/blink" → media-source://media_source/local/blink. */
export function folderId(folder: string, camera: string): string {
  const slug = camera.split(".")[1] ?? camera;
  const base = folder.trim().replace(/\/+$/, "");
  if (base.startsWith("media-source://")) return `${base}/${slug}`;
  const inside = base.replace(/^\/?media\/?/, "").replace(/^\/+/, "");
  return `media-source://media_source/local/${inside ? `${inside}/` : ""}${slug}`;
}

/** When a clip was made, from its file name: Blink's 20261223_143201_… or an ISO stamp. */
export function clipTime(title: string): Date | undefined {
  const compact = /(\d{4})(\d{2})(\d{2})[_\-T ]?(\d{2})(\d{2})(\d{2})/.exec(title);
  const iso = /(\d{4})-(\d{2})-(\d{2})[T _](\d{2})[:\-.](\d{2})(?:[:\-.](\d{2}))?/.exec(title);
  const m = compact ?? iso;
  if (!m) return undefined;
  const [y, mo, d, h, mi, s] = m.slice(1).map((part) => Number(part ?? 0));
  const date = new Date(y!, mo! - 1, d!, h!, mi!, s || 0);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

const VIDEO = /\.(mp4|m4v|mov|webm)$/i;

/** The folder as a person reads it: "/media/blink/back_entrance". */
export function folderLabel(folder: string, camera: string): string {
  const slug = camera.split(".")[1] ?? camera;
  const base = folder.trim().replace(/\/+$/, "");
  return base.startsWith("media-source://") ? `${base}/${slug}` : `/${base.replace(/^\/+/, "")}/${slug}`;
}

export class ClipsError extends Error {}

const browse = (id: string) =>
  hass().connection.sendMessagePromise<{ children?: BrowseItem[] }>({ type: "media_source/browse_media", media_content_id: id });

const isVideo = (item: BrowseItem) =>
  item.can_play !== false &&
  (item.media_class === "video" || VIDEO.test(item.title) || /^video/.test(item.media_content_type ?? ""));

/** The camera's clips, newest first — also those one folder down (a folder per day). */
export async function listClips(folder: string, camera: string): Promise<Clip[]> {
  let reply: { children?: BrowseItem[] };
  try {
    reply = await browse(folderId(folder, camera));
  } catch (error) {
    const message = String((error as { message?: string })?.message ?? error);
    throw new ClipsError(message || "Home Assistant could not open the folder");
  }
  const children = reply?.children ?? [];
  const items = children.filter(isVideo);
  const folders = children.filter((item) => item.can_expand && !isVideo(item)).slice(0, 14);
  for (const sub of folders) {
    try {
      items.push(...((await browse(sub.media_content_id))?.children ?? []).filter(isVideo));
    } catch {
      /* A folder that cannot be read is skipped; the rest still show. */
    }
  }
  const clips = items.map((item) => ({ id: item.media_content_id, title: item.title, at: clipTime(item.title) }));
  clips.sort((a, b) => (b.at?.getTime() ?? 0) - (a.at?.getTime() ?? 0) || b.title.localeCompare(a.title));
  return clips;
}

/* The last list per folder, for this page's life: a camera's folder can hold
   thousands of clips on a network share, and listing them takes Home
   Assistant a while — reopening the overlay shows the last list at once
   while a fresh one is fetched. */
const remembered = new Map<string, Clip[]>();
export const rememberedClips = (folder: string, camera: string) => remembered.get(folderId(folder, camera));
export async function freshClips(folder: string, camera: string): Promise<Clip[]> {
  const clips = await listClips(folder, camera);
  remembered.set(folderId(folder, camera), clips);
  return clips;
}

/** A playable URL for a clip, signed for an hour. */
export async function clipUrl(id: string): Promise<string> {
  const reply = await hass().connection.sendMessagePromise<{ url: string }>({
    type: "media_source/resolve_media",
    media_content_id: id,
    expires: 3600,
  });
  const url = reply.url;
  if (/^https?:/i.test(url)) return url;
  const own = hass().hassUrl;
  return own ? own.call(hass(), url) : url;
}

/** "Today 14:32", "Yesterday 09:10", "Mon 21 Dec 18:05". */
export function clipLabel(clip: Clip): string {
  if (!clip.at) return clip.title.replace(VIDEO, "");
  const time = clip.at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  const day = new Date(clip.at);
  day.setHours(0, 0, 0, 0);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const days = Math.round((today.getTime() - day.getTime()) / 86_400_000);
  if (days === 0) return `Today ${time}`;
  if (days === 1) return `Yesterday ${time}`;
  return `${clip.at.toLocaleDateString(undefined, { weekday: "short", day: "numeric", month: "short" })} ${time}`;
}
