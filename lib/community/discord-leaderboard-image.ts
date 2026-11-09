import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import type { LeaderboardEntry } from "./discord-leaderboard";
import { DIGEST_CARD_FONT_FAMILY, loadDigestCardFontFiles } from "./digest-card-fonts";
import { formatCompactCount } from "@/lib/format-views";
import { UGM_COMMUNITY_BRAND_ID } from "@/lib/inspiration/ugm-access";
import { createSignedDownloadUrl, downloadFile } from "@/lib/storage";

// Draw at the Coaching roster's CSS sizes and export at 2× for Discord.
// app/globals.css supplies the light surface, ink, hairline and type scale;
// RankedCreatorRows uses 8px padding, 12px gaps and a 32px round avatar.
const WIDTH = 600;
const SCALE = 2;
const PAD = 24;
const CARD_Y = 164;
const CARD_RADIUS = 12;
const INSET = 8;
const GAP = 12;
const ROW_X = PAD + INSET;
const ROW_WIDTH = WIDTH - 2 * ROW_X;
const ROW_HEIGHT = 48;
const ROW_GAP = 6;
const RANK_START = CARD_Y + INSET;
const RANK_X = ROW_X + INSET;
const RANK_COLUMN_WIDTH = 48; // 28px rank chip, 4px gap, 16px medal.
const AVATAR_RADIUS = 16;
const AVATAR_CENTER_X = RANK_X + RANK_COLUMN_WIDTH + GAP + AVATAR_RADIUS;
const NAME_X = AVATAR_CENTER_X + AVATAR_RADIUS + GAP;
const METRIC_X = WIDTH - RANK_X;
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;
const THEME = {
  background: "#f7f7f5",
  surface: "#fbfbfa",
  secondary: "#ffffff",
  text: "#08090a",
  muted: "#6a6866",
  line: "#deddd9",
} as const;
// Semantic podium colors requested for the top three rows. Remaining rows
// retain the Coaching roster's regular surface and neutral rank marker.
const PODIUM = [
  { fill: "#fff4d9", edge: "#e7c686", ink: "#984608" },
  { fill: "#edf0f5", edge: "#c4ccd9", ink: "#475569" },
  { fill: "#fbeadf", edge: "#e6bea7", ink: "#874521" },
] as const;
const DATE = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeZone: "UTC" });
const publicAsset = (...parts: string[]) => join(process.cwd(), "public", ...parts);

function clean(value: string, max: number) {
  const chars = Array.from(value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\ud800-\udfff\ufffe\uffff]/gu, " ").trim());
  return chars.length > max ? chars.slice(0, max - 1).join("") + "…" : chars.join("");
}
const xml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

async function imageUri(bytes: Buffer, width: number, height: number, verifyFormat = false) {
  const pipeline = sharp(bytes, { limitInputPixels: 10_000_000 });
  if (verifyFormat) {
    const metadata = await pipeline.metadata();
    if (!metadata.format || !["jpeg", "png", "webp"].includes(metadata.format)) {
      throw new Error("Unsupported community logo");
    }
  }
  const png = await pipeline.resize(width, height, { fit: "inside" }).png().toBuffer();
  return "data:image/png;base64," + png.toString("base64");
}

let rippleLogo: Promise<string> | undefined;
function getRippleLogo() {
  return rippleLogo ??= readFile(publicAsset("logo-black.webp"))
    .then((bytes) => imageUri(bytes, 300, 90))
    .catch((error) => { rippleLogo = undefined; throw error; });
}

/** Only fetch the org's canonical upload key. Legacy external URLs and a
 * missing/invalid logo fall back to initials instead of allowing URL fetches. */
export async function loadLeaderboardCommunityLogo(communityId: string, stored: string | null) {
  if (communityId === UGM_COMMUNITY_BRAND_ID) {
    return readFile(publicAsset("discord-leaderboard", "ugm-logo.png"));
  }
  const key = `brand-logos/${communityId}/logo.jpg`;
  if (stored !== key) return null;
  try {
    const blob = await downloadFile(key);
    if (blob.size > 10 * 1024 * 1024) return null;
    return Buffer.from(await blob.arrayBuffer());
  } catch {
    return null;
  }
}

/** Use the creator's own upload or the known Google sign-in photo host.
 * URLs from other sources never become worker requests. Do not follow redirects.
 */
async function avatarImage(row: LeaderboardEntry): Promise<string | null> {
  if (!row.avatar) return null;
  const { creatorId, source } = row.avatar;
  try {
    let url: string;
    if (/^[a-z0-9_-]+$/i.test(creatorId) && source === `avatars/${creatorId}/profile.jpg`) {
      url = await createSignedDownloadUrl(source, 60);
    } else {
      const parsed = new URL(source);
      if (parsed.protocol !== "https:" || parsed.port || parsed.username || parsed.password ||
          !/^lh[1-6]\.googleusercontent\.com$/.test(parsed.hostname) ||
          !/^\/a-?\//.test(parsed.pathname)) return null;
      url = parsed.href;
    }
    const res = await fetch(url, { redirect: "error", signal: AbortSignal.timeout(2500) });
    if (!res.ok || !res.body || Number(res.headers.get("content-length")) > MAX_AVATAR_BYTES) {
      await res.body?.cancel();
      return null;
    }

    const reader = res.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    try {
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_AVATAR_BYTES) return null;
        chunks.push(value);
      }
    } finally {
      await reader.cancel().catch(() => {});
      reader.releaseLock();
    }
    const pipeline = sharp(Buffer.concat(chunks, size), { limitInputPixels: 6_000_000 });
    const { format } = await pipeline.metadata();
    if (format !== "jpeg" && format !== "png" && format !== "webp") return null;
    const photo = await pipeline.rotate().resize(104, 104, { fit: "cover" }).png().toBuffer();
    return "data:image/png;base64," + photo.toString("base64");
  } catch {
    // A stale/missing photo cannot stop the daily message or expose its URL.
    return null;
  }
}

// The bundled Inter is Latin. Keep names in the Discord text; for a name
// the image cannot render, use a synced public handle or a numbered label.
function imageName(value: string, fallback: string, max: number) {
  const name = clean(value.normalize("NFC"), max);
  return name && /^[\u0020-\u007e\u00a0-\u00ff\u2000-\u206f]*$/u.test(name) ? name : fallback;
}

function rankedRow(row: LeaderboardEntry, index: number, avatar: string | null) {
  const y = RANK_START + index * (ROW_HEIGHT + ROW_GAP);
  const mid = y + ROW_HEIGHT / 2;
  const value = formatCompactCount(row.views);
  const rank = index + 1;
  const name = imageName(row.name, row.imageHandle ? "@" + clean(row.imageHandle, 42) : `Creator #${rank}`, 42);
  const initial = Array.from(imageName(row.name, row.imageHandle ?? "", 42))[0]?.toUpperCase() ?? "?";
  const podium = PODIUM[index];
  const icon = avatar
    ? `<defs><clipPath id="avatar-${rank}"><circle cx="${AVATAR_CENTER_X}" cy="${mid}" r="${AVATAR_RADIUS}"/></clipPath></defs>
       <image x="${AVATAR_CENTER_X - AVATAR_RADIUS}" y="${mid - AVATAR_RADIUS}" width="32" height="32"
              clip-path="url(#avatar-${rank})" xlink:href="${avatar}"/>`
    : `<circle cx="${AVATAR_CENTER_X}" cy="${mid}" r="${AVATAR_RADIUS}" fill="${THEME.secondary}"/>
       <text x="${AVATAR_CENTER_X}" y="${mid + 4}" text-anchor="middle" font-size="12" font-weight="700"
             fill="${THEME.muted}">${xml(initial)}</text>`;
  return `
    ${podium ? `<rect x="${ROW_X}" y="${y}" width="${ROW_WIDTH}" height="${ROW_HEIGHT}" rx="8"
      fill="${podium.fill}" stroke="${podium.edge}"/>` : ""}
    <rect x="${RANK_X}" y="${mid - 14}" width="28" height="28"
          fill="${podium ? "none" : THEME.surface}" stroke="${podium?.edge ?? THEME.line}"/>
    <text x="${RANK_X + 14}" y="${mid + 4.5}" text-anchor="middle" font-size="13" font-weight="600"
          fill="${podium?.ink ?? THEME.muted}">#${rank}</text>
    ${podium ? `<g transform="translate(${RANK_X + 32} ${mid - 8})" stroke="${podium.ink}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" fill="none">
      <path d="M3 1h3l2 4 2-4h3l-3 5H6L3 1Z"/>
      <circle cx="8" cy="10" r="4"/>
      <path d="m6.6 10 1 1 1.8-1.8"/>
    </g>` : ""}
    ${icon}
    <text x="${NAME_X}" y="${mid + 5}" font-size="14" font-weight="600" fill="${THEME.text}"
          clip-path="url(#creator-name)">${xml(name)}</text>
    <text x="${METRIC_X}" y="${mid + 1}" text-anchor="end" font-size="14" font-weight="700" fill="${THEME.text}">${xml(value)}</text>
    <text x="${METRIC_X}" y="${mid + 14}" text-anchor="end" font-size="11" fill="${THEME.muted}">views</text>`;
}

/** Render the daily ranked image from the same rank order as its Discord links. */
export async function renderDiscordLeaderboardImage(
  orgName: string,
  ranked: readonly LeaderboardEntry[],
  slot: Date,
  communityLogo: Buffer | null,
): Promise<Buffer> {
  const rows = ranked.slice(0, 10);
  const [fonts, ripple, community, avatars] = await Promise.all([
    loadDigestCardFontFiles(),
    getRippleLogo(),
    communityLogo ? imageUri(communityLogo, 146, 94, true).catch(() => null) : null,
    Promise.all(rows.map(avatarImage)),
  ]);
  const listHeight = Math.max(1, rows.length) * (ROW_HEIGHT + ROW_GAP) - ROW_GAP + 2 * INSET;
  const footer = CARD_Y + listHeight;
  const height = footer + 44;
  const org = imageName(orgName, "Coaching", 42);
  const initials = org.split(/\s+/u).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH * SCALE}" height="${height * SCALE}" viewBox="0 0 ${WIDTH} ${height}">
  <defs><clipPath id="creator-name"><rect x="${NAME_X}" y="${RANK_START}" width="${METRIC_X - 82 - NAME_X}" height="${listHeight}"/></clipPath></defs>
  <rect width="${WIDTH}" height="${height}" fill="${THEME.background}"/>
  <g font-family="${DIGEST_CARD_FONT_FAMILY}, sans-serif">
    <rect x="${PAD}" y="24" width="40" height="32" rx="8" fill="${THEME.secondary}" stroke="${THEME.line}"/>
    ${community
      ? `<image x="${PAD + 4}" y="28" width="32" height="24" preserveAspectRatio="xMidYMid meet" xlink:href="${community}"/>`
      : `<text x="${PAD + 20}" y="45" text-anchor="middle" font-size="13" font-weight="600" fill="#0a66ed">${xml(initials)}</text>`}
    <text x="76" y="45" font-size="15" fill="${THEME.muted}" text-anchor="middle">×</text>
    <image x="88" y="30" width="76" height="20" preserveAspectRatio="xMidYMid meet" xlink:href="${ripple}"/>
    <rect x="468" y="29" width="108" height="22" rx="4" fill="${THEME.secondary}" stroke="${THEME.line}"/>
    <text x="522" y="44" text-anchor="middle" font-size="11" font-weight="600" letter-spacing="0.7" fill="${THEME.muted}">LAST 30 DAYS</text>
    <line x1="${PAD}" y1="72" x2="${WIDTH - PAD}" y2="72" stroke="${THEME.line}"/>
    <text x="${PAD}" y="96" font-size="11" letter-spacing="1.54" font-weight="600" fill="${THEME.muted}">${xml(org.toUpperCase())}</text>
    <text x="${PAD}" y="126" font-size="24" font-weight="400" letter-spacing="-0.288" fill="${THEME.text}">Creator <tspan fill="${THEME.muted}">leaderboard</tspan></text>
    <text x="${PAD}" y="148" font-size="13" fill="${THEME.muted}">Daily rankings · ${xml(DATE.format(slot))} (UTC)</text>
    <rect x="${PAD}" y="${CARD_Y}" width="${WIDTH - 2 * PAD}" height="${listHeight}" rx="${CARD_RADIUS}" fill="${THEME.surface}" stroke="${THEME.line}"/>
    ${rows.length
      ? rows.map((row, index) => rankedRow(row, index, avatars[index])).join("")
      : `<text x="${RANK_X}" y="${RANK_START + 29}" font-size="14" fill="${THEME.muted}">No synced videos in this window yet.</text>`}
    <text x="${PAD}" y="${footer + 26}" font-size="11" fill="${THEME.muted}">Views on videos posted in this period · best platform per video</text>
  </g>
</svg>`;
  return Buffer.from(new Resvg(svg, {
    font: {
      fontFiles: [...fonts],
      loadSystemFonts: false,
      defaultFontFamily: DIGEST_CARD_FONT_FAMILY,
    },
  }).render().asPng());
}
