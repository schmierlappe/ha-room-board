import { useDomains } from "../domains";
import { For, Show, createEffect, createMemo, createSignal, onCleanup, untrack } from "solid-js";
import { Icon, useEntities, useService, type EntityView } from "@glasshome/widget-sdk";
/* The camera widget's own readers rather than a second set that would drift
   from them: the same token handling, the same companion-entity matching. Only
   the markup is the board's, because a widget's stylesheet does not reach
   another widget's. */
import { companionIds, isMotion, motionOn, sinceLabel, stillUrl } from "../camera/util";
import { Keyed } from "./keyed";
import { openable } from "./util";
import { errorMessage } from "../errors";
import { Half } from "./half";
import { clipLabel, clipUrl, folderLabel, freshClips, rememberedClips, type Clip } from "./clips";

/** The still, as a background rather than an <img>, so it can crop freely. */
function Shot(props: { camera: EntityView | undefined; tick: number }) {
  const [failed, setFailed] = createSignal(false);
  const src = () => stillUrl(props.camera, props.tick);

  createEffect(() => {
    src();
    setFailed(false);
  });

  return (
    <Show
      when={src() && !failed()}
      fallback={
        <div class="rb-cam-empty">
          <Icon icon="mdi:cctv-off" width="22" />
        </div>
      }
    >
      <img class="rb-cam-img" src={src()} alt="" decoding="async" onError={() => setFailed(true)} />
    </Show>
  );
}

/**
 * Motion, for whichever camera is being shown.
 *
 * Blink names the sensor after the camera, so the card finds it rather than
 * asking for it — a room with four cameras would otherwise be four more
 * entities to configure.
 */
function useMotion(camera: () => EntityView | undefined) {
  const domains = useDomains();
  const ids = () =>
    companionIds(camera(), domains().binary_sensor ?? []).filter((id) => /motion/i.test(id));
  const sensors = useEntities(ids);
  return () => sensors().some(isMotion);
}

/** A picture with a name on it: the board card. */
export function CameraCard(props: {
  cameras: EntityView[];
  activeId: string;
  onSelect: (id: string) => void;
  onOpen: () => void;
}) {
  const [tick, setTick] = createSignal(Date.now());

  const index = () => {
    const at = props.cameras.findIndex((camera) => camera.id === props.activeId);
    return Math.max(0, at);
  };

  const camera = () => props.cameras[index()];
  const moving = useMotion(camera);

  const step = (delta: number) => {
    const count = props.cameras.length;
    if (count < 2) return;
    const next = (index() + delta + count) % count;
    props.onSelect(props.cameras[next]!.id);
  };

  /* Swipe to page, tap to open.
   *
   * One gesture handler rather than a carousel library: the card is a single
   * picture, and what it needs is to tell a drag from a tap. A drag that
   * travels far enough sideways pages and swallows the click that follows it,
   * so a swipe never opens the overlay by accident. */
  let start: { x: number; y: number } | undefined;
  let swiped = false;

  const onPointerDown = (event: PointerEvent) => {
    start = { x: event.clientX, y: event.clientY };
    swiped = false;
  };

  const onPointerUp = (event: PointerEvent) => {
    if (!start) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    start = undefined;
    if (Math.abs(dx) < 40 || Math.abs(dx) < Math.abs(dy)) return;
    swiped = true;
    step(dx < 0 ? 1 : -1);
  };

  const onClick = () => {
    if (swiped) {
      swiped = false;
      return;
    }
    props.onOpen();
  };

  /* A reload, not a trigger: this re-fetches the still Home Assistant already
     holds, so it costs nothing at a battery camera. */
  createEffect(() => {
    const timer = setInterval(() => setTick(Date.now()), 60_000);
    onCleanup(() => clearInterval(timer));
  });

  return (
    <article
      class="rb-card rb-card--camera"
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      {...openable(onClick, "Cameras")}
    >
      <Shot camera={camera()} tick={tick()} />
      <div class="rb-cam-veil" />

      <div class="rb-cam-top">
        <span class="rb-cam-badge" data-live={moving()}>
          <i />
          <span>{moving() ? "Motion" : "Clear"}</span>
        </span>

        <Show when={props.cameras.length > 1}>
          <span class="rb-cam-count">
            {index() + 1}/{props.cameras.length}
          </span>
        </Show>
      </div>

      <div class="rb-cam-foot">
        <div class="rb-cam-foot-meta">
          <h3 class="rb-cam-name rb-truncate">{camera()?.friendlyName ?? "Camera"}</h3>
          <span class="rb-cam-age">{sinceLabel(camera()?.lastChanged) || "No still yet"}</span>
        </div>

        {/* Where you are in the set, and a way through it without a swipe —
            a mouse has no gesture, and a dot is a target. Kept to the right,
            clear of the name, which is the part that needs the width. */}
        <Show when={props.cameras.length > 1}>
          <span class="rb-cam-dots">
            <For each={props.cameras}>
              {(other, at) => (
                <button
                  class="rb-cam-dot"
                  data-active={at() === index()}
                  aria-label={`Show ${other.friendlyName ?? other.id}`}
                  onPointerDown={(event) => event.stopPropagation()}
                  onClick={(event) => {
                    event.stopPropagation();
                    props.onSelect(other.id);
                  }}
                />
              )}
            </For>
          </span>
        </Show>
      </div>
      <Half icon={moving() ? "mdi:motion-sensor" : "mdi:cctv"} name={camera()?.friendlyName ?? "Camera"} status={moving() ? "Motion" : "Live"} tone={moving() ? "#ef4444" : "#38bdf8"} lit={moving()} value={props.cameras.length > 1 ? `${index() + 1}/${props.cameras.length}` : undefined} />
    </article>
  );
}

/**
 * The overlay: the picture at the size it deserves, what the camera can be
 * told, its own sensors, and the room's other cameras as pictures.
 */
export function CameraPanel(props: {
  cameras: EntityView[];
  activeId: string;
  onSelect: (id: string) => void;
  /** Where Blink's saved clips are, one sub-folder per camera. Empty: none. */
  clipsFolder?: string;
}) {
  const domains = useDomains();
  const { callService } = useService();
  const [tick, setTick] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  const [note, setNote] = createSignal<string | undefined>();

  const active = () =>
    props.cameras.find((camera) => camera.id === props.activeId) ?? props.cameras[0];
  const moving = useMotion(active);

  const slug = () => (active()?.id ?? "").split(".")[1] ?? "";

  const companions = useEntities(() =>
    companionIds(active(), domains().sensor ?? []),
  );

  const readings = createMemo(() =>
    companions().filter((entity) => entity.state && entity.state !== "unavailable"),
  );

  const call = async (domain: string, service: string, entityId: string) => {
    setNote(undefined);
    setBusy(true);
    try {
      await callService(domain, service, {}, { entity_id: entityId });
    } catch (error) {
      setNote(errorMessage(error, "That did not work"));
    } finally {
      setBusy(false);
    }
  };

  /* Waking the camera is a button, not something the overlay does on open:
     a Blink camera pays for every still in battery. */
  const refresh = async () => {
    const id = active()?.id;
    if (!id) return;
    await call("blink", "trigger_camera", id);
    setTimeout(() => setTick(Date.now()), 2500);
  };

  /* The saved clips: listed when the overlay opens and when the camera
     changes, again every few minutes while it stays open (the automation
     saves new ones every half hour). Played in the stage, in place of the
     still, until closed. */
  const [clips, setClips] = createSignal<Clip[] | undefined>();
  const [clipsError, setClipsError] = createSignal<string | undefined>();
  const [playing, setPlaying] = createSignal<Clip | undefined>();
  const [loadingClip, setLoadingClip] = createSignal(false);
  /* Whether the clip has begun to play: until then the still and a spinner. */
  const [started, setStarted] = createSignal(false);
  const [paused, setPaused] = createSignal(false);
  const [muted, setMuted] = createSignal(false);
  const [progress, setProgress] = createSignal(0);
  /* The folder: the option, else Blink's usual place — also when the option
     never reached the card (an old config the schema did not parse). Only an
     option set to empty turns the clips off. */
  const folder = () => (props.clipsFolder ?? "/media/blink").trim();
  createEffect(() => {
    const id = active()?.id;
    const where = folder();
    stopClip();
    setClipsError(undefined);
    if (!id || !where) {
      setClips(undefined);
      return;
    }
    setClips(rememberedClips(where, id));
    let live = true;
    const load = () =>
      freshClips(where, id).then(
        (found) => live && (setClips(found), setClipsError(undefined)),
        (error) => live && (setClips((now) => now ?? []), setClipsError(errorMessage(error, "Home Assistant could not open the folder"))),
      );
    void load();
    const timer = setInterval(load, 5 * 60_000);
    onCleanup(() => {
      live = false;
      clearInterval(timer);
    });
  });
  /* Playing a clip. A phone lets a video play with sound only from the tap
     itself, so the tap must find the clip's address ready: the newest are
     looked up as soon as the list is in, any other the moment a finger
     touches it (pointerdown, a beat before the click). One <video> stays in
     the stage, and the tap hands it the address and starts it at once. When
     the address is not ready yet, it starts muted once it is — which a phone
     also allows — and if it still has not begun after a few seconds the
     spinner gives way to the paused clip, which a tap starts. */
  let videoEl: HTMLVideoElement | undefined;
  const urls = new Map<string, Promise<string>>();
  const ready = new Map<string, string>();
  const lookUp = (clip: Clip) => {
    let found = urls.get(clip.id);
    if (!found) {
      found = clipUrl(clip.id).then((url) => {
        ready.set(clip.id, url);
        return url;
      });
      found.catch(() => urls.delete(clip.id));
      urls.set(clip.id, found);
    }
    return found;
  };
  /* Addresses are signed for an hour: looked up afresh after 50 minutes. */
  const forget = setInterval(() => {
    urls.clear();
    ready.clear();
  }, 50 * 60_000);
  onCleanup(() => clearInterval(forget));
  createEffect(() => {
    for (const clip of (clips() ?? []).slice(0, 8)) void lookUp(clip).catch(() => undefined);
  });

  let giveUp = 0;
  const start = (url: string, withSound: boolean) => {
    const el = videoEl;
    if (!el) return;
    el.muted = !withSound;
    if (withSound) el.removeAttribute("muted");
    else el.setAttribute("muted", "");
    el.src = url;
    void el.play().catch(() => {
      /* Refused (no tap left to lean on): try once more without sound. */
      if (!el.muted) {
        el.muted = true;
        void el.play().catch(() => setStarted(true));
      } else setStarted(true);
    });
  };
  const play = (clip: Clip) => {
    if (playing()?.id === clip.id) return;
    setNote(undefined);
    setPlaying(clip);
    setStarted(false);
    setProgress(0);
    clearTimeout(giveUp);
    giveUp = window.setTimeout(() => setStarted(true), 7000);
    const now = ready.get(clip.id);
    if (now) {
      start(now, true);
      return;
    }
    setLoadingClip(true);
    lookUp(clip).then(
      (url) => {
        if (playing()?.id === clip.id) start(url, false);
      },
      (error) => {
        setNote(errorMessage(error, "The clip could not be opened"));
        setPlaying(undefined);
      },
    ).finally(() => setLoadingClip(false));
  };
  const stopClip = () => {
    clearTimeout(giveUp);
    if (untrack(playing)) setNote(undefined);
    setPlaying(undefined);
    if (videoEl) {
      videoEl.pause();
      videoEl.removeAttribute("src");
      videoEl.load();
    }
  };
  onCleanup(() => clearTimeout(giveUp));

  /* A reading as a person writes it: Blink's temperature comes as
     6.66666666666667, shown as 6.7 °C; whole numbers stay whole. */
  const readingText = (sensor: EntityView) => {
    const unit = sensor.unitOfMeasurement ? ` ${sensor.unitOfMeasurement}` : "";
    const value = Number(sensor.state);
    if (sensor.state.trim() === "" || !Number.isFinite(value)) return `${sensor.state}${unit}`;
    const digits = Math.abs(value) >= 100 ? 0 : 1;
    return `${value.toLocaleString(undefined, { maximumFractionDigits: digits })}${unit}`;
  };

  const shortName = (entity: EntityView) => {
    const name = entity.friendlyName ?? entity.id;
    const bare = name.replace(new RegExp(slug().replaceAll("_", "[ _]"), "i"), "").trim();
    return (bare || name).replace(/^./, (c) => c.toUpperCase());
  };

  /* The clips by day: "Today" with its times, then "Yesterday", … */
  const days = createMemo(() => {
    const out: { day: string; clips: Clip[] }[] = [];
    for (const clip of (clips() ?? []).slice(0, 48)) {
      const day = clipLabel(clip).replace(/ \d{1,2}:\d{2}.*$/, "");
      const last = out[out.length - 1];
      if (last && last.day === day) last.clips.push(clip);
      else out.push({ day, clips: [clip] });
    }
    return out;
  });
  const clipTimeText = (clip: Clip) =>
    clip.at ? clip.at.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : clip.title;

  return (
    <div class="rb-cam-panel rb-camx">
      {/* The cameras as tabs: a name is what you pick by, and a row of
          names stays one line where a strip of pictures took a third of it. */}
      <Show when={props.cameras.length > 1}>
        <div class="rb-camx-tabs" role="tablist">
          <Keyed each={props.cameras}>
            {(camera) => (
              <button
                class="rb-camx-tab"
                role="tab"
                aria-selected={camera.id === active()?.id}
                onClick={() => props.onSelect(camera.id)}
              >
                <span class="rb-truncate">{camera.friendlyName ?? camera.id}</span>
              </button>
            )}
          </Keyed>
        </div>
      </Show>

      <div class="rb-cam-stage rb-camx-stage" data-playing={!!playing()}>
        <Shot camera={active()} tick={tick()} />
        {/* No player controls of the phone's own: they lay a dark veil, a
            large pause and skip buttons over the picture. A tap on the clip
            pauses and plays it; a small play mark shows while it is paused, a
            thin line at its foot how far it has got, and a key at the top
            turns the sound on or off. */}
        <video
          class="rb-cam-video"
          data-shown={!!playing() && started()}
          ref={(el) => (videoEl = el)}
          playsinline
          preload="auto"
          onPlaying={() => {
            setStarted(true);
            setPaused(false);
          }}
          onPause={() => setPaused(true)}
          onVolumeChange={(event) => setMuted(event.currentTarget.muted)}
          onTimeUpdate={(event) => {
            const el = event.currentTarget;
            setProgress(el.duration ? el.currentTime / el.duration : 0);
          }}
          onClick={(event) => {
            const el = event.currentTarget;
            if (el.paused) void el.play().catch(() => undefined);
            else el.pause();
          }}
          onError={() => {
            if (!playing() || !videoEl?.getAttribute("src")) return;
            setStarted(true);
            setNote("The clip could not be played.");
          }}
          onEnded={(event) => {
            event.currentTarget.currentTime = 0;
            setProgress(0);
          }}
        />
        <Show when={playing() && started()}>
          <Show when={paused()}>
            <span class="rb-camx-paused" aria-hidden="true">
              <Icon icon="mdi:play" width="30" />
            </span>
          </Show>
          <span class="rb-camx-progress" aria-hidden="true">
            <i style={{ width: `${progress() * 100}%` }} />
          </span>
        </Show>
        <Show when={playing() && !started()}>
          <div class="rb-camx-wait"><span class="rb-cam-spinner" /></div>
        </Show>

        <div class="rb-camx-top">
          <span class="rb-camx-state" data-live={moving()}>
            <i />
            {playing() ? clipLabel(playing()!) : moving() ? "Motion" : "Clear"}
          </span>
          <span class="rb-camx-keys">
            <Show
              when={playing()}
              fallback={
                <>
                  <button class="rb-camx-key" disabled={busy()} aria-label="New still" title="New still" onClick={refresh}>
                    <Icon icon={busy() ? "mdi:loading" : "mdi:camera-retake-outline"} width="18" />
                  </button>
                  <button
                    class="rb-camx-key"
                    data-off={!motionOn(active())}
                    aria-label={motionOn(active()) ? "Motion recording on" : "Motion recording paused"}
                    title={motionOn(active()) ? "Recording on motion" : "Recording paused"}
                    onClick={() =>
                      call("camera", motionOn(active()) ? "disable_motion_detection" : "enable_motion_detection", active()?.id ?? "")
                    }
                  >
                    <Icon icon={motionOn(active()) ? "mdi:motion-sensor" : "mdi:motion-sensor-off"} width="18" />
                  </button>
                </>
              }
            >
              <button
                class="rb-camx-key"
                aria-label={muted() ? "Sound on" : "Sound off"}
                onClick={() => {
                  if (videoEl) videoEl.muted = !videoEl.muted;
                }}
              >
                <Icon icon={muted() ? "mdi:volume-off" : "mdi:volume-high"} width="18" />
              </button>
              <button class="rb-camx-key" aria-label="Back to the still" onClick={stopClip}>
                <Icon icon="mdi:close" width="18" />
              </button>
            </Show>
          </span>
        </div>

        <Show when={!playing()}>
          <div class="rb-camx-foot">
            <b class="rb-truncate">{active()?.friendlyName ?? "Camera"}</b>
            <span>
              {sinceLabel(active()?.lastChanged) || "No still yet"}
              {motionOn(active()) ? "" : " · recording paused"}
            </span>
          </div>
        </Show>
      </div>

      <Show when={note()}>
        <p class="rb-vac-status">{note()}</p>
      </Show>

      <Show when={readings().length}>
        <p class="rb-camx-facts">
          <For each={readings()}>
            {(sensor, at) => (
              <>
                {at() ? <i aria-hidden="true">·</i> : null}
                <span>
                  {shortName(sensor)} <b>{readingText(sensor)}</b>
                </span>
              </>
            )}
          </For>
        </p>
      </Show>

      <Show when={folder()}>
        <section class="rb-camx-clips">
          <h4 class="rb-camx-clips-head">
            Clips
            <Show when={clips()?.length}>
              <small>{clips()!.length}</small>
            </Show>
          </h4>
          <Show
            when={clips()?.length}
            fallback={
              <p class="rb-cam-clips-none">
                {clips() === undefined
                  ? "Looking for clips…"
                  : clipsError()
                    ? `Could not read ${folderLabel(folder(), active()?.id ?? "")}: ${clipsError()}`
                    : `No clips in ${folderLabel(folder(), active()?.id ?? "")} yet.`}
              </p>
            }
          >
            <For each={days()}>
              {(group) => (
                <div class="rb-camx-day">
                  <span class="rb-camx-day-name">{group.day}</span>
                  <div class="rb-camx-times">
                    <For each={group.clips}>
                      {(clip) => (
                        <button
                          class="rb-camx-time"
                          data-active={playing()?.id === clip.id}
                          aria-label={`Play the clip from ${clipLabel(clip)}`}
                          onPointerDown={() => void lookUp(clip).catch(() => undefined)}
                          onClick={() => play(clip)}
                        >
                          <Icon icon={playing()?.id === clip.id && loadingClip() ? "mdi:loading" : "mdi:play"} width="13" />
                          {clipTimeText(clip)}
                        </button>
                      )}
                    </For>
                  </div>
                </div>
              )}
            </For>
          </Show>
        </section>
      </Show>
    </div>
  );
}
