// A small 3:2 country flag drawn in SVG (2026-12-05, People list). Windows does not draw emoji flags,
// so the common flags are drawn here (simplified: no coats of arms). A country without a drawing
// shows its two-letter code in a grey chip.
import type { ReactNode } from "react";
import { cn } from "@/app/ui/cn";

type Stripes = { dir: "h" | "v"; colors: string[]; weights?: number[] };
type Nordic = { nordic: true; bg: string; cross: string; inner?: string };
type FlagSpec = Stripes | Nordic | { draw: () => ReactNode };

const W = 30;
const H = 20;

const FLAGS: Record<string, FlagSpec> = {
  RO: { dir: "v", colors: ["#002B7F", "#FCD116", "#CE1126"] },
  MD: { dir: "v", colors: ["#0046AE", "#FFD200", "#CC092F"] },
  PL: { dir: "h", colors: ["#FFFFFF", "#DC143C"] },
  EE: { dir: "h", colors: ["#0072CE", "#000000", "#FFFFFF"] },
  UA: { dir: "h", colors: ["#0057B7", "#FFD700"] },
  DE: { dir: "h", colors: ["#000000", "#DD0000", "#FFCE00"] },
  FR: { dir: "v", colors: ["#002654", "#FFFFFF", "#CE1126"] },
  IT: { dir: "v", colors: ["#009246", "#FFFFFF", "#CE2B37"] },
  IE: { dir: "v", colors: ["#169B62", "#FFFFFF", "#FF883E"] },
  BE: { dir: "v", colors: ["#000000", "#FDDA24", "#EF3340"] },
  NL: { dir: "h", colors: ["#AE1C28", "#FFFFFF", "#21468B"] },
  LU: { dir: "h", colors: ["#EF3340", "#FFFFFF", "#00A3E0"] },
  AT: { dir: "h", colors: ["#ED2939", "#FFFFFF", "#ED2939"] },
  BG: { dir: "h", colors: ["#FFFFFF", "#00966E", "#D62612"] },
  HU: { dir: "h", colors: ["#CE2939", "#FFFFFF", "#477050"] },
  LT: { dir: "h", colors: ["#FDB913", "#006A44", "#C1272D"] },
  LV: { dir: "h", colors: ["#9E3039", "#FFFFFF", "#9E3039"], weights: [2, 1, 2] },
  RU: { dir: "h", colors: ["#FFFFFF", "#0039A6", "#D52B1E"] },
  RS: { dir: "h", colors: ["#C6363C", "#0C4076", "#FFFFFF"] },
  HR: { dir: "h", colors: ["#FF0000", "#FFFFFF", "#171796"] },
  SK: { dir: "h", colors: ["#FFFFFF", "#0B4EA2", "#EE1C25"] },
  SI: { dir: "h", colors: ["#FFFFFF", "#005DA4", "#ED1C24"] },
  ES: { dir: "h", colors: ["#AA151B", "#F1BF00", "#AA151B"], weights: [1, 2, 1] },
  PT: { dir: "v", colors: ["#006600", "#FF0000"], weights: [2, 3] },
  AM: { dir: "h", colors: ["#D90012", "#0033A0", "#F2A800"] },
  IN: { dir: "h", colors: ["#FF9933", "#FFFFFF", "#138808"] },
  SE: { nordic: true, bg: "#006AA7", cross: "#FECC00" },
  FI: { nordic: true, bg: "#FFFFFF", cross: "#002F6C" },
  DK: { nordic: true, bg: "#C8102E", cross: "#FFFFFF" },
  NO: { nordic: true, bg: "#BA0C2F", cross: "#FFFFFF", inner: "#00205B" },
  IS: { nordic: true, bg: "#02529C", cross: "#FFFFFF", inner: "#DC1E35" },
  CH: {
    draw: () => (
      <>
        <rect fill="#DA291C" height={H} width={W} />
        <rect fill="#FFFFFF" height="10" width="3.2" x="13.4" y="5" />
        <rect fill="#FFFFFF" height="3.2" width="10" x="10" y="8.4" />
      </>
    ),
  },
  CZ: {
    draw: () => (
      <>
        <rect fill="#FFFFFF" height="10" width={W} />
        <rect fill="#D7141A" height="10" width={W} y="10" />
        <path d="M0 0 15 10 0 20Z" fill="#11457E" />
      </>
    ),
  },
  GR: {
    draw: () => (
      <>
        {Array.from({ length: 9 }, (_, index) => (
          <rect fill={index % 2 ? "#FFFFFF" : "#0D5EAF"} height={H / 9 + 0.05} key={index} width={W} y={(index * H) / 9} />
        ))}
        <rect fill="#0D5EAF" height={(5 * H) / 9} width={(5 * H) / 9} />
        <rect fill="#FFFFFF" height={(5 * H) / 9} width={H / 9} x={(2 * H) / 9} />
        <rect fill="#FFFFFF" height={H / 9} width={(5 * H) / 9} y={(2 * H) / 9} />
      </>
    ),
  },
  US: {
    draw: () => (
      <>
        {Array.from({ length: 13 }, (_, index) => (
          <rect fill={index % 2 ? "#FFFFFF" : "#B22234"} height={H / 13 + 0.05} key={index} width={W} y={(index * H) / 13} />
        ))}
        <rect fill="#3C3B6E" height={(7 * H) / 13} width="12" />
        {Array.from({ length: 12 }, (_, index) => (
          <circle cx={1.5 + (index % 4) * 3} cy={1.6 + Math.floor(index / 4) * 3.5} fill="#FFFFFF" key={index} r="0.55" />
        ))}
      </>
    ),
  },
  GB: {
    draw: () => (
      <>
        <rect fill="#012169" height={H} width={W} />
        <path d="M0 0 30 20M30 0 0 20" stroke="#FFFFFF" strokeWidth="4" />
        <path d="M0 0 30 20M30 0 0 20" stroke="#C8102E" strokeWidth="1.3" />
        <path d="M15 0v20M0 10h30" stroke="#FFFFFF" strokeWidth="6" />
        <path d="M15 0v20M0 10h30" stroke="#C8102E" strokeWidth="3.4" />
      </>
    ),
  },
  CA: {
    draw: () => (
      <>
        <rect fill="#FFFFFF" height={H} width={W} />
        <rect fill="#D52B1E" height={H} width="7.5" />
        <rect fill="#D52B1E" height={H} width="7.5" x="22.5" />
        <path d="M15 4.5 16.6 8 19 7.2 18 11.5 19.6 12 15 15.5 10.4 12 12 11.5 11 7.2 13.4 8Z" fill="#D52B1E" />
      </>
    ),
  },
  TR: {
    draw: () => (
      <>
        <rect fill="#E30A17" height={H} width={W} />
        <circle cx="11.5" cy="10" fill="#FFFFFF" r="5" />
        <circle cx="12.8" cy="10" fill="#E30A17" r="4" />
        <path d="m18.3 10 3.1-1-1.9 2.6V8.4l1.9 2.6Z" fill="#FFFFFF" />
      </>
    ),
  },
  JP: {
    draw: () => (
      <>
        <rect fill="#FFFFFF" height={H} width={W} />
        <circle cx="15" cy="10" fill="#BC002D" r="6" />
      </>
    ),
  },
};

/** The countries with a drawn flag: listed first in the Country picker. */
export const DRAWN_FLAG_CODES = Object.keys(FLAGS);

function drawStripes({ dir, colors, weights }: Stripes): ReactNode {
  const parts = weights ?? colors.map(() => 1);
  const total = parts.reduce((sum, part) => sum + part, 0);
  let at = 0;
  return colors.map((color, index) => {
    const share = parts[index] / total;
    const start = at;
    at += share;
    return dir === "h"
      ? <rect fill={color} height={share * H + 0.05} key={index} width={W} y={start * H} />
      : <rect fill={color} height={H} key={index} width={share * W + 0.05} x={start * W} />;
  });
}

function drawNordic({ bg, cross, inner }: Nordic): ReactNode {
  return (
    <>
      <rect fill={bg} height={H} width={W} />
      <rect fill={cross} height={H} width="5" x="8" />
      <rect fill={cross} height="5" width={W} y="7.5" />
      {inner ? (
        <>
          <rect fill={inner} height={H} width="2.4" x="9.3" />
          <rect fill={inner} height="2.4" width={W} y="8.8" />
        </>
      ) : null}
    </>
  );
}

export function CountryFlag({ code, name, className }: { code: string | null; name: string | null; className?: string }) {
  if (!code && !name) return <span className="text-xs text-fg-faint">—</span>;
  const spec = code ? FLAGS[code] : undefined;
  const label = name ?? code ?? "";
  if (!spec) {
    return (
      <span
        className={cn("inline-flex h-4 min-w-6 items-center justify-center rounded-[3px] bg-line-soft px-1 text-[10px] font-bold tracking-wide text-fg-muted ring-1 ring-inset ring-line", className)}
        title={label}
      >
        {code ?? "?"}
        <span className="sr-only"> {label}</span>
      </span>
    );
  }
  return (
    <span className={cn("inline-flex h-4 w-6 shrink-0 overflow-hidden rounded-[3px] shadow-sm ring-1 ring-black/15", className)} title={label}>
      <svg aria-label={label} className="size-full" preserveAspectRatio="none" role="img" viewBox={`0 0 ${W} ${H}`}>
        {"draw" in spec ? spec.draw() : "nordic" in spec ? drawNordic(spec) : drawStripes(spec)}
      </svg>
    </span>
  );
}
