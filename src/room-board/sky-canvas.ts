/**
 * What moves in the header's sky, drawn on a canvas: rain, snow, lightning,
 * stars, gusts and the sun's glare.
 *
 * The sky's colour, the sun or moon and the clouds stay in CSS (they are
 * big, soft and slow, which CSS does well). What a phone's weather app makes
 * feel alive are the small things in their hundreds, each at its own depth:
 * a streak of rain that is thin, faint and slow far off and long, bright and
 * fast close by, flakes that sway as they fall, a bolt that forks and lights
 * the clouds. Repeating CSS gradients can only slide a sheet of identical
 * marks; particles can each be different.
 *
 * It costs nothing it does not have to: one still frame with reduced
 * motion, nothing while the board is off screen or
 * the tab hidden, no more than twice the CSS pixels, and sprites drawn once
 * for the soft things (flakes, stars) instead of blurring each frame.
 */

import type { Scene } from "../weather/util";
import { lite } from "../lite";

export type SkyState = {
  scene: Scene;
  night: boolean;
  /** Pouring, or a thunderstorm with rain. */
  heavy: boolean;
  /** km/h, when the weather says. Slants the rain and blows the snow. */
  wind?: number;
};

type Drop = { x: number; y: number; z: number; len: number; speed: number; floor: number };
type Splash = { x: number; y: number; vx: number; vy: number; life: number; z: number };
type Flake = { x: number; y: number; z: number; r: number; speed: number; phase: number; sway: number };
type Star = { x: number; y: number; r: number; phase: number; rate: number; base: number };
type Gust = { x: number; y: number; len: number; speed: number; life: number; bend: number };
type Bolt = { paths: Array<Array<[number, number]>>; age: number; flashes: number[] };
type Meteor = { x: number; y: number; vx: number; vy: number; life: number };

const rand = (a: number, b: number) => a + Math.random() * (b - a);
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));

/** A soft round sprite: drawn once, stamped many times. */
function sprite(size: number, stops: Array<[number, string]>): HTMLCanvasElement {
  const c = document.createElement("canvas");
  c.width = c.height = size;
  const g = c.getContext("2d")!;
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [at, colour] of stops) grad.addColorStop(at, colour);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  return c;
}

/** A seeded random, so a cloud sheet comes out the same every time. */
function seeded(seed: number): () => number {
  let a = seed;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/**
 * A sheet of cloud that tiles: fractal value noise on a wrapping lattice,
 * thresholded into soft-edged white with alpha. Drawn once; the sky drifts
 * it as a repeating pattern, so no frame pays for the noise.
 *
 * `cover` is where the noise turns to cloud (lower, more cloud), `soft` how
 * gradually; `base` the coarsest lattice (fewer, bigger masses when small).
 */
function cloudSheet(size: number, seed: number, base: number, octaves: number, cover: number, soft: number): HTMLCanvasElement {
  const rnd = seeded(seed);
  const field = new Float32Array(size * size);
  let amp = 1;
  let total = 0;
  for (let o = 0; o < octaves; o++) {
    const period = base << o;
    const lattice = Float32Array.from({ length: period * period }, () => rnd());
    const cell = size / period;
    for (let y = 0; y < size; y++) {
      const fy = y / cell;
      const y0 = Math.floor(fy);
      const ty = fy - y0;
      const sy = ty * ty * (3 - 2 * ty);
      const r0 = (y0 % period) * period;
      const r1 = ((y0 + 1) % period) * period;
      for (let x = 0; x < size; x++) {
        const fx = x / cell;
        const x0 = Math.floor(fx);
        const tx = fx - x0;
        const sx = tx * tx * (3 - 2 * tx);
        const c0 = x0 % period;
        const c1 = (x0 + 1) % period;
        const top = lattice[r0 + c0]! + (lattice[r0 + c1]! - lattice[r0 + c0]!) * sx;
        const bottom = lattice[r1 + c0]! + (lattice[r1 + c1]! - lattice[r1 + c0]!) * sx;
        field[y * size + x]! += (top + (bottom - top) * sy) * amp;
      }
    }
    total += amp;
    amp *= 0.5;
  }
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d")!;
  const image = g.createImageData(size, size);
  for (let i = 0; i < field.length; i++) {
    const t = clamp((field[i]! / total - cover + soft) / (2 * soft), 0, 1);
    image.data[i * 4] = image.data[i * 4 + 1] = image.data[i * 4 + 2] = 255;
    image.data[i * 4 + 3] = Math.round(t * t * (3 - 2 * t) * 255);
  }
  g.putImageData(image, 0, 0);
  return canvas;
}

/* How each weather's cloud looks: where the noise turns to cloud (lower is
   more of it), how fast it drifts, and its colour at the top and the foot
   by day and by night. The deck is densest at the top and thins towards
   the foot, as an overcast sky seen from the ground does. */
type CloudLook = { cover: number; drift: number; day: [string, string]; night: [string, string] };
const CLOUD_LOOK: Partial<Record<Scene, CloudLook>> = {
  cloud: { cover: 0.52, drift: 1, day: ["250 246 252", "226 224 240"], night: ["104 112 140", "62 70 94"] },
  partly: { cover: 0.57, drift: 1, day: ["250 250 255", "226 230 242"], night: ["98 106 134", "60 66 90"] },
  wind: { cover: 0.58, drift: 3.2, day: ["250 250 255", "226 230 242"], night: ["98 106 134", "60 66 90"] },
  rain: { cover: 0.43, drift: 1.4, day: ["186 192 204", "140 148 164"], night: ["78 86 104", "46 52 68"] },
  storm: { cover: 0.41, drift: 1.8, day: ["132 136 156", "88 92 114"], night: ["66 70 92", "36 38 56"] },
  snow: { cover: 0.45, drift: 0.7, day: ["242 245 250", "210 216 228"], night: ["122 130 152", "80 88 110"] },
};

/** A bolt by midpoint displacement, with a branch or two off it. */
function makeBolt(w: number, h: number): Bolt["paths"] {
  const jag = (x0: number, y0: number, x1: number, y1: number, spread: number, depth: number): Array<[number, number]> => {
    let pts: Array<[number, number]> = [[x0, y0], [x1, y1]];
    for (let d = 0; d < depth; d++) {
      const next: Array<[number, number]> = [pts[0]!];
      for (let i = 1; i < pts.length; i++) {
        const [ax, ay] = pts[i - 1]!;
        const [bx, by] = pts[i]!;
        next.push([(ax + bx) / 2 + rand(-spread, spread), (ay + by) / 2 + rand(-spread, spread) * 0.3], [bx, by]);
      }
      pts = next;
      spread /= 2;
    }
    return pts;
  };
  const x0 = rand(w * 0.15, w * 0.85);
  const main = jag(x0, -10, x0 + rand(-w * 0.25, w * 0.25), h * rand(0.55, 0.85), w * 0.18, 6);
  const paths = [main];
  const branches = Math.random() < 0.7 ? (Math.random() < 0.5 ? 2 : 1) : 0;
  for (let b = 0; b < branches; b++) {
    const from = main[Math.floor(rand(main.length * 0.2, main.length * 0.6))]!;
    const dir = Math.random() < 0.5 ? -1 : 1;
    paths.push(jag(from[0], from[1], from[0] + dir * rand(w * 0.08, w * 0.22), from[1] + rand(h * 0.12, h * 0.3), w * 0.07, 5));
  }
  return paths;
}

export type Sky = { stop: () => void; refresh: () => void };

export function startSky(canvas: HTMLCanvasElement, read: () => SkyState): Sky {
  const ctx = canvas.getContext("2d");
  if (!ctx) return { stop: () => {}, refresh: () => {} };

  const reduced = window.matchMedia?.("(prefers-reduced-motion: reduce)");
  const still = () => !!reduced?.matches || lite();

  let w = 0;
  let h = 0;
  let dpr = 1;
  let drops: Drop[] = [];
  let splashes: Splash[] = [];
  let flakes: Flake[] = [];
  let stars: Star[] = [];
  let gusts: Gust[] = [];
  let bolt: Bolt | undefined;
  let meteor: Meteor | undefined;
  let nextBolt = rand(1.5, 4);
  let nextMeteor = rand(6, 14);
  let built = "";
  let time = 0;

  const flakeSprite = sprite(32, [[0, "rgb(255 255 255 / 1)"], [0.35, "rgb(255 255 255 / 0.85)"], [1, "rgb(255 255 255 / 0)"]]);
  const starSprite = sprite(16, [[0, "rgb(255 255 255 / 1)"], [0.25, "rgb(235 240 255 / 0.8)"], [1, "rgb(235 240 255 / 0)"]]);

  /* The cloud deck: three sheets of different grain drifting at their own
     pace over each other — a broad body, a finer one through it, and long
     wisps stretched across — so the sky seems to change as well as move.
     Drawn on a layer of its own, then coloured and thinned towards the foot
     in one step (source-in), and laid over the sky. */
  const SHEET = 384;
  const sheets = new Map<number, HTMLCanvasElement[]>();
  const sheetsFor = (cover: number) => {
    let found = sheets.get(cover);
    if (!found) {
      found = [
        cloudSheet(SHEET, 11, 3, 6, cover, 0.075),
        cloudSheet(SHEET, 29, 6, 5, cover + 0.03, 0.06),
        cloudSheet(SHEET, 47, 4, 6, cover + 0.05, 0.09),
      ];
      sheets.set(cover, found);
    }
    return found;
  };
  const layer = document.createElement("canvas");
  const lc = layer.getContext("2d")!;
  /* Each sheet: its scale (screen widths a tile spans), how much wider than
     tall (wisps), its drift in px/s, and how much of it shows. */
  const DECK: Array<{ span: number; stretch: number; speed: number; alpha: number }> = [
    { span: 1.8, stretch: 1.3, speed: 5, alpha: 0.95 },
    { span: 1.05, stretch: 1.15, speed: 9, alpha: 0.6 },
    { span: 1.4, stretch: 2.6, speed: 14, alpha: 0.45 },
  ];
  function drawClouds(s: SkyState) {
    const look = CLOUD_LOOK[s.scene];
    if (!look || !w || !h) return;
    if (layer.width !== canvas.width || layer.height !== canvas.height) {
      layer.width = canvas.width;
      layer.height = canvas.height;
    }
    lc.setTransform(dpr, 0, 0, dpr, 0, 0);
    lc.globalCompositeOperation = "source-over";
    lc.globalAlpha = 1;
    lc.clearRect(0, 0, w, h);
    const tiles = sheetsFor(look.cover);
    const breeze = look.drift * (0.7 + clamp((s.wind ?? 10) / 40, 0, 1.2));
    DECK.forEach((sheet, i) => {
      const pattern = lc.createPattern(tiles[i]!, "repeat");
      if (!pattern) return;
      const k = (w * sheet.span) / SHEET;
      const tileW = SHEET * k * sheet.stretch;
      const x = -((time * sheet.speed * breeze) % tileW);
      pattern.setTransform(new DOMMatrix().translateSelf(x, -i * 37).scaleSelf(k * sheet.stretch, k));
      lc.globalAlpha = sheet.alpha;
      lc.fillStyle = pattern;
      lc.fillRect(0, 0, w, h);
    });
    const [top, foot] = s.night ? look.night : look.day;
    const tint = lc.createLinearGradient(0, 0, 0, h);
    tint.addColorStop(0, `rgb(${top} / 1)`);
    tint.addColorStop(0.55, `rgb(${foot} / 0.95)`);
    tint.addColorStop(1, `rgb(${foot} / 0.75)`);
    lc.globalAlpha = 1;
    lc.globalCompositeOperation = "source-in";
    lc.fillStyle = tint;
    lc.fillRect(0, 0, w, h);
    lc.globalCompositeOperation = "source-over";
    ctx!.globalAlpha = 1;
    ctx!.drawImage(layer, 0, 0, w, h);
  }

  const area = () => (w * h) / 10000;
  const rainy = (s: SkyState) => s.scene === "rain" || s.scene === "storm";
  const starry = (s: SkyState) => s.night && (s.scene === "moon" || s.scene === "sun" || s.scene === "partly" || s.scene === "wind");
  /* Wind in km/h to a slant: a breath of it leans the rain a little, a gale a lot. */
  const slant = (s: SkyState) => 0.06 + clamp((s.wind ?? 10) / 70, 0, 1) * 0.34;

  const newDrop = (s: SkyState, anywhere: boolean): Drop => {
    const z = Math.random() ** 1.6; // most drops far off
    return {
      x: rand(-w * 0.2, w * 1.05),
      y: anywhere ? rand(-h, h) : rand(-h * 0.3, -10),
      z,
      len: (s.heavy ? 18 : 12) + z * (s.heavy ? 34 : 24),
      speed: (s.heavy ? 900 : 700) + z * 900,
      floor: rand(h * 0.86, h * 1.02),
    };
  };
  const newFlake = (anywhere: boolean): Flake => {
    const z = Math.random() ** 1.4;
    return {
      x: rand(-20, w + 20),
      y: anywhere ? rand(-20, h) : rand(-40, -8),
      z,
      r: 1.2 + z * 4,
      speed: 14 + z * 52,
      phase: rand(0, Math.PI * 2),
      sway: rand(6, 18) * (0.5 + z),
    };
  };

  /* Each scene gets its own crowd, rebuilt when the scene or the size changes. */
  function build(s: SkyState) {
    const key = `${s.scene}|${s.night}|${s.heavy}|${w}|${h}`;
    if (key === built) return;
    built = key;
    drops = rainy(s) ? Array.from({ length: Math.round(area() * (s.heavy ? 11 : 6.5)) }, () => newDrop(s, true)) : [];
    splashes = [];
    flakes = s.scene === "snow" ? Array.from({ length: Math.round(area() * 7) }, () => newFlake(true)) : [];
    stars = starry(s)
      ? Array.from({ length: Math.round(area() * 3.5) }, () => ({
          x: rand(0, w),
          y: rand(0, h * 0.8),
          r: rand(0.6, 1.9) * (Math.random() < 0.08 ? 1.6 : 1),
          phase: rand(0, Math.PI * 2),
          rate: rand(0.6, 2.2),
          base: rand(0.45, 1),
        }))
      : [];
    gusts = [];
    bolt = undefined;
    meteor = undefined;
  }

  function resize() {
    const r = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    w = Math.max(1, Math.round(r.width));
    h = Math.max(1, Math.round(r.height));
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }

  function step(s: SkyState, dt: number) {
    time += dt;
    const lean = slant(s);
    for (let i = 0; i < drops.length; i++) {
      const d = drops[i]!;
      d.y += d.speed * dt;
      d.x += d.speed * lean * dt;
      if (d.y > d.floor) {
        /* The nearest drops break into a few beads where they land. */
        if (d.z > 0.75 && splashes.length < 120) {
          for (let k = 0; k < 3; k++) {
            splashes.push({ x: d.x, y: d.floor, vx: rand(-60, 60) + lean * 60, vy: rand(-150, -60) * (0.6 + d.z * 0.6), life: rand(0.25, 0.45), z: d.z });
          }
        }
        drops[i] = newDrop(s, false);
      }
    }
    for (let i = splashes.length - 1; i >= 0; i--) {
      const p = splashes[i]!;
      p.life -= dt;
      p.vy += 700 * dt;
      p.x += p.vx * dt;
      p.y += p.vy * dt;
      if (p.life <= 0) splashes.splice(i, 1);
    }
    const blow = (s.wind ?? 8) * 1.2;
    for (let i = 0; i < flakes.length; i++) {
      const f = flakes[i]!;
      f.y += f.speed * dt;
      f.x += (Math.sin(time * 0.9 + f.phase) * f.sway + blow * (0.4 + f.z)) * dt;
      if (f.y > h + 10 || f.x > w + 30) flakes[i] = newFlake(false);
    }

    if (s.scene === "storm") {
      nextBolt -= dt;
      if (nextBolt <= 0) {
        bolt = { paths: makeBolt(w, h), age: 0, flashes: Math.random() < 0.6 ? [0, 0.16, 0.3] : [0, 0.12] };
        nextBolt = rand(4, 10);
      }
      if (bolt) {
        bolt.age += dt;
        if (bolt.age > 0.9) bolt = undefined;
      }
    }

    if (s.scene === "wind" || (s.scene === "partly" && (s.wind ?? 0) > 30)) {
      if (gusts.length < 7 && Math.random() < dt * 2.2) {
        gusts.push({ x: -rand(60, 200), y: rand(h * 0.1, h * 0.75), len: rand(80, 220), speed: rand(320, 520), life: 0, bend: rand(-14, 14) });
      }
      for (let i = gusts.length - 1; i >= 0; i--) {
        const g = gusts[i]!;
        g.x += g.speed * dt;
        g.life += dt;
        if (g.x - g.len > w) gusts.splice(i, 1);
      }
    }

    if (stars.length && s.scene !== "wind") {
      nextMeteor -= dt;
      if (nextMeteor <= 0 && !meteor) {
        meteor = { x: rand(w * 0.3, w * 1.1), y: rand(-10, h * 0.25), vx: -rand(420, 620), vy: rand(160, 260), life: 0 };
        nextMeteor = rand(10, 24);
      }
      if (meteor) {
        meteor.life += dt;
        meteor.x += meteor.vx * dt;
        meteor.y += meteor.vy * dt;
        if (meteor.life > 1.1) meteor = undefined;
      }
    }
  }

  /** How bright the storm's flash is now: a quick double or triple flicker. */
  function flashLevel(): number {
    if (!bolt) return 0;
    let level = 0;
    for (const at of bolt.flashes) {
      const t = bolt.age - at;
      if (t >= 0 && t < 0.25) level = Math.max(level, 1 - t / 0.25);
    }
    return level;
  }

  function draw(s: SkyState) {
    ctx!.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx!.clearRect(0, 0, w, h);

    /* Stars first, behind everything; they twinkle each at its own pace. */
    for (const st of stars) {
      const a = st.base * (0.55 + 0.45 * Math.sin(time * st.rate + st.phase));
      const size = st.r * 4;
      ctx!.globalAlpha = a;
      ctx!.drawImage(starSprite, st.x - size / 2, st.y - size / 2, size, size);
    }
    if (meteor) {
      const fade = meteor.life < 0.15 ? meteor.life / 0.15 : 1 - (meteor.life - 0.15) / 0.95;
      const tail = 0.22;
      const g = ctx!.createLinearGradient(meteor.x, meteor.y, meteor.x - meteor.vx * tail, meteor.y - meteor.vy * tail);
      g.addColorStop(0, `rgb(255 255 255 / ${clamp(fade, 0, 1)})`);
      g.addColorStop(1, "rgb(255 255 255 / 0)");
      ctx!.globalAlpha = 1;
      ctx!.strokeStyle = g;
      ctx!.lineWidth = 1.6;
      ctx!.lineCap = "round";
      ctx!.beginPath();
      ctx!.moveTo(meteor.x, meteor.y);
      ctx!.lineTo(meteor.x - meteor.vx * tail, meteor.y - meteor.vy * tail);
      ctx!.stroke();
    }

    /* The cloud deck, over the stars and under the glare and the weather. */
    drawClouds(s);

    /* The sun's glare: a few soft rings along the line from it through the
       middle, breathing slowly — the camera's flare, not the sun itself. */
    if (!s.night && (s.scene === "sun" || s.scene === "partly")) {
      const sx = w * 0.78;
      const sy = h * 0.16;
      const breathe = 0.75 + 0.25 * Math.sin(time * 0.5);
      const rings: Array<[number, number, number]> = [[0.35, 26, 0.1], [0.6, 12, 0.14], [0.85, 40, 0.06], [1.15, 18, 0.1]];
      for (const [along, r, a] of rings) {
        const x = sx + (w * 0.5 - sx) * along * 2;
        const y = sy + (h * 0.55 - sy) * along * 2;
        const g = ctx!.createRadialGradient(x, y, 0, x, y, r);
        g.addColorStop(0, `rgb(255 244 214 / ${a * breathe})`);
        g.addColorStop(0.7, `rgb(255 236 190 / ${a * 0.5 * breathe})`);
        g.addColorStop(1, "rgb(255 236 190 / 0)");
        ctx!.globalAlpha = s.scene === "partly" ? 0.6 : 1;
        ctx!.fillStyle = g;
        ctx!.beginPath();
        ctx!.arc(x, y, r, 0, Math.PI * 2);
        ctx!.fill();
      }
    }

    /* Gusts: faint curved strokes swept across, thinning at both ends. */
    for (const g of gusts) {
      const fade = clamp(g.life * 3, 0, 1) * 0.35;
      const grad = ctx!.createLinearGradient(g.x - g.len, 0, g.x, 0);
      grad.addColorStop(0, "rgb(255 255 255 / 0)");
      grad.addColorStop(0.6, `rgb(255 255 255 / ${fade})`);
      grad.addColorStop(1, "rgb(255 255 255 / 0)");
      ctx!.globalAlpha = 1;
      ctx!.strokeStyle = grad;
      ctx!.lineWidth = 1.3;
      ctx!.beginPath();
      ctx!.moveTo(g.x - g.len, g.y);
      ctx!.quadraticCurveTo(g.x - g.len / 2, g.y + g.bend, g.x, g.y);
      ctx!.stroke();
    }

    /* Rain: three depths in one pass, each streak as long, wide and bright
       as it is near, all leaning with the wind. */
    if (drops.length) {
      const lean = slant(s);
      ctx!.lineCap = "round";
      for (const band of [0, 1, 2]) {
        ctx!.beginPath();
        let any = false;
        for (const d of drops) {
          if ((d.z < 0.33 ? 0 : d.z < 0.7 ? 1 : 2) !== band) continue;
          ctx!.moveTo(d.x, d.y);
          ctx!.lineTo(d.x - d.len * lean, d.y - d.len);
          any = true;
        }
        if (!any) continue;
        ctx!.globalAlpha = s.night ? [0.18, 0.28, 0.42][band]! : [0.22, 0.34, 0.5][band]!;
        ctx!.strokeStyle = "rgb(225 236 250)";
        ctx!.lineWidth = [0.7, 1.1, 1.7][band]!;
        ctx!.stroke();
      }
      ctx!.fillStyle = "rgb(225 236 250)";
      for (const p of splashes) {
        ctx!.globalAlpha = clamp(p.life * 1.6, 0, 0.55);
        ctx!.beginPath();
        ctx!.arc(p.x, p.y, 0.5 + p.z * 0.6, 0, Math.PI * 2);
        ctx!.fill();
      }
    }

    /* Snow: soft flakes, the near ones bigger, brighter and faster. */
    for (const f of flakes) {
      const size = f.r * 3.2;
      ctx!.globalAlpha = 0.55 + f.z * 0.45;
      ctx!.drawImage(flakeSprite, f.x - size / 2, f.y - size / 2, size, size);
    }

    /* Lightning: the bolt with its glow, and the whole sky lit with it. */
    const flash = flashLevel();
    if (bolt && flash > 0) {
      ctx!.globalAlpha = flash * 0.5;
      const wash = ctx!.createRadialGradient(bolt.paths[0]![0]![0], 0, 0, bolt.paths[0]![0]![0], 0, Math.max(w, h));
      wash.addColorStop(0, "rgb(235 240 255)");
      wash.addColorStop(1, "rgb(235 240 255 / 0)");
      ctx!.fillStyle = wash;
      ctx!.fillRect(0, 0, w, h);
      ctx!.lineJoin = "round";
      ctx!.lineCap = "round";
      bolt.paths.forEach((path, index) => {
        ctx!.beginPath();
        path.forEach(([x, y], i) => (i ? ctx!.lineTo(x, y) : ctx!.moveTo(x, y)));
        /* A wide violet glow first, then the white-hot core over it. */
        ctx!.globalAlpha = flash * (index ? 0.35 : 0.55);
        ctx!.strokeStyle = "rgb(170 185 255)";
        ctx!.lineWidth = index ? 5 : 9;
        ctx!.shadowColor = "rgb(170 185 255)";
        ctx!.shadowBlur = 28;
        ctx!.stroke();
        ctx!.globalAlpha = flash * (index ? 0.75 : 1);
        ctx!.strokeStyle = "#fff";
        ctx!.lineWidth = index ? 1.4 : 2.6;
        ctx!.shadowBlur = 10;
        ctx!.stroke();
      });
      ctx!.shadowBlur = 0;
    }
    ctx!.globalAlpha = 1;
  }

  /* The loop: runs only while there is something to move and it can be seen. */
  let raf = 0;
  let last = 0;
  let visible = true;
  const moving = (s: SkyState) =>
    rainy(s) || s.scene === "snow" || s.scene === "wind" || !!CLOUD_LOOK[s.scene] || stars.length > 0 || (!s.night && (s.scene === "sun" || s.scene === "partly"));

  function frame(now: number) {
    raf = 0;
    const s = read();
    build(s);
    const dt = last ? Math.min((now - last) / 1000, 0.05) : 0.016;
    last = now;
    step(s, dt);
    draw(s);
    schedule();
  }
  function schedule() {
    if (raf) return;
    const s = read();
    if (still() || !visible || document.hidden || !moving(s)) {
      last = 0;
      /* One frame, so a still sky still shows its rain, snow and stars. */
      build(s);
      draw(s);
      return;
    }
    raf = requestAnimationFrame(frame);
  }
  const wake = () => schedule();

  resize();
  const sizer = new ResizeObserver(() => {
    resize();
    built = "";
    if (!raf) schedule();
  });
  sizer.observe(canvas);
  const seen = new IntersectionObserver((entries) => {
    visible = entries.some((entry) => entry.isIntersecting);
    if (visible) schedule();
  });
  seen.observe(canvas);
  document.addEventListener("visibilitychange", wake);
  reduced?.addEventListener?.("change", wake);
  schedule();

  return {
    /* What it shows changed: a still sky draws again, a running one reads it next frame. */
    refresh: wake,
    stop: () => {
      if (raf) cancelAnimationFrame(raf);
      raf = 0;
      sizer.disconnect();
      seen.disconnect();
      document.removeEventListener("visibilitychange", wake);
      reduced?.removeEventListener?.("change", wake);
    },
  };
}
