/**
 * Renders a PNG summary card for the daily Discord digest. Pure SVG → resvg;
 * uploaded as a Discord attachment so the embed isn't text-only.
 *
 * Fonts are the whole ballgame here (see digest-card-fonts.ts for the bug
 * history): resvg only parses raw TTF/OTF, so we feed it per-process TTFs
 * decompressed from the bundled @fontsource WOFF v1 files. A font failure
 * throws (DigestCardFontError) instead of rendering a glyphless card —
 * deliverCreatorDigest catches it and sends the text-only digest.
 */
import { Resvg } from "@resvg/resvg-js";
import type { CreatorDigestData } from "./discord-digest";
import {
  DIGEST_CARD_FONT_FAMILY,
  loadDigestCardFontFiles,
} from "./digest-card-fonts";

function formatCompact(n: number): string {
  const v = Math.max(0, Math.round(n));
  if (v < 1000) return String(v);
  if (v < 999_500) return `${(v / 1000).toFixed(1)}K`.replace(".0K", "K");
  return `${(v / 1_000_000).toFixed(1)}M`.replace(".0M", "M");
}

const WIDTH = 640;
const HEIGHT = 360;
const FONT = `${DIGEST_CARD_FONT_FAMILY},sans-serif`;

function esc(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function statBlock(x: number, y: number, label: string, value: string, accent: string): string {
  return `
    <rect x="${x}" y="${y}" width="140" height="72" rx="12" fill="#1e293b" stroke="${accent}" stroke-width="2"/>
    <text x="${x + 16}" y="${y + 28}" fill="#94a3b8" font-family="${FONT}" font-size="13">${esc(label)}</text>
    <text x="${x + 16}" y="${y + 58}" fill="#f8fafc" font-family="${FONT}" font-size="22" font-weight="700">${esc(value)}</text>
  `;
}

/** Build an SVG digest summary card from digest data. */
export function buildDigestCardSvg(d: CreatorDigestData, orgName: string): string {
  const views =
    d.viewsDelta === null
      ? formatCompact(d.totalViews)
      : `+${formatCompact(d.viewsDelta)}`;
  const videosDue = d.videosTodayByBrand.reduce((n, g) => n + g.totalDue, 0);
  const wins = d.wins.length;
  const roadmapDue = d.roadmapDueToday.length + d.roadmapOverdue.length;

  const brandLines = d.videosTodayByBrand
    .slice(0, 4)
    .map((g, i) => {
      const y = 200 + i * 28;
      const campaigns = g.campaigns
        .map((c) => `${c.name} (${c.dueToday})`)
        .join(", ");
      return `
        <circle cx="32" cy="${y - 5}" r="6" fill="${g.accentColor}"/>
        <text x="48" y="${y}" fill="#e2e8f0" font-family="${FONT}" font-size="14" font-weight="700">${esc(g.brandLabel)}</text>
        <text x="48" y="${y + 16}" fill="#94a3b8" font-family="${FONT}" font-size="12">${esc(campaigns.slice(0, 80))}${campaigns.length > 80 ? "…" : ""}</text>
      `;
    })
    .join("");

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="#0f172a"/>
      <stop offset="100%" stop-color="#1e1b4b"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${HEIGHT}" fill="url(#bg)" rx="16"/>
  <text x="32" y="44" fill="#f8fafc" font-family="${FONT}" font-size="24" font-weight="700">Daily rundown</text>
  <text x="32" y="68" fill="#94a3b8" font-family="${FONT}" font-size="14">${esc(orgName)} · RippleUGC</text>
  ${statBlock(32, 88, "Views", views, "#6366f1")}
  ${statBlock(184, 88, "Videos today", String(videosDue), "#10b981")}
  ${statBlock(336, 88, "Wins", String(wins), "#f59e0b")}
  ${statBlock(488, 88, "Roadmap", String(roadmapDue), "#ec4899")}
  <text x="32" y="188" fill="#cbd5e1" font-family="${FONT}" font-size="13" font-weight="700" letter-spacing="1">TODAY BY BRAND</text>
  ${brandLines || `<text x="32" y="220" fill="#64748b" font-family="${FONT}" font-size="13">All caught up on videos today</text>`}
</svg>`;
}

/**
 * Render the digest card as PNG bytes for Discord upload.
 * Throws DigestCardFontError when usable fonts can't be produced — callers
 * must fall back to a text-only digest rather than attach a blank card.
 */
export async function renderDigestCardImage(
  d: CreatorDigestData,
  orgName: string,
): Promise<Uint8Array> {
  const fontFiles = await loadDigestCardFontFiles();
  const svg = buildDigestCardSvg(d, orgName);
  const resvg = new Resvg(svg, {
    fitTo: { mode: "width", value: WIDTH },
    font: {
      fontFiles: [...fontFiles],
      loadSystemFonts: false,
      defaultFontFamily: DIGEST_CARD_FONT_FAMILY,
    },
  });
  return new Uint8Array(resvg.render().asPng());
}
