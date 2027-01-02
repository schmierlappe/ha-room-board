import { For, Index, Show, createMemo, createUniqueId } from "solid-js";
import { Icon } from "@glasshome/widget-sdk";
import type { Cluster, ProxNode } from "../proxmox/model";
import { rateDigits, type Network, type Ping } from "../unifi/model";
import { curve, useSeries } from "../unifi/pulse";
import { formatMs, summarise, type Monitor } from "../uptime/model";
import { CPU, MEM, level, nodeLevel, totals } from "./proxmox";
import { Bays } from "./synology";
import { fullest, healthOf, rate, size, troubleOf, type Nas } from "./synology-model";

/**
 * The servers as a monitoring dashboard: the figures along the top, then a
 * panel each for the network's graph, the nodes as a table, every monitor as
 * a cell, every NAS with its drives, the storages by how full they are, and what is worth knowing.
 * Every panel opens the overlay it belongs to.
 *
 * Drawn for a real rack: seven nodes, a few dozen guests and close to two
 * hundred monitors. Only the graph's lines and the nodes' CPU ask for a
 * history — one for every monitor would be two hundred requests.
 */

type Level = "ok" | "warn" | "alarm" | "info";

const STORAGE = { warn: 80, alarm: 92 };
const clamp = (value: number | undefined) => Math.max(0, Math.min(100, value ?? 0));
const percent = (value: number | undefined) => (value === undefined ? "–" : String(Math.round(value)));

/* ---------- the graph ---------- */

type Line = { id: string; name: string; hue: string; value: string };

/** A round number at or above the highest reading, for the graph's top. */
function ceiling(max: number): number {
  if (max <= 0) return 1;
  const unit = 10 ** Math.floor(Math.log10(max));
  return [1, 1.5, 2, 3, 4, 5, 7.5, 10].map((step) => step * unit).find((top) => top >= max * 1.05) ?? 10 * unit;
}

/** Up to three readings' last day against one scale, with its grid. */
function Graph(props: { lines: Line[]; unit: string }) {
  const series = [0, 1, 2].map((at) => useSeries(() => props.lines[at]?.id));
  const top = createMemo(() => ceiling(Math.max(0, ...series.flatMap((one) => one().map((point) => point.v)))));
  const paths = createMemo(() =>
    series.map((one) => {
      const points = one();
      if (points.length < 2) return undefined;
      const line = curve(points.map((point) => [point.x * 100, 60 - (point.v / top()) * 60] as [number, number]));
      return { line, area: `${line} L100 60 L0 60 Z` };
    }),
  );
  const fill = createUniqueId();
  const any = () => paths().some(Boolean);
  return (
    <span class="svd-graph" aria-hidden="true">
      <span class="svd-plot">
        <Show when={any()} fallback={<small class="svd-empty">Collecting history…</small>}>
          <svg viewBox="0 0 100 60" preserveAspectRatio="none">
            <defs>
              <linearGradient id={fill} x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stop-color={props.lines[0]?.hue} stop-opacity="0.38" />
                <stop offset="1" stop-color={props.lines[0]?.hue} stop-opacity="0.02" />
              </linearGradient>
            </defs>
            <Show when={paths()[0]}>{(path) => <path d={path().area} fill={`url(#${fill})`} />}</Show>
            <Index each={paths()}>
              {(path, at) => (
                <Show when={path()}>
                  {(shape) => <path class="svd-line" d={shape().line} stroke={props.lines[at]?.hue} vector-effect="non-scaling-stroke" />}
                </Show>
              )}
            </Index>
          </svg>
        </Show>
      </span>
      <span class="svd-scale">
        <i>{top()}</i>
        <i>{top() / 2}</i>
        <i>0</i>
      </span>
      <span class="svd-times">
        <i>24 h ago</i>
        <i>12 h</i>
        <i>now</i>
      </span>
    </span>
  );
}

/** A node's CPU over the day, small enough for its row. */
function Trace(props: { id?: string }) {
  const series = useSeries(() => props.id);
  const path = createMemo(() => {
    const points = series();
    if (points.length < 2) return undefined;
    /* Against a fifth at least: an idle node is a low line, not a mountain range. */
    const top = Math.max(20, ...points.map((point) => point.v)) * 1.05;
    const line = curve(points.map((point) => [point.x * 100, 20 - (point.v / top) * 19] as [number, number]));
    return { line, area: `${line} L100 20 L0 20 Z` };
  });
  return (
    <svg class="svd-trace" viewBox="0 0 100 20" preserveAspectRatio="none" aria-hidden="true">
      <Show when={path()}>
        {(shape) => (
          <>
            <path class="svd-trace-area" d={shape().area} />
            <path class="svd-line" d={shape().line} stroke="currentColor" vector-effect="non-scaling-stroke" />
          </>
        )}
      </Show>
    </svg>
  );
}

/* ---------- the parts ---------- */

/** One figure along the top, with its share as a bar at its foot. */
function Figure(props: { label: string; value: string; of?: string; unit?: string; share?: number; level?: string; onOpen: () => void }) {
  return (
    <button type="button" class="svd-figure" data-level={props.level || "ok"} onClick={() => props.onOpen()}>
      <small class="rb-truncate">{props.label}</small>
      <b>
        {props.value}
        <Show when={props.of}><i>/{props.of}</i></Show>
        <Show when={props.unit}><i class="svd-unit">{props.unit}</i></Show>
      </b>
      <Show when={props.share !== undefined}>
        <span class="svd-share"><i style={{ width: `${clamp(props.share)}%` }} /></span>
      </Show>
    </button>
  );
}

/** The nodes' names without what they all start with: "pve-minis-01" and
    "pve-nuc" are "minis-01" and "nuc", which fit their row. */
function shortNames(nodes: ProxNode[]): (name: string) => string {
  const first = nodes[0]?.name ?? "";
  const head = /^[a-z]+[-_ ]/i.exec(first)?.[0] ?? "";
  const shared = nodes.length > 1 && !!head && nodes.every((node) => node.name.startsWith(head) && /[a-z]/i.test(node.name.slice(head.length)));
  return (name) => (shared && name.startsWith(head) ? name.slice(head.length) : name);
}

/** A node's row: its light, its name, the day's CPU, and the two shares. */
function NodeRow(props: { node: ProxNode; name: string }) {
  return (
    <span class="svd-node" data-level={nodeLevel(props.node)}>
      <i class="svd-dot" data-level={props.node.online === false ? "alarm" : nodeLevel(props.node) || "ok"} />
      <b class="rb-truncate">{props.name}</b>
      <Trace id={props.node.cpuId} />
      <Show when={props.node.online !== false} fallback={<em>offline</em>}>
        <span class="svd-num" data-level={level(props.node.cpu, CPU)}>{percent(props.node.cpu)}%</span>
        <span class="svd-mem" data-level={level(props.node.memory, MEM)}>
          <span class="svd-share"><i style={{ width: `${clamp(props.node.memory)}%` }} /></span>
          <span class="svd-num">{percent(props.node.memory)}%</span>
        </span>
      </Show>
    </span>
  );
}

/** A NAS: its name and its drives' lights, its fullest volume, its load. */
function NasUnit(props: { nas: Nas }) {
  const health = () => healthOf(props.nas).tone;
  const volume = () => fullest(props.nas);
  const filled = () => {
    const one = volume();
    if (one?.status === "crashed") return "alarm";
    return level(one?.used, { warn: 80, alarm: 90 }) || (one?.status === "warning" ? "warn" : "");
  };
  return (
    <span class="svd-nas">
      <span class="svd-nas-top">
        <i class="svd-dot" data-level={health()} />
        <b class="rb-truncate">{props.nas.name}</b>
        <Bays drives={props.nas.drives} />
      </span>
      <Show when={volume()}>
        {(one) => (
          <span class="svd-store" data-level={filled()}>
            <span>
              <i class="rb-truncate">{one().name}<Show when={one().totalBytes}><small> {size(one().totalBytes)}</small></Show></i>
              <b>{percent(one().used)}%</b>
            </span>
            <span class="svd-share"><i style={{ width: `${clamp(one().used)}%` }} /></span>
          </span>
        )}
      </Show>
      <span class="svd-nas-load">
        <span data-level={level(props.nas.cpu, CPU)}>CPU <b>{percent(props.nas.cpu)}%</b></span>
        <span data-level={level(props.nas.memory, MEM)}>RAM <b>{percent(props.nas.memory)}%</b></span>
        <Show when={props.nas.temp !== undefined}><span><b>{Math.round(props.nas.temp!)}°</b></span></Show>
        <span class="svd-nas-net"><i data-way="down">↓</i><b>{rate(props.nas.down)}</b> <i data-way="up">↑</i><b>{rate(props.nas.up)}</b></span>
      </span>
    </span>
  );
}

type Store = { name: string; where?: string; used: number };

/**
 * The storages, the fullest first. Proxmox lists a shared one once per node;
 * those read the same everywhere and are one row. One each node has of its
 * own under the same name is its fullest, with the node it is on.
 */
function storesOf(cluster: Cluster | undefined, call: (name: string) => string): Store[] {
  const byName = new Map<string, { used: number; node?: string }[]>();
  for (const { name, used, node } of cluster?.storages ?? []) {
    if (used === undefined) continue;
    const list = byName.get(name) ?? [];
    list.push({ used, node });
    byName.set(name, list);
  }
  const nodes = new Map(cluster?.nodes.map((node) => [node.id, call(node.name)]));
  return [...byName]
    .map(([name, list]): Store => {
      const fullest = list.reduce((a, b) => (b.used > a.used ? b : a));
      const shared = list.every((one) => Math.abs(one.used - fullest.used) < 0.3);
      return { name, used: fullest.used, where: shared || !fullest.node ? undefined : nodes.get(fullest.node) };
    })
    .sort((a, b) => b.used - a.used);
}

type Note = { level: Level; icon: string; text: string; detail: string; open: () => void };
const NOTE_RANK: Record<Level, number> = { alarm: 0, warn: 1, info: 2, ok: 3 };

/** "a, b +2". */
const short = (list: { name: string }[]) =>
  list.slice(0, 2).map((one) => one.name).join(", ") + (list.length > 2 ? ` +${list.length - 2}` : "");

const TRACES = ["var(--uf-blue)", "var(--uf-up)", "var(--uf-teal)"];

export function ServerDash(props: {
  network?: Network;
  pings: Ping[];
  cluster?: Cluster;
  monitors: Monitor[];
  nas: Nas[];
  tone: string;
  headline: string;
  onHead: () => void;
  onNetwork: () => void;
  onCluster: () => void;
  onMonitors: () => void;
  onNas: () => void;
}) {
  const sum = createMemo(() => (props.cluster ? totals(props.cluster) : undefined));
  const up = createMemo(() => summarise(props.monitors));
  const callNode = (name: string) => shortNames(props.cluster?.nodes ?? [])(name);
  const stores = createMemo(() => storesOf(props.cluster, callNode));

  /* A speed test is a reading every few hours, not traffic: with only that,
     the graph is the line's latency and the test a figure beside it. */
  const down = () => props.network?.throughput.down;
  const upload = () => props.network?.throughput.up;
  const live = () => !!down() && !/speed_?test/i.test(down()!.id);
  const timed = () => props.pings.filter((ping) => ping.ms !== undefined && ping.id.startsWith("sensor."));
  const graph = createMemo((): { title: string; unit: string; lines: Line[] } => {
    if (live())
      return {
        title: "Traffic",
        unit: down()!.unit,
        lines: [
          { id: down()!.id, name: "Down", hue: TRACES[0]!, value: rateDigits(down()!.value) },
          ...(upload() ? [{ id: upload()!.id, name: "Up", hue: TRACES[1]!, value: rateDigits(upload()!.value) }] : []),
        ],
      };
    return {
      title: "Latency",
      unit: "ms",
      lines: [...timed()]
        .sort((a, b) => a.name.localeCompare(b.name))
        .slice(0, 3)
        .map((ping, at) => ({ id: ping.id, name: ping.name, hue: TRACES[at]!, value: String(Math.round(ping.ms!)) })),
    };
  });
  const latency = () => {
    const list = props.pings.filter((ping) => ping.ms !== undefined);
    return list.length ? list.reduce((total, ping) => total + ping.ms!, 0) / list.length : undefined;
  };
  const latencyLevel = () => {
    const ms = latency() ?? 0;
    if (ms >= 150) return "alarm";
    return ms >= 50 ? "warn" : "";
  };
  const offline = () => props.network?.devices.filter((device) => device.online === false).length ?? 0;
  const gear = () => [...(props.network?.devices ?? [])].sort((a, b) => Number(a.online !== false) - Number(b.online !== false));

  /* The monitors in trouble first, so a red cell is never lost in the middle. */
  const ORDER: Record<string, number> = { down: 0, pending: 1, maintenance: 2, unknown: 3, up: 4 };
  const cells = createMemo(() => [...props.monitors].sort((a, b) => ORDER[a.status]! - ORDER[b.status]!));
  const slowest = createMemo(() =>
    props.monitors
      .filter((monitor) => monitor.status === "up" && monitor.responseMs)
      .sort((a, b) => b.responseMs! - a.responseMs!)
      .slice(0, 3),
  );

  const notes = createMemo((): Note[] => {
    const out: Note[] = [];
    const add = (level: Level, icon: string, list: { name: string }[], text: string, open: () => void) => {
      if (list.length) out.push({ level, icon, text: `${list.length > 1 ? `${list.length} ` : ""}${text}`, detail: short(list), open });
    };
    const net = props.network;
    const pve = props.cluster;
    add("alarm", "mdi:server-off", pve?.nodes.filter((node) => node.online === false) ?? [], "node offline", props.onCluster);
    add("alarm", "mdi:heart-broken", props.monitors.filter((one) => one.status === "down"), "down", props.onMonitors);
    add("warn", "mdi:timer-sand", props.monitors.filter((one) => one.status === "pending"), "pending", props.onMonitors);
    add("warn", "mdi:lan-disconnect", net?.devices.filter((device) => device.online === false) ?? [], "offline", props.onNetwork);
    add("warn", "mdi:fire", pve?.nodes.filter((node) => ["warn", "alarm"].includes(nodeLevel(node))) ?? [], "under load", props.onCluster);
    add("warn", "mdi:harddisk", stores().filter((store) => store.used >= STORAGE.warn), "filling up", props.onCluster);
    for (const nas of props.nas) {
      const tone = healthOf(nas).tone;
      if (tone !== "ok") out.push({ level: tone, icon: "mdi:nas", text: "Synology", detail: troubleOf(nas)!, open: props.onNas });
    }
    add("warn", "mdi:certificate", props.monitors.filter((one) => one.certDays !== undefined && one.certDays <= 14), "certificate running out", props.onMonitors);
    add("info", "mdi:pause-circle-outline", pve?.guests.filter((guest) => guest.status === "stopped") ?? [], "stopped", props.onCluster);
    add("info", "mdi:package-up", [...(pve?.nodes ?? []), ...(net?.devices ?? [])].filter((one) => one.update), "to update", props.onCluster);
    add("info", "mdi:package-up", props.nas.filter((nas) => nas.update), "DSM to update", props.onNas);
    return out.sort((a, b) => NOTE_RANK[a.level] - NOTE_RANK[b.level]);
  });

  return (
    <div class="svd">
      <div class="svd-top">
        <button type="button" class="svx-head" onClick={() => props.onHead()}>
          <span class="svx-orb" aria-hidden="true">
            <Icon icon={props.tone === "ok" ? "mdi:check-bold" : "mdi:exclamation-thick"} width="16" />
          </span>
          <span class="svx-titles">
            <small><i class="svd-live" />Live monitoring</small>
            <b class="rb-truncate">{props.headline}</b>
          </span>
        </button>
        <div class="svd-figures">
          <Show when={props.monitors.length}>
            <Figure label="Monitors" value={String(up().up)} of={String(up().total)} share={(up().up / up().total) * 100} level={up().down ? "alarm" : up().pending ? "warn" : ""} onOpen={props.onMonitors} />
          </Show>
          <Show when={sum()}>
            {(all) => (
              <>
                <Figure label="Nodes" value={String(all().online)} of={String(all().nodes)} share={(all().online / (all().nodes || 1)) * 100} level={all().online < all().nodes ? "alarm" : ""} onOpen={props.onCluster} />
                <Figure label="Guests" value={String(all().running)} of={String(all().guests)} share={(all().running / (all().guests || 1)) * 100} onOpen={props.onCluster} />
                <Figure label="CPU" value={percent(all().cpu)} unit="%" share={all().cpu ?? 0} level={level(all().cpu, CPU)} onOpen={props.onCluster} />
                <Figure label="Memory" value={percent(all().memory)} unit="%" share={all().memory ?? 0} level={level(all().memory, MEM)} onOpen={props.onCluster} />
              </>
            )}
          </Show>
          <Show when={props.network}>
            <Show
              when={latency() !== undefined}
              fallback={<Figure label="Devices" value={String(props.network!.devices.length - offline())} of={String(props.network!.devices.length)} share={100} level={offline() ? "warn" : ""} onOpen={props.onNetwork} />}
            >
              <Figure label="Latency" value={String(Math.round(latency()!))} unit="ms" share={latency()!} level={latencyLevel()} onOpen={props.onNetwork} />
            </Show>
          </Show>
        </div>
      </div>

      <div class="svd-panels" data-net={props.network ? "" : undefined} data-pve={props.cluster ? "" : undefined} data-kuma={props.monitors.length ? "" : undefined} data-nas={props.nas.length ? "" : undefined} data-disk={stores().length ? "" : undefined}>
        <Show when={props.network}>
          {(network) => (
            <button type="button" class="svd-panel svd-panel--net" aria-label="Open the network" onClick={() => props.onNetwork()}>
              <span class="svd-title">
                <Icon icon="mdi:router-wireless" width="15" />
                <b>Network</b>
                <small class="svd-legend">
                  <For each={graph().lines}>
                    {(line) => (
                      <span><i style={{ background: line.hue }} />{line.name} <b>{line.value}</b></span>
                    )}
                  </For>
                  <span>{graph().unit}</span>
                </small>
              </span>
              <Graph lines={graph().lines} unit={graph().unit} />
              <span class="svd-foot">
                <span class="svd-gear" title="Network devices">
                  <For each={gear()}>{(device) => <i class="svd-dot" data-level={device.online === false ? "alarm" : "ok"} title={device.name} />}</For>
                </span>
                <Show when={network().clients !== undefined}><span><b>{network().clients}</b> clients</span></Show>
                <Show when={!live() && down()?.value}>
                  <span class="svd-speed">
                    <i data-way="down">↓</i><b>{rateDigits(down()!.value)}</b>
                    <Show when={upload()}> <i data-way="up">↑</i><b>{rateDigits(upload()!.value)}</b></Show> {down()!.unit}
                  </span>
                </Show>
              </span>
            </button>
          )}
        </Show>

        <Show when={props.cluster}>
          {(cluster) => (
            <button type="button" class="svd-panel svd-panel--pve" aria-label="Open Proxmox" onClick={() => props.onCluster()}>
              <span class="svd-title">
                <Icon icon="mdi:server" width="15" />
                <b>Proxmox</b>
                <small class="svd-heads"><span>CPU 24 h</span><span>Memory</span></small>
              </span>
              <span class="svd-nodes">
                {/* By place: the nodes are made anew on every reading, and by
                    item each one asked for its history again. */}
                <Index each={cluster().nodes}>{(node) => <NodeRow node={node()} name={callNode(node().name)} />}</Index>
              </span>
            </button>
          )}
        </Show>

        <Show when={props.monitors.length}>
          <button type="button" class="svd-panel svd-panel--kuma" aria-label="Open Uptime Kuma" onClick={() => props.onMonitors()}>
            <span class="svd-title">
              <Icon icon="mdi:heart-pulse" width="15" />
              <b>Uptime Kuma</b>
              <small><Show when={up().avgMs !== undefined}>Ø {formatMs(up().avgMs)}</Show></small>
            </span>
            <span class="svd-cells" data-many={cells().length > 60 ? "" : undefined} aria-hidden="true">
              <Index each={cells()}>{(monitor) => <i data-status={monitor().status} title={monitor().name} />}</Index>
            </span>
            <Show when={slowest().length}>
              <span class="svd-slow">
                <small>Slowest</small>
                <For each={slowest()}>{(monitor) => <span><i class="rb-truncate">{monitor.name}</i><b>{formatMs(monitor.responseMs)}</b></span>}</For>
              </span>
            </Show>
          </button>
        </Show>

        <Show when={props.nas.length}>
          <button type="button" class="svd-panel svd-panel--nas" aria-label="Open Synology" onClick={() => props.onNas()}>
            <span class="svd-title">
              <Icon icon="mdi:nas" width="15" />
              <b>Synology</b>
              <small><Show when={props.nas.length > 3}>+{props.nas.length - 3}</Show></small>
            </span>
            <span class="svd-nases">
              <For each={props.nas.slice(0, 3)}>{(nas) => <NasUnit nas={nas} />}</For>
            </span>
          </button>
        </Show>

        <Show when={stores().length}>
          <button type="button" class="svd-panel svd-panel--disk" aria-label="Open Proxmox's storage" onClick={() => props.onCluster()}>
            <span class="svd-title"><Icon icon="mdi:harddisk" width="15" /><b>Storage</b></span>
            <span class="svd-stores">
              <For each={stores().slice(0, 5)}>
                {(store) => (
                  <span class="svd-store" data-level={level(store.used, STORAGE)}>
                    <span><i class="rb-truncate">{store.name}<Show when={store.where}><small> {store.where}</small></Show></i><b>{percent(store.used)}%</b></span>
                    <span class="svd-share"><i style={{ width: `${clamp(store.used)}%` }} /></span>
                  </span>
                )}
              </For>
            </span>
          </button>
        </Show>

        <div class="svd-panel svd-panel--notes">
          <span class="svd-title"><Icon icon="mdi:bell-outline" width="15" /><b>Worth knowing</b><small><Show when={notes().length > 4}>+{notes().length - 4}</Show></small></span>
          <Show when={notes().length} fallback={<span class="svd-calm"><Icon icon="mdi:check-circle-outline" width="22" />Nothing to report</span>}>
            <span class="svd-notes">
              <For each={notes().slice(0, 4)}>
                {(note) => (
                  <button type="button" class="svd-note" data-level={note.level} onClick={() => note.open()}>
                    <Icon icon={note.icon} width="15" />
                    <span><b class="rb-truncate">{note.detail}</b><small class="rb-truncate">{note.text}</small></span>
                  </button>
                )}
              </For>
            </span>
          </Show>
        </div>
      </div>
    </div>
  );
}
