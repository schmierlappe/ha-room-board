import type { EntityView } from "@glasshome/widget-sdk";
import { plexImage, type PlexConn } from "../room-board/plex-api";

/**
 * A playback session on the Plex server, as a media player.
 *
 * Home Assistant's Plex integration makes a player for each Plex client — but
 * only while it is connected to the server, and it can lose the server (a DNS
 * hiccup on the plex.direct address) and not come back. With a Plex token the
 * card asks the server itself (/status/sessions), and each session becomes a
 * stand-in player in the same shape: title, show, season and episode, cover,
 * position and duration. They join the Plex players the card pairs with the
 * TV running Plex or Plezy (plex-twin.ts), so the TV's tile shows what is on
 * either way. `control_entity` is the real player of that TV, for play/pause.
 */
export function sessionPlayer(meta: any, conn: PlexConn, controlEntity?: string): EntityView {
  const player = meta?.Player ?? {};
  const episode = meta?.type === "episode";
  const state = player.state === "paused" ? "paused" : player.state === "buffering" ? "buffering" : "playing";
  const now = new Date();
  const client = String(player.title || player.device || player.product || "Plex");
  const name = `Plex (${player.product ?? "Plex"} - ${client})`;
  const id = `media_player.plex_session_${String(player.machineIdentifier || meta?.sessionKey || client)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")}`;
  return {
    id,
    domain: "media_player",
    state,
    attributes: {
      friendly_name: name,
      media_title: String(meta?.title ?? ""),
      media_series_title: episode ? String(meta?.grandparentTitle ?? "") : undefined,
      media_season: episode ? meta?.parentIndex : undefined,
      media_episode: episode ? meta?.index : undefined,
      media_content_id: String(meta?.ratingKey ?? ""),
      media_content_type: meta?.type === "movie" ? "movie" : episode ? "episode" : String(meta?.type ?? "video"),
      media_duration: Number(meta?.duration) / 1000 || undefined,
      media_position: Number(meta?.viewOffset) / 1000 || 0,
      media_position_updated_at: now.toISOString(),
      entity_picture: plexImage(conn, episode ? meta?.grandparentThumb ?? meta?.thumb : meta?.thumb, 400, 600),
      /* What makes it a Plex player to the rest of the card (isPlex). */
      session_username: meta?.User?.title,
      plex_client: client,
      control_entity: controlEntity,
    },
    lastChanged: now,
    lastUpdated: now,
    context: { id: "", parentId: null, userId: null },
    name,
    friendlyName: name,
    areaId: null,
    deviceId: null,
    platform: "plex",
    uniqueId: null,
    isDisabled: false,
    isHidden: false,
    icon: null,
    iconSource: "default",
    entityCategory: null,
    labels: [],
    aliases: [],
  };
}
