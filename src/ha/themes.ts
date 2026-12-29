/**
 * What the cards in this bundle share around the widgets: their typeface and
 * the board's own themes (Aurora, Forest), as CSS for a card's shadow root.
 */
import geist from "@fontsource-variable/geist/files/geist-latin-wght-normal.woff2?inline";

/* The widgets' typeface, Geist (SIL Open Font License 1.1). A font face has
   to be declared on the page: one in a shadow root is not used. */
export function addFont(): void {
  if (document.getElementById("ha-room-board-font")) return;
  const style = document.createElement("style");
  style.id = "ha-room-board-font";
  style.textContent = `@font-face{font-family:"Geist Variable";font-style:normal;font-display:swap;font-weight:100 900;src:url(${geist}) format("woff2-variations");unicode-range:U+0000-00FF,U+0131,U+0152-0153,U+02BB-02BC,U+02C6,U+02DA,U+02DC,U+0304,U+0308,U+0329,U+2000-206F,U+20AC,U+2122,U+2191,U+2193,U+2212,U+2215,U+FEFF,U+FFFD}`;
  document.head.append(style);
}

/* Aurora: the board's own theme, dark and light following Home Assistant's
   setting. Soft glows of colour drift slowly behind frosted glass: the page
   colour stays opaque (the popups are painted with it), the card colour is
   see-through, so the panel and the tiles show the glow through a blur. The
   tokens are the ones the widgets read (src/theme.ts); `theme:
   home_assistant` leaves Home Assistant's own in charge. */
export const AURORA_CSS = `
:host([data-theme="aurora"]) {
  --background: #0b0e1a;
  --foreground: #edf0fa;
  --card: rgba(22, 26, 44, 0.46);
  --popover: #151a2c;
  --popover-foreground: #edf0fa;
  --border: rgba(255, 255, 255, 0.1);
  --primary: #8b7bff;
  --primary-foreground: #ffffff;
  --rb-glow-1: rgba(124, 92, 255, 0.7);
  --rb-glow-2: rgba(28, 196, 186, 0.5);
  --rb-glow-3: rgba(255, 92, 170, 0.34);
}
:host([data-theme="aurora"][data-mode="light"]) {
  --background: #eef0f8;
  --foreground: #161a2b;
  --card: rgba(255, 255, 255, 0.52);
  --popover: #ffffff;
  --popover-foreground: #161a2b;
  --border: rgba(22, 26, 43, 0.1);
  --primary: #5b4dff;
  --primary-foreground: #ffffff;
  --rb-glow-1: rgba(150, 128, 255, 0.6);
  --rb-glow-2: rgba(86, 186, 255, 0.5);
  --rb-glow-3: rgba(255, 168, 136, 0.48);
}
:host([data-theme="aurora"]) .ha-rb-widget {
  isolation: isolate;
  background: var(--background);
}
:host([data-theme="aurora"]) .ha-rb-widget::before {
  content: "";
  position: absolute;
  inset: -25%;
  z-index: -1;
  pointer-events: none;
  background:
    radial-gradient(38% 42% at 18% 16%, var(--rb-glow-1), transparent 70%),
    radial-gradient(42% 46% at 84% 82%, var(--rb-glow-2), transparent 72%),
    radial-gradient(30% 34% at 72% 12%, var(--rb-glow-3), transparent 70%),
    radial-gradient(34% 30% at 30% 88%, var(--rb-glow-3), transparent 72%);
  filter: blur(18px);
  animation: rb-aurora 46s ease-in-out infinite alternate;
}
@keyframes rb-aurora {
  0% { transform: translate3d(0, 0, 0) rotate(0deg) scale(1); }
  50% { transform: translate3d(4%, -3%, 0) rotate(8deg) scale(1.06); }
  100% { transform: translate3d(-3%, 4%, 0) rotate(-6deg) scale(1.02); }
}
@media (prefers-reduced-motion: reduce) {
  :host([data-theme="aurora"]) .ha-rb-widget::before { animation: none; }
}
:host([data-theme="aurora"]) .rb-panel {
  -webkit-backdrop-filter: blur(28px) saturate(150%);
  backdrop-filter: blur(28px) saturate(150%);
}
/* The bars at the foot float over the tiles in the page colour itself:
   inside the panel's own glass a second blur does not take, and any
   see-through let the tiles passing under them read through. */
:host([data-theme="aurora"]) :is(.rb-dock, .rb-act-bar) {
  background: var(--background);
  -webkit-backdrop-filter: blur(24px) saturate(160%);
  backdrop-filter: blur(24px) saturate(160%);
}
:host([data-theme="aurora"]) .rb-dock > .rb-act-bar { background: transparent; backdrop-filter: none; -webkit-backdrop-filter: none; }
`;

/* Forest: Aurora with a green touch. The night is a deep blue-green
   (#0C1D28), the accent emerald, and the glows behind the glass emerald,
   teal and a little lime; by day a pale mint with a deeper green. */
export const FOREST_CSS = `
:host([data-theme="aurora"][data-forest]) {
  --background: #0c1d28;
  --foreground: #e7f3ef;
  --card: rgba(18, 46, 56, 0.48);
  --popover: #102633;
  --popover-foreground: #e7f3ef;
  --border: rgba(190, 255, 230, 0.1);
  --primary: #2fd39a;
  --primary-foreground: #04261b;
  --rb-glow-1: rgba(16, 185, 129, 0.55);
  --rb-glow-2: rgba(20, 160, 170, 0.5);
  --rb-glow-3: rgba(150, 214, 60, 0.26);
}
:host([data-theme="aurora"][data-forest][data-mode="light"]) {
  --background: #ecf5f1;
  --foreground: #0f2a24;
  --card: rgba(255, 255, 255, 0.55);
  --popover: #ffffff;
  --popover-foreground: #0f2a24;
  --border: rgba(15, 42, 36, 0.1);
  --primary: #0e9f6e;
  --primary-foreground: #ffffff;
  --rb-glow-1: rgba(52, 211, 153, 0.5);
  --rb-glow-2: rgba(45, 180, 190, 0.42);
  --rb-glow-3: rgba(190, 230, 110, 0.45);
}
`;

/* Light mode (src/lite.ts), for a Shelly Wall Display and screens like it:
   the same board, less to draw. No blur behind the glass (the costliest
   thing there, done again on every frame anything under it moves), the
   glows standing still and unblurred (soft gradients already), and nothing
   moving on its own. Animations and transitions run in a millisecond rather
   than not at all, so what waits for their end still hears of it. */
export const LITE_CSS = `
:host([data-lite]) .ha-rb-widget::before { animation: none !important; filter: none !important; inset: 0; }
:host([data-lite]) *,
:host([data-lite]) *::before,
:host([data-lite]) *::after {
  -webkit-backdrop-filter: none !important;
  backdrop-filter: none !important;
  animation-duration: 1ms !important;
  animation-delay: 0s !important;
  animation-iteration-count: 1 !important;
  transition-duration: 1ms !important;
  transition-delay: 0s !important;
}
:host([data-lite]) .rb-en-flow,
:host([data-lite]) .rb-en-reading { filter: none !important; }
`;
