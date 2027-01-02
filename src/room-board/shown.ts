import type { EntityView } from "@glasshome/widget-sdk";
import { appliancesOf } from "./appliance";
import { coversOf } from "./covers";
import { openingsOf } from "./openings";
import { looksLikePlex } from "./plex";
import { looksLikeTeamTracker } from "./sport";
import { isMonitor } from "../uptime/model";
import { metricsOf } from "./util";
import { looksLikeWaste } from "./waste";

/**
 * What a room shows, as one answer for the two places that ask: the switches
 * in the settings' Room tab, which go by entity, and the X in Arrange, which
 * goes by card.
 *
 * Both are kept in the config's one `hidden` list: an entity's id, or
 * `@card:<room>:<card>` for a card taken off whole. A card that is off has
 * its entities off, and a card whose entities are all off is off; read and
 * changed only through here, so the two cannot disagree.
 */

/** Cards that are the house's rather than made of the room's entities: one
 *  switch each in the Room tab. */
export const HOUSE_CARDS = ["servers", "unifi", "proxmox", "synology", "routes", "todo"];

/** The integrations with a card of their own, whose sensors are no readings. */
const SERVER_PLATFORMS = new Set(["unifi", "proxmoxve", "synology_dsm"]);

export type RoomCards = {
  /** Each card the room's entities can make, with the entities it draws. */
  cards: ReadonlyMap<string, string[]>;
  /** Sensors that belong to a washer's or a monitor's card. */
  owned: ReadonlySet<string>;
};

/** The room's cards, worked out from everything in it, switched off or not. */
export function roomCards(all: EntityView[], platformOf: (id: string) => string | undefined): RoomCards {
  const cards = new Map<string, string[]>();
  const put = (key: string, list: { id: string }[]) => {
    if (list.length) cards.set(key, list.map((item) => item.id));
  };
  const of = (domain: string) => all.filter((entity) => entity.domain === domain);
  const sensors = of("sensor");

  put("calendar", of("calendar"));
  /* The player and Plex's shelf take turns in one place (arrange.ts). */
  put("media", [...of("media_player"), ...sensors.filter(looksLikePlex)]);
  put("light", of("light"));
  put("cover", coversOf(all));
  put("waste", sensors.filter(looksLikeWaste));
  put("lock", of("lock"));
  put("openings", openingsOf(of("binary_sensor")));
  put("switch", of("switch").filter((entity) => !entity.entityCategory));
  put("climate", of("climate"));
  put("vacuum", of("vacuum"));
  put("camera", of("camera"));
  for (const team of sensors.filter(looksLikeTeamTracker)) put(`sport:${team.id}`, [team]);

  const owned = new Set<string>();
  for (const machine of appliancesOf(all)) {
    put(`wash:${machine.key}`, machine.all);
    for (const entity of machine.all) owned.add(entity.id);
  }
  /* A monitor's other sensors, the response time and the certificate, go
     with it: they are on its card, and no readings once it is off. */
  const monitors = sensors.filter((entity) => isMonitor(entity));
  const devices = new Set(monitors.map((entity) => entity.deviceId).filter(Boolean));
  const watched = all.filter((entity) => monitors.includes(entity) || (entity.deviceId && devices.has(entity.deviceId)));
  put("uptime", watched);
  for (const entity of watched) owned.add(entity.id);

  for (const entity of metricsOf(sensors.filter((e) => !owned.has(e.id) && !SERVER_PLATFORMS.has(platformOf(e.id) ?? ""))))
    put(`metric:${entity.id}`, [entity]);
  return { cards, owned };
}

const prefix = (room: string) => `@card:${room}:`;

/** The cards of a room taken off whole. */
export const removedIn = (hidden: string[], room: string): Set<string> =>
  new Set(hidden.filter((id) => id.startsWith(prefix(room))).map((id) => id.slice(prefix(room).length)));

/** A card's entities. A reading and a match carry theirs in the key, and have
 *  it while the sensor is away and makes no card. */
export const entitiesOf = (key: string, { cards }: RoomCards): string[] =>
  cards.get(key) ?? (/^(metric|sport):/.test(key) ? [key.slice(key.indexOf(":") + 1)] : []);

/** Every entity that is off in this room, by itself or with its card. */
export function offEntities(hidden: string[], room: string, made: RoomCards): Set<string> {
  const off = new Set(hidden.filter((id) => !id.startsWith("@card:")));
  for (const key of removedIn(hidden, room)) for (const id of entitiesOf(key, made)) off.add(id);
  return off;
}

/** Every card that is off: taken off whole, or with all its entities off. */
export function offCards(hidden: string[], room: string, made: RoomCards): string[] {
  const off = offEntities(hidden, room, made);
  const out = removedIn(hidden, room);
  for (const [key, ids] of made.cards) if (ids.every((id) => off.has(id))) out.add(key);
  return [...out];
}

/** Switches entities on or off. One switched on brings back a card that was
 *  off whole, with the card's other entities still off. */
export function switchEntities(hidden: string[], room: string, made: RoomCards, ids: string[], on: boolean): string[] {
  if (!on) return [...new Set([...hidden, ...ids])];
  const wanted = new Set(ids);
  const next = new Set(hidden);
  for (const key of removedIn(hidden, room)) {
    const own = entitiesOf(key, made);
    if (!own.some((id) => wanted.has(id))) continue;
    next.delete(prefix(room) + key);
    for (const id of own) next.add(id);
  }
  for (const id of wanted) next.delete(id);
  return [...next];
}

/** Takes cards off, or puts them back. Put back, a card has the entities it
 *  had before; if each of them was switched off by itself, it has them all. */
export function switchCards(hidden: string[], room: string, made: RoomCards, keys: string[], on: boolean): string[] {
  const names = keys.map((key) => prefix(room) + key);
  if (!on) return [...new Set([...hidden, ...names])];
  let next = hidden.filter((id) => !names.includes(id));
  for (const key of keys) {
    const own = entitiesOf(key, made);
    const off = offEntities(next, room, made);
    if (own.length && own.every((id) => off.has(id))) next = switchEntities(next, room, made, own, true);
  }
  return next;
}
