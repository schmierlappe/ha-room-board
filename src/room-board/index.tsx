import { useMusicAssistantEntry } from "../media-player/entry";
import { setVars } from "../theme";
import { useArtworkService } from "../artwork";
import { clearData, clearStyle, setData, setStyle } from "./dom";
import { DomainsContext, createDomains, useDomains } from "../domains";
import {
  ErrorBoundary,
  For,
  Index,
  Show,
  createEffect,
  createMemo,
  createSignal,
  on,
  onCleanup,
  onMount,
  untrack,
  type JSX,
} from "solid-js";
import {
  Icon,
  Widget,
  WidgetDialog,
  defineConfig,
  defineWidget,
  field,
  imageUrl,
  useArea,
  useEntities,
  useWidgetContext,
  useWidgetDialog,
  useWidgetGestures,
  type EntityView,
  type Infer,
  state,
} from "@glasshome/widget-sdk";
import { Panels as MediaPanels } from "../media-player/panels";
import {
  remoteHoldRepeatsField,
  remoteProfilesField,
} from "../media-player/remote-config";
import { ActivityCard, ActivityPanel } from "./activity";
import { ApplianceCard, AppliancePanel, LaundryButton, MachineGlyph, appliancesOf, isBusy, isRunning, kindOf, progressOf, timeLeft } from "./appliance";
import { ENTRANCE_MS, createEntrance, still } from "./entrance";
import { HOUSE_CARDS, offCards, offEntities, removedIn, roomCards, switchCards, switchEntities } from "./shown";
import { RouteDetail, RoutesPanel, RoutesSummary, routesFor } from "./route";
import { LovelaceCard, hasCustomCard } from "./lovelace";
import { z } from "zod";
import { setActivityIcons } from "../media-player/app-icons";
import { BasketballPanel, isBasketball } from "./basketball";
import { TennisPanel, isTennisPlayer } from "./tennis";
import { CalendarCard, CalendarPanel } from "./calendar";
import { TodoCard, TodoPanel } from "./todo";
import { CameraCard, CameraPanel } from "./camera";
/* Shutters, blinds, curtains, awnings and the garage — one domain, drawn by
   what each one actually is. */
import { CoverCard, CoverPanel, coversOf } from "./covers";
import {
  ClimateCard,
  ClimatePanel,
  currentOf,
  isRunning as climateRunning,
  targetOf,
} from "./climate";
import { LightCard, LightPanel } from "./lights";
import { LockCard, LockPanel } from "./locks";
import { PlexCard, PlexPanel, looksLikePlex, mediaOf, useContinue, type Media } from "./plex";
import type { Screen } from "./plex-detail";
import { OpeningsCard, OpeningsPanel, openingsOf } from "./openings";
import { MiniPlayer, artworkOf, isPlaying, pickPlayer } from "./media";
import { MediaTile } from "./media-tile";
import { nameScore, playerByName, plexClientFor, plexSessionNote, runsPlex, setPlexSessionNote, setPlexSessions, usePlexPlayers, withPlexTwin } from "../media-player/plex-twin";
import { sessionPlayer } from "../media-player/plex-sessions";
import { plexSessions } from "./plex-api";
import { PeoplePanel, PersonHead, PersonRow, usePeople, useZones } from "./people";
/* The vacuum widget's own guesser rather than a second table that would drift
   from it: both are answering "what does a room called this look like". */
import { roomIcon } from "../vacuum/util";
import { SettingsPanel } from "./settings";
import { SetupPanel } from "./setup";
import { SwitchCard, SwitchPanel } from "./switches";
import { WasteCard, WastePanel, looksLikeWaste } from "./waste";
import { MatchBar, MatchPanel, SportCard, barMatch, isFootball, looksLikeTeamTracker } from "./sport";
import { hass, state as haStore } from "../ha/store";
import { sameIds } from "../domains";
import { SceneWeather, WeatherPanel, WeatherSky, useForecast } from "./weather";
import { UptimeCard, UptimeBoardPanel } from "./uptime";
import { UnifiBoardPanel, UnifiCard, usePingList } from "./unifi";
import { ProxmoxBoardPanel, ProxmoxCard } from "./proxmox";
import { SynologyCard, SynologyPanel } from "./synology";
import { useSynology } from "./synology-model";
import { ServersCard } from "./servers";
import { useCluster } from "../proxmox/model";
import { useNetwork, usePings } from "../unifi/model";
import { groupMonitors, isMonitor, tagGroups, useMonitors } from "../uptime/model";
import { VacuumCard, VacuumPanel } from "./vacuum";
import { lite } from "../lite";
import { EnergyHouse, EnergyPanel, SceneEnergy, createEnergy, powerText } from "./energy";
import { HeroMetric, Metric } from "./metrics";
import {
  applyLayout,
  refitCinema,
  attachControls,
  cardKey,
  detachControls,
  sizeOf,
  layoutRoom,
  orderedCards,
  readLayout,
  writeLayout,
  type RoomLayout,
  type Size,
} from "./arrange";
import { dragToClose, tileColumns } from "./sheet-drag";
import { AreaTile } from "./roomstatus";
/* The weather scenes are the weather widget's own drawings, and they come
   with the widget's own stylesheet — both are prefixed, so the two live in
   this shadow root side by side. */
/* The board's stylesheet, and those of the cards it borrows from other
   widgets. Imported as CSS so the build puts them in the widget's stylesheet;
   they were <style> elements, which the sealed engine refuses. The order is
   the order they cascade in. */
import "./styles.css";
import "../weather/styles.css";
import "../media-player/styles.css";
import "../soccer/styles.css";
import "../uptime/styles.css";
import "../unifi/styles.css";
import "../unifi/gauge.css";
import "../unifi/styles-2.css";
import "../proxmox/styles.css";
import { widgetDialogProps } from "./ui";
import { attr, classOf, metricsOf, numeric, safeIcon, themeVars } from "./util";
import { Keyed } from "./keyed";
import { errorMessage } from "../errors";
import { CLOCK_STYLES, SceneClock } from "./clock";
import { UpdatesButton, UpdatesPanel, pending as updatePending, useRestartNeeded } from "./updates";
import { WifiQr } from "./wifi";

/**
 * The players a stand-in player names: a universal media player the one in
 * charge (active_child), a media player group or a Music Assistant group
 * its members (entity_id, group_members). Empty for an ordinary player.
 */
function standsFor(player: EntityView): string[] {
  const active = attr<string>(player, "active_child", "");
  const members = [player.attributes?.["entity_id"], player.attributes?.["group_members"]]
    .flatMap((list) => (Array.isArray(list) ? list : []))
    .filter((id): id is string => typeof id === "string" && id.startsWith("media_player."));
  return active ? [active, ...members] : members;
}

/* Home Assistant's address and an artwork proxy were settings here once. In
   the sealed engine of Dash 1.5 every picture comes through the dashboard's
   media proxy or the GlassHome Artwork integration, so they are gone; the
   media player, camera and soccer components the board shares still take
   them for their own widgets, and get nothing from the board. */
const NO_ADDRESS = "";

const configSchema = defineConfig({
  title: field.title(),
  subtitle: field.text({
    title: "Subtitle",
    default: "My Home",
    description: "Under the room name on the photo panel, when the clock is off.",
  }),
  clock: field.choice(["24h", "12h", "off"], {
    title: "Clock on the photo",
    default: "24h",
    labels: { "24h": "24-hour", "12h": "12-hour", off: "Off" },
    description:
      "The time, large in the corner of the room's photo, with the room's name and the day " +
      "under it. Off shows the name and the subtitle there instead.",
  }),
  clockStyle: field.choice(CLOCK_STYLES, {
    title: "Clock style",
    default: "bold",
    labels: {
      bold: "Bold hours, thin minutes",
      thin: "Thin",
      hairline: "Hairline",
      mono: "Mono",
      frosted: "Frosted glass",
      gradient: "Soft gradient",
    },
    description: "How the digits look on the photo.",
  }),

  rooms: field.list(
    field.variants(
      "kind",
      {
        room: {
          area: field.area({ title: "Area" }),
          image: field.image({ title: "Photo" }),
        },
      },
      {
        title: "Room",
        labels: { room: "Room" },
        shared: {
          label: field.text({
            title: "Name",
            description: "Shown on the chip and over the photo. Defaults to the area's own name.",
            default: "",
          }),
          icon: field.text({
            title: "Icon",
            description:
              "Optional, e.g. mdi:sofa. Guessed from the room's name when left empty — the " +
              "chips along the photo are icons, and only the room you are in is named.",
            default: "",
          }),
        },
      },
    ),
    {
      title: "Rooms",
      description:
        "One per area. The chips along the bottom of the photo switch between them, and the " +
        "board rebuilds from whatever that area holds.",
      /* Was 8. A house has more rooms than that; the menu on the photo
         scrolls once it runs out of height (fitRoomMenu), so the list can be
         as long as the house. */
      max: 24,
      addLabel: "Add room",
      labelField: "label",
    },
  ),

  /* The media popup is the media player widget's own, so it needs the same
     settings that widget has. They are repeated here rather than read from
     that card: two widgets on a dashboard are independent, and a board should
     not stop working because a media player card was moved or removed. */
  matchBar: field.toggle({
    title: "Match bar on game day",
    default: true,
    description:
      "On a phone, a TeamTracker team's match (live score, kick-off or result) docked at the foot on the day it plays.",
  }),
  updates: field.toggle({
    title: "Update notifications",
    default: true,
    description: "A pill on the room's photo when Home Assistant has updates, with a list to install them.",
  }),
  musicAssistant: field.toggle({
    title: "Music Assistant features",
    default: true,
    description: "Browse, Search and Discover in the media popup.",
  }),
  plexToken: field.text({
    title: "Plex token",
    description:
      "Optional. Browse the whole Plex library in Recently added — every film, show, season and " +
      "episode, with watched marks and Play on a TV. The X-Plex-Token of a Plex account; anyone " +
      "who can read this dashboard's settings can read it. The Plex server must allow this " +
      "dashboard's address (CORS), see the README.",
  }),
  plexUrl: field.text({
    title: "Plex server address",
    description: "Optional. Found by itself from the Recently added sensor; e.g. https://plex.example.com.",
  }),
  tmdbApiKey: field.text({
    title: "TMDB API key",
    description:
      "Optional. Shows the cast on a film's page in Recently added. A free key from " +
      "themoviedb.org (Settings → API); the v3 key or the read access token.",
  }),
  configEntryId: field.text({
    title: "Music Assistant config entry ID",
    description:
      "Optional. Settings → Devices & services → Music Assistant; the id is the last part " +
      "of the URL.",
  }),
  /* The vacuum overlay's own sources. A map entity is published as an image by
     newer integrations and as a camera by older ones, so both are offered and
     whichever is set wins. */
  /* The Remote tab in the media popup. The board renders the media player's
     own panels, so it has to carry the same settings — without them the tab
     is configurable in the widget and permanently empty here. */
  remoteProfiles: remoteProfilesField(),
  remoteHoldRepeats: remoteHoldRepeatsField(),

  vacuumMapImage: field.entity("image", {
    title: "Vacuum map (image entity)",
    description: "Optional: the vacuum's map is found by name, the current floor's first.",
  }),
  wifiQr: field.entity("image", {
    title: "Guest Wi-Fi QR code",
    description:
      "An image entity with the network's QR code, shown at the foot of the picture on a tablet or a desktop. Left empty, UniFi's guest QR code is found by itself.",
  }),
  wifiQrShow: field.toggle({
    title: "Show the Wi-Fi QR code (tablet and desktop)",
    default: true,
  }),
  cameraClips: field.text({
    title: "Camera clips folder",
    description:
      "Where saved camera clips are (Blink's save_recent_clips), one sub-folder per camera named after its entity, e.g. /media/blink/back_entrance. Played in the camera overlay. Leave empty to show none.",
    default: "/media/blink",
  }),
  vacuumMapCamera: field.entity("camera", { title: "Vacuum map (camera entity)", description: "Optional, for integrations that publish the map as a camera." }),
  activityIcons: field.stringList({
    title: "Activity icons",
    description:
      "Icons for Harmony activities, as Name=icon (e.g. Fernsehen=mdi:television-guide, " +
      "Kino=cbi:netflix, Fernsehen Polnisch=flag:pl), optionally =#colour for the tile. Without " +
      "one, the icon is guessed from the name: brands (Sky, Fire TV, Shield, Netflix…), a " +
      "country flag for a language (Deutsch, Polnisch…), else the kind of thing.",
  }),
  routePlaces: field.stringList({
    title: "Route places",
    description:
      "For the map in the Routes overlay: a route's destination as Name=latitude,longitude " +
      "(e.g. Wiesloch=49.294,8.698), where Home Assistant has no zone of that name. Home is " +
      "zone.home.",
  }),
  routeLead: field.text({
    title: "Standard route",
    default: "",
    description:
      "The place the Routes card shows large by default (e.g. Work): the way there before noon, " +
      "home after it. Empty: the worst trip while there is traffic, else the first.",
  }),
  routeDays: field.stringList({
    title: "Routes on some days",
    description:
      "A place kept to some weekdays, as Name=days (e.g. Wiesloch=thu, Gym=mon,wed,fri). It is on " +
      "the card only on those days, and leads it then. Days: mon tue wed thu fri sat sun (or Mo Di " +
      "Mi Do Fr Sa So).",
  }),
  nowPlaying: field.entity("media_player", {
    title: "Player at the foot (what is playing now)",
    description:
      "A media player that follows whatever plays in the house — a Universal Media Player with " +
      "the house's players as its children. The player at the foot of the board then shows only " +
      "while it plays (or is on, like a receiver on a channel), as the child playing. Empty: the " +
      "house's Universal Media Player when there is one, else the room's and the house's players.",
  }),
  routeRoads: field.toggle({
    title: "Draw the road on route maps",
    default: false,
    description:
      "Asks the public OSRM router (router.project-osrm.org) for the road between a route's two " +
      "places, which sends both places to that server. Off: a dashed line between them.",
  }),
  routeCard: z
    .record(z.string(), z.unknown())
    .optional()
    .meta({
      title: "Routes overlay card",
      description:
        "A Lovelace card for the Routes overlay, as YAML (e.g. type: custom:tomtom-card). Without " +
        "one, the TomTom integration's own tomtom-card when it is installed, else the routes summary.",
    }),
  routeDetails: field.toggle({
    title: "Route maps and charts",
    default: false,
    description:
      "With the routes summary as the overlay: each route's map, numbers and last 24 hours " +
        "below it."
  }),
  vacuumRooms: field.stringList({
    title: "Vacuum rooms",
    description:
      "One per room, as Label=area_id — the id the integration uses for that room. Add a " +
      "third field to choose the icon, as Label=area_id=mdi:icon-name; without it the icon " +
      "is guessed from the label.",
  }),
  vacuumSensors: field.entities("sensor", {
    title: "Vacuum consumables",
    description: "Filter and brush life, cleaning area, total time — listed in the overlay.",
  }),

  /* Written by the menu on the photo rather than typed here: an area can hold
     eighty entities and the board has room for a dozen, so the choice belongs
     in front of the room, not in a form about the widget. */
  hidden: field.stringList({
    title: "Hidden entities",
    description:
      "Entity ids this board leaves out. Managed by the menu at the top of the room photo.",
  }),

  /* The bins go out for the whole house rather than for a room, so this one
     is named here. The weather entity is not: put it in an area and the board
     for that area shows it, the same as every other thing in the room. */
  people: field.entities("person", {
    title: "People",
    description:
      "Who appears at the end of the overview line. Leave empty for everyone Home Assistant " +
      "tracks.",
  }),

  historyHours: field.number({
    title: "Chart window (hours)",
    default: 6,
    description: "How far back the sparklines reach.",
  }),

  /* Written by Arrange on the board, not typed here (see arrange.ts). */
  layout: field.stringList({
    title: "Card arrangement",
    description:
      "The order and the big cards of each room, as arranged on the board. Managed by Arrange.",
  }),

  maxCards: field.number({
    title: "Readings on the board",
    default: 5,
    description:
      "Besides the large one, until the menu on the photo is used — after that the board " +
      "shows exactly what is switched on there.",
  }),
});

type Config = Infer<typeof configSchema>;

type RoomConfig = {
  kind: "room";
  label?: string;
  icon?: string;
  area?: string;
  image?: string;
};

/**
 * Which room each board was last looking at.
 *
 * The host rebuilds a widget when its config changes, and a rebuilt board
 * starts on its first room — so saving the menu's choice sent you back to the
 * lounge. The selection is remembered out here, keyed by the board's own list
 * of rooms, and a rebuilt board picks up where the old one left off. Two
 * boards over the same rooms share the entry, which is the one case where
 * they would agree anyway.
 */
const lastRoom = new Map<string, number>();

/**
 * A card that cannot take the board down with it.
 *
 * Solid stops updating a tree once a render throws, which is why one bad card
 * never looked like a broken card — it looked like a frozen widget that
 * ignored every click afterwards. Each card gets a boundary of its own, so a
 * failure costs that card, says what went wrong, and offers to try again.
 */
function Guard(props: { name: string; children: JSX.Element }) {
  return (
    <ErrorBoundary
      fallback={(error, reset) => (
        <article class="rb-card rb-card--error">
          <h3 class="rb-card-name rb-truncate">{props.name}</h3>
          <span class="rb-card-verdict">This card stopped</span>
          <p class="rb-error-why">
            {errorMessage(error)}
          </p>
          <button
            class="rb-error-retry"
            onClick={(event) => {
              event.stopPropagation();
              reset();
            }}
          >
            <Icon icon="mdi:refresh" width="14" />
            <span>Try again</span>
          </button>
        </article>
      )}
    >
      {props.children}
    </ErrorBoundary>
  );
}

/* The names of the cards that have no entity of their own to be named after. */
const CARD_ICONS: Record<string, string> = {
  media: "mdi:play-circle-outline",
  light: "mdi:lightbulb-group-outline",
  weather: "mdi:weather-partly-cloudy",
  cover: "mdi:blinds",
  lock: "mdi:lock-outline",
  openings: "mdi:door-open",
  switch: "mdi:toggle-switch-outline",
  climate: "mdi:thermostat",
  vacuum: "mdi:robot-vacuum",
  camera: "mdi:cctv",
  routes: "mdi:map-marker-path",
  servers: "mdi:server-network",
  unifi: "mdi:access-point-network",
  proxmox: "mdi:server",
  synology: "mdi:nas",
  uptime: "mdi:heart-pulse",
  calendar: "mdi:calendar",
  todo: "mdi:format-list-checks",
  waste: "mdi:trash-can-outline",
};

const METRIC_ICONS: Record<string, string> = {
  temperature: "mdi:thermometer",
  humidity: "mdi:water-percent",
  pressure: "mdi:gauge",
  atmospheric_pressure: "mdi:gauge",
  carbon_dioxide: "mdi:molecule-co2",
  illuminance: "mdi:brightness-5",
  pm25: "mdi:blur",
  volatile_organic_compounds: "mdi:air-filter",
  power: "mdi:flash",
  energy: "mdi:lightning-bolt",
  battery: "mdi:battery",
};

const CARD_LABELS: Record<string, string> = {
  media: "Media",
  light: "Lights",
  weather: "Weather",
  cover: "Shutters & blinds",
  lock: "Locks",
  openings: "Doors & windows",
  switch: "Switches",
  climate: "Climate",
  vacuum: "Vacuum",
  camera: "Cameras",
  routes: "Routes",
  servers: "Servers",
  unifi: "Network",
  proxmox: "Proxmox",
  uptime: "Uptime Kuma",
  synology: "Synology",
  calendar: "Calendar",
  todo: "To-do",
  waste: "Waste collection",
};

/* The same entities in the same order: a card's list is unchanged, so the
   card is not drawn again. Hiding one card's entities rebuilds the room's
   list, and without this every card was redrawn with it — on a large house
   more than the sealed engine allows for one step, and the widget stopped. */
const NONE: EntityView[] = [];
const SAME_ITEMS = {
  equals: (a: readonly unknown[], b: readonly unknown[]) =>
    a === b || (a.length === b.length && a.every((item, i) => item === b[i])),
};

/* One grouping of the house by domain, shared with the board and every card
   (domains.tsx). Made here, above the board, so the hooks the board calls in
   its own body find it too. */
function RoomBoardWidget(props: { config: Config }) {
  /* Covers from outside Home Assistant (src/artwork.ts). */
  useArtworkService();
  /* The board is drawn a moment after the widget starts.
   *
   * The sealed engine gives a widget a burst of work for starting up and
   * refills it at a steady rate. Loading this widget and copying in the
   * house's entities take most of that burst on a house of a few thousand
   * entities, and drawing the board as well went over it ("It took too long
   * to start"). Drawn a moment later, the board's work comes out of the
   * refilled budget instead. Not decided by counting the house: counting
   * its entities alone cost a tenth of the burst. The demo house, which the
   * hub's thumbnails and `bun widget preview` render against, is small and
   * is drawn at once. */
  /* On a Home Assistant card there is no start-up budget to wait out: the
     board is drawn at once. */
  const [awake] = createSignal(true);
  return (
    <Show when={awake()} fallback={<Widget tone="neutral"><Widget.Content class="rb-root">{null}</Widget.Content></Widget>}>
      <SharedDomains>
        <RoomBoard config={props.config} />
      </SharedDomains>
    </Show>
  );
}

function SharedDomains(props: { children: JSX.Element }) {
  const domains = createDomains();
  return <DomainsContext.Provider value={domains}>{props.children}</DomainsContext.Provider>;
}

/**
 * A vacuum's map when none is picked in settings, found by name: Roborock
 * publishes one image per floor as image.<vacuum>_<floor>, and the Roborock
 * Custom Map integration a version with the rooms drawn in as <…>_custom,
 * which is preferred. The floor is the one select.<vacuum>_selected_map is
 * on; without it, the first one.
 */
function mapOfVacuum(vacuumId: string | undefined, images: readonly string[], selects: readonly EntityView[]): string | undefined {
  if (!vacuumId) return undefined;
  const base = vacuumId.slice(vacuumId.indexOf(".") + 1);
  const mine = images.filter((id) => id.startsWith(`image.${base}_`)).sort((a, b) => a.localeCompare(b));
  if (!mine.length) return undefined;
  const floor = selects.find((select) => select.id === `select.${base}_selected_map`)?.state?.toLowerCase().replaceAll(/\W+/g, "_");
  const onFloor = floor ? mine.filter((id) => id === `image.${base}_${floor}` || id === `image.${base}_${floor}_custom`) : [];
  const pool = onFloor.length ? onFloor : mine;
  return pool.find((id) => id.endsWith("_custom")) ?? pool[0];
}

/* Home Assistant keeps an uploaded area picture as a link to its 512×512
   copy, too small for the photo side of a board; its image server also has
   the upload as it was, under "original". */
function fullSize(picture: string | null | undefined): string | undefined {
  if (!picture) return undefined;
  return picture.replace(/^(\/api\/image\/serve\/[^/]+)\/\d+x\d+$/, "$1/original");
}

function RoomBoard(props: { config: Config }) {
  const domains = useDomains();
  const ctx = useWidgetContext();
  const dialog = useWidgetDialog("controls");

  const rooms = () => (props.config.rooms ?? []) as RoomConfig[];

  const roomsKey = () =>
    rooms()
      .map((room) => room.area ?? room.label ?? "")
      .join("|");

  const [index, setIndex] = createSignal(lastRoom.get(roomsKey()) ?? 0);
  const [roomsOpen, setRoomsOpen] = createSignal(false);
  let areaScrim: HTMLButtonElement | undefined;
  let areaTiles: HTMLDivElement | undefined;
  createEffect(() => lastRoom.set(roomsKey(), index()));

  /* Clamped rather than stored: a room removed in settings would otherwise
     leave the board pointing past the end of the list. */
  const current = () => rooms()[Math.min(index(), Math.max(0, rooms().length - 1))];

  const area = useArea(() => current()?.area ?? "");

  /* Everything the area holds, and everything it holds that this board is
     meant to show — the menu on the photo is the only difference between
     them. */
  /* Cached, and shared by every card. Read from the area, the entity list is
     built afresh — every entity's view rebuilt — on each read, and dozens of
     things on the board read it: a room switch rebuilt the whole room's
     entities dozens of times over, which was most of the second it took. */
  const allEntities = createMemo(() => area()?.entities ?? []);

  /* The choice is held here while the menu is open and written to the config
     when it closes.
     *
     * Writing on every switch closed the menu under the finger: the host
     * rebuilds the widget when its config changes, and the rebuilt one has no
     * overlay open. Holding it locally keeps the board reacting immediately —
     * a switch still empties its card straight away — and costs one write for
     * a whole session of tidying rather than one per tap. */
  const [draft, setDraft] = createSignal<string[] | undefined>();
  const hidden = () => draft() ?? props.config.hidden ?? [];
  /* The cards the room can make, and what of them is off. The settings'
     Room tab switches entities and Arrange takes off cards, and both are the
     same answer (shown.ts). */
  const roomKey = () => current()?.area || current()?.label || "room";
  const platformOf = (id: string) =>
    (state.entityRegistry?.[id] as { platform?: string } | undefined)?.platform;
  const made = createMemo(() => roomCards(allEntities(), platformOf));
  const offIds = createMemo(() => offEntities(hidden(), roomKey(), made()));
  /* Kept the same list while the same entities are in it, so the cards that
     stay do not work out their content again when another goes. */
  const entities = createMemo(
    () => {
      const hide = offIds();
      return allEntities().filter((entity) => !hide.has(entity.id));
    },
    NONE,
    SAME_ITEMS,
  );

  /* The room's entities by domain, in one pass. Each card used to filter the
     whole room for its own domain, a few dozen passes over every entity in it;
     in a room of a couple of thousand entities that alone was more than the
     sealed engine allows a widget for starting up. */
  const inRoom = createMemo(() => {
    const groups: Record<string, EntityView[]> = {};
    for (const entity of entities()) {
      const list = groups[entity.domain] ?? [];
      list.push(entity);
      groups[entity.domain] = list;
    }
    return groups;
  });
  const ofDomain = (domain: string): EntityView[] => inRoom()[domain] ?? NONE;

  /* Updates are the house's, like the lists: Home Assistant, its add-ons,
     HACS and device firmware sit in no room. Only the waiting ones are
     watched closely; the rest are filtered out here. */
  const updateAll = useEntities(() => (props.config.updates === false ? [] : (domains().update ?? [])));
  const updates = createMemo(() => updateAll().filter(updatePending), NONE, SAME_ITEMS);
  /* What waits on a restart, read again whenever the updates change. */
  const restartFor = useRestartNeeded(() => (props.config.updates === false ? 0 : updates().map((u) => `${u.id}:${u.state}:${u.attributes.in_progress}`).join()));
  const restartNeeded = () => props.config.updates !== false && restartFor().length > 0;

  /* The house's own room, the one named Home. */
  const homeRoom = () => /^home$/i.test((current()?.label || area()?.name || current()?.area || "").trim());
  /* Shopping and to-do lists are the household's, not a room's — Bring's
     list sits in no area — so they are offered in every room's list of what
     it shows, under a group of their own. Their card is on Home, with the
     agenda, and in a room that holds a list itself; taking it off a room
     leaves the lists on everywhere else (shown.ts). */
  const todoAll = useEntities(() => domains().todo ?? []);
  const todoIds = createMemo(
    () => {
      const hide = offIds();
      return todoAll()
        .map((entity) => entity.id)
        .filter((id) => !hide.has(id));
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
  );
  const showTodo = createMemo(
    () =>
      todoIds().length > 0 &&
      (homeRoom() || allEntities().some((entity) => entity.domain === "calendar" || entity.domain === "todo")),
  );
  const setupEntities = createMemo(() => {
    const own = new Set(allEntities().map((entity) => entity.id));
    return [...allEntities(), ...todoAll().filter((entity) => !own.has(entity.id))];
  });

  const setHidden = (next: string[]) => setDraft(next);

  /* Merged rather than replaced: updateConfig is handed the whole config, so
     a host that replaces wholesale cannot drop the other settings. */
  const flushHidden = () => {
    const pending = draft();
    setDraft(undefined);
    if (!pending) return;

    const saved = props.config.hidden ?? [];
    const same =
      pending.length === saved.length && pending.every((id) => saved.includes(id));
    if (!same) ctx.updateConfig({ ...props.config, hidden: pending });
  };

  /* The room's own players. A board is a room, so the card lists what is in
     it rather than every player in the house. */
  const players = createMemo(() => ofDomain("media_player"), NONE, SAME_ITEMS);
  const [chosenPlayer, setChosenPlayer] = createSignal("");
  const maEntry = useMusicAssistantEntry(() => props.config.configEntryId);

  /* The player the media overlay opened on, held for as long as it is open.
     Unchosen, the card follows whichever player is playing — and with two
     speakers, or a Sonos group, that answer changes from one update to the
     next. Followed inside the overlay, each change was a different player:
     the panel redrew and the favourites went back to their folder. */
  const [heldPlayer, setHeldPlayer] = createSignal("");
  const plexPlayers = usePlexPlayers();
  /* A Shield running Plex says what is playing through Plex's own player for
     it — the title, the episode, the cover (media-player/plex-twin.ts). */
  /* A player that stands for others — a universal media player, a media
     player group, a Music Assistant group — names them: universal ones the
     one in charge (active_child), groups their members. Read here so the
     overlay can open on the one actually playing rather than the stand-in. */
  const childIds = createMemo(
    () => {
      const own = new Set(players().map((player) => player.id));
      const ids = new Set(players().flatMap(standsFor));
      return [...ids].filter((id) => !own.has(id)).sort((a, b) => a.localeCompare(b));
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
  );
  const children = useEntities(childIds);
  /* Every player in the house but Plex's own (the Plex pairing below reads
     them as the TVs), and what of them is on, for the Home dock. */
  const tvPlayers = useEntities(() => (domains().media_player ?? []).filter((id) => !/plex/i.test(id)));
  /* Home's dock at a phone's foot is
     the house's player, so it shows what plays in another room (the Loft's
     speakers) when nothing of its own is on. One per name: a speaker that
     Music Assistant also offers is the same speaker twice. */
  const isOn = (player: EntityView) =>
    isPlaying(player) || (player.state === "paused" && !!attr<string>(player, "media_title", ""));
  /* For the dock: playing, or paused within the last minute and a half — so
     a pause tapped there can be undone, but a speaker left paused since
     yesterday does not sit at the foot of the board. */
  const DOCK_GRACE = 90_000;
  /** When each player stopped playing, while that is under the grace. */
  const stoppedAt = new Map<string, number>();
  const [graceTick, setGraceTick] = createSignal(0);
  /* Playing for the dock: "on" counts only with something on it (a
     receiver's channel, an app) — a group of speakers is "on" with nothing
     playing at all. */
  const playsNow = (player: EntityView) =>
    isPlaying(player) &&
    (player.state !== "on" || !!(attr<string>(player, "media_title", "") || attr<string>(player, "media_channel", "") || attr<string>(player, "app_name", "")));
  /* A group of speakers (Home Assistant's media player group) only repeats
     what its members play: the dock shows the members, never the group. */
  const isGroup = (player: EntityView) =>
    haStore.entityRegistry[player.id]?.platform === "group" || Array.isArray(player.attributes?.["entity_id"]);
  const isLive = (player: EntityView) => {
    graceTick();
    if (playsNow(player)) return true;
    return isOn(player) && Date.now() - (stoppedAt.get(player.id) ?? 0) < DOCK_GRACE;
  };
  const housePlaying = createMemo(
    () => {
      if (!homeRoom()) return NONE;
      const own = new Set(players().map((player) => player.id));
      const names = new Set<string>();
      const out: EntityView[] = [];
      for (const player of tvPlayers()) {
        if (own.has(player.id) || player.isHidden || isGroup(player) || !isLive(player)) continue;
        const name = (player.friendlyName ?? player.id).trim().toLowerCase();
        if (names.has(name)) continue;
        names.add(name);
        out.push(player);
      }
      return out;
    },
    NONE,
    SAME_ITEMS,
  );
  /* The room's players and those they stand for, so the overlay can hold one
     that is not in the room's own list — and in Home, the house's. */
  const panelPlayers = createMemo(() => [...players(), ...children(), ...housePlaying()]);
  /* Which player a stand-in is playing through: its active child, else the
     member playing, else the member paused with something on. */
  type Child = ReturnType<typeof children>[number];
  const playingThrough = (stand: EntityView | undefined): Child | undefined => {
    if (!stand) return undefined;
    const all = children();
    const active = attr<string>(stand, "active_child", "");
    if (active) return all.find((e) => e.id === active);
    const members = standsFor(stand)
      .map((id) => all.find((e) => e.id === id))
      .filter((e): e is Child => !!e);
    return members.find(isPlaying) ?? members.find((e) => e.state === "paused" && !!attr<string>(e, "media_title", ""));
  };

  /* For the card and the mini player: each stand-in replaced by the player
     it is playing through, so they show — and control — what is actually
     on: its title, its cover. A stand-in with nothing behind it stays. */
  const cardPlayers = createMemo(() => {
    const out: EntityView[] = [];
    for (const player of players()) {
      const through = playingThrough(player) as EntityView | undefined;
      const shown = through ?? player;
      if (!out.some((p) => p.id === shown.id)) out.push(shown);
    }
    return out;
  });

  /* The moment a player stops, noted; the dock looks again right then and
     once its grace is over. */
  let graceTimer: ReturnType<typeof setTimeout> | undefined;
  const graceAgain = () => {
    clearTimeout(graceTimer);
    const now = Date.now();
    let next = Infinity;
    for (const [id, at] of stoppedAt) {
      const end = at + DOCK_GRACE;
      if (end > now) next = Math.min(next, end);
      else stoppedAt.delete(id);
    }
    if (next === Infinity) return;
    graceTimer = setTimeout(() => {
      setGraceTick((n) => n + 1);
      graceAgain();
    }, next - now + 250);
  };
  const playingNow = new Set<string>();
  createEffect(() => {
    const now = Date.now();
    let stopped = false;
    for (const player of [...cardPlayers(), ...tvPlayers()]) {
      if (playsNow(player)) {
        playingNow.add(player.id);
        stoppedAt.delete(player.id);
      } else if (playingNow.delete(player.id)) {
        stoppedAt.set(player.id, now);
        stopped = true;
      }
    }
    if (!stopped) return;
    setGraceTick((n) => n + 1);
    graceAgain();
  });
  onCleanup(() => clearTimeout(graceTimer));

  const activePlayer = createMemo(() =>
    withPlexTwin(pickPlayer(panelPlayers(), chosenPlayer() || heldPlayer()), plexPlayers()),
  );
  const activeArtwork = () =>
    artworkOf(
      activePlayer(),
      NO_ADDRESS,
      NO_ADDRESS,
      plexPlayers(),
    );

  /**
   * The room's lights, with any group standing aside for what it contains.
   *
   * A light group put in an area is a single entity as far as the board is
   * concerned, so a house behind one "All lights" group read as one light —
   * "1 light on" for a whole home, one row in the overlay, and no way to see
   * which bulbs were actually lit. A group publishes its members in its own
   * `entity_id` attribute, so the board subscribes to those and lists them
   * instead: the group's own switch is still on the card as "Every light".
   *
   * One level deep. A group of groups would need the members' members, which
   * means a second subscription keyed off the first — worth doing the day
   * somebody has one, and not before.
   */
  const rawLights = createMemo(() => ofDomain("light"), NONE, SAME_ITEMS);

  const isLightGroup = (entity: EntityView) => {
    const members = attr<unknown>(entity, "entity_id", undefined);
    return Array.isArray(members) && members.length > 0;
  };

  const memberIds = createMemo(() => {
    const ids = new Set<string>();
    for (const light of rawLights()) {
      const members = attr<unknown>(light, "entity_id", undefined);
      if (!Array.isArray(members)) continue;
      for (const id of members) {
        if (typeof id === "string" && id.startsWith("light.")) ids.add(id);
      }
    }
    return [...ids];
    /* The same members are the same list. Every brightness change on any
       light in the room re-ran this; a new array each time had useEntities
       drop and re-register every member, the list came back empty for a
       moment, and the light overlay flickered between the group and its
       bulbs on every update. */
  }, [], { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) });

  const members = useEntities(memberIds);

  const lights = createMemo(() => {
    const resolved = members();
    if (!resolved.length) return rawLights();

    /* Neither the group itself nor a member that also sits in the area on its
       own account — otherwise a bulb listed twice is counted twice. */
    const seen = new Set(resolved.map((entity) => entity.id));
    const kept = rawLights().filter(
      (entity) => !isLightGroup(entity) && !seen.has(entity.id),
    );
    return [...kept, ...resolved];
  });
  const vacuums = createMemo(() => ofDomain("vacuum"), NONE, SAME_ITEMS);
  /* The vacuum's map: the one picked in settings, else found by name. */
  const selectedMaps = useEntities(() => (domains().select ?? []).filter((id) => id.endsWith("_selected_map")));
  const vacuumMap = createMemo(
    () =>
      props.config.vacuumMapImage?.[0] ??
      props.config.vacuumMapCamera?.[0] ??
      mapOfVacuum(vacuums()[0]?.id, domains().image ?? [], selectedMaps()) ??
      "",
  );
  const climates = createMemo(() => ofDomain("climate"), NONE, SAME_ITEMS);
  const cameras = createMemo(() => ofDomain("camera"), NONE, SAME_ITEMS);

  const weathers = createMemo(() => ofDomain("weather"), NONE, SAME_ITEMS);

  /* Doors and windows, by device class — the room already knows which of its
     sensors are on its edges. */
  const openings = createMemo(() => openingsOf(ofDomain("binary_sensor")));
  const locks = createMemo(() => ofDomain("lock"), NONE, SAME_ITEMS);
  const covers = createMemo(() => coversOf(ofDomain("cover")), NONE, SAME_ITEMS);

  /* Solar, grid, battery and every measuring plug the room holds, read as one
     set of flows. Off the unfiltered list: a plug hidden from the board is
     still part of what the house is drawing. */
  /* A "recently added" sensor, found by the shape of what it publishes rather
     than by its name — the Upcoming Media Card schema is unmistakable, and
     Plex, Sonarr and Radarr all speak it. */
  /* One slot, two answers.
   *
   * While something is playing, the player is what the room wants to show; the
   * moment it stops, that card is a paused thumbnail nobody needs and the
   * shelf of what has just landed is the more useful thing in the same space.
   * Both span two columns, so they trade places rather than reflow the board. */
  const playing = () => players().some(isPlaying);

  const plex = () => ofDomain("sensor").find(looksLikePlex);
  /* The televisions a film can be started on: the remote tab's Android
     devices — adb players, and Android TV Remote entities (an Apple TV's
     remote opens no links). */
  /* The Harmony hubs of the remote profiles, for their activity lists. */
  const powerHubs = useEntities(() =>
    (props.config.remoteProfiles ?? []).map((p: any) => p?.activityHub?.[0]).filter((id: unknown): id is string => typeof id === "string" && !!id),
  );
  /**
   * How a profile's TV is switched on: its Harmony activity — the one set as
   * tvActivity, else the one named like the device ("NvidaShield" for a
   * Shield, "Fire TV sehen" for a Fire TV) — or, with no hub, its ADB player
   * woken (an androidtv media player of the profile).
   */
  const powerOf = (profile: any, label: string, entity: string): Screen["power"] => {
    const hub = profile?.activityHub?.[0];
    if (hub) {
      const list = powerHubs().find((h) => h.id === hub)?.attributes?.activity_list;
      const activities: string[] = Array.isArray(list) ? list : [];
      const chosen = String(profile?.tvActivity ?? "").trim();
      const activity =
        (chosen && activities.find((a) => a.toLowerCase() === chosen.toLowerCase())) ||
        chosen ||
        [...activities]
          .map((a) => {
            /* Words, and the profile's name inside the activity's with the
               spaces gone: "Shield" in "NvidaShield", "Fire TV" in "Fire TV sehen". */
            const squashed = a.toLowerCase().replace(/[^a-z0-9]/g, "");
            const name = label.toLowerCase().replace(/[^a-z0-9]/g, "");
            const inside = name.length >= 4 && squashed.includes(name) ? 2 : 0;
            return { a, score: inside + nameScore(`${label} ${entity} ${(profile?.player ?? []).join(" ")}`, a) };
          })
          .filter((x) => x.score >= 1)
          .sort((x, y) => y.score - x.score)[0]?.a;
      if (activity) return { kind: "activity", hub, activity };
    }
    const players = [...(profile?.player ?? []), ...(profile?.forPlayers ?? [])].filter((id: unknown): id is string => typeof id === "string");
    const adb = players.find((id) => haStore.entityRegistry[id]?.platform === "androidtv");
    return adb ? { kind: "player", entity: adb } : undefined;
  };

  const plexScreens = createMemo(() => {
    /* Plezy's players only: Watch on TV starts films in Plezy, since the
       official Plex app for Android TV takes no remote commands. */
    const clients = plexPlayers().filter(
      (c) => !c.id.startsWith("media_player.plex_session_") && /plezy/i.test(`${c.id} ${c.friendlyName ?? ""}`),
    );
    const used = new Set<string>();
    const pair = (label: string, entity: string) => {
      const client = plexClientFor(`${label} ${entity}`, clients.filter((c) => !used.has(c.id)));
      if (client) used.add(client.id);
      return client?.id;
    };
    const screens = (props.config.remoteProfiles ?? []).flatMap((profile: any): Screen[] => {
      if (profile?.kind === "adb" && profile.player?.[0]) {
        const label = profile.label || profile.player[0];
        return [{ label, entity: profile.player[0], via: "adb" as const, plexClient: pair(`${label} ${[...profile.player, ...(profile.forPlayers ?? [])].join(" ")}`, profile.player[0]), power: powerOf(profile, label, profile.player[0]) }];
      }
      const remote = profile?.kind === "remote" ? profile.entity?.[0] : undefined;
      /* An Apple TV: Plezy opened by the Apple TV integration's player (the
         one on the remote's device), on the TV named in tvProfile at its
         HDMI input. */
      if (remote && haStore.entityRegistry[remote]?.platform === "apple_tv") {
        const label = profile.label || remote;
        const device = haStore.entityRegistry[remote]?.device_id;
        const player =
          (profile.forPlayers ?? []).find((id: unknown) => typeof id === "string" && haStore.entityRegistry[id]?.platform === "apple_tv") ??
          Object.entries(haStore.entityRegistry).find(([id, e]) => id.startsWith("media_player.") && e?.platform === "apple_tv" && !!device && e.device_id === device)?.[0];
        if (!player) return [];
        const tvName = String(profile.tvProfile ?? "").trim().toLowerCase();
        const tv = tvName ? (props.config.remoteProfiles ?? []).find((p: any) => String(p?.label ?? "").trim().toLowerCase() === tvName) : undefined;
        const input = Number(String(profile.tvInput ?? "").match(/\d+/)?.[0]);
        const tvRemote = tv?.kind === "remote" ? tv.entity?.[0] : undefined;
        const tvAdb = [...(tv?.player ?? []), ...(tv?.forPlayers ?? [])].find((id: unknown) => typeof id === "string" && haStore.entityRegistry[id]?.platform === "androidtv");
        const power: Screen["power"] = tv && input >= 1 && input <= 4 && (tvRemote || tvAdb) ? { kind: "input", remote: tvRemote, adb: tvAdb, input } : undefined;
        return [{ label, entity: player, via: "appletv" as const, plexClient: pair(`${label} ${(profile.forPlayers ?? []).join(" ")}`, player), power }];
      }
      if (remote && haStore.entityRegistry[remote]?.platform === "androidtv_remote") {
        const label = profile.label || remote;
        /* Switched on by its Android TV Remote entity, which stays
           connected while the TV sleeps; ADB drops off then. A Harmony
           activity, where the profile has a hub, still comes first. */
        const viaHub = profile.activityHub?.[0] ? powerOf(profile, label, remote) : undefined;
        return [{ label, entity: remote, via: "remote" as const, plexClient: pair(`${label} ${(profile.forPlayers ?? []).join(" ")}`, remote), power: viaHub?.kind === "activity" ? viaHub : { kind: "remote", entity: remote }, adb: (profile.forPlayers ?? []).find((id: unknown) => typeof id === "string" && haStore.entityRegistry[id]?.platform === "androidtv") }];
      }
      return [];
    });
    /* Plex clients on no TV of the remote tab — Plezy on a phone, a TV with
       no remote profile — are screens of their own. */
    for (const client of clients) {
      if (used.has(client.id)) continue;
      const label = (client.friendlyName ?? client.id).replace(/^\s*plex\s*(\(|-)?\s*/i, "").replace(/^plezy\s*(\(|-)?\s*/i, "").replace(/\)$/, "").trim() || client.id;
      screens.push({ label, entity: client.id, via: "plex", plexClient: client.id });
    }
    return screens;
  });
  const plexItems = createMemo(() =>
    mediaOf(plex(), {
      proxy: NO_ADDRESS,
      haBase: NO_ADDRESS,
    }),
  );
  /* The user's own icons for their Harmony activities (media-player/app-icons.ts). */
  createEffect(() => setActivityIcons(props.config.activityIcons));

  /* The Plex server for the whole library: the token from the settings, the
     address from the settings or from the sensor's own Plex links. */
  const plexConn = createMemo(() => {
    const token = String(props.config.plexToken ?? "").trim();
    if (!token) return undefined;
    let base = String(props.config.plexUrl ?? "").trim();
    if (!base) {
      const link = plexItems().find((item) => item.deepLink)?.deepLink;
      try {
        base = link ? new URL(link).origin : "";
      } catch {
        base = "";
      }
    }
    return base ? { base, token } : undefined;
  });
  /* Plex's Continue Watching, for the card and the overlay; an item to open
     the overlay on (the card's Continue line). */
  const plexContinueList = useContinue(plexConn);
  const [plexPick, setPlexPick] = createSignal<Media | undefined>();

  /* What the Plex server is playing, asked of it directly while the card has
     a token — Home Assistant's Plex integration can lose the server and not
     come back. Each session becomes a stand-in Plex player, paired with the
     TV it plays on (the one running Plex or Plezy, else by name), and joins
     the Plex players every tile and popup pairs with (plex-sessions.ts). */
  createEffect(
    on(plexConn, (conn) => {
      setPlexSessions([]);
      if (!conn) return;
      let stopped = false;
      let timer: ReturnType<typeof setTimeout> | undefined;
      const poll = async () => {
        try {
          const sessions = await plexSessions(conn);
          if (stopped) return;
          const tvs = untrack(tvPlayers);
          const playingPlex = tvs.filter((tv) => runsPlex(tv) && (tv.state === "playing" || tv.state === "paused"));
          setPlexSessionNote(
            !sessions.length && playingPlex.length
              ? `${playingPlex[0]!.friendlyName} is in Plex/Plezy, but the Plex server lists nothing playing — Plezy may not report its playback, or the token's user does not see it.`
              : "",
          );
          setPlexSessions(
            sessions.map((meta) => {
              const client = String(meta?.Player?.title ?? meta?.Player?.device ?? "");
              const tv =
                (playingPlex.length === 1 ? playingPlex[0] : playerByName(client, playingPlex)) ??
                playerByName(client, tvs);
              return sessionPlayer(meta, conn, tv?.id);
            }),
          );
        } catch (error) {
          /* The server refused or could not be reached (CORS, token): no
             sessions, and Home Assistant's own Plex players stand. */
          if (!stopped) {
            setPlexSessions([]);
            const kind = (error as { kind?: string })?.kind;
            const text = error instanceof Error ? error.message : "";
            setPlexSessionNote(
              kind === "auth" || /\b40[13]\b/.test(text)
                ? "The Plex token cannot see what is playing: the server shows it only to its owner's token (a Plex Home user's token gets 401)."
                : kind === "blocked"
                  ? "The browser may not read the Plex server from this address (CORS)."
                  : `The Plex server could not be asked what is playing (${text || "no answer"}).`,
            );
          }
        }
        if (!stopped) timer = setTimeout(poll, document.visibilityState === "visible" ? 8000 : 30000);
      };
      void poll();
      onCleanup(() => {
        stopped = true;
        clearTimeout(timer);
        setPlexSessions([]);
      });
    }),
  );


  /* People are not furniture: they belong to the house rather than to a room,
     so the row is the same whichever board is showing. */
  const people = usePeople(() => props.config.people ?? []);


  /* The zones, for how far away each person is. */
  const zones = useZones();

  /* Any sensor in the room whose reading the waste parsers can make sense of.
     Assign the schedule sensor to an area and it appears, the same as every
     other thing on the board — there is nothing to name in settings. */
  const wasteId = () => ofDomain("sensor").find(looksLikeWaste)?.id ?? "";
  /* Teams followed with TeamTracker: a card each, in the room the sensor is in. */
  const teams = createMemo(() => ofDomain("sensor").filter(looksLikeTeamTracker), NONE, SAME_ITEMS);
  /* Every team followed in the house, for the match bar: a match is news in
     every room, not only the one its sensor was put in. Found by the
     integration that made them, so the house's thousands of other sensors
     are never read. */
  const houseTeamIds = createMemo(
    () =>
      props.config.matchBar === false
        ? []
        : (domains().sensor ?? []).filter((id) => haStore.entityRegistry[id]?.platform === "teamtracker"),
    [],
    { equals: sameIds },
  );
  const houseTeams = useEntities(houseTeamIds);
  const allTeams = createMemo(() => {
    const seen = new Set(houseTeams().map((team) => team.id));
    return [...houseTeams(), ...teams().filter((team) => !seen.has(team.id))];
  });
  /* Game day turns over at midnight, and a kick-off's day is checked against
     the clock: a minute's tick is plenty. */
  const [today, setToday] = createSignal(new Date());
  const dayTick = setInterval(() => setToday(new Date()), 60_000);
  onCleanup(() => clearInterval(dayTick));

  /* Which team's overlay is open. */
  const [matchTeam, setMatchTeam] = createSignal("");
  const openTeam = () => allTeams().find((team) => team.id === matchTeam());
  /* A team's overlay: football's matchday, basketball's game, scores, tables
     and leaders (basketball.tsx), or tennis's tournament, player, rankings and
     calendar (tennis.tsx). Other sports have none. */
  const openFor = (team: EntityView) => {
    const kind = isFootball(team)
      ? "match"
      : isBasketball(team)
        ? "basketball"
        : isTennisPlayer(team)
          ? "tennis"
          : undefined;
    if (!kind) return undefined;
    return () => {
      setMatchTeam(team.id);
      openPanel(kind);
    };
  };

  /* Likewise the calendars: the ones assigned to this area, in the order the
     area lists them, which is what gives each its colour. */
  /* The same ids are the same list, so the agenda is not asked again on
     every update from anything else in the room. */
  const calendarIds = createMemo(
    () =>
      ofDomain("calendar").map((entity) => entity.id),
    [],
    { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
  );
  /* Switches, minus the ones Home Assistant hides away as configuration —
     a dock's "child lock" is not something a room board should offer. */
  /* Washers, dryers and anything else that reports a programme and a run. */
  const machines = createMemo(() => appliancesOf(entities()));
  /* The sensors the washers' and dryers' cards are made of, for the setup
     list: a machine's state is a word, and it is on the board all the same. */
  const applianceSensors = createMemo(() => new Set(machines().flatMap((machine) => machine.all.map((entity) => entity.id))));

  const switches = createMemo(
    () => ofDomain("switch").filter((entity) => !entity.entityCategory),
    NONE,
    SAME_ITEMS,
  );

  /* Which camera the card is on. Held here rather than in the card, so the
     overlay opens on whatever was being shown. */
  const [chosenCamera, setChosenCamera] = createSignal("");
  /* The room's own scenes, for the light overlay — a scene set up for this
     room beats any preset colour the widget could invent. */
  const scenes = createMemo(() => ofDomain("scene"), NONE, SAME_ITEMS);

  /* The room's own temperature sensor, for the thermostat view's history —
     a climate entity's state is its mode, so it has no numeric timeline of
     its own to chart. */
  const temperatureSensor = () =>
    metrics().find((entity) => entity.deviceClass === "temperature")?.id;

  /* Which panel the popup shows. One dialog rather than one per card: the
     host gives a widget a single dialog, and three of them would each need
     their own open state to keep in step. */
  /* An overlay inside the card rather than the host's dialog.
   *
   * The dialog portals to document.body, outside the widget's shadow root —
   * and a widget's stylesheet lives inside that root, so every one of these
   * panels rendered there as unstyled text. Keeping them in the card also lets
   * them look like the board rather than like a dialog dropped on top of it.
   * The host's dialog stays for settings, where the form brings its own. */
  type Panel =
    | "media"
    | "lights"
    | "switches"
    | "openings"
    | "locks"
    | "plex"
    | "appliance"
    | "routes"
    | "vacuum"
    | "climate"
    | "camera"
    | "calendar"
    | "todo"
    | "weather"
    | "waste"
    | "covers"
    | "people"
    | "uptime"
    | "unifi"
    | "proxmox"
    | "synology"
    | "activity"
    | "match"
    | "basketball"
    | "tennis"
    | "updates"
    | "setup";
  const [panel, setPanel] = createSignal<Panel | undefined>();
  /* The to-do overlay opened by its card's plus: straight into the field. */
  const [todoAdding, setTodoAdding] = createSignal(false);
  /* The house's energy as a page of the board, in a room's place: the house
     in the picture's place, the day and the devices in the tiles'. */
  const [energyOn, setEnergyOn] = createSignal(false);


  const PANEL_TITLES: Record<Panel, string> = {
    media: "Now playing",
    lights: "Lights",
    switches: "Switches",
    openings: "Doors & windows",
    locks: "Locks",
    plex: "Recently added",
    appliance: "Laundry",
    routes: "Routes",
    vacuum: "Vacuum",
    climate: "Air temperature",
    camera: "Cameras",
    calendar: "Agenda",
    todo: "To-do lists",
    weather: "Weather",
    waste: "Waste collection",
    covers: "Shutters & blinds",
    people: "Who is home",
    uptime: "Uptime Kuma",
    unifi: "Network",
    proxmox: "Proxmox",
    synology: "Synology",
    activity: "Activity",
    match: "Matchday",
    basketball: "Basketball",
    tennis: "Tennis",
    updates: "Updates",
    setup: "Settings",
  };

  /* The house's own room — one named Home — on a phone: its player is a
     slim bar docked at the foot with the activity line, not a card. */
  const homeDock = () => narrow() && homeRoom() && (players().length > 0 || housePlaying().length > 0);

  const openUptime = (group: number | null) => {
    setUptimeOpen({ group });
    openPanel("uptime");
  };
  const openPanel = (which: Panel) => {
    if (which === "media") {
      /* Opened on what is actually playing: the speaker behind a stand-in. */
      const shown = activePlayer();
      setHeldPlayer(playingThrough(shown)?.id ?? shown?.id ?? "");
    }
    /* What was taken off so far counts there too. */
    if (which === "setup" && arranging()) finishArranging();
    setPanel(which);
  };

  /* Let go of the held player when the overlay closes, whichever way it was
     closed, so the card goes back to following the music. */
  createEffect(() => {
    if (panel() !== "media") setHeldPlayer("");
  });

  /* A panel belongs to the room it was opened from.
   *
   * Switching rooms with one open left it pointed at things the new room does
   * not have — and a panel handed an entity that is no longer there threw on
   * its first read, which takes the whole board down with it: the card stops
   * redrawing and every control stops answering. That is the freeze. The
   * panels are guarded individually as well, so the same cannot happen when an
   * entity simply goes away. */
  createEffect(
    on(
      index,
      () => {
        if (panel() === "setup") flushHidden();
        if (arranging()) finishArranging();
        setPanel(undefined);
        setRoomsOpen(false);
      },
      { defer: true },
    ),
  );

  const closePanel = () => {
    if (panel() === "setup") flushHidden();
    setPanel(undefined);
  };
  /* A panel with pages of its own (Recently added: an item, a library)
     takes the sheet's back arrow one page back, and names the page. */
  type SheetNav = { title: string; from: string; back: () => void };
  const [sheetNav, setSheetNav] = createSignal<SheetNav | undefined>();
  createEffect(on(panel, () => setSheetNav(undefined), { defer: true }));
  const sheetBack = () => {
    const nav = sheetNav();
    if (nav) nav.back();
    else closePanel();
  };
  /* Escape: one page back, as the arrow does. */
  const onEscape = (event: KeyboardEvent) => {
    if (event.key !== "Escape" || panel() === undefined || event.defaultPrevented) return;
    event.preventDefault();
    sheetBack();
  };
  window.addEventListener("keydown", onEscape);
  onCleanup(() => window.removeEventListener("keydown", onEscape));

  // A board torn down with the menu open should still keep the choice.
  onCleanup(flushHidden);

  /* An appliance's sensors belong to its own card: a "Washing Machine
     Progress 0%" tile beside the machine that is already showing it is the
     same fact twice, and the second one has no history to chart. */
  /* TomTom's routes: this area's, and on the Home room every route with no
     area (route.tsx). Their sensors are the route card's, not readings. */
  const isHomeRoom = () => /^home$/i.test((current()?.label || area()?.name || current()?.area || "").trim());
  const routes = createMemo(() => routesFor(current()?.area, isHomeRoom()));

  /* The washers and dryers of the whole house, for every other room to hear
     of: only the sensors and buttons of devices that report a state and a
     run (progress, time left or a programme), so the house's thousands of
     other entities are not watched for it. */
  const laundryIds = createMemo(
    () => {
      const byDevice = new Map<string, string[]>();
      for (const [id, entry] of Object.entries(haStore.entityRegistry)) {
        if (!entry?.device_id || entry.disabled_by || !/^(sensor|binary_sensor|button)\./.test(id)) continue;
        const list = byDevice.get(entry.device_id) ?? [];
        list.push(id);
        byDevice.set(entry.device_id, list);
      }
      const ids: string[] = [];
      for (const list of byDevice.values()) {
        const slugs = list.filter((id) => id.startsWith("sensor.")).map((id) => id.slice(7));
        if (slugs.some((slug) => /state$/.test(slug)) && slugs.some((slug) => /(progress|remaining|program)$/.test(slug))) ids.push(...list);
      }
      return ids.sort();
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((id, i) => id === b[i]) },
  );
  const laundryAll = useEntities(laundryIds);
  const houseMachines = createMemo(() => appliancesOf(laundryAll()));
  /* Running, or done and waiting to be emptied (WashData's Unload button). */
  const busyMachines = createMemo(
    () => houseMachines().filter(isBusy),
    [],
    { equals: (a, b) => a.length === b.length && a.every((m, i) => m === b[i]) },
  );
  /* A busy machine elsewhere in the house: on a phone the bar's item (below),
     on a tablet a pill beside Arrange in any room that holds none of them —
     Home too, where it used to be a card, which was a second copy of what
     the bar already says. The room they are in shows them as ever. */
  const laundryPill = () => !machines().length && busyMachines().length > 0;
  /* On a phone the bar shows the busy machine in every room: the one still
     running first, else the one waiting to be emptied. */
  const laundryNav = () => busyMachines().find(isRunning) ?? busyMachines()[0];
  /* The overlay: the room's own machines, else the house's. */
  const panelMachines = () => (machines().length ? machines() : houseMachines());
  const routeIds = createMemo(() => new Set(routes().flatMap((route) => route.all)));
  /* The Routes overlay: a card asked for in the settings, else the board's
     own, open on the route the card was showing. */
  const routeCard = createMemo(() => {
    if (panel() !== "routes") return undefined;
    const asked = props.config.routeCard as Record<string, unknown> | undefined;
    return asked && typeof asked.type === "string" ? asked : undefined;
  });
  const [routeFocus, setRouteFocus] = createSignal<string>();

  /* Uptime Kuma's monitors in this room's area: their status sensors, and
     with them every sensor on the same devices — the response time, the
     certificate, the URL — which belong to the Uptime card rather than each
     becoming a reading of its own. */
  const monitorIds = createMemo(() =>
    ofDomain("sensor")
      .filter((entity) => isMonitor(entity))
      .map((entity) => entity.id),
  );
  const roomMonitors = useMonitors(monitorIds, { auto: false });
  /* The server room — any room with "server" in its name — is where the
     whole of Uptime Kuma lives on the board: its card takes the activity
     feed's column, and shows every monitor in the house unless the room's
     area holds monitors of its own. */
  const serverRoom = () => /server/i.test(current()?.label || area()?.name || current()?.area || "");
  const houseMonitors = useMonitors(() => [], { auto: () => serverRoom() && monitorIds().length === 0 });
  const monitors = createMemo(() => (serverRoom() && !roomMonitors().length ? houseMonitors() : roomMonitors()));
  /* Grouped by their Uptime Kuma tags, as the Uptime widget groups them. */
  const uptimeGroups = createMemo(() => groupMonitors(monitors(), tagGroups(monitors())));
  const [uptimeOpen, setUptimeOpen] = createSignal<{ group: number | null }>({ group: null });
  const isUnifi = (id: string) => platformOf(id) === "unifi";
  const isProxmox = (id: string) => platformOf(id) === "proxmoxve";
  const isSynology = (id: string) => platformOf(id) === "synology_dsm";

  /* The UniFi network, in the room that holds it: one whose area has UniFi
     devices in it, or whose name says it is where the network lives — the
     server room, the rack, the network cupboard. The network is read only
     there; its entities in the room become the card, not readings. */
  const unifiRoom = createMemo(
    () =>
      entities().some((entity) => isUnifi(entity.id)) ||
      /server|network|netzwerk|rack|unifi/i.test(current()?.label || area()?.name || current()?.area || ""),
  );
  const network = useNetwork(() => ({ off: !unifiRoom() }));
  const pingHosts = usePings(() => [], () => !unifiRoom());
  const unifiPings = usePingList(network, pingHosts);
  /* The rates the card shows — a speed test's, where the gateway has none —
     are the card's, not readings of their own. */
  const rateIds = createMemo(
    () => new Set([network().throughput.down?.id, network().throughput.up?.id].filter((id): id is string => !!id)),
  );
  const hasNetwork = () => unifiRoom() && (!!network().gateway || network().devices.length > 0);
  /* Proxmox, likewise: in a room whose area holds its entities, or whose
     name says it is where the servers live. Read only there. */
  const proxmoxRoom = createMemo(
    () =>
      entities().some((entity) => isProxmox(entity.id)) ||
      /server|proxmox|rack/i.test(current()?.label || area()?.name || current()?.area || ""),
  );
  const cluster = useCluster(() => ({ off: !proxmoxRoom() }));
  const hasCluster = () => proxmoxRoom() && (cluster().nodes.length > 0 || cluster().guests.length > 0);
  /* The server room in one card, where the house has two of the four: the
     network, Proxmox, Uptime Kuma and Synology. Told from the registry rather than
     from what has loaded — they come in a second or so apart, and the cards
     it stands for would show first and go again. Taken off the board while
     arranging, it gives way to the separate cards. */
  const serverKinds = createMemo(() => {
    const found = new Set<string>();
    if (!serverRoom()) return found;
    for (const entry of Object.values(state.entityRegistry ?? {})) {
      const { platform, disabled_by } = entry as { platform?: string; disabled_by?: string | null };
      if (!disabled_by && (platform === "unifi" || platform === "proxmoxve" || platform === "uptime_kuma" || platform === "synology_dsm")) found.add(platform);
    }
    return found;
  });
  const serversInOne = () => serverKinds().size > 1 && !removedCards().has("servers");
  /* Synology, the same way: where its entities are, or in the room whose
     name says it holds the servers or the NAS. */
  const synologyRoom = createMemo(
    () =>
      entities().some((entity) => isSynology(entity.id)) ||
      /server|rack|nas|synology|storage/i.test(current()?.label || area()?.name || current()?.area || ""),
  );
  const nasList = useSynology(() => ({ off: !synologyRoom() }));
  const hasNas = () => synologyRoom() && nasList().length > 0;

  const metrics = createMemo(() =>
    metricsOf(
      entities().filter(
        (entity) =>
          !made().owned.has(entity.id) &&
          !routeIds().has(entity.id) &&
          !rateIds().has(entity.id) &&
          !isUnifi(entity.id) &&
          !isProxmox(entity.id) &&
          !isSynology(entity.id),
      ),
    ),
  );

  /* The agenda takes the big tile when there is one, and the reading that
     would have led drops back into the grid rather than disappearing. */
  const hero = () => (calendarIds().length ? undefined : metrics()[0]);

  /* The cap is a default, not a rule. It exists so an untouched board of
     eighty sensors is not eighty cards; once the menu has been used, the
     menu is the answer to what belongs here and trimming it would be the
     board arguing with the person who just told it. */
  const rest = () => {
    const from = hero() ? 1 : 0;
    return hidden().some((id) => id.startsWith("sensor."))
      ? metrics().slice(from)
      : metrics().slice(from, from + Math.max(1, props.config.maxCards ?? 5));
  };

  const name = () => (energyOn() ? "Energy" : current()?.label || area()?.name || props.config.title || "Room");
  /* The room's own photo from the settings, else the picture Home Assistant
     keeps for the area (Settings → Areas → the area → its picture). */
  const photo = () => imageUrl(current()?.image) ?? imageUrl(fullSize(area()?.picture));

  const gestures = useWidgetGestures(() => ({
    /* A tap on the board's own background does nothing: every card on it is
       its own target, and opening settings by brushing past one was the most
       annoying thing about the first build. Hold still opens them. */
    hold: { action: () => dialog.openDialog() },
  }));
  onCleanup(gestures.dispose);

  const swallow = (e: Event) => e.stopPropagation();

  /** To another room: the picker closed first, the room a frame later (see the menu). */
  const goToRoom = (position: number) => {
    setRoomsOpen(false);
    const wasEnergy = energyOn();
    setEnergyOn(false);
    if (position === index()) {
      if (wasEnergy) gridEl()?.scrollTo({ top: 0 });
      return;
    }
    if (panel()) closePanel();
    requestAnimationFrame(() => setTimeout(() => setIndex(position), 0));
  };

  /* The board is a tablet layout, and on a narrow card the two panels stack
     into something neither half is designed for — so it says so rather than
     rendering a mess. */
  const [size, setSize] = createSignal({ w: 0, h: 0 });
  let rootEl: HTMLDivElement | undefined;

  createEffect(() => {
    if (!rootEl || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const box = entry?.contentRect;
      if (box) setSize({ w: box.width, h: box.height });
    });
    observer.observe(rootEl);
    onCleanup(() => observer.disconnect());
  });

  /* A memo, so a board that only changes height (a card taken off, a panel
     opened) leaves everything that asks "is this a phone?" alone. */
  /* A portrait wall screen (the Shelly Wall Display, a tablet on its side)
     is a tall phone, not a short desktop: the photo across the top and the
     cards in two columns under it read far better than three panels
     squeezed side by side. */
  const narrow = createMemo(() => {
    const { w, h } = size();
    return w > 0 && (w < 560 || (w < 1000 && h > w * 1.15));
  });

  /* The guest Wi-Fi's QR code: the one chosen, or UniFi's guest code found
     by its name. On a tablet and a desktop alike — the side-by-side layout,
     with a picture column tall enough to hold it; a phone is what scans it. */
  const wifiQrId = createMemo(() => {
    if (props.config.wifiQrShow === false || narrow()) return "";
    const chosen = props.config.wifiQr?.[0];
    if (chosen) return chosen;
    const images = domains().image ?? [];
    return images.find((id) => /guest_qr_code/.test(id)) ?? images.find((id) => /qr_code/.test(id)) ?? "";
  });

  /* The match docked at the foot on a phone, on game day (sport.tsx). */
  const matchToday = createMemo(() =>
    narrow() && props.config.matchBar !== false
      ? barMatch(allTeams().filter(looksLikeTeamTracker), today())
      : undefined,
  );

  /* How many columns the narrow board's tiles take: two on a phone, and on
     a wider portrait screen as many as keep a tile about a phone's size —
     two columns across a wall display made every tile a third of the
     screen. */
  const columns = createMemo(() => {
    const w = size().w;
    return w < 560 ? 2 : Math.min(4, Math.max(3, Math.round(w / 190)));
  });

  /* The person overlay: its tab, whether it has anything to map, and home
     for "how far away". */
  const homeCoord = () => {
    const zone = zones().find((entity) => entity.id === "zone.home");
    const lat = Number(zone?.attributes?.["latitude"]);
    const lon = Number(zone?.attributes?.["longitude"]);
    return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon } : undefined;
  };

  /* The phone board's mosaic (mosaic.ts). Planned from the cards actually on
     the board, and planned again whenever one comes or goes — a light turning
     on can add a card, a player going idle can take one away. The grid sits
     inside a Show, so it is held as a signal rather than a plain ref: the
     observer has to follow it when it is replaced. */
  const [gridEl, setGridEl] = createSignal<HTMLDivElement>();

  /* On a phone the tiles scroll up over the header, as a weather app's do,
     until only a strip of it is left (styles.css). The scrolling is the
     browser's own and nothing is laid out again; this only says how far it
     has gone, for what moves and fades on the picture by transform and
     opacity: --rb-s, the pixels scrolled up to the strip (the name and
     Arrange ride up with the tiles, the photo drifts), and --rb-c, 0 to 1
     over a longer way, so the fades are slow; data-collapsed past half. */
  let sceneEl: HTMLElement | undefined;
  const FADE_SPAN = 1.6;
  createEffect(() => {
    const grid = gridEl();
    const board = rootEl;
    current();
    /* Arranging: the tiles start under the header as they always did, and
       nothing on it moves. */
    if (!grid || !board || !narrow() || arranging()) return;
    /* `shown` is the scroll the header is drawn at: the grid's own, or, while
       an overlay is open, all the way up — the sheet then has the height it
       would have after a scroll, and opening one from the top folds the
       header up as a scroll would, in one short animation (and back, on
       closing, to where the tiles are). */
    let shown = -1;
    let frame = 0;
    let anim = 0;
    let gliding = 0;
    const open = () => panel() !== undefined;
    const measure = () => {
      const scene = sceneEl;
      const probe = scene?.querySelector<HTMLElement>(":scope > .rb-head-probe");
      const tall = !!scene?.querySelector(":scope > :is(.rb-scene-photo, .rb-sky)");
      return scene && probe && tall ? Math.max(0, scene.offsetHeight - probe.offsetHeight) : 0;
    };
    const write = (top: number, range: number) => {
      shown = top;
      const fade = range ? Math.min(top / (range * FADE_SPAN), 1) : 0;
      board.style.setProperty("--rb-s", `${Math.min(top, range).toFixed(1)}px`);
      board.style.setProperty("--rb-range", `${range.toFixed(1)}px`);
      board.style.setProperty("--rb-c", fade.toFixed(3));
      board.toggleAttribute("data-collapsed", fade > 0.55);
    };
    /* Light mode (src/lite.ts): the header stands still while the tiles
       scroll over it — nothing on it is drawn again frame by frame — and an
       overlay opens under the strip at once. */
    const still = lite();
    const target = (range: number) =>
      !range ? 0 : open() ? range * FADE_SPAN : still ? 0 : Math.max(grid.scrollTop, 0);
    const apply = () => {
      frame = 0;
      if (anim || gliding) return;
      const range = measure();
      const top = target(range);
      if (Math.abs(top - shown) < 0.5) return;
      write(top, range);
    };
    /* The fold on opening or closing an overlay is the browser's to run, as
       CSS transitions of transform and opacity: they go on the compositor,
       so building the overlay's content cannot make them stutter (stepping
       the values from script each frame did, on a phone). Two frames first,
       so the overlay is drawn where it starts before it moves. */
    const GLIDE = 420;
    const glide = () => {
      if (anim) cancelAnimationFrame(anim);
      if (gliding) clearTimeout(gliding);
      anim = 0;
      gliding = 0;
      const range = measure();
      const to = target(range);
      if (!range || still || Math.abs(to - shown) < 0.5) {
        board.removeAttribute("data-gliding");
        write(to, range);
        return;
      }
      anim = requestAnimationFrame(() => {
        anim = requestAnimationFrame(() => {
          anim = 0;
          board.setAttribute("data-gliding", "");
          write(target(range), range);
          gliding = window.setTimeout(() => {
            gliding = 0;
            board.removeAttribute("data-gliding");
            apply();
          }, GLIDE + 80);
        });
      });
    };
    const onScroll = () => {
      /* Standing still, the words on the picture go once the tiles start
         over them (with no blur, they would read through the glass): one
         attribute when the page leaves the top, not a frame-by-frame fade. */
      if (still) board.toggleAttribute("data-scrolled", grid.scrollTop > 6);
      if (still && shown >= 0) return;
      if (!frame) frame = requestAnimationFrame(apply);
    };
    grid.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    createEffect(on(open, glide, { defer: true }));
    onCleanup(() => {
      grid.removeEventListener("scroll", onScroll);
      if (frame) cancelAnimationFrame(frame);
      if (anim) cancelAnimationFrame(anim);
      if (gliding) clearTimeout(gliding);
      board.removeAttribute("data-gliding");
      board.style.removeProperty("--rb-s");
      board.style.removeProperty("--rb-c");
      board.style.removeProperty("--rb-range");
      board.removeAttribute("data-collapsed");
      board.removeAttribute("data-scrolled");
    });
  });

  /* The room's arrangement (arrange.ts): what was saved, or the draft while
     arranging — written to the config only when Done is pressed, since a
     config write rebuilds the widget and would end the arranging. */
  const [arranging, setArranging] = createSignal(false);
  const [layoutDraft, setLayoutDraft] = createSignal<string[] | undefined>();
  const layoutEntries = () => layoutDraft() ?? props.config.layout ?? [];
  /* A phone has an arrangement of its own (arrange.ts). */
  const layoutKey = () => layoutRoom(roomKey(), narrow());
  const layout = createMemo((): RoomLayout => {
    const own = readLayout(layoutEntries(), layoutKey());
    /* A phone not yet arranged follows the desktop's order, as it did. */
    if (narrow() && !own.sizes && !own.order.length) return { order: readLayout(layoutEntries(), roomKey()).order };
    return own;
  });

  /* Cards that are off the board keep their place in the order, so one
     brought back returns where it was rather than at the end. */
  const change = (next: RoomLayout) => {
    const order = [...next.order];
    layout().order.forEach((key, index) => {
      if (!order.includes(key)) order.splice(Math.min(index, order.length), 0, key);
    });
    setLayoutDraft(writeLayout(layoutEntries(), layoutKey(), { ...next, order }));
  };

  /* The keys in the order they are on the board now. */
  const shownKeys = () => {
    const grid = gridEl();
    if (!grid) return [];
    /* As they stand on the board: on a phone the mosaic may have moved a
       card to a slot that fits it, and "earlier" means earlier there. */
    return orderedCards(grid, layout().order)
      .sort((a, b) => Number(a.style.order || 0) - Number(b.style.order || 0))
      .map(cardKey)
      .filter(Boolean);
  };

  /* Every card's size as it stands, the board's own choice included. */
  const currentSizes = () => {
    const grid = gridEl();
    const sizes = new Map<string, Size>();
    if (!grid) return sizes;
    for (const card of orderedCards(grid, layout().order)) sizes.set(cardKey(card), sizeOf(card, layout(), narrow()));
    return sizes;
  };

  const moveCard = (key: string, by: -1 | 1) => {
    const keys = shownKeys();
    const at = keys.indexOf(key);
    const to = at + by;
    if (at < 0 || to < 0 || to >= keys.length) return;
    [keys[at], keys[to]] = [keys[to]!, keys[at]!];
    change({ order: keys, sizes: currentSizes() });
  };

  /* Dragged and dropped: the card takes the other one's place, and the
     cards between move along by one. */
  const placeCard = (key: string, onto: string) => {
    const keys = shownKeys();
    const from = keys.indexOf(key);
    const to = keys.indexOf(onto);
    if (from < 0 || to < 0 || from === to) return;
    keys.splice(from, 1);
    keys.splice(to, 0, key);
    change({ order: keys, sizes: currentSizes() });
  };

  const resizeCard = (key: string, size: Size) => {
    const sizes = currentSizes();
    sizes.set(key, size);
    change({ order: shownKeys(), sizes });
  };

  /* The X while arranging takes a card off, and with it what the card shows:
     the same switches are off in the settings' Room tab, and either place
     brings it back. */
  const removedCards = createMemo(() => removedIn(hidden(), roomKey()));
  /* Cards taken off while arranging, applied when arranging ends.
     *
     * The X only hides the card where it stands, and leaves its place empty.
     * Changing the hidden list on the spot made the board work out its content
     * again inside the tap, and taking the card out of the grid (display: none)
     * made every other card move and resize in the same step; in the sealed
     * engine of Dash 1.5 either went over the limit for one step and stopped
     * the widget. Done applies them all at once, with the layout, in the one
     * config write arranging already makes. */
  const [pendingOff, setPendingOff] = createSignal<ReadonlySet<string>>(new Set());

  /* Takes the card out of the grid, or puts it back, on the spot. */
  const showCard = (key: string, shown: boolean) => {
    const grid = gridEl();
    if (!grid) return;
    for (const card of [...grid.children] as HTMLElement[])
      if (card.classList.contains("rb-card") && cardKey(card) === key) {
        if (shown) {
          clearData(card, "removed");
          clearStyle(card, "display");
        } else {
          setData(card, "removed", "");
          /* Important: the player's card, and every half tile on a phone,
             set a display of their own that way and stayed where they were. */
          setStyle(card, "display", "none", "important");
        }
      }
  };

  const removeCard = (key: string) => {
    if (arranging()) {
      setPendingOff(new Set([...pendingOff(), key]));
      showCard(key, false);
      return;
    }
    setHidden(switchCards(hidden(), roomKey(), made(), [key], false));
  };
  const restoreCard = (key: string) => {
    /* Taken off in this round of arranging: it comes straight back. */
    if (pendingOff().has(key)) {
      const next = new Set(pendingOff());
      next.delete(key);
      setPendingOff(next);
      showCard(key, true);
      return;
    }
    setHidden(switchCards(hidden(), roomKey(), made(), [key], true));
  };
  /* Everything off the board while arranging: what was taken off before,
     here or in the settings, and what was taken off just now. Not a route's
     or a speed test's sensor, which never was a card of its own. */
  const offBoard = createMemo(() => [
    ...new Set([
      ...offCards(hidden(), roomKey(), made()).filter((key) => {
        const id = key.startsWith("metric:") ? key.slice("metric:".length) : "";
        return !id || (!routeIds().has(id) && !rateIds().has(id));
      }),
      ...pendingOff(),
    ]),
  ]);
  /* A room with many readings switched off names the first of them. */
  const OFF_SHOWN = 12;
  const [allOff, setAllOff] = createSignal(false);
  const offListed = () => (allOff() || offBoard().length <= OFF_SHOWN + 1 ? offBoard() : offBoard().slice(0, OFF_SHOWN));

  /* What the row of removed cards calls each one. A reading is named
     without the room — the row is in the room already — and without a
     leading "Sensor": "Sensor Living Room Humidity" is "Humidity". */
  const entityOfCard = (key: string) =>
    key.includes(":") ? allEntities().find((item) => item.id === key.slice(key.indexOf(":") + 1)) : undefined;
  const cardName = (key: string) => {
    if (key.startsWith("wash:")) return appliancesOf(allEntities()).find((m) => `wash:${m.key}` === key)?.name ?? "Appliance";
    if (key.startsWith("route:")) {
      const route = routes().find((r) => `route:${r.key}` === key);
      return route ? `${route.name}${route.back ? " (back)" : ""}` : "Route";
    }
    if (key.includes(":")) {
      const full = entityOfCard(key)?.friendlyName ?? key.slice(key.indexOf(":") + 1);
      let short = full.replace(/^sensor\s+/i, "");
      for (const room of [area()?.name, name()])
        if (room) {
          const escaped = room.replace(/[.*+?^$()|[\]\\{}]/g, String.raw`\$&`);
          short = short.replace(new RegExp(String.raw`\b${escaped}\b`, "i"), "");
        }
      short = short.replace(/\s{2,}/g, " ").trim();
      return short ? short.charAt(0).toUpperCase() + short.slice(1) : full;
    }
    return CARD_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1);
  };
  const cardIcon = (key: string) => {
    if (key.startsWith("wash:")) return "mdi:washing-machine";
    if (key.startsWith("sport:")) return "mdi:soccer";
    if (key.includes(":")) return METRIC_ICONS[classOf(entityOfCard(key) ?? ({} as EntityView))] ?? "mdi:chart-line";
    return CARD_ICONS[key] ?? "mdi:card-outline";
  };

  /* The cards that are the house's own, for the Room tab: those this room
     has now, and those taken off. */
  const houseCards = createMemo(() => {
    const off = removedCards();
    const servers = serverKinds().size > 1 && (hasNetwork() || hasCluster() || hasNas() || monitors().length > 0);
    const has: Record<string, boolean> = {
      servers,
      unifi: hasNetwork() && !(servers && serversInOne()),
      proxmox: hasCluster() && !(servers && serversInOne()),
      synology: hasNas() && !(servers && serversInOne()),
      routes: routes().length > 0,
      todo: showTodo(),
    };
    return HOUSE_CARDS.filter((key) => has[key] || off.has(key)).map((key) => ({
      key,
      name: cardName(key),
      icon: cardIcon(key),
      on: !off.has(key),
      note: key === "servers" && !off.has(key) ? "One card for all of them. Off, each has its own" : "",
    }));
  });
  /* The Room tab's switches. Everything at once takes the cards the Servers
     card stands for off with it, or they would come up in its place. */
  const switchShown = (ids: string[], cards: string[], on: boolean) => {
    const all =
      ids.length && cards.includes("servers")
        ? [...new Set([...cards, ...(hasNetwork() ? ["unifi"] : []), ...(hasCluster() ? ["proxmox"] : []), ...(hasNas() ? ["synology"] : [])])]
        : cards;
    const next = switchEntities(hidden(), roomKey(), made(), ids, on);
    setHidden(all.length ? switchCards(next, roomKey(), made(), all, on) : next);
  };

  const finishArranging = () => {
    setArranging(false);
    setAllOff(false);
    const pending = layoutDraft();
    setLayoutDraft(undefined);
    const base = draft() ?? props.config.hidden ?? [];
    const off = [...pendingOff()];
    setPendingOff(new Set<string>());
    const hiddenNow = off.length ? switchCards(base, roomKey(), made(), off, false) : draft();
    /* Kept as the draft until the written config comes back, so the cards
       stay off in between rather than coming back for a moment. */
    setDraft(hiddenNow);
    const layoutChanged = !!pending && pending.join("\n") !== (props.config.layout ?? []).join("\n");
    const saved = props.config.hidden ?? [];
    const hiddenChanged =
      !!hiddenNow && (hiddenNow.length !== saved.length || hiddenNow.some((id) => !saved.includes(id)));
    /* One write for both: each write rebuilds the widget from the config. */
    if (layoutChanged || hiddenChanged)
      ctx.updateConfig({
        ...props.config,
        ...(layoutChanged ? { layout: pending } : {}),
        ...(hiddenChanged ? { hidden: hiddenNow } : {}),
      });
  };

  /* Seen once its size and the saved layout are known, then the cards come
     in (entrance.ts). Not held up for long: a slow answer finds the board
     there, and the cards glide to the layout it brings. */
  const entrance = createEntrance();
  /* The energy page stands in a room's place, and back from it is a room anew. */
  const onShow = () => (energyOn() ? "@energy" : roomKey());
  const [intro, setIntro] = createSignal<"wait" | "play" | undefined>("wait");
  const [waited, setWaited] = createSignal(false);
  const waitTimer = setTimeout(() => setWaited(true), 800);
  let introTimer: ReturnType<typeof setTimeout> | undefined;
  onCleanup(() => {
    clearTimeout(waitTimer);
    clearTimeout(introTimer);
  });

  /* The layout, laid again whenever a card comes or goes, the arrangement
     changes, or arranging starts or ends. The grid sits inside a Show, so it
     is held as a signal rather than a plain ref: the observer has to follow
     it when it is replaced. */
  createEffect(() => {
    const grid = gridEl();
    if (!grid) return;
    const lay = () => {
      /* Cards hidden by name are taken out before the layout is planned, so
         they leave no hole. */
      const removed = removedCards();
      for (const card of [...grid.children] as HTMLElement[]) {
        if (!card.classList.contains("rb-card")) continue;
        /* Untracked: the X hides its card itself, and laying the whole
           grid again for it is work the tap does not need. */
        const off = removed.has(cardKey(card)) || untrack(pendingOff).has(cardKey(card));
        if (off) setData(card, "removed", "");
        else clearData(card, "removed");
        if (off) setStyle(card, "display", "none", "important");
        else clearStyle(card, "display");
      }
      const current = layout();
      applyLayout(grid, narrow(), current);
      if (arranging())
        attachControls(grid, current, narrow(), { move: moveCard, resize: resizeCard, remove: removeCard, place: placeCard });
      else detachControls(grid);
      untrack(() => entrance.settle(grid, onShow(), arranging()));
    };
    lay();
    /* A 16:9 card's width follows the grid's column count, which changes
       with the window rather than with the cards. */
    if (typeof ResizeObserver !== "undefined") {
      let columns = "";
      const watcher = new ResizeObserver(() => {
        const now = String(Math.round(grid.clientWidth / 50));
        if (now === columns) return;
        columns = now;
        refitCinema(grid);
      });
      watcher.observe(grid);
      onCleanup(() => watcher.disconnect());
    }
    /* The cards as elements, so a card replaced by a new one of the same
       kind (the player and Plex's shelf share a place) is laid as well. */
    const cardsOf = () => [...grid.children];
    const same = (a: Element[], b: Element[]) => a.length === b.length && a.every((el, i) => el === b[i]);
    let seen = cardsOf();
    if (typeof MutationObserver !== "undefined") {
      /* Only when the cards themselves changed. The sealed engine's observer
         also reports attribute changes, and laying the grid writes
         attributes: the X while arranging set one, the observer laid the
         grid, which set more, and the widget went round that loop until the
         engine stopped it. */
      const watch = new MutationObserver(() => {
        const now = cardsOf();
        if (same(now, seen)) return;
        seen = now;
        untrack(lay);
      });
      watch.observe(grid, { childList: true });
      onCleanup(() => watch.disconnect());
      return;
    }
    /* No MutationObserver: look twice a second whether the cards changed. */
    const timer = setInterval(() => {
      const now = cardsOf();
      if (same(now, seen)) return;
      seen = now;
      untrack(lay);
    }, 500);
    onCleanup(() => clearInterval(timer));
  });

  /* Into the energy page and back: the cards stay and are only hidden, so
     nothing lays the grid. Once whoever switched has scrolled it to the top,
     and still before it is drawn. */
  createEffect(
    on(
      energyOn,
      () =>
        queueMicrotask(() => {
          const grid = gridEl();
          if (grid?.isConnected) entrance.settle(grid, onShow(), arranging());
        }),
      { defer: true },
    ),
  );

  /* After the grid has been laid for the size (the effect above). */
  createEffect(() => {
    if (intro() !== "wait" || !(waited() || (size().w > 0 && (ctx.ready?.() ?? true)))) return;
    untrack(() => {
      entrance.reveal(gridEl(), onShow());
      setIntro(still() ? undefined : "play");
      introTimer = setTimeout(() => setIntro(undefined), ENTRANCE_MS);
    });
  });

  /* The hero reading, when the hero is the room's temperature — the tile the
     narrow layout drops in favour of the chip on the photo. */
  const heroTemp = () => {
    const first = hero();
    return first && classOf(first) === "temperature" && numeric(first) !== undefined
      ? first
      : undefined;
  };

  /* What that chip says: the sensor whose tile it stands in for, or failing
     that whatever the thermostat reports. */
  const roomTemp = () => {
    const sensor = heroTemp();
    if (sensor) return Math.round(numeric(sensor)! * 10) / 10;
    return currentOf(climates()[0]) ?? targetOf(climates()[0]);
  };

  /* The phone's navigation bar along the foot: the room you are in (it opens
     the areas), the activity (Uptime Kuma in the server room) and what the
     room shows. On top of it, in the same surface, what is on now — the
     player, and the match on game day — one at a time, swiped (or dotted)
     between, the player's progress drawn along the seam to the items. */
  const currentName = () => current()?.label || current()?.area || "Room";
  /* The player is up: something playing, or paused with a title on it. */
  /* The dock's players: the room's own while one of them is on, else what
     is on elsewhere in the house, first. */
  /* What plays now, from one entity that follows the house's players (a
     Universal Media Player): up only while it plays — or is on, as a
     receiver is on a channel — shown as the child it is playing through. */
  const nowPlayingId = createMemo(() => {
    /* The picker stores a list; a YAML config may give a plain id. */
    const raw = props.config.nowPlaying as unknown;
    const set = Array.isArray(raw) ? raw[0] : raw;
    if (typeof set === "string" && set.startsWith("media_player.")) return set;
    const universal = Object.entries(haStore.entityRegistry)
      .filter(([id, entry]) => id.startsWith("media_player.") && entry?.platform === "universal" && !entry.disabled_by)
      .map(([id]) => id)
      .sort((a, b) => Number(/current|now|playing/i.test(b)) - Number(/current|now|playing/i.test(a)) || a.localeCompare(b));
    if (universal[0]) return universal[0];
    /* One from YAML without a unique id is in no registry: known by the
       child it names while one of its players is on. */
    return tvPlayers().find((player) => !!attr<string>(player, "active_child", ""))?.id ?? "";
  });
  const nowPlayingEntity = useEntities(() => (nowPlayingId() ? [nowPlayingId()] : []));
  const nowPlayingChild = useEntities(() => {
    const child = attr<string>(nowPlayingEntity()[0], "active_child", "");
    return child ? [child] : [];
  });
  const NOW_STATES = new Set(["playing", "on", "buffering"]);
  const nowPlayingUp = () => NOW_STATES.has(nowPlayingEntity()[0]?.state ?? "");
  const dockPlayers = createMemo(() => {
    if (nowPlayingEntity().length) {
      const shown = nowPlayingChild()[0] ?? nowPlayingEntity()[0];
      return nowPlayingUp() && shown ? [shown] : NONE;
    }
    const own = cardPlayers().filter((player) => !isGroup(player));
    if (own.some(isLive) || !housePlaying().length) return own;
    return [...housePlaying(), ...own];
  });
  const playerUp = () => homeDock() && (nowPlayingEntity().length ? nowPlayingUp() : dockPlayers().some(isLive));

  /* The house's energy, from Home Assistant's energy setup. */
  const energy = createEnergy();
  /* Into the energy page, or back to the room from it, from the top. */
  const toggleEnergy = () => {
    if (panel()) closePanel();
    setRoomsOpen(false);
    setEnergyOn(!energyOn());
    gridEl()?.scrollTo({ top: 0 });
  };

  type NowPage = "match" | "player";
  /* A match being played first, then the player, then a match before or
     after its game. */
  const nowPages = createMemo<NowPage[]>(
    () => {
      /* The energy page is the house's own: nothing else on the bar. */
      if (energyOn()) return [];
      const team = matchToday();
      const live = !!team && String(team.state ?? "").toUpperCase() === "IN";
      const pages: NowPage[] = [];
      if (live) pages.push("match");
      if (playerUp()) pages.push("player");
      if (team && !live) pages.push("match");
      return pages;
    },
    [],
    { equals: (a, b) => a.length === b.length && a.every((page, i) => page === b[i]) },
  );
  const [nowPick, setNowPick] = createSignal<NowPage>();
  const nowPage = (): NowPage | undefined => {
    const pick = nowPick();
    return pick && nowPages().includes(pick) ? pick : nowPages()[0];
  };
  const stepNow = (by: 1 | -1) => {
    const pages = nowPages();
    if (pages.length < 2) return;
    const at = Math.max(0, pages.indexOf(nowPage()!));
    setNowPick(pages[(at + by + pages.length) % pages.length]);
  };
  /* A sideways swipe steps it; the tap that ends a swipe opens nothing. */
  const swipeNow = (el: HTMLElement) => {
    let from: { x: number; y: number } | undefined;
    let swiped = false;
    el.addEventListener("pointerdown", (event) => {
      from = { x: event.clientX, y: event.clientY };
      swiped = false;
    });
    el.addEventListener("pointerup", (event) => {
      if (!from) return;
      const dx = event.clientX - from.x;
      const dy = event.clientY - from.y;
      from = undefined;
      if (nowPages().length > 1 && Math.abs(dx) > 40 && Math.abs(dx) > Math.abs(dy) * 1.5) {
        swiped = true;
        el.dataset.dir = dx < 0 ? "next" : "back";
        stepNow(dx < 0 ? 1 : -1);
      }
    });
    el.addEventListener(
      "click",
      (event) => {
        if (!swiped) return;
        swiped = false;
        event.preventDefault();
        event.stopPropagation();
      },
      true,
    );
  };

  const NavItem = (item: {
    icon: string;
    label: string;
    active?: boolean;
    badge?: "live" | "on" | "alert" | "done";
    count?: number;
    ring?: number;
    room?: boolean;
    /** Drawn in place of the icon (the running washer). */
    art?: JSX.Element;
    onClick: () => void;
  }) => (
    <button
      type="button"
      class="rb-tab-item"
      data-room={item.room ? "true" : undefined}
      data-active={!!item.active}
      aria-label={item.label}
      title={item.label}
      aria-current={item.active ? "true" : undefined}
      onPointerDown={swallow}
      onClick={item.onClick}
    >
      <span
        class="rb-tab-icon"
        data-ring={item.ring !== undefined}
        style={item.ring !== undefined ? { "--rb-ring": `${item.ring}%` } : undefined}
      >
        <Show when={item.art} fallback={<Icon icon={item.icon} width="22" />}>
          {item.art}
        </Show>
        <Show when={item.badge}>
          <i class="rb-tab-badge" data-kind={item.badge} />
        </Show>
        <Show when={item.count}>
          <b class="rb-tab-count">{item.count}</b>
        </Show>
      </span>
      <span class="rb-tab-label">{item.label}</span>
      <Show when={item.room}>
        <Icon class="rb-tab-chev" icon="mdi:chevron-up" width="16" />
      </Show>
    </button>
  );

  /* Arrange: move the cards and choose the big ones — in the phone's heading
     and the tablet's alike. */
  const arrangeToggle = () => (
    <button
      class="rb-arrange-toggle"
      data-on={arranging()}
      aria-pressed={arranging()}
      onPointerDown={swallow}
      onClick={(event) => {
        event.stopPropagation();
        if (arranging()) finishArranging();
        else setArranging(true);
      }}
    >
      <Icon icon={arranging() ? "mdi:check" : "mdi:view-dashboard-edit-outline"} width="16" />
      <span>{arranging() ? "Done" : "Arrange"}</span>
    </button>
  );

  /* The tablet heading's "December 22 · 20:56", kept to the minute. */
  const [topNow, setTopNow] = createSignal(new Date());
  onMount(() => {
    const timer = setInterval(() => setTopNow(new Date()), 15_000);
    onCleanup(() => clearInterval(timer));
  });
  const topWhen = () => {
    const now = topNow();
    const day = now.toLocaleDateString(undefined, { month: "long", day: "numeric" });
    const time = now.toLocaleTimeString(undefined, {
      hour: "2-digit",
      minute: "2-digit",
      hour12: props.config.clock === "12h",
    });
    return `${day} · ${time}`;
  };

  const PhoneNav = (nav: { uptime?: boolean }) => (
    <div class="rb-dock rb-navdock" data-now={nowPage() ?? "none"}>
      <Show when={nowPage()}>
        <div class="rb-navnow" ref={swipeNow}>
          <Show when={nowPage() === "player"}>
            <div class="rb-navnow-page">
              <Guard name="Media">
                <MiniPlayer
                  players={dockPlayers()}
                  haBaseUrl={NO_ADDRESS}
                  artworkProxy={NO_ADDRESS}
                  chosen={chosenPlayer()}
                  onOpen={() => openPanel("media")}
                />
              </Guard>
            </div>
          </Show>
          <Show when={nowPage() === "match" && matchToday()}>
            {(team) => (
              <div class="rb-navnow-page">
                <Guard name="Match">
                  <MatchBar entity={team()} proxy={NO_ADDRESS} haBase={NO_ADDRESS} onOpen={openFor(team())} />
                </Guard>
              </div>
            )}
          </Show>
          <Show when={nowPages().length > 1}>
            <button
              type="button"
              class="rb-navnow-dots"
              aria-label="Show the other one"
              onPointerDown={swallow}
              onClick={() => stepNow(1)}
            >
              <For each={nowPages()}>{(page) => <i data-on={page === nowPage()} />}</For>
            </button>
          </Show>
        </div>
      </Show>
      <nav class="rb-tabbar" aria-label="Board">
        <Show when={rooms().length > 1}>
          <NavItem
            icon={safeIcon(current()?.icon, roomIcon(currentName()))}
            label={currentName()}
            active={roomsOpen()}
            room
            onClick={() => setRoomsOpen((was) => !was)}
          />
        </Show>
        <Show
          when={nav.uptime}
          fallback={
            <NavItem
              icon="mdi:history"
              label="Activity"
              active={panel() === "activity"}
              onClick={() => openPanel("activity")}
            />
          }
        >
          <NavItem
            icon="mdi:server-network"
            label="Uptime"
            active={panel() === "uptime"}
            badge={monitors().some((monitor) => monitor.status === "down") ? "alert" : undefined}
            onClick={() => openUptime(null)}
          />
        </Show>
        {/* A washer or dryer on: its icon, ringed by how far along it is,
            green once it is done; how many when both are. */}
        <Show when={laundryNav()}>
          {(machine) => (
            <NavItem
              icon={kindOf(machine()) === "dryer" ? "mdi:tumble-dryer" : "mdi:washing-machine"}
              label={`${kindOf(machine()) === "dryer" ? "Dryer" : "Washer"} ${
                isRunning(machine()) ? timeLeft(machine().remaining) || "running" : "done"
              }`}
              active={panel() === "appliance"}
              ring={isRunning(machine()) ? (progressOf(machine()) ?? 0) : 100}
              badge={isRunning(machine()) ? undefined : "done"}
              count={busyMachines().length > 1 ? busyMachines().length : undefined}
              art={<MachineGlyph kind={kindOf(machine()) === "dryer" ? "dryer" : "washer"} running={isRunning(machine())} />}
              onClick={() => openPanel("appliance")}
            />
          )}
        </Show>
        {/* Waiting updates (or a restart they need), with how many. */}
        <Show when={updates().length || restartNeeded()}>
          <NavItem
            icon={
              updates().some((u) => u.attributes?.in_progress)
                ? "mdi:progress-download"
                : !updates().length
                  ? "mdi:restart-alert"
                  : "mdi:arrow-up-bold-circle-outline"
            }
            label={!updates().length ? "Restart" : "Updates"}
            active={panel() === "updates"}
            count={updates().length || undefined}
            badge={!updates().length ? "alert" : undefined}
            onClick={() => openPanel("updates")}
          />
        </Show>
        {/* The house's energy: what it draws now, under the word. */}
        <Show when={energy.plan()}>
          <NavItem
            icon="mdi:lightning-bolt"
            label="Energy"
            active={energyOn()}
            onClick={toggleEnergy}
          />
        </Show>
        <NavItem
          icon="mdi:tune-variant"
          label="Settings"
          active={panel() === "setup"}
          onClick={() => openPanel("setup")}
        />
      </nav>
    </div>
  );

  /* The weather of the room showing, for the header. */
  const forecast = useForecast(() => weathers()[0]?.id ?? "");

  /* Whether the photo has a clock, which then stands in for its titles. */
  const clockOn = () => (props.config.clock ?? "24h") !== "off";

  return (
    <>
      <Widget
        tone="neutral"
        gestures={gestures}
        emptyState={
          rooms().length
            ? undefined
            : {
                icon: <Icon icon="mdi:view-dashboard-outline" width="28" />,
                title: "No rooms",
                message: "Hold to add an area",
              }
        }
      >
        <Widget.Content class="rb-root">
          <div
            ref={(el) => {
              rootEl = el;
              setVars(el, () => themeVars());
            }}
            class="rb-board"
            data-narrow={narrow()}
            data-portrait={narrow() && size().w >= 560}
            data-cols={columns()}
            style={{ "--rb-cols": String(columns()) }}
            data-overlay={panel() !== undefined}
            data-intro={intro()}
            data-scheme={themeVars()["color-scheme"]}
          >
            {/* The areas on a phone: a sheet up from the foot, every area a
                tile saying what is going on in it, over a dimmed board. */}
            <Show when={roomsOpen() && narrow()}>
              <div class="rb-areasheet" onPointerDown={swallow}>
                <button
                  type="button"
                  class="rb-areasheet-scrim"
                  ref={areaScrim}
                  tabIndex={-1}
                  aria-label="Close"
                  onClick={() => setRoomsOpen(false)}
                />
                <div
                  class="rb-areasheet-panel"
                  role="dialog"
                  aria-label="Areas"
                  ref={(el) =>
                    dragToClose(el, {
                      scroller: () => areaTiles,
                      scrim: () => areaScrim,
                      onClose: () => setRoomsOpen(false),
                    })
                  }
                >
                  <span class="rb-areasheet-grip" />
                  <header class="rb-areasheet-head">
                    <h2>Areas</h2>
                    <span>{rooms().length}</span>
                    <button
                      type="button"
                      class="rb-areasheet-close"
                      aria-label="Close"
                      onClick={() => setRoomsOpen(false)}
                    >
                      <Icon icon="mdi:close" width="18" />
                    </button>
                  </header>
                  {/* Every area at once: the columns follow how many there
                      are, the rows share the height that is left. */}
                  <div
                    class="rb-areasheet-tiles"
                    ref={areaTiles}
                    style={{ "--rb-area-cols": String(tileColumns(rooms().length, size().w, size().h)) }}
                  >
                    <Index each={rooms()}>
                      {(room, position) => {
                        const name = () => room().label || room().area || "Room";
                        return (
                          <AreaTile
                            area={room().area ?? ""}
                            name={name()}
                            icon={safeIcon(room().icon, roomIcon(name()))}
                            /* The room's own photo, else its area's picture
                               at the size Home Assistant keeps it — a tile
                               needs no more. */
                            image={imageUrl(room().image) ?? imageUrl(state.areas[room().area ?? ""]?.picture)}
                            active={position === index()}
                            entities={position === index() ? entities() : undefined}
                            hidden={hidden()}
                            onPick={() => goToRoom(position)}
                          />
                        );
                      }}
                    </Index>
                  </div>
                </div>
              </div>
            </Show>

            {/* Left: the room itself. */}
            <aside ref={sceneEl} class="rb-scene" data-weather={energyOn() || !!weathers().length} data-energy={energyOn()}>
              {/* How short the header gets as the tiles scroll (above). */}
              <i class="rb-head-probe" aria-hidden="true" />
              {/* The area with the weather (Home) has its sky in the header
                  instead of a photo: the hour and the condition, with what is
                  happening moving in it, and the figures over it (below). */}
              <Show
                when={energyOn() && energy.plan()}
                fallback={
                  <Show
                    when={weathers().length}
                    fallback={
                      <Show when={photo()}>
                        <div class="rb-scene-photo" style={{ "background-image": `url("${photo()}")` }} />
                      </Show>
                    }
                  >
                    <WeatherSky entityId={weathers()[0]!.id} fill />
                  </Show>
                }
              >
                {(plan) => (
                  <div class="rb-scene-photo rb-en-scene rb-en-hero">
                    <Guard name="Energy">
                      <EnergyHouse plan={plan()} live={energy.live() ?? {}} bare crop flow />
                    </Guard>
                  </div>
                )}
              </Show>
              <div class="rb-scene-veil" />

              <div class="rb-scene-head">
                {/* On a phone, who is home leads the header, as an app greets
                    you; the room's name and the date go under it. */}
                <Show when={narrow() && people().length}>
                  <div onPointerDown={swallow} class="rb-personhead-wrap">
                    <PersonHead people={people()} haBaseUrl={NO_ADDRESS} onOpen={() => openPanel("people")} />
                  </div>
                </Show>
                {/* The clock in the corner, the room's name in its line; with
                    the clock off, the name and the subtitle as titles. */}
                <Show
                  when={clockOn()}
                  fallback={
                    <div class="rb-scene-titles">
                      <h2 class="rb-scene-name rb-truncate">{name()}</h2>
                      <Show when={props.config.subtitle}>
                        <span class="rb-scene-sub">
                          <Icon icon="mdi:folder-outline" width="13" />
                          {props.config.subtitle}
                        </span>
                      </Show>
                    </div>
                  }
                >
                  <SceneClock
                    format={props.config.clock === "12h" ? "12h" : "24h"}
                    look={props.config.clockStyle ?? "bold"}
                    room={name()}
                  />
                </Show>

                {/* The room's own menu: what this board shows of the area. In
                    the title row rather than floating in the corner, so it
                    lines up with the name and clears the panel's overlap.
                    On a phone the two swap: the temperature takes this corner,
                    where it is read with the room's name, and the menu goes
                    down beside the room picker, the other control on the
                    photo, in the same glass (below). */}
                <Show
                  when={!narrow()}
                  fallback={
                    <div class="rb-scene-corner">
                    <Show when={roomTemp() !== undefined}>
                      <button
                        class="rb-scene-temp"
                        data-running={climateRunning(climates()[0])}
                        data-tap={!!climates().length}
                        aria-label="Climate"
                        onPointerDown={swallow}
                        onClick={() => climates().length && openPanel("climate")}
                      >
                        <Icon icon="mdi:thermometer" width="11" />
                        <span>{roomTemp()}°</span>
                      </button>
                    </Show>
                    </div>
                  }
                >
                  <button
                    class="rb-scene-menu"
                    aria-label="Settings"
                    title="Settings"
                    onPointerDown={swallow}
                    onClick={() => openPanel("setup")}
                  >
                    <Icon icon="mdi:menu" width="20" />
                  </button>
                </Show>
              </div>


              {/* One button rather than a row of them: a strip of chips is a
                  menu left permanently open across the photograph, and with
                  more than four rooms it either wrapped or scrolled. The
                  button says where you are; the list says where else. */}
              {/* The guest Wi-Fi, on a tablet: over the floor of the photo,
                  above the room picker. */}
              {/* The energy page's reading in the weather's place. */}
              <Show when={energyOn() && energy.plan()}>
                {(plan) => (
                  <Guard name="Energy">
                    <SceneEnergy plan={plan()} live={energy.live() ?? {}} part="hero" />
                  </Guard>
                )}
              </Show>
              <Show when={weathers().length && !energyOn()}>
                <Guard name="Weather">
                  {/* The centred reading on a phone and a tablet alike; the
                      tablet's has the figures under it. */}
                  <SceneWeather forecast={forecast} part="hero" room={name()} onOpen={() => openPanel("weather")} />
                </Guard>
              </Show>

              {/* A tablet's and a desktop's figures, at the foot of the sky. */}
              <Show when={!narrow() && weathers().length && !energyOn()}>
                <Guard name="Weather figures">
                  <SceneWeather forecast={forecast} part="figures" onOpen={() => openPanel("weather")} />
                </Guard>
              </Show>

              <Show when={wifiQrId() && !energyOn()}>
                <div class="rb-scene-wifi">
                  <WifiQr entityId={wifiQrId()} />
                </div>
              </Show>


            </aside>

            {/* Right: whatever that area is measuring. */}
            <section class="rb-panel" onPointerDown={swallow}>
              {/* A tablet's heading, in two lines: the rooms as tabs; then the
                  title large, with the day and the time, the running washer,
                  Arrange, updates, the room's settings and who is home at the
                  right. A phone keeps its own (only Arrange shows there, over
                  the picture). */}
              <Show
                when={!narrow()}
                fallback={
                  <header class="rb-panel-head">
                  <h2 class="rb-panel-title">{energyOn() ? "Energy" : "Overview"}</h2>
                  <span class="rb-panel-meta">
                    {entities().length} {entities().length === 1 ? "entity" : "entities"}
                  </span>

                  {/* Waiting updates, beside Arrange on a wide screen; on a
                      phone they are in the bar at the foot instead. */}
                  {/* A washer or dryer running elsewhere in the house. */}
                  <Show when={!narrow() && laundryPill()}>
                    <LaundryButton machines={busyMachines()} onOpen={() => openPanel("appliance")} />
                  </Show>

                  <Show when={!narrow() && (updates().length || restartNeeded())}>
                    <UpdatesButton updates={updates()} restart={restartNeeded()} onOpen={() => openPanel("updates")} />
                  </Show>

                  {/* Arrange: move the cards and choose the big ones. */}
                  {arrangeToggle()}

                  <Show when={!narrow() && people().length}>
                    <PersonRow
                      people={people()}
                      haBaseUrl={NO_ADDRESS}
                      onOpen={() => openPanel("people")}
                    />
                  </Show>
                </header>
                }
              >
                <header class="rb-panel-head rb-top">
                  <Show when={rooms().length > 1}>
                    <nav class="rb-top-tabs" aria-label="Rooms">
                      <Index each={rooms()}>
                        {(room, position) => (
                          <button
                            type="button"
                            class="rb-top-tab"
                            data-active={position === index()}
                            aria-current={position === index() ? "page" : undefined}
                            onPointerDown={swallow}
                            onClick={() => goToRoom(position)}
                          >
                            {room().label || room().area || "Room"}
                          </button>
                        )}
                      </Index>
                    </nav>
                  </Show>
                  <div class="rb-top-row">
                    <h2 class="rb-panel-title">{energyOn() ? "Energy" : "Overview"}</h2>
                    <div class="rb-top-side">
                      <span class="rb-top-when">{topWhen()}</span>
                      <Show when={laundryPill()}>
                        <LaundryButton machines={busyMachines()} onOpen={() => openPanel("appliance")} />
                      </Show>
                      <Show when={energy.plan()}>
                        <button
                          type="button"
                          class="rb-top-round rb-top-energy"
                          data-on={energyOn()}
                          aria-pressed={energyOn()}
                          aria-label="Energy"
                          title={`Energy · home ${powerText(energy.live()?.home)}`}
                          onPointerDown={swallow}
                          onClick={toggleEnergy}
                        >
                          <Icon icon="mdi:lightning-bolt" width="19" />
                        </button>
                      </Show>
                      {arrangeToggle()}
                      <Show when={updates().length || restartNeeded()}>
                        <button
                          type="button"
                          class="rb-top-round"
                          aria-label="Updates"
                          title="Updates"
                          onPointerDown={swallow}
                          onClick={() => openPanel("updates")}
                        >
                          <Icon icon={restartNeeded() && !updates().length ? "mdi:restart-alert" : "mdi:bell-outline"} width="19" />
                          <Show when={updates().length}>
                            <b class="rb-top-badge">{updates().length}</b>
                          </Show>
                        </button>
                      </Show>
                      <button
                        type="button"
                        class="rb-top-round"
                        aria-label="Settings"
                        title="Settings"
                        onPointerDown={swallow}
                        onClick={() => openPanel("setup")}
                      >
                        <Icon icon="mdi:cog-outline" width="19" />
                      </button>
                      <Show when={people().length}>
                        <PersonRow people={people()} haBaseUrl={NO_ADDRESS} onOpen={() => openPanel("people")} />
                      </Show>
                    </div>
                  </div>
                </header>
              </Show>

              <Show
                when={
                  (energyOn() && !!energy.plan()) ||
                  metrics().length ||
                  calendarIds().length ||
                  showTodo() ||
                  players().length ||
                  lights().length ||
                  switches().length ||
                  openings().length ||
                  locks().length ||
                  !!plex() ||
                  !!wasteId() ||
                  teams().length ||
                  covers().length ||
                  machines().length ||
                  vacuums().length ||
                  climates().length ||
                  hasNetwork() ||
                  hasCluster() ||
                  hasNas() ||
                  monitors().length > 0 ||
                  routes().length > 0 ||
                  (arranging() && offBoard().length > 0)
                }
                fallback={
                  <>
                    <div class="rb-empty">
                      <Icon icon="mdi:gauge-empty" width="30" />
                      <span>
                        {offBoard().length
                          ? "Everything here is switched off. Arrange and the settings bring it back."
                          : current()?.area
                          ? "This area has no sensors the board can chart yet."
                          : "Pick an area for this room in settings."}
                      </span>
                    </div>
                    {/* The bar along the foot on a phone even here: without
                        it an empty room is one you cannot leave. */}
                    <Show when={narrow()}>
                      <div class="rb-panel-body rb-panel-body--bare">
                        <PhoneNav />
                      </div>
                    </Show>
                  </>
                }
              >
                <div
                  class="rb-panel-body"
                  style={{
                    /* How tall the dock at a phone's foot is, so the tiles
                       can scroll clear of it: the activity line, and a row
                       for each of the match, the player and the updates. */
                    "--rb-dock-h": nowPage() ? "10.2rem" : "4.9rem",
                  }}
                >
                <Show when={arranging() && offBoard().length}>
                  <div class="rb-removed" onPointerDown={swallow}>
                    <div class="rb-removed-head">
                      <Icon icon="mdi:eye-off-outline" width="15" />
                      <span>Off the board</span>
                      <small>Tap one to put it back</small>
                    </div>
                    <div class="rb-removed-list">
                      <For each={offListed()}>
                        {(key) => (
                          <button type="button" class="rb-restore" title={`Put ${cardName(key)} back`} onClick={() => restoreCard(key)}>
                            <Icon icon={cardIcon(key)} width="16" />
                            <span>{cardName(key)}</span>
                            <Icon icon="mdi:plus" width="15" class="rb-restore-add" />
                          </button>
                        )}
                      </For>
                      <Show when={offBoard().length > offListed().length}>
                        <button type="button" class="rb-restore" onClick={() => setAllOff(true)}>
                          <span>{offBoard().length - offListed().length} more</span>
                          <Icon icon="mdi:chevron-down" width="15" class="rb-restore-add" />
                        </button>
                      </Show>
                    </div>
                  </div>
                </Show>
                <div
                  class="rb-grid"
                  ref={setGridEl}
                  data-arranging={arranging()}
                  data-energy={energyOn()}
                  onClick={(event) => {
                    /* A tap on the tiles' empty top, over the picture: handed
                       on to the button under it there (styles.css). */
                    if (!narrow() || event.target !== event.currentTarget) return;
                    const root = event.currentTarget.getRootNode() as ShadowRoot | Document;
                    const under = root
                      .elementsFromPoint(event.clientX, event.clientY)
                      .find((el) => !el.closest(".rb-panel"));
                    under?.closest<HTMLElement>("button, a, [role='button']")?.click();
                  }}
                >
                  <Show when={energyOn() && energy.plan()}>
                    {(plan) => (
                      <div class="rb-en-page">
                        <Guard name="Energy">
                          <EnergyPanel plan={plan()} live={energy.live() ?? {}} house={false} />
                        </Guard>
                      </div>
                    )}
                  </Show>
                  <Show when={calendarIds().length}>
                    <Guard name="Agenda"><CalendarCard
                      ids={calendarIds()}
                      onOpen={() => openPanel("calendar")}
                    /></Guard>
                  </Show>
                  <Show when={showTodo()}>
                    <Guard name="To-do"><TodoCard
                      ids={todoIds()}
                      house={todoAll()}
                      onOpen={(adding) => {
                        setTodoAdding(adding === true);
                        openPanel("todo");
                      }}
                    /></Guard>
                  </Show>

                  {/* Not on a phone when it is the room's temperature: at
                      one column the big reading and its chart cost a screen
                      to say a number the chip on the photo already says. Any
                      other hero — humidity, CO₂, a power draw — stays, since
                      nothing else on a narrow board would report it. */}
                  <Show when={hero() && !(narrow() && heroTemp())}>
                    <Guard name="Reading"><HeroMetric entity={hero()!} hours={props.config.historyHours ?? 6} /></Guard>
                  </Show>

                  <Show when={players().length && (playing() || !plex()) && !homeDock()}>
                    <Guard name="Media"><MediaTile
                      players={cardPlayers()}
                      haBaseUrl={NO_ADDRESS}
                      artworkProxy={NO_ADDRESS}
                      chosen={chosenPlayer()}
                      onSelect={setChosenPlayer}
                      onOpen={() => openPanel("media")}
                    /></Guard>
                  </Show>

                  <Show when={lights().length}>
                    <Guard name="Lights"><LightCard lights={lights()} onOpen={() => openPanel("lights")} /></Guard>
                  </Show>

                  <Keyed each={machines()} by={(machine) => machine.key}>
                    {(machine) => (
                      <Guard name="Appliance"><ApplianceCard machine={machine} onOpen={() => openPanel("appliance")} /></Guard>
                    )}
                  </Keyed>

                  <Show when={routes().length}>
                    <Guard name="Routes"><RoutesSummary routes={routes()} lead={props.config.routeLead || undefined} days={props.config.routeDays ?? []} onOpen={(route) => { setRouteFocus(route?.key); openPanel("routes"); }} /></Guard>
                  </Show>

                  <Show when={covers().length}>
                    <Guard name="Covers">
                      <CoverCard covers={covers()} onOpen={() => openPanel("covers")} />
                    </Guard>
                  </Show>

                  <Show when={wasteId()}>
                    <Guard name="Waste"><WasteCard entityId={wasteId()} onOpen={() => openPanel("waste")} /></Guard>
                  </Show>

                  {/* Keyed on the sensor: a loop over its state objects rebuilt
                      the card, crests and all, on every update. */}
                  <Keyed each={teams()}>
                    {(team) => (
                      <Guard name="Match">
                        <SportCard
                          entity={team}
                          proxy={NO_ADDRESS}
                          haBase={NO_ADDRESS}
                          onOpen={openFor(team)}
                        />
                      </Guard>
                    )}
                  </Keyed>

                  <Show when={plex()}>
                    <Guard name="Recently added">
                      <PlexCard
                        entity={plex()!}
                        items={plexItems()}
                        continueList={plexContinueList()}
                        onContinue={(item) => {
                          setPlexPick(item);
                          openPanel("plex");
                        }}
                        onOpen={() => {
                          setPlexPick(undefined);
                          openPanel("plex");
                        }}
                      />
                    </Guard>
                  </Show>

                  <Show when={locks().length}>
                    <Guard name="Locks">
                      <LockCard locks={locks()} onOpen={() => openPanel("locks")} />
                    </Guard>
                  </Show>

                  <Show when={openings().length}>
                    <Guard name="Openings">
                      <OpeningsCard
                        openings={openings()}
                        onOpen={() => openPanel("openings")}
                      />
                    </Guard>
                  </Show>

                  <Show when={switches().length}>
                    <Guard name="Switches"><SwitchCard switches={switches()} onOpen={() => openPanel("switches")} /></Guard>
                  </Show>

                  <Show when={climates().length}>
                    <Guard name="Climate"><ClimateCard climate={climates()[0]!} onOpen={() => openPanel("climate")} /></Guard>
                  </Show>

                  <Show when={vacuums().length}>
                    {/* No map on the card: it keeps the robot, and the map is
                        a swipe away in the vacuum's overlay. */}
                    <Guard name="Vacuum"><VacuumCard
                      vacuum={vacuums()[0]!}
                      onOpen={() => openPanel("vacuum")}
                    /></Guard>
                  </Show>

                  <Show when={cameras().length}>
                    <Guard name="Cameras"><CameraCard
                      cameras={cameras()}
                      activeId={chosenCamera()}
                      onSelect={setChosenCamera}
                      onOpen={() => openPanel("camera")}
                    /></Guard>
                  </Show>

                  <Show when={serversInOne() && (hasNetwork() || hasCluster() || hasNas() || monitors().length)}>
                    <Guard name="Servers">
                      <ServersCard
                        network={hasNetwork() ? network() : undefined}
                        pings={unifiPings()}
                        cluster={hasCluster() ? cluster() : undefined}
                        monitors={monitors()}
                        nas={hasNas() ? nasList() : []}
                        nasDue={serverKinds().has("synology_dsm")}
                        onNetwork={() => openPanel("unifi")}
                        onCluster={() => openPanel("proxmox")}
                        onMonitors={() => openUptime(null)}
                        onNas={() => openPanel("synology")}
                      />
                    </Guard>
                  </Show>

                  <Show when={hasNetwork() && !serversInOne()}>
                    <Guard name="Network">
                      <UnifiCard network={network()} pings={unifiPings()} onOpen={() => openPanel("unifi")} />
                    </Guard>
                  </Show>

                  <Show when={hasCluster() && !serversInOne()}>
                    <Guard name="Proxmox">
                      <ProxmoxCard cluster={cluster()} onOpen={() => openPanel("proxmox")} />
                    </Guard>
                  </Show>

                  <Show when={hasNas() && !serversInOne()}>
                    <Guard name="Synology">
                      <SynologyCard list={nasList()} onOpen={() => openPanel("synology")} />
                    </Guard>
                  </Show>

                  <Show when={monitors().length && !serverRoom()}>
                    <Guard name="Uptime">
                      <UptimeCard monitors={monitors()} groups={uptimeGroups()} onOpen={openUptime} />
                    </Guard>
                  </Show>

                  <Keyed each={rest()}>
                    {(entity) => (
                      <Metric entity={entity} hours={props.config.historyHours ?? 6} />
                    )}
                  </Keyed>
                </div>

                {/* The room's feed, fixed down the right-hand side rather than
                    taking a turn among the tiles: it is a column of things
                    happening, and a square tile could only ever show three.
                    On a phone the two columns become one, and the feed would
                    be a second scrolling list underneath the first — so there
                    it is a bar along the foot instead, and opens from it. */}
                <Show
                  when={serverRoom() && monitors().length}
                  fallback={
                    <Show when={!narrow()} fallback={
                      <PhoneNav />
                    }>
                      <Guard name="Activity"><ActivityCard entities={entities()} onOpen={() => openPanel("activity")} /></Guard>
                    </Show>
                  }
                >
                  {/* The server room: Uptime Kuma in the feed's place — and on a
                      phone, as the feed is there, a bar along the foot. */}
                  <Show
                    when={!narrow()}
                    fallback={
                      <PhoneNav uptime />
                    }
                  >
                    <Guard name="Uptime">
                      <UptimeCard monitors={monitors()} groups={uptimeGroups()} onOpen={openUptime} side />
                    </Guard>
                  </Show>
                </Show>
                </div>
              </Show>

              {/* The panel, over the board. */}
              <Show when={panel()}>
                <div class="rb-overlay" onPointerDown={swallow}>
                  <button type="button" class="rb-overlay-scrim" tabIndex={-1} aria-label="Close" onClick={closePanel} />

                  <section class="rb-sheet" data-panel={panel()}>
                    <header class="rb-sheet-head">
                      <button
                        class="rb-sheet-back"
                        aria-label={sheetNav() ? `Back to ${sheetNav()!.from}` : "Back to the board"}
                        onClick={sheetBack}
                      >
                        <Icon icon="mdi:arrow-left" width="18" />
                      </button>
                      <Show
                        when={sheetNav()}
                        fallback={<h2 class="rb-sheet-title rb-truncate">{PANEL_TITLES[panel()!]}</h2>}
                      >
                        {(nav) => (
                          <div class="rb-sheet-titles">
                            <button type="button" class="rb-sheet-from rb-truncate" onClick={sheetBack}>
                              {nav().from}
                            </button>
                            <h2 class="rb-sheet-title rb-sheet-title--page rb-truncate">{nav().title}</h2>
                          </div>
                        )}
                      </Show>
                    </header>

                    <div class="rb-sheet-body">
                      <ErrorBoundary
                        fallback={(error, reset) => (
                          <div class="rb-panel-error">
                            <Icon icon="mdi:alert-circle-outline" width="22" />
                            <p>{errorMessage(error)}</p>
                            <button class="rb-error-retry" onClick={reset}>
                              <Icon icon="mdi:refresh" width="14" />
                              <span>Try again</span>
                            </button>
                          </div>
                        )}
                      >
                      <Show when={panel() === "media" && players().length}>
                        <MediaPanels
                          player={activePlayer}
                          rooms={players}
                          players={players}
                          artwork={activeArtwork}
                          activeId={activePlayer()?.id ?? ""}
                          onSelectPlayer={setChosenPlayer}
                          musicAssistant={props.config.musicAssistant !== false}
                          lookupArtwork={false}
                          configEntryId={maEntry()}
                          artworkProxy={NO_ADDRESS}
                          haBaseUrl={NO_ADDRESS}
                          remoteProfiles={props.config.remoteProfiles ?? []}
                          remoteHoldRepeats={props.config.remoteHoldRepeats !== false}
                          boardRemote
                          board
                        />
                      </Show>

                      <Show when={panel() === "lights" && lights().length}>
                        <LightPanel lights={lights()} scenes={scenes()} narrow={narrow()} />
                      </Show>

                      <Show when={panel() === "appliance" && panelMachines().length}>
                        <AppliancePanel machines={panelMachines()} />
                      </Show>

                      <Show when={panel() === "routes" && routes().length}>
                        <Show
                          when={routeCard()}
                          fallback={
                            <RouteDetail
                              routes={routes()}
                              start={routeFocus()}
                              zones={zones()}
                              places={props.config.routePlaces ?? []}
                              roads={props.config.routeRoads === true}
                              days={props.config.routeDays ?? []}
                            />
                          }
                        >
                          {(card) => <LovelaceCard config={card()} transparent />}
                        </Show>
                        <Show when={props.config.routeDetails === true}>
                          <RoutesPanel
                            routes={routes()}
                            zones={zones()}
                            places={props.config.routePlaces ?? []}
                            roads={props.config.routeRoads === true}
                          />
                        </Show>
                      </Show>

                      <Show when={panel() === "calendar" && calendarIds().length}>
                        <CalendarPanel ids={calendarIds()} />
                      </Show>

                      <Show when={panel() === "todo" && todoIds().length}>
                        <TodoPanel ids={todoIds()} house={todoAll()} adding={todoAdding()} />
                      </Show>

                      <Show when={panel() === "weather" && weathers().length}>
                        <WeatherPanel
                          entityId={weathers()[0]?.id ?? ""}
                          title={area()?.name ?? ""}
                          hideNow={narrow()}
                          /* Warnings and pollen are read off the area's own
                             sensors. The unfiltered list on purpose: these are
                             readings the panel quotes rather than cards the
                             menu tidies, so hiding a sensor from the board
                             should not take its warning away. */
                          entities={allEntities()}
                        />
                      </Show>

                      <Show when={panel() === "covers" && covers().length}>
                        <CoverPanel covers={covers()} />
                      </Show>

                      <Show when={panel() === "tennis" && openTeam()}>
                        {(team) => <TennisPanel entity={team()} />}
                      </Show>

                      <Show when={panel() === "basketball" && openTeam()}>
                        {(team) => <BasketballPanel entity={team()} />}
                      </Show>

                      <Show when={panel() === "match" && openTeam()}>
                        {(team) => (
                          <MatchPanel entity={team()} proxy={NO_ADDRESS} />
                        )}
                      </Show>

                      <Show when={panel() === "waste" && !!wasteId()}>
                        <WastePanel entityId={wasteId()} />
                      </Show>

                      <Show when={panel() === "plex" && plex()}>
                        <PlexPanel
                          onNav={setSheetNav}
                          continueList={plexContinueList()}
                          pick={plexPick()}
                          entity={plex()!}
                          items={plexItems()}
                          screens={plexScreens()}
                          plex={plexConn()}
                          nowPlaying={plexPlayers().filter((player) => player.state === "playing" || player.state === "paused")}
                          nowPlayingNote={plexSessionNote()}
                          tmdbApiKey={props.config.tmdbApiKey}
                          language={hass().locale?.language ?? hass().language ?? "en"}
                        />
                      </Show>

                      <Show when={panel() === "locks" && locks().length}>
                        <LockPanel locks={locks()} />
                      </Show>

                      <Show when={panel() === "openings" && openings().length}>
                        <OpeningsPanel openings={openings()} />
                      </Show>

                      <Show when={panel() === "switches" && switches().length}>
                        <SwitchPanel switches={switches()} />
                      </Show>

                      <Show when={panel() === "vacuum" && vacuums().length}>
                        <VacuumPanel
                          vacuums={vacuums()}
                          mapEntityId={vacuumMap()}
                          rooms={props.config.vacuumRooms ?? []}
                          sensorIds={props.config.vacuumSensors ?? []}
                        />
                      </Show>

                      <Show when={panel() === "unifi" && hasNetwork()}>
                        <UnifiBoardPanel network={network()} pings={unifiPings()} />
                      </Show>

                      <Show when={panel() === "synology" && hasNas()}>
                        <SynologyPanel list={nasList()} />
                      </Show>

                      <Show when={panel() === "proxmox" && hasCluster()}>
                        <ProxmoxBoardPanel cluster={cluster()} />
                      </Show>

                      <Show when={panel() === "uptime" && monitors().length}>
                        <UptimeBoardPanel monitors={monitors()} groups={uptimeGroups()} open={uptimeOpen()} />
                      </Show>

                      <Show when={panel() === "people" && people().length}>
                        <div class="rb-people-stack">
                          <PeoplePanel
                            people={people()}
                            haBaseUrl={NO_ADDRESS}
                            home={homeCoord()}
                          />
                        </div>
                      </Show>

                      <Show when={panel() === "updates"}>
                        <UpdatesPanel updates={updates()} restart={props.config.updates === false ? [] : restartFor()} />
                      </Show>

                      <Show when={panel() === "activity"}>
                        <ActivityPanel entities={entities()} />
                      </Show>

                      <Show when={panel() === "camera" && cameras().length}>
                        <CameraPanel
                          cameras={cameras()}
                          activeId={chosenCamera()}
                          onSelect={setChosenCamera}
                          clipsFolder={props.config.cameraClips}
                        />
                      </Show>

                      <Show when={panel() === "setup"}>
                        <SettingsPanel config={props.config as unknown as Record<string, unknown>} room={current()?.label || area()?.name || "this room"}>
                          <SetupPanel
                            /* A route's sensors are on the Routes card, which
                               has a switch of its own. */
                            entities={setupEntities().filter((entity) => !routeIds().has(entity.id))}
                            onCards={applianceSensors()}
                            off={offIds()}
                            cards={houseCards()}
                            onSwitch={switchShown}
                          />
                        </SettingsPanel>
                      </Show>

                      <Show when={panel() === "climate" && climates().length}>
                        <ClimatePanel
                          climate={climates()[0]!}
                          historyEntityId={temperatureSensor()}
                          historyHours={props.config.historyHours ?? 6}
                        />
                      </Show>
                      </ErrorBoundary>
                    </div>
                  </section>
                </div>
              </Show>
            </section>

          </div>
        </Widget.Content>
      </Widget>

      <WidgetDialog
        {...widgetDialogProps}
        {...dialog.dialogProps}
        title={name()}
        maxWidth="lg"
        configSchema={configSchema}
        config={props.config}
        onConfigSave={(config) => {
          ctx.updateConfig(config);
          dialog.setShowDialog(false);
        }}
      />
    </>
  );
}

export default defineWidget<Config>({
  manifest: {
    name: "Room Board",
    description: "A tablet board: the room on the left, everything it measures on the right",
    icon: "mdi:view-dashboard-outline",
    minSize: { w: 4, h: 3 },
    /* Room to take a whole tablet or a wall display: the board scales its own
       columns with the space it is given rather than multiplying them, so a
       bigger card is the same board drawn larger. */
    maxSize: { w: 24, h: 16 },
    defaultSize: { w: 8, h: 4 },
    examples: [
      {
        /* The hub's thumbnail is this example rendered against its demo home,
           so it names the demo's own areas. With no rooms the board had nothing
           to build from and the preview came out as an empty frame. Living
           Room leads because the demo fills it — lights, readings, media,
           climate — and the other two give the room picker somewhere to go. */
        label: "Lounge",
        /* Larger than the default placement on purpose: at 8×4 the thumbnail
           showed one reading and the activity feed, and the cards that make
           this a board rather than a sensor tile were all below the fold. */
        size: { w: 12, h: 6 },
        config: {
          title: "",
          subtitle: "My Home",
          clock: "24h",
          clockStyle: "bold",
          rooms: [
            { kind: "room", label: "Living Room", icon: "mdi:sofa", area: "living_room" },
            { kind: "room", label: "Bedroom", icon: "mdi:bed", area: "bedroom" },
            { kind: "room", label: "Kitchen", icon: "mdi:silverware-fork-knife", area: "kitchen" },
          ],
          musicAssistant: true,
          remoteProfiles: [],
          remoteHoldRepeats: true,
          hidden: [],
          layout: [],
          people: [],
          vacuumMapImage: [],
          vacuumMapCamera: [],
          vacuumRooms: [],
          vacuumSensors: [],
          historyHours: 6,
          maxCards: 5,
        },
      },
    ],
    configVersion: 19,
    sdkVersion: "^1.14.3",
  },
  configSchema,
  /**
   * Nothing to do: the host parses a saved config in zod's strip mode, so the
   * keys of settings that have since been retired are dropped on the way in
   * and everything still in the schema comes through untouched.
   */
  migrate: (config) => config,
  component: RoomBoardWidget,
});
