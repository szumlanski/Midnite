import { useId } from "react";
import { BRAND } from "./tokens";

// Noah Monitoring mark: an ark riding a wave, carrying the sun.
// Round teal badge, coral sun as cargo, pale hull, bright wave line.
// <NoahLogo size={40} /> for the mark, <NoahLogo size={32} wordmark /> for mark + name.
export function NoahLogo({ size = 40, wordmark = false, title = "Noah Monitoring", style, className }) {
  const uid = useId().replace(/:/g, "");
  const clip = `nz-logo-clip-${uid}`;
  const sky = `nz-logo-sky-${uid}`;

  const mark = (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      role={wordmark ? undefined : "img"}
      aria-label={wordmark ? undefined : title}
      aria-hidden={wordmark ? true : undefined}
      style={{ display: "block", flex: "none" }}
    >
      <defs>
        <clipPath id={clip}><circle cx="32" cy="32" r="32" /></clipPath>
        <linearGradient id={sky} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor={BRAND.TEAL} />
          <stop offset="1" stopColor={BRAND.DEEP} />
        </linearGradient>
      </defs>
      <g clipPath={`url(#${clip})`}>
        <rect width="64" height="64" fill={`url(#${sky})`} />
        {/* sun rays */}
        <g stroke={BRAND.SUN_GLOW} strokeWidth="2.6" strokeLinecap="round">
          <path d="M32 9v5" />
          <path d="M17.5 15.5l3.4 3.6" />
          <path d="M46.5 15.5l-3.4 3.6" />
          <path d="M11 29h4.6" />
          <path d="M53 29h-4.6" />
        </g>
        {/* sun, sitting in the ark */}
        <circle cx="32" cy="33" r="11.5" fill={BRAND.SUN} />
        {/* hull */}
        <path d="M10 34h44c-1.6 9.6-10 15-22 15S11.6 43.600 10 34z" fill={BRAND.HULL} />
        <path d="M16 39.500h32" stroke={BRAND.TEAL} strokeWidth="1.800" strokeLinecap="round" opacity="0.45" />
        {/* waves */}
        <path
          d="M-2 52c4-4.500 8-4.500 12 0s8 4.500 12 0 8-4.500 12 0 8 4.500 12 0 8-4.500 12 0 8 4.500 12 0v14H-2z"
          fill={BRAND.DEEP}
        />
        <path
          d="M-2 52c4-4.500 8-4.500 12 0s8 4.500 12 0 8-4.500 12 0 8 4.500 12 0 8-4.500 12 0 8 4.500 12 0"
          fill="none"
          stroke={BRAND.WAVE}
          strokeWidth="2.600"
          strokeLinecap="round"
        />
      </g>
    </svg>
  );

  if (!wordmark) {
    return <span className={className} style={{ display: "inline-flex", ...style }}>{mark}</span>;
  }

  return (
    <span
      className={className}
      role="img"
      aria-label={title}
      style={{ display: "inline-flex", alignItems: "center", gap: Math.round(size * 0.3), color: "var(--nz-text, #0A2A33)", ...style }}
    >
      {mark}
      <span style={{ display: "flex", flexDirection: "column", lineHeight: 1 }}>
        <span style={{ fontSize: Math.round(size * 0.56), fontWeight: 800, letterSpacing: "-0.03em" }}>Noah</span>
        <span
          style={{
            marginTop: Math.round(size * 0.08),
            fontSize: Math.max(10, Math.round(size * 0.26)),
            fontWeight: 600,
            letterSpacing: "0.14em",
            textTransform: "uppercase",
            color: "var(--nz-accent-text, #B4381F)",
          }}
        >
          Monitoring
        </span>
      </span>
    </span>
  );
}

export default NoahLogo;
