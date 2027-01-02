import { For, Index, Show, createMemo, createSignal, onCleanup, onMount } from "solid-js";
import { Icon } from "@glasshome/widget-sdk";
import { clusterTitle, type Cluster, type ProxNode } from "../proxmox/model";
import { rateDigits, type Network, type Ping } from "../unifi/model";
import { Pulse } from "../unifi/pulse";
import { unifiVars } from "../unifi/styles";
import { formatMs, summarise, type Monitor } from "../uptime/model";
import { uptimeVars } from "../uptime/styles";
import { Half } from "./half";
import { ServerDash } from "./server-dash";
import { CPU, MEM, level, nodeLevel, totals } from "./proxmox";
import { Bays } from "./synology";
import { fullest, healthOf, troubleOf, type Nas } from "./synology-model";

/**
 * The server room in one card: the network, the cluster, the monitors and
 * the NAS as units in a rack, each with a light down its side, its one figure and
 * a live picture of its own — the day's traffic, a blade per node, a tick per
 * monitor, a light per drive. The head says whether anything needs a look. Each unit opens its
 * own overlay; the head opens the one in most trouble.
 *
 * Given the room, it is a whole monitoring dashboard instead (server-dash.tsx).
 */

type Tone = "ok" | "warn" | "alarm";
const RANK: Record<Tone, number> = { alarm: 0, warn: 1, ok: 2 };

/** What a unit says about itself: how it is, and what is wrong in words. */
type Verdict = { tone: Tone; trouble?: string };

/** "a", "a, b", "a, b +2". */
const names = (list: { name: string }[]) =>
  list.slice(0, 2).map((one) => one.name).join(", ") + (list.length > 2 ? ` +${list.length - 2}` : "");

function networkVerdict(network: Network, pings: Ping[]): Verdict {
  if (network.gateway?.online === false) return { tone: "alarm", trouble: "Gateway offline" };
  const off = network.devices.filter((device) => device.online === false);
  if (off.length) return { tone: "warn", trouble: `${names(off)} offline` };
  const silent = pings.filter((ping) => ping.online === false);
  if (silent.length) return { tone: "warn", trouble: `${names(silent)} not answering` };
  return { tone: "ok" };
}

function clusterVerdict(cluster: Cluster): Verdict {
  const off = cluster.nodes.filter((node) => node.online === false);
  if (off.length) return { tone: "alarm", trouble: `${names(off)} offline` };
  const full = cluster.nodes.filter((node) => nodeLevel(node) === "alarm");
  if (full.length) return { tone: "alarm", trouble: `${names(full)} near its limit` };
  const busy = cluster.nodes.filter((node) => nodeLevel(node) === "warn");
  if (busy.length) return { tone: "warn", trouble: `${names(busy)} busy` };
  return { tone: "ok" };
}

function monitorVerdict(monitors: Monitor[]): Verdict {
  const down = monitors.filter((monitor) => monitor.status === "down");
  if (down.length) return { tone: "alarm", trouble: `${names(down)} down` };
  const pending = monitors.filter((monitor) => monitor.status === "pending");
  if (pending.length) return { tone: "warn", trouble: `${names(pending)} pending` };
  return { tone: "ok" };
}

function nasVerdict(list: Nas[]): Verdict {
  const wrong = list.filter((nas) => healthOf(nas).tone !== "ok").sort((a, b) => RANK[healthOf(a).tone] - RANK[healthOf(b).tone]);
  if (!wrong.length) return { tone: "ok" };
  return { tone: healthOf(wrong[0]!).tone, trouble: wrong.length > 1 ? `${names(wrong)} need a look` : troubleOf(wrong[0]!) };
}

/** A node as a blade: its name and its CPU and memory as two bars. */
function Blade(props: { node: ProxNode }) {
  const bar = (value: number | undefined) => `${Math.max(0, Math.min(100, value ?? 0))}%`;
  return (
    <span class="svx-blade" data-level={nodeLevel(props.node)} title={props.node.name}>
      <small>{props.node.name}</small>
      <i data-hue="cpu" data-level={level(props.node.cpu, CPU)}>
        <b style={{ width: bar(props.node.cpu) }} />
      </i>
      <i data-hue="mem" data-level={level(props.node.memory, MEM)}>
        <b style={{ width: bar(props.node.memory) }} />
      </i>
    </span>
  );
}

export function ServersCard(props: {
  network?: Network;
  pings: Ping[];
  cluster?: Cluster;
  monitors: Monitor[];
  nas: Nas[];
  /** A NAS is known, if not read yet: the card takes its room from the start. */
  nasDue: boolean;
  onNetwork: () => void;
  onCluster: () => void;
  onMonitors: () => void;
  onNas: () => void;
}) {
  const net = createMemo(() => (props.network ? networkVerdict(props.network, props.pings) : undefined));
  const pve = createMemo(() => (props.cluster ? clusterVerdict(props.cluster) : undefined));
  const kuma = createMemo(() => (props.monitors.length ? monitorVerdict(props.monitors) : undefined));
  const syn = createMemo(() => (props.nas.length ? nasVerdict(props.nas) : undefined));
  const fill = () => props.nas.map(fullest).reduce((max, volume) => Math.max(max, volume?.used ?? 0), 0);
  const nasNote = () => {
    const only = props.nas.length === 1 ? props.nas[0]! : undefined;
    return only ? only.name : `${props.nas.length} DiskStations`;
  };
  const sum = createMemo(() => (props.cluster ? totals(props.cluster) : undefined));
  const up = createMemo(() => summarise(props.monitors));

  const units = createMemo(() =>
    [
      { verdict: net(), open: props.onNetwork },
      { verdict: pve(), open: props.onCluster },
      { verdict: kuma(), open: props.onMonitors },
      { verdict: syn(), open: props.onNas },
    ].filter((unit): unit is { verdict: Verdict; open: () => void } => !!unit.verdict),
  );
  /* The one in most trouble, the first where they are all well. */
  const worst = () => [...units()].sort((a, b) => RANK[a.verdict.tone] - RANK[b.verdict.tone])[0];
  const tone = (): Tone => worst()?.verdict.tone ?? "ok";
  const headline = () => {
    const wrong = units().filter((unit) => unit.verdict.tone !== "ok");
    if (!wrong.length) return "All systems good";
    return wrong.length === 1 ? wrong[0]!.verdict.trouble! : `${wrong.length} need a look`;
  };

  const ping = () => props.pings.find((one) => one.ms !== undefined)?.ms;
  const netNote = () =>
    [
      props.network?.clients === undefined ? "" : `${props.network.clients} clients`,
      ping() === undefined ? "" : `${Math.round(ping()!)} ms`,
    ]
      .filter(Boolean)
      .join(" · ") || "Online";

  /* By the room it has rather than the size it was given: a tile is another
     size on every screen. */
  let card: HTMLElement | undefined;
  const [roomy, setRoomy] = createSignal(false);
  const [slim, setSlim] = createSignal(false);
  onMount(() => {
    const measure = () => {
      const { clientWidth: width, clientHeight: height } = card!;
      if (!width || !height) return;
      setRoomy((width >= 320 && height >= 560) || (width >= 560 && height >= 420));
      setSlim(width < 544);
    };
    measure();
    const watch = new ResizeObserver(measure);
    watch.observe(card!);
    onCleanup(() => watch.disconnect());
  });

  return (
    <article ref={card} class="rb-card rb-card--servers" data-tone={tone()} data-nas={props.nasDue ? "" : undefined} data-dash={roomy() ? "" : undefined} data-slim={slim() ? "" : undefined} style={{ ...unifiVars(), ...uptimeVars() }}>
      <Show when={roomy()}>
        <ServerDash
          network={props.network}
          pings={props.pings}
          cluster={props.cluster}
          monitors={props.monitors}
          nas={props.nas}
          tone={tone()}
          headline={headline()}
          onHead={() => worst()?.open()}
          onNetwork={props.onNetwork}
          onCluster={props.onCluster}
          onMonitors={props.onMonitors}
          onNas={props.onNas}
        />
      </Show>
      <Show when={!roomy()}>
      <div class="svx">
        <button type="button" class="svx-head" onClick={() => worst()?.open()}>
          <span class="svx-orb" aria-hidden="true">
            <Icon icon={tone() === "ok" ? "mdi:check-bold" : "mdi:exclamation-thick"} width="16" />
          </span>
          <span class="svx-titles">
            <small>Servers</small>
            <b class="rb-truncate">{headline()}</b>
          </span>
        </button>

        <div class="svx-units" data-count={units().length}>
          <Show when={props.network && net()}>
            {(verdict) => (
              <button type="button" class="svx-unit" data-unit="network" data-tone={verdict().tone} aria-label="Open the network" onClick={props.onNetwork}>
                <span class="svx-icon"><Icon icon="mdi:router-wireless" width="18" /></span>
                <span class="svx-text">
                  <b class="rb-truncate">Network</b>
                  <small class="rb-truncate">{verdict().trouble ?? netNote()}</small>
                </span>
                <span class="svx-figure svx-rates">
                  <Show when={props.network!.throughput.down} fallback={<b>{props.network!.clients ?? props.network!.devices.length}</b>}>
                    {(down) => (
                      <>
                        <b><i data-way="down">↓</i>{rateDigits(down().value)}</b>
                        <Show when={props.network!.throughput.up}>
                          {(rate) => <b class="svx-rate-up"><i data-way="up">↑</i>{rateDigits(rate().value)}</b>}
                        </Show>
                        <small>{down().unit}</small>
                      </>
                    )}
                  </Show>
                </span>
                <span class="svx-view svx-wave" aria-hidden="true">
                  <Pulse downId={props.network!.throughput.down?.id} upId={props.network!.throughput.up?.id} />
                </span>
              </button>
            )}
          </Show>

          <Show when={props.cluster && pve()}>
            {(verdict) => (
              <button type="button" class="svx-unit" data-unit="proxmox" data-tone={verdict().tone} aria-label="Open Proxmox" onClick={props.onCluster}>
                <span class="svx-icon"><Icon icon="mdi:server" width="18" /></span>
                <span class="svx-text">
                  <b class="rb-truncate">Proxmox</b>
                  <small class="rb-truncate">{verdict().trouble ?? clusterTitle(props.cluster!.nodes)}</small>
                </span>
                <span class="svx-figure">
                  <b>{sum()!.running}<i>/{sum()!.guests}</i></b>
                  <small>running</small>
                </span>
                <span class="svx-view svx-blades" data-many={props.cluster!.nodes.length > 5 ? "" : undefined} aria-hidden="true">
                  <For each={props.cluster!.nodes}>{(node) => <Blade node={node} />}</For>
                </span>
              </button>
            )}
          </Show>

          <Show when={kuma()}>
            {(verdict) => (
              <button type="button" class="svx-unit" data-unit="uptime" data-tone={verdict().tone} aria-label="Open Uptime Kuma" onClick={props.onMonitors}>
                <span class="svx-icon"><Icon icon="mdi:heart-pulse" width="18" /></span>
                <span class="svx-text">
                  <b class="rb-truncate">Uptime<span class="svx-more"> Kuma</span></b>
                  <small class="rb-truncate">
                    {verdict().trouble ?? (up().avgMs === undefined ? "Everything answers" : `${formatMs(up().avgMs)} on average`)}
                  </small>
                </span>
                <span class="svx-figure">
                  <b>{up().up}<i>/{up().total}</i></b>
                  <small>up</small>
                </span>
                <span class="svx-view svx-ticks" data-many={props.monitors.length > 60 ? "" : undefined} aria-hidden="true">
                  <Index each={props.monitors}>{(monitor) => <i data-status={monitor().status} />}</Index>
                </span>
              </button>
            )}
          </Show>

          <Show when={syn()}>
            {(verdict) => (
              <button type="button" class="svx-unit" data-unit="nas" data-tone={verdict().tone} aria-label="Open Synology" onClick={props.onNas}>
                <span class="svx-icon"><Icon icon="mdi:nas" width="18" /></span>
                <span class="svx-text">
                  <b class="rb-truncate">Synology</b>
                  <small class="rb-truncate">{verdict().trouble ?? nasNote()}</small>
                </span>
                <span class="svx-figure">
                  <b>{Math.round(fill())}<i>%</i></b>
                  <small>full</small>
                </span>
                <span class="svx-view svx-nas" aria-hidden="true">
                  <For each={props.nas.slice(0, 3)}>{(nas) => <Bays drives={nas.drives} />}</For>
                </span>
              </button>
            )}
          </Show>
        </div>
      </div>
      </Show>
      {/* Half a tile has one face and so one tap: the head's. */}
      <button type="button" class="svx-half" aria-label="Servers" onClick={() => worst()?.open()} />
      <Half
        icon="mdi:server-network"
        name="Servers"
        status={headline()}
        tone={{ ok: "#22c55e", warn: "#f59e0b", alarm: "#ef4444" }[tone()]}
        lit={tone() !== "ok"}
        value={props.monitors.length ? `${up().up}/${up().total}` : undefined}
      />
    </article>
  );
}
