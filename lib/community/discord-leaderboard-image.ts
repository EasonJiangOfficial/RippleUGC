import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import type { LeaderboardEntry } from "./discord-leaderboard";
import { DIGEST_CARD_FONT_FAMILY, loadDigestCardFontFiles } from "./digest-card-fonts";
import { formatCompactCount } from "@/lib/format-views";
import { UGM_COMMUNITY_BRAND_ID } from "@/lib/inspiration/ugm-access";
import { createSignedDownloadUrl, downloadFile } from "@/lib/storage";

// A dark, Discord-native card (Discord's own UI is dark, so a white slab read as
// a spreadsheet). Drawn at 800 logical px and exported at 2x. The top three get a
// podium; ranks 4-10 sit in two compact columns, so the image stays wide rather
// than tall and Discord shows it large. Ripple blue (#0a66ed, app/globals.css
// --color-primary) is the only brand accent; gold/silver/bronze mark the podium.
const WIDTH = 800;
const SCALE = 2;
const PAD = 32;
const TITLE_Y = 120;
const SUBTITLE_Y = 144;
const PODIUM_TOP = 172;
const PODIUM_STEP = 28; // #2 and #3 sit lower than #1.
const PODIUM_BOTTOM = 392;
const PODIUM_GAP = 16;
const PODIUM_COL = (WIDTH - 2 * PAD - 2 * PODIUM_GAP) / 3;
const LIST_TOP = PODIUM_BOTTOM + 24;
const ROW_HEIGHT = 44;
const ROW_GAP = 8;
const COL_GAP = 24;
const LIST_COL = (WIDTH - 2 * PAD - COL_GAP) / 2;
const EMPTY_HEIGHT = 120;
const FOOTER_HEIGHT = 52;
const ROW_AVATAR_RADIUS = 14;
const AVATAR_PX = 176; // 2x the largest (#1, r=44) avatar.
const MAX_AVATAR_BYTES = 4 * 1024 * 1024;
const THEME = {
  background: "#0b0e14",
  text: "#ffffff",
  brand: "#0a66ed",
  brandLight: "#5aa9ff",
} as const;
// Gold, silver, bronze: ring gradient (light → deep), badge fill, card tint.
const PODIUM = [
  { ringFrom: "#ffe08a", ringTo: "#e5a50a", badge: "#f4c542", tint: "#f4c542", tintOpacity: 0.16, edge: 0.4 },
  { ringFrom: "#f4f7fb", ringTo: "#a7b1c2", badge: "#d5dce6", tint: "#d5dce6", tintOpacity: 0.08, edge: 0.22 },
  { ringFrom: "#f6c39d", ringTo: "#b8673f", badge: "#e09a6b", tint: "#e09a6b", tintOpacity: 0.12, edge: 0.3 },
] as const;
// Initials fallback: a deterministic hue per creator, never a blank circle.
const AVATAR_HUES = ["#0a66ed", "#7c3aed", "#db2777", "#ea580c", "#16a34a", "#0891b2", "#ca8a04", "#4f46e5"] as const;

export interface LeaderboardPodiumSlot { rank: number; x: number; top: number; width: number; cx: number; cy: number; r: number }
export interface LeaderboardListSlot { rank: number; x: number; y: number; width: number }

/** Every position in the image, from the row count alone. Exported so tests probe
 * real coordinates instead of hard-coded pixels. */
export function leaderboardLayout(count: number) {
  const n = Math.max(0, Math.min(10, count));
  const podiumRanks = [2, 1, 3].filter((rank) => rank <= n);
  const podiumWidth = podiumRanks.length * PODIUM_COL + Math.max(0, podiumRanks.length - 1) * PODIUM_GAP;
  const podiumX = (WIDTH - podiumWidth) / 2;
  const podium: LeaderboardPodiumSlot[] = podiumRanks.map((rank, i) => {
    const x = podiumX + i * (PODIUM_COL + PODIUM_GAP);
    const top = rank === 1 ? PODIUM_TOP : PODIUM_TOP + PODIUM_STEP;
    const r = rank === 1 ? 44 : 34;
    return { rank, x, top, width: PODIUM_COL, cx: x + PODIUM_COL / 2, cy: top + 24 + r, r };
  });
  const listCount = Math.max(0, n - 3);
  const leftCount = Math.ceil(listCount / 2);
  const list: LeaderboardListSlot[] = Array.from({ length: listCount }, (_, i) => {
    const col = i < leftCount ? 0 : 1;
    const row = col === 0 ? i : i - leftCount;
    return { rank: i + 4, x: PAD + col * (LIST_COL + COL_GAP), y: LIST_TOP + row * (ROW_HEIGHT + ROW_GAP), width: LIST_COL };
  });
  const contentBottom = n === 0
    ? PODIUM_TOP + EMPTY_HEIGHT
    : listCount > 0 ? LIST_TOP + leftCount * ROW_HEIGHT + (leftCount - 1) * ROW_GAP : PODIUM_BOTTOM;
  // An odd list leaves the right column one row short: that slot shows the total.
  const summary = listCount % 2 === 1
    ? { x: PAD + LIST_COL + COL_GAP, y: LIST_TOP + (leftCount - 1) * (ROW_HEIGHT + ROW_GAP), width: LIST_COL }
    : null;
  return { width: WIDTH, height: contentBottom + FOOTER_HEIGHT, scale: SCALE, podium, list, summary, footerY: contentBottom + 32 };
}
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
  return rippleLogo ??= readFile(publicAsset("logo-white.webp"))
    .then((bytes) => imageUri(bytes, 348, 88))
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
    const photo = await pipeline.rotate().resize(AVATAR_PX, AVATAR_PX, { fit: "cover" }).png().toBuffer();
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

function hueFor(seed: string) {
  let h = 0;
  for (const ch of seed) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return AVATAR_HUES[h % AVATAR_HUES.length];
}

export function initialsOf(label: string) {
  const parts = label.replace(/^@/, "").split(/[\s._-]+/u).filter(Boolean);
  const letters = parts.length > 1 ? [parts[0], parts[parts.length - 1]] : [parts[0] ?? "?"];
  return letters.map((part) => Array.from(part)[0] ?? "").join("").toUpperCase() || "?";
}

/** A round photo, or initials on a creator-specific colour. */
function avatarSvg(id: string, cx: number, cy: number, r: number, photo: string | null, label: string) {
  // `label` is the FULL name (never the truncated display name), so initials stay real.
  if (photo) {
    return `<defs><clipPath id="${id}"><circle cx="${cx}" cy="${cy}" r="${r}"/></clipPath></defs>
      <image x="${cx - r}" y="${cy - r}" width="${2 * r}" height="${2 * r}" preserveAspectRatio="xMidYMid slice"
             clip-path="url(#${id})" xlink:href="${photo}"/>`;
  }
  const hue = hueFor(label);
  return `<defs><linearGradient id="${id}-g" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${hue}"/><stop offset="1" stop-color="${hue}" stop-opacity="0.62"/>
      </linearGradient></defs>
      <circle cx="${cx}" cy="${cy}" r="${r}" fill="url(#${id}-g)"/>
      <text x="${cx}" y="${cy + r * 0.3}" text-anchor="middle" font-size="${Math.round(r * 0.78)}" font-weight="700"
            fill="${THEME.text}">${xml(initialsOf(label))}</text>`;
}

function displayName(row: LeaderboardEntry, rank: number, max: number) {
  return imageName(row.name, row.imageHandle ? "@" + clean(row.imageHandle, max) : `Creator #${rank}`, max);
}

/** The untruncated label the initials come from (same fallback chain). */
export function avatarLabel(row: LeaderboardEntry, rank: number) {
  return displayName(row, rank, 120);
}

function podiumCard(slot: LeaderboardPodiumSlot, row: LeaderboardEntry, avatar: string | null) {
  const medal = PODIUM[slot.rank - 1];
  const id = `podium-${slot.rank}`;
  const name = displayName(row, slot.rank, 22);
  const nameY = slot.cy + slot.r + 33;
  const valueSize = slot.rank === 1 ? 32 : 28;
  const valueY = nameY + (slot.rank === 1 ? 34 : 32);
  const posts = `${row.posts} video${row.posts === 1 ? "" : "s"}`;
  const badgeX = slot.cx + slot.r * 0.72;
  const badgeY = slot.cy + slot.r * 0.72;
  return `
    <defs>
      <linearGradient id="${id}-card" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="${medal.tint}" stop-opacity="${medal.tintOpacity}"/>
        <stop offset="1" stop-color="#ffffff" stop-opacity="0.025"/>
      </linearGradient>
      <linearGradient id="${id}-ring" x1="0" y1="0" x2="1" y2="1">
        <stop offset="0" stop-color="${medal.ringFrom}"/><stop offset="1" stop-color="${medal.ringTo}"/>
      </linearGradient>
      <clipPath id="${id}-clip"><rect x="${slot.x}" y="${slot.top}" width="${slot.width}" height="${PODIUM_BOTTOM - slot.top}" rx="16"/></clipPath>
    </defs>
    <rect x="${slot.x}" y="${slot.top}" width="${slot.width}" height="${PODIUM_BOTTOM - slot.top}" rx="16"
          fill="url(#${id}-card)" stroke="${medal.tint}" stroke-opacity="${medal.edge}"/>
    <g clip-path="url(#${id}-clip)">
      ${slot.rank === 1 ? `<circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.r + 20}" fill="none" stroke="#ffffff" stroke-opacity="0.07"/>` : ""}
      <circle cx="${slot.cx}" cy="${slot.cy}" r="${slot.r + 5}" fill="none" stroke="url(#${id}-ring)" stroke-width="3"/>
      ${avatarSvg(`${id}-avatar`, slot.cx, slot.cy, slot.r, avatar, avatarLabel(row, slot.rank))}
      <circle cx="${badgeX}" cy="${badgeY}" r="13" fill="${medal.badge}" stroke="${THEME.background}" stroke-width="3"/>
      <text x="${badgeX}" y="${badgeY + 4.5}" text-anchor="middle" font-size="13" font-weight="700" fill="#14110a">${slot.rank}</text>
      <text x="${slot.cx}" y="${nameY}" text-anchor="middle" font-size="15" font-weight="600" fill="${THEME.text}">${xml(name)}</text>
      <text x="${slot.cx}" y="${valueY}" text-anchor="middle" font-size="${valueSize}" font-weight="700" letter-spacing="-0.5"
            fill="${THEME.text}">${xml(formatCompactCount(row.views))}</text>
      <text x="${slot.cx}" y="${valueY + 20}" text-anchor="middle" font-size="12" fill="${THEME.text}" fill-opacity="0.5">${xml(posts)}</text>
    </g>`;
}

function listRow(slot: LeaderboardListSlot, row: LeaderboardEntry, avatar: string | null, maxViews: number) {
  const id = `row-${slot.rank}`;
  const mid = slot.y + ROW_HEIGHT / 2;
  const name = displayName(row, slot.rank, 20);
  const nameX = slot.x + 82;
  const valueX = slot.x + slot.width - 16;
  const barWidth = valueX - nameX;
  const fill = maxViews > 0 && row.views > 0 ? Math.max(4, Math.round((row.views / maxViews) * barWidth)) : 0;
  return `
    <defs><clipPath id="${id}-name"><rect x="${nameX}" y="${slot.y}" width="${valueX - 64 - nameX}" height="${ROW_HEIGHT}"/></clipPath></defs>
    <rect x="${slot.x}" y="${slot.y}" width="${slot.width}" height="${ROW_HEIGHT}" rx="12"
          fill="#ffffff" fill-opacity="0.035" stroke="#ffffff" stroke-opacity="0.07"/>
    <text x="${slot.x + 24}" y="${mid + 4.5}" text-anchor="middle" font-size="13" font-weight="600"
          fill="${THEME.text}" fill-opacity="0.45">${slot.rank}</text>
    ${avatarSvg(`${id}-avatar`, slot.x + 56, mid, ROW_AVATAR_RADIUS, avatar, avatarLabel(row, slot.rank))}
    <text x="${nameX}" y="${mid + 2}" font-size="14" font-weight="600" fill="${THEME.text}" clip-path="url(#${id}-name)">${xml(name)}</text>
    <text x="${valueX}" y="${mid + 2}" text-anchor="end" font-size="14" font-weight="700" fill="${THEME.text}">${xml(formatCompactCount(row.views))}</text>
    <rect x="${nameX}" y="${mid + 9}" width="${barWidth}" height="3" rx="1.5" fill="#ffffff" fill-opacity="0.07"/>
    ${fill ? `<rect x="${nameX}" y="${mid + 9}" width="${fill}" height="3" rx="1.5" fill="url(#bar)"/>` : ""}`;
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
    communityLogo ? imageUri(communityLogo, 128, 112, true).catch(() => null) : null,
    Promise.all(rows.map(avatarImage)),
  ]);
  const layout = leaderboardLayout(rows.length);
  const org = imageName(orgName, "Coaching", 42);
  const initials = org.split(/\s+/u).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  const listRows = rows.slice(3);
  const maxListViews = listRows.reduce((max, row) => Math.max(max, row.views), 0);
  const totalViews = rows.reduce((sum, row) => sum + row.views, 0);
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH * SCALE}" height="${layout.height * SCALE}" viewBox="0 0 ${WIDTH} ${layout.height}">
  <defs>
    <radialGradient id="glow" cx="50%" cy="0%" r="70%">
      <stop offset="0" stop-color="${THEME.brand}" stop-opacity="0.42"/>
      <stop offset="1" stop-color="${THEME.brand}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="bar" x1="0" y1="0" x2="1" y2="0">
      <stop offset="0" stop-color="${THEME.brand}"/><stop offset="1" stop-color="${THEME.brandLight}"/>
    </linearGradient>
  </defs>
  <rect width="${WIDTH}" height="${layout.height}" fill="${THEME.background}"/>
  <rect width="${WIDTH}" height="${Math.min(layout.height, 460)}" fill="url(#glow)"/>
  <g font-family="${DIGEST_CARD_FONT_FAMILY}, sans-serif">
    <rect x="${PAD}" y="32" width="40" height="40" rx="10" fill="${community ? "#ffffff" : THEME.brand}"/>
    ${community
      ? `<image x="${PAD + 4}" y="36" width="32" height="32" preserveAspectRatio="xMidYMid meet" xlink:href="${community}"/>`
      : `<text x="${PAD + 20}" y="57" text-anchor="middle" font-size="14" font-weight="700" fill="${THEME.text}">${xml(initials)}</text>`}
    <text x="${PAD + 56}" y="57" text-anchor="middle" font-size="15" fill="${THEME.text}" fill-opacity="0.4">×</text>
    <image x="${PAD + 70}" y="41" width="88" height="22" preserveAspectRatio="xMinYMid meet" xlink:href="${ripple}"/>
    <rect x="${WIDTH - PAD - 116}" y="40" width="116" height="24" rx="12" fill="#ffffff" fill-opacity="0.05" stroke="#ffffff" stroke-opacity="0.16"/>
    <text x="${WIDTH - PAD - 58}" y="56" text-anchor="middle" font-size="11" font-weight="600" letter-spacing="1"
          fill="${THEME.text}" fill-opacity="0.75">LAST 30 DAYS</text>
    <text x="${PAD}" y="${TITLE_Y}" font-size="30" font-weight="600" letter-spacing="-0.6" fill="${THEME.text}">Top creators</text>
    <text x="${PAD}" y="${SUBTITLE_Y}" font-size="13" fill="${THEME.text}" fill-opacity="0.55">${xml(org)} · Ranked by views · ${xml(DATE.format(slot))}</text>
    ${rows.length === 0
      ? `<rect x="${PAD}" y="${PODIUM_TOP}" width="${WIDTH - 2 * PAD}" height="${EMPTY_HEIGHT}" rx="16" fill="#ffffff" fill-opacity="0.03" stroke="#ffffff" stroke-opacity="0.08"/>
         <text x="${WIDTH / 2}" y="${PODIUM_TOP + EMPTY_HEIGHT / 2 + 5}" text-anchor="middle" font-size="15" fill="${THEME.text}" fill-opacity="0.6">No synced videos in the last 30 days yet.</text>`
      : ""}
    ${layout.podium.map((slotPos) => podiumCard(slotPos, rows[slotPos.rank - 1], avatars[slotPos.rank - 1])).join("")}
    ${layout.list.map((slotPos) => listRow(slotPos, rows[slotPos.rank - 1], avatars[slotPos.rank - 1], maxListViews)).join("")}
    ${layout.summary
      ? `<rect x="${layout.summary.x}" y="${layout.summary.y}" width="${layout.summary.width}" height="${ROW_HEIGHT}" rx="12"
              fill="${THEME.brand}" fill-opacity="0.12" stroke="${THEME.brandLight}" stroke-opacity="0.28"/>
         <text x="${layout.summary.x + 18}" y="${layout.summary.y + ROW_HEIGHT / 2 + 4}" font-size="11" font-weight="600" letter-spacing="1"
               fill="${THEME.text}" fill-opacity="0.7">TOP ${rows.length} TOTAL</text>
         <text x="${layout.summary.x + layout.summary.width - 16}" y="${layout.summary.y + ROW_HEIGHT / 2 + 5}" text-anchor="end"
               font-size="15" font-weight="700" fill="${THEME.text}">${xml(formatCompactCount(totalViews))} views</text>`
      : ""}
    <text x="${PAD}" y="${layout.footerY}" font-size="11" fill="${THEME.text}" fill-opacity="0.4">Views on videos posted in the last 30 days · best platform per video</text>
    <text x="${WIDTH - PAD}" y="${layout.footerY}" text-anchor="end" font-size="11" font-weight="600" fill="${THEME.text}" fill-opacity="0.45">rippleugc.com</text>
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
