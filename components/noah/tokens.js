// Noah Monitoring design tokens. Mirrored as CSS variables in styles/noah.css.
// Deep ocean teal + sunrise coral. Keep the two files in sync.

export const LIGHT = {
  BG: "#F1F7F8",
  SURFACE: "#FFFFFF",
  SURFACE_2: "#E6F0F2",
  BORDER: "#CFDFE3",
  TEXT: "#0A2A33",        // 14.6:1 on SURFACE
  MUTED: "#476470",       // 6.3:1 on SURFACE
  FAINT: "#9BB2B9",       // borders, dividers, disabled only. Never text.
  PRIMARY: "#0B6E7C",     // white text on it: 5.9:1
  PRIMARY_HOVER: "#095A66",
  ON_PRIMARY: "#FFFFFF",
  ACCENT: "#F2634A",      // fills, icons. Dark text on it, not white.
  ACCENT_TEXT: "#B4381F", // 5.9:1 on SURFACE
  ON_ACCENT: "#0A2A33",
  SUCCESS: "#14805A",
  WARN: "#8F5F00",
  DANGER: "#C02537",      // white text on it: 5.9:1
  FOCUS: "#0B6E7C",
};

export const DARK = {
  BG: "#051A20",
  SURFACE: "#0C2830",
  SURFACE_2: "#12363F",
  BORDER: "#22474F",
  TEXT: "#E7F3F5",
  MUTED: "#9CB9C0",
  FAINT: "#4C6B73",
  PRIMARY: "#35C6D2",
  PRIMARY_HOVER: "#5AD6E0",
  ON_PRIMARY: "#04222A",
  ACCENT: "#FF8A70",
  ACCENT_TEXT: "#FF9C85",
  ON_ACCENT: "#2A0E07",
  SUCCESS: "#4FD39B",
  WARN: "#F0BC55",
  DANGER: "#FF7483",
  FOCUS: "#5AD6E0",
};

// Chart series. Same hues in both themes, tuned to read on light and dark surfaces.
export const SERIES = {
  SOLAR: "#F2A91E",       // sunrise gold
  BATTERY: "#12B886",     // sea green
  GRID_IMPORT: "#D9466F", // rose
  GRID_EXPORT: "#3A86D4", // sky blue
  LOAD: "#7B5CE0",        // violet
  SOC: "#0E9F74",
};

// Small-text twins of the series fills (AA on white).
export const SERIES_TEXT = {
  SOLAR: "#8A5A00",
  BATTERY: "#0B7655",
  GRID_IMPORT: "#B02C55",
  GRID_EXPORT: "#1F63AB",
  LOAD: "#5B3CC4",
};

// Six stable per-inverter shades. Index by inverter position, never by sort order.
export const INVERTER_SHADES = [
  "#0B8494", // teal
  "#F2634A", // coral
  "#7B5CE0", // violet
  "#C99A1A", // brass
  "#3A86D4", // sky
  "#5E7F8A", // slate
];
export const inverterColor = (i) => INVERTER_SHADES[((i % 6) + 6) % 6];

// Logo colors are fixed (not themed) so the mark looks the same everywhere.
export const BRAND = {
  DEEP: "#07424D",
  TEAL: "#0B6E7C",
  WAVE: "#5AD6E0",
  HULL: "#F1F7F8",
  SUN: "#F2634A",
  SUN_GLOW: "#FFB36B",
};

export const RADIUS = { sm: 8, md: 12, lg: 18, pill: 999 };
export const FS = {
  caption: "var(--nz-fs-caption)",
  small: "var(--nz-fs-small)",
  body: "var(--nz-fs-body)",
  lead: "var(--nz-fs-lead)",
  h3: "var(--nz-fs-h3)",
  h2: "var(--nz-fs-h2)",
  h1: "var(--nz-fs-h1)",
  display: "var(--nz-fs-display)",
};
