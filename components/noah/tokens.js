// Noah Monitoring design tokens. Mirrored as CSS variables in styles/noah.css. See DESIGN.md.
// Neutral surfaces, deep teal for anything interactive, coral as the single accent. No purple.
// Keep the two files in sync.

export const LIGHT = {
  BG: "#F2F4F5",
  SURFACE: "#FFFFFF",
  SURFACE_2: "#E9EDEF",
  BORDER: "#D9DFE2",      // hairlines only
  TEXT: "#0E1A1D",
  MUTED: "#55656B",       // 6.1:1 on SURFACE
  FAINT: "#A9B5B9",       // dividers, disabled only. Never text.
  PRIMARY: "#0A6470",     // white text on it: 6.9:1
  PRIMARY_HOVER: "#084F59",
  ON_PRIMARY: "#FFFFFF",
  ACCENT: "#E8553B",      // coral: logo sun, low battery. Nothing else.
  ACCENT_TEXT: "#B23A22", // 6.0:1 on SURFACE
  ON_ACCENT: "#0E1A1D",
  SUCCESS: "#17794F",
  WARN: "#8A5A00",
  DANGER: "#C22F3D",      // white text on it: 5.6:1
  FOCUS: "#0A6470",
};

export const DARK = {
  BG: "#0A0E0F",
  SURFACE: "#151A1C",
  SURFACE_2: "#212A2D",
  BORDER: "#2B3538",
  TEXT: "#F1F5F6",
  MUTED: "#9AA8AD",       // 7.1:1 on SURFACE
  FAINT: "#4A565A",
  PRIMARY: "#4CC3CF",
  PRIMARY_HOVER: "#74D3DC",
  ON_PRIMARY: "#04262B",
  ACCENT: "#FF7A5F",
  ACCENT_TEXT: "#FF9079",
  ON_ACCENT: "#2A0E07",
  SUCCESS: "#4CD197",
  WARN: "#F2B84B",
  DANGER: "#FF6B78",
  FOCUS: "#74D3DC",
};

// Chart series. These are CSS variables so charts follow the theme (SVG fill/stroke and
// inline styles both accept var()). One color, one meaning, everywhere:
// solar amber, battery green, grid import rose, grid export cyan, load blue.
export const SERIES = {
  SOLAR: "var(--nz-solar)",
  MICRO: "var(--nz-micro)",
  BATTERY: "var(--nz-battery)",
  GRID_IMPORT: "var(--nz-grid-import)",
  GRID_EXPORT: "var(--nz-grid-export)",
  LOAD: "var(--nz-load)",
  GEN: "var(--nz-gen)",
  EXT: "var(--nz-ext)", // external battery chargers (Comm Hub estimate), lime
  SOC: "var(--nz-battery)", // drawn dashed, so it never needs its own hue
};

// Small-text twins of the series fills (AA on the card surface in both themes).
export const SERIES_TEXT = {
  SOLAR: "var(--nz-solar-text)",
  BATTERY: "var(--nz-battery-text)",
  GRID_IMPORT: "var(--nz-grid-import-text)",
  GRID_EXPORT: "var(--nz-grid-export-text)",
  LOAD: "var(--nz-load-text)",
  EXT: "var(--nz-ext-text)",
};

// Raw hex for places CSS variables cannot reach (canvas, email, exports).
export const SERIES_HEX = {
  light: { SOLAR: "#F0A81C", MICRO: "#C97A00", BATTERY: "#1FA971", GRID_IMPORT: "#D64562", GRID_EXPORT: "#12A3B5", LOAD: "#2F6FE4", GEN: "#8C7A52", EXT: "#9ABF1B" },
  dark: { SOLAR: "#F6B73C", MICRO: "#FFD36B", BATTERY: "#34C98A", GRID_IMPORT: "#F0627A", GRID_EXPORT: "#3CC8D6", LOAD: "#5B9BFF", GEN: "#B9A67C", EXT: "#C4E04A" },
};

// Six stable per-inverter shades (themed). Index by inverter position, never by sort order.
// teal, coral, brass, blue, olive, slate.
export const INVERTER_SHADES = [1, 2, 3, 4, 5, 6].map((n) => `var(--nz-inv-${n})`);
export const inverterColor = (i) => INVERTER_SHADES[((i % 6) + 6) % 6];

// Logo colors are fixed (not themed) so the mark looks the same everywhere.
export const BRAND = {
  DEEP: "#07424D",
  TEAL: "#0A6470",
  WAVE: "#4CC3CF",
  HULL: "#F2F4F5",
  SUN: "#E8553B",
  SUN_GLOW: "#F2F4F5", // rays are pale now: coral appears once, on the sun
};

export const RADIUS = { sm: 6, md: 10, lg: 16, pill: 999 };
export const FS = {
  caption: "var(--nz-fs-caption)",
  small: "var(--nz-fs-small)",
  body: "var(--nz-fs-body)",
  lead: "var(--nz-fs-lead)",
  h3: "var(--nz-fs-h3)",
  h2: "var(--nz-fs-h2)",
  h1: "var(--nz-fs-h1)",
  large: "var(--nz-fs-large)",
  display: "var(--nz-fs-display)",
};

// PV strings: hue = MPPT number (teal, brass, olive: clear of solar, load, grid and battery), shade = inverter position.
// No purple, and none of the existing series colors is changed.
const STRING_HUE = [0, 2, 4]; // indexes into INVERTER_SHADES
const STRING_MIX = ["", " 62%, white", " 74%, black", " 42%, white", " 56%, black", " 28%, white"];
export function stringColor(mppt, invIndex = 0) {
  const base = inverterColor(STRING_HUE[(((Number(mppt) || 1) - 1) % 3 + 3) % 3]);
  const mix = STRING_MIX[((invIndex % 6) + 6) % 6];
  return mix ? `color-mix(in srgb, ${base}${mix})` : base;
}
