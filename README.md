# Room Board

A Home Assistant card for a room at a glance: its photo and a clock on one side, and on the other everything the room measures and controls — climate with its history, lights, blinds, switches, media, the vacuum, locks, cameras, the calendar, to-do lists, the weather and what changed last. Made for a wall tablet, and just as much at home on a desktop browser and a phone.

> **Status: early.** Room Board started as a widget for the GlassHome dashboard and now runs as a Home Assistant card. The board itself is the same; the card around it is new. Expect rough edges, and please open an issue when something looks or behaves wrong.

## Requirements

- Home Assistant 2024.1 or newer
- Areas set up in Home Assistant, with your devices in them: the board shows a room by its area

## Install

### HACS

1. HACS → three-dot menu → **Custom repositories**
2. Add `https://github.com/schmierlappe/ha-room-board`, category **Dashboard**
3. Find **Room Board** in HACS and install it
4. Hard-refresh your browser

### Manual

Copy `dist/room-board-card.js` to `/config/www/community/ha-room-board/`, then add the resource under Settings → Dashboards → three-dot menu → **Resources**:

```
/local/community/ha-room-board/room-board-card.js
```

as a **JavaScript module**.

## Set up a board

The board wants the whole screen. Give it a dashboard of its own with one view of type **Panel**:

1. Settings → Dashboards → **Add dashboard** → *New dashboard from scratch*, e.g. "Room Board"
2. Open it, three-dot menu → **Edit dashboard** → three-dot menu → **Raw configuration editor**
3. Paste, and change the areas to yours:

```yaml
views:
  - title: Room Board
    type: panel
    cards:
      - type: custom:room-board-card
        rooms:
          - kind: room
            area: living_room
            label: Living Room
            icon: mdi:sofa
          - kind: room
            area: kitchen
            label: Kitchen
            icon: mdi:silverware-fork-knife
```

To open it straight away on a device — the tablet on the wall, your phone — pick it under your profile → **Browser settings** → **Dashboard**.

### Full screen on a tablet or phone

The board fills the screen below whatever Home Assistant shows above it. For the whole screen:

- **Home Assistant's sidebar and header:** install [kiosk-mode](https://github.com/NemesisRE/kiosk-mode) from HACS (category Dashboard) and add to the top of the board's dashboard (Raw configuration editor):

  ```yaml
  kiosk_mode:
    kiosk: true
  ```

  To keep them on the desktop and hide them only on the tablet, use `hide_sidebar` / `hide_header` in kiosk-mode's per-user or per-entity settings instead, or open the dashboard with `?kiosk` in its address on the tablet. To reach Home Assistant from there, swipe in from the left edge of the board: the sidebar slides in over it, and goes again with a tap beside it. On Android, start a finger's width in from the edge, as the edge itself is the phone's own "back". Without a touch screen, add `?disable_km` to the address.
- **Android's status and navigation bars:** in the Home Assistant Companion app, Settings → Companion app → turn on **Full screen** (it may sit under *Other settings*, depending on the app's version).

When the page loads, the board comes in once it knows the screen's size and its saved layout: the photo fades in and the cards rise into place from the top. A card that takes longer to load fades in later, and the others glide aside for it. With simple graphics, or the device set to reduce motion, everything is simply there.

### Portrait screens

On a screen taller than it is wide — a wall display such as the Shelly Wall Display, or a tablet stood upright — the board lays itself out as on a phone: the room's photo across the top, the cards below it, as many columns as keep each tile about a phone's size (three or four), and the activity at the foot. Landscape screens keep the side-by-side layout.

On a phone (and a portrait screen) a navigation bar runs along the foot, as in an app: a pill of icons, set in from the edges in line with the player above it (the open one on a tinted square) with **the room you're in**, as a coloured chip (tap it for every room as a card: its photo or a colour of its own, its temperature and humidity, a green dot when somebody is there, and what's going on in it; the room you're in is ringed; every room shows at once, in more columns and shorter cards the more there are; swipe the sheet down to close it), **Activity** (**Uptime** in the server room), the **washer or dryer** while one runs (drawn with its drum turning — the washer's rocking with water in it, the dryer's tumbling — ringed by its progress, green when done; its overlay, **Laundry**, shows only the machines that are running or waiting to be emptied — the machine, its programme, the minutes left large and a bar to the time it will be ready, or "Ready to unload" with the button to mark it emptied, and with nothing running a short line per machine; Home no longer repeats it as a card, and on a tablet it is the pill beside Arrange there too), **Updates** when some wait (with how many) and **Edit**, for what the room shows. On top of it, in the same bar, is what's on now: the Home room's player (its cover, the device it plays on as a chip over the title, play/pause, its progress drawn on the line between it and the items) and, on game day, the match with its score (the line turns red while it's live). With both, dots show there are two: swipe sideways or tap the dots to switch. When nothing is playing, the bar holds just the items. The cards sit over the foot of the picture, which fades into the dashboard (no sheet or heading; Arrange is the round key at the picture's lower right). At the top of the picture, who is home (faces, name and where they are; tap for everyone) with the temperature opposite; the room's name and the date sit at the picture's foot, beside Arrange; Home's sky is as tall as the other rooms' pictures, with the weather centred in it as a weather app shows it (the room and the day, the place, the temperature large, the condition with today's high and low). As you scroll the tiles the header gives way, down to a strip — the name and date over the picture, or on Home the place with the temperature and condition — and the tiles get the room; it comes back as you scroll up — no clock, the phone's status bar shows the time.

### The weather in the header

A room whose area has a `weather` entity (usually Home) shows the weather where the photo would be: the sky for the hour and the condition, alive the way a phone's weather app is: rain at three depths leaning with the actual wind and splashing, snow swaying as it falls, forked lightning that lights the clouds, twinkling stars with the odd shooting star, gusts on a windy day and the sun's glare, under a drifting deck of soft, natural-looking cloud (white over blue on a cloudy day, grey in rain, dim at night). With reduced motion it is a still picture. Over it are the clock and date, the place (the weather entity's name, e.g. your town), the temperature now with the condition and today's high and low, and what it feels like, the humidity, the wind and the chance of rain. On a tablet the cards have a dashboard's heading: the rooms as tabs along the top, "Overview" large and light with the date and time, an updates bell, the room's settings and who is home at the right, and the running washer and Arrange as pills under them. The picture takes about a third of the width; it shows no clock (the heading has the date and time): a photo carries the room's name, and Home's sky the weather at its top left — the place, the temperature large, the condition with today's high and low on one line — and at its foot the figures (feels like, humidity, wind, rain today) as one frosted, labelled panel, with the guest Wi-Fi code under it. A tap on it opens the full forecast. The rooms are the heading's tabs, so the picture has no room menu. Tap the weather for the full forecast. The weather is no longer a card of its own. On a phone the Overview line also drops its entity count and Arrange shows just its icon, and the calendar card leaves out the date block (the header has the date) and starts with what's coming.

### Arranging cards

**Arrange** in the Overview line lets you move cards, remove them, and pick a size for each. A card you remove is the same as switching off what it shows under **Settings → Room**, and the other way round: a card with everything on it switched off there waits in Arrange's "Off the board" row, and either place brings it back. Cards made of the whole house (Servers, Network, Proxmox, Synology, Routes, To-do) have a switch of their own there. Drag a card onto another to put it there: with a mouse just drag it, on a touch screen hold it for a moment and then drag (a quick swipe still scrolls). The arrows move a card one place at a time. Sizes:

- **Small** (1×1), **Wide** (2×1), **Tall** (1×2), **Big** (2×2).
- **16:9** (3×2): bigger than the big square, in a picture's shape. Good for the player, a camera, the weather or the reading that matters most.

Phones don't offer 16:9 (on two columns it would only be the big square again); a card set to 16:9 on a wider screen shows as Big there. Phones (and portrait screens) also get **Half** (½ tile): one column wide and half a tile high, so two stack in the space of one small tile — every card type shows its icon, its name, one line of status and its switch or reading; the media card becomes a strip with the cover, the title, play and the volume.

### A layout for each screen

Each screen keeps its own layout: arrange or hide cards on your phone and the tablet and wall display stay as they are. A screen you haven't changed shows the shared layout (on a board from before this, the layout you already had). The ☰ menu says which one a screen is showing, and once it has its own:

- **Use for new:** screens that haven't been changed yet start from this layout.
- **Reset:** forget this screen's layout and go back to the shared one.

Each is kept in Home Assistant under your user, and the screen is recognised by its browser. Clearing the browser's or the Companion app's data makes it a new screen, which starts from the shared layout. Set `layout_per_device: false` for one layout on every screen, as before.

### Match bar on game day

A team you follow with TeamTracker has a card in the room its sensor is in. At the small size it is a scoreboard: a row for each team with its crest, short name (KSC) and score (in tennis, the sets too), the minute or result in the corner, and before the match the day and kick-off. Half a tile on a phone is the same scoreboard, shorter. Tennis players go by surname, with their flag.

On a phone, on the day a team you follow with [TeamTracker](https://github.com/vasqued2/ha-teamtracker) plays, the match is in the navigation bar at the foot of the screen in every room. It shows the kick-off time before the match, the live score and minute during it (the score flashes when a goal goes in), and the result afterwards until midnight. Tap it for the matchday, table and news. If two teams play on the same day, a live match comes first. Set `matchBar: false` to leave it out.

### TV channel logos

A receiver's channels (a Vu+ or any Enigma2 box) show their logos in the favourites, the remote's channel list and on the player while a channel is on. They come from the [picons project](https://github.com/picons/picons) in a separate file, `room-board-picons.js` (GPL-3.0), that HACS installs beside the card and that is loaded only when a channel is shown. Where it is missing beside the card, the card loads the same file for its version from this repository through jsDelivr. Channels without a picon keep a logo or their name on the channel's colour. See `picons/README.md` to add more.

### Guest Wi-Fi on a tablet or desktop

On a tablet or a desktop (the picture beside the cards), the guest Wi-Fi's QR code sits at the foot of the picture, under the weather's figures on Home, with the network's name. Guests scan it with their phone to join; a tap makes it bigger. It uses UniFi's guest QR code image (`image.…_guest_qr_code`) by itself; pick another image with `wifiQr`, or turn it off with `wifiQrShow: false`. Phones and desktops don't show it.

### To-do lists

Every `todo` list in Home Assistant (its own lists, Bring!, Mealie, Todoist and so on) shares one **To-do** card. It shows one list at a time with its open items: tap a circle to tick one off (the arrow that appears takes it back), **+** to add one, and a chip to change list on a tile tall enough for them. Lists with nothing on them wait in the overlay, which has every list in full. Where an integration starts every list with the same words, such as an account name, the card leaves them out.

The card is on Home, in rooms with a calendar, and in a room whose area holds a list. Which lists it shows is under **Settings → Room → Lists**, for the whole board.

### Updates

When Home Assistant has updates waiting (Home Assistant itself, add-ons, HACS, integrations, device firmware), an **Updates** button with their number appears in the Overview line beside Arrange. On a phone it's a row in the bar at the foot, above the activity line, naming what is waiting. Either opens a list with each one's installed and new version, its release notes ("What's new"), and an **Update** button. Updates that can make a backup first (Home Assistant and its add-ons) do so unless you switch it off for that one. **Skip** hides that version, and **Update all** installs every one. Update, Update all and Skip each need a second tap. A running install shows its progress. Set `updates: false` to leave it out.

### Network, servers and monitors

In a room with *server* in its name, a house with at least two of UniFi, Proxmox VE, Uptime Kuma and Synology gets them in one **Servers** card: a monitoring dashboard with whether all is well or what needs a look, the main figures, the day's traffic (or latency, where only a speed test gives the rates), every node's CPU and memory, a cell for every monitor, every Synology NAS with its drives, fullest volume and load, the storages and what is worth knowing. Tap a panel for its overlay, or the headline for the one in most trouble. **Arrange** has a *Dashboard* size for it; smaller, it is a row each. It stands in for the separate Network, Proxmox and Synology cards below; to have those instead, take the Servers card off with **Arrange**.

Otherwise four cards appear by themselves where they belong:

- **Network (UniFi):** in a room whose area holds UniFi devices, or whose name says *server*, *rack*, *network* or *unifi*. The gateway's throughput (or your speed test's), its load, clients and latency; tap for every device and Wi-Fi network.
- **Proxmox:** in a room whose area holds Proxmox VE devices, or whose name says *server*, *rack* or *proxmox*. The nodes and their guests; tap for the whole cluster.
- **Uptime Kuma:** the monitors in the room's area. A room with *server* in its name shows every monitor in the house in the activity column (on a phone, as a bar at the foot), the trouble first; tap for all of them, grouped by their Uptime Kuma tags.

- **Synology:** in a room whose area holds a Synology NAS, or whose name says *server*, *rack*, *nas* or *storage*. Each NAS as a small front panel: its drive bays with a light each, its volume's fill and its load; tap for the volumes, every drive's temperature and health, and Restart, Shut down and the fan mode.

They use Home Assistant's own [UniFi Network](https://www.home-assistant.io/integrations/unifi/), [Proxmox VE](https://www.home-assistant.io/integrations/proxmoxve/), [Uptime Kuma](https://www.home-assistant.io/integrations/uptime_kuma/) and [Synology DSM](https://www.home-assistant.io/integrations/synology_dsm/) integrations; nothing to configure on the card.

### Settings on the board

The cog (on a phone, **Settings** in the bar at the foot) opens the board's settings. Everything takes effect as you touch it:

- **Look:** dark, light or automatic; eight themes and your Home Assistant theme; and themes of your own. **Create a theme** starts from the one you have: pick an accent and the glows and backgrounds follow, or set each colour, the strength of the glow and how clear the glass is. Any theme works by day and by night, with colours kept readable in both. A look is saved for your Home Assistant user, or for **only this screen**.
- **Room:** what this room shows.
- **Board:** the clock and its style, how far back the charts reach, how many readings a room shows, and what appears on the board. These go over the card's YAML until you choose **Back to the YAML**.
- **Screen:** simple graphics for a slow wall display, and this screen's own layout.

## Options

| Option | Default | What it does |
| --- | --- | --- |
| `rooms` | `[]` | The rooms, each `kind: room` with an `area` (its area id), and optionally `label`, `icon` and `image` (a photo, e.g. `/local/rooms/living.jpg`; without one, the area's own picture from Home Assistant is used). The room picker at the foot of the photo switches between them (on a phone, the rooms button at the left of the bar at the foot). |
| `subtitle` | `My Home` | A line under the room's name. |
| `clock` | `24h` | `24h`, `12h` or `off`: the clock on the photo. |
| `clockStyle` | `bold` | `bold`, `thin`, `hairline`, `mono`, `frosted` or `gradient`: how the digits look. |
| `people` | `[]` | `person` entities shown on the board. |
| `historyHours` | `6` | How many hours the charts show. |
| `maxCards` | `5` | How many readings the board shows before it folds the rest. |
| `musicAssistant` | `true` | Music Assistant's search, queue and library in the media popup. |
| `remoteProfiles[].card` | | Per remote profile, optional: your own remote instead of the board's pad. Any Lovelace card as YAML, or a list of cards shown stacked, e.g. the `cards:` of a Bubble Card pop-up with a `custom:bubble-card` media player and a `custom:android-tv-card`. The card is shown on the overlay's background and gets every state change; the profile still names the TV for Plex, its power and its activities. |
| `remoteProfiles[].tvProfile` | | For an Apple TV profile (`kind: remote` with the Apple TV integration's remote): the name of the profile of the TV it is plugged into, e.g. `MiTV`. **Watch on** then wakes the Apple TV, switches that TV on (its Android TV Remote, or its ADB player) and to `tvInput`, opens Plezy and plays the item through Plex once Plezy shows up as a Plex player. |
| `remoteProfiles[].tvInput` | | With `tvProfile`: the TV's input the Apple TV is on, `HDMI 1` to `HDMI 4`. Sent as the TV's HDMI input key, by ADB where the TV has an ADB player. |
| `remoteProfiles[].tvActivity` | | Per remote profile: the Harmony activity that **TV on** (in Recently added → Watch on a TV) starts for that device. Empty: the activity named like the device on the profile's `activityHub` ("NvidaShield" for a Shield, "Fire TV sehen" for a Fire TV); with no hub, the profile's ADB (androidtv) player is switched on. Play switches a TV that is off on first. |
| `activityIcons` | `[]` | Icons for Harmony activities in the remote, as `Name=icon` (any Home Assistant icon, e.g. `Fernsehen=mdi:television-guide`, `Kino=cbi:netflix`, or a flag, `Fernsehen Polnisch=flag:pl`), optionally `=#colour` for the tile. Without one the icon is guessed from the name: brands (Sky, Fire TV, Shield, Netflix, Prime Video, Disney+… — the `cbi:` logos need Custom Brand Icons), a country flag for a language ("Deutsch", "Polnisch", "Polski", "ORF", …), else the kind of thing (TV, music, film, games). Flags: `de`, `pl`, `at`, `ch`, `fr`, `it`, `nl`, `es`, `gb`, `ru`, `ua`. |
| `routePlaces` | `[]` | For the map on each TomTom route in the Routes overlay, places Home Assistant has no zone for, as `Name=latitude,longitude` (e.g. `Wiesloch=49.294,8.698`). A route runs between `zone.home` and the zone (or place) named like the route; "… - return" runs the other way. |
| `nowPlaying` | (auto) | The media player the player at the foot of the board follows: a Universal Media Player whose children are the house's players (e.g. `media_player.currently_playing`). The foot shows it only while it is `playing` (or `on`, as a receiver like a VU+ is on a channel), as its `active_child` — that child's name, cover and controls. Left out: the house's Universal Media Player when there is one, else the room's and the house's players as before. |
| `routeRoads` | `false` | Draw the road on route maps where TomTom has none, from the public OSRM router — which sends both places of each route (rounded to about 100 m) to router.project-osrm.org. For the way home from here it picks the road that takes the motorways Waze names, with their shields (A9, A6) on the map. Off: a dotted arc between them. |
| `routeLead` | | The place the Routes card shows large by default, e.g. `Work`: the way there before noon, home after it. Empty: the worst trip while there is traffic, else the first. |
| `routeDays` | `[]` | Places kept to some weekdays, as `Name=days` (e.g. `Wiesloch=thu`, `Gym=mon,wed,fri`): on the card only on those days, and leading it then. Days: `mon tue wed thu fri sat sun` (or `Mo Di Mi Do Fr Sa So`). |
| (way home) | | Away from home, the Routes card leads with **Home from here**: any Waze Travel Time or Google Travel Time sensor in Home Assistant (with a person or tracker as its origin and `zone.home` as its destination) is shown while it is more than 2 km from home, with the roads it takes. For speed cameras on it, add a TomTom search in **tracker** mode that follows the same person or phone (a radius of a few km): its cameras show around you on the map and in the list. |
| `routeCard` | | The card for the Routes overlay, as YAML, e.g. `routeCard: {type: custom:tomtom-card}`. Without it: the TomTom integration's `tomtom-card` when it is installed, else the routes summary. |
| `routeDetails` | `false` | Under the routes summary in the overlay: each route's map, numbers and last 24 hours (`routePlaces` and `routeRoads` are for those maps). |
| `tmdbApiKey` | | Optional. A free [TMDB](https://www.themoviedb.org/settings/api) API key (v3 key or read access token): a film's page in Recently added then shows its cast, director and tagline. Everything else on the page — plot, rating, genres, trailer, Open in Plex, Play on a TV — works without it. |
| `plexToken` | | Optional. An X-Plex-Token: Recently added becomes a Plex browser for the whole library — every library as a tab, search, every film and show with its seasons and episodes, cast and director from Plex, watched ticks and progress, and Play / Resume on a TV for every item. Anyone who can read this dashboard's settings can read the token; consider the token of a Plex Home user that sees only the libraries it should. The server must allow the dashboard's address — see [Plex from the browser](#plex-from-the-browser). |
| `plexUrl` | from the sensor | The Plex server's address, e.g. `https://plex.example.com`. Found by itself from the Recently added sensor's links. |
| `cameraClips` | `/media/blink` | Where saved camera clips are (e.g. Blink's `blink.save_recent_clips`), one folder per camera named after its entity — `/media/blink/back_entrance` for `camera.back_entrance`. The camera overlay lists them newest first under **Clips** and plays one in place of the still (× goes back to the still). Read through Home Assistant's media browser; a folder inside `/media` is the Local Media source, or give a `media-source://` id. Empty: no clips. |
| `vacuumMapImage` / `vacuumMapCamera` | | The vacuum's map, where it is not found by itself. |
| `vacuumRooms` | `[]` | The vacuum's rooms, for cleaning one. |
| `vacuumSensors` | `[]` | Consumable sensors (filter, brushes) for the vacuum card. |
| `theme` | `aurora` | `aurora`: the board's own look — soft glows of colour drifting behind frosted glass, in dark and light following Home Assistant's dark-mode setting. `forest`: the same look with a green touch — a deep blue-green night (#0C1D28) with emerald, teal and lime glows, and pale mint by day. `home_assistant`: the colours of your Home Assistant theme. Also `ocean`, `sunset`, `rose`, `ember`, `graphite` and `midnight`. A theme chosen in the board's settings goes over this one. |
| `height` | full screen | The board's height, e.g. `800px`. On a panel view it fills the screen. |
| `performance` | `auto` | `auto` switches to a light mode on a Shelly Wall Display and other weak Android screens: no blur behind the glass, the glows and the sky standing still, nothing animating, otherwise the same board. `lite` always uses it, `full` never. Adding `?rb_lite=1` (or `0`) to the dashboard's address overrides it, for a test. |
| `wifiQr` | auto | The image entity with the Wi-Fi QR code; empty finds UniFi's guest QR code. |
| `wifiQrShow` | `true` | Show the Wi-Fi QR code on a tablet or a desktop. |
| `matchBar` | `true` | On a phone, a TeamTracker team's match docked at the foot on game day, with the live score. |
| `updates` | `true` | An Updates button beside Arrange (on a phone, a row in the bar at the foot) when updates are waiting, with a list to install them. |
| `layout_per_device` | `true` | Each screen keeps its own arrangement and hidden cards. `false`: one layout for every screen. |
| `storage_key` | | Name for this board's saved layout; set it when you have more than one board. |

What you change on the board itself — the cards hidden in a room, their order and their sizes — is saved for your Home Assistant user, so it is the same on every device you sign in on.

## room-routes-card

The same resource also gives you `custom:room-routes-card`: every route of the TomTom
integration on one card (the board's Routes card, on a card of its own), kept plain. The headline is the trip that matters now: the worst
one while there is traffic, otherwise the way there before noon and the way home after it — its minutes large, and one quiet line with how the
traffic flows and when you would arrive. Below it each place is one row with its two times, there (→) and back (⌂); a time is tinted amber or red
only when there is traffic, with the delay as a small +N. No bars, boxes or badges.
Tap it for the routes overlay: the same summary, then each route with its map, its numbers and the last 24 hours.
Tap a route in the summary to jump to its details.

On a narrow card each place's name sits over its two times, and on a phone's half tile the headline sits under its figure.

On the board, the routes of a room are one Routes card. Tapping it opens the TomTom integration's own
`custom:tomtom-card` as the overlay when that card is installed (or any card you set in `routeCard`), and this summary otherwise.

```yaml
type: custom:room-routes-card
title: Commute          # optional, default "Routes"
```

| Option | Default | What it does |
| --- | --- | --- |
| `title` | `Routes` | The card's and the overlay's title. |
| `area` | | Only the routes whose device is in this area (area id). |
| `routes` | | Only the routes with these names (the device name, without “ - return”), in this order. |
| `layout` | `auto` | `landscape` or `portrait` to fix the layout; `auto` goes by the card's width. |
| `routePlaces` | | As on the board: a route's destination as `Name=latitude,longitude` for its map when there is no zone with that name. |
| `routeRoads` | `false` | As on the board: draw the road (asks router.project-osrm.org). |
| `routeLead` / `routeDays` | | As on the board: the place shown large by default, and places kept to some weekdays. |
| `theme` | `aurora` | `aurora`, `forest` or `home_assistant`. |

## Development

```bash
bun install
bun run build   # typecheck and dist/room-board-card.js
```

The board is SolidJS. It imports the GlassHome widget SDK's API, which `vite.config.ts` points at `src/ha/sdk.tsx`: the same functions on Home Assistant's `hass` object. `src/card.tsx` is the card element.

## License

MIT, see [LICENSE](LICENSE). The card contains SolidJS, zod, Tailwind CSS's base styles and parts of @glasshome/widget-sdk (all MIT), and the Geist font (SIL Open Font License 1.1): see [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

Room Board is an independent project, not affiliated with or endorsed by GlassHome, Home Assistant, ESPN, Plex or any other service it shows. The football card's details come from ESPN's public website data, for personal use.

## Plex from the browser

With `plexToken` the card asks the Plex server directly from the browser. Plex itself only
allows its own sites, `localhost` and local network addresses to read its answers (CORS); a
dashboard opened under any other address — `https://home-assistant.example.com` — is refused,
and the card says so on the library tab.

Behind a reverse proxy, let the proxy allow the dashboard's address. For Traefik:

```yaml
apiVersion: traefik.io/v1alpha1
kind: Middleware
metadata:
  name: plex-cors
  namespace: media
spec:
  headers:
    accessControlAllowOriginList:
      - https://home-assistant.example.com
    accessControlAllowMethods: ["GET", "OPTIONS"]
    accessControlAllowHeaders: ["Accept", "X-Plex-Token"]
    accessControlMaxAge: 86400
    addVaryHeader: true
```

and on the Plex ingress `traefik.ingress.kubernetes.io/router.middlewares: media-plex-cors@kubernetescrd`.
For nginx, `add_header Access-Control-Allow-Origin https://home-assistant.example.com always;`
(with `proxy_hide_header Access-Control-Allow-Origin;`) does the same.
