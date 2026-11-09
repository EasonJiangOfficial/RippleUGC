import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Resvg } from "@resvg/resvg-js";
import sharp from "sharp";
import type { LeaderboardEntry } from "./discord-leaderboard";
import { DIGEST_CARD_FONT_FAMILY, loadDigestCardFontFiles } from "./digest-card-fonts";
import { formatCompactCount } from "@/lib/format-views";
import { UGM_COMMUNITY_BRAND_ID } from "@/lib/inspiration/ugm-access";
import { downloadFile } from "@/lib/storage";

// Mirrors Ripple's light product theme: warm canvas, flat surfaces and
// hairlines, Inter, and one blue accent (app/globals.css, DESIGN.md).
const WIDTH = 1200;
const PAD = 48;
const ROW_WIDTH = WIDTH - 2 * PAD;
const ROW_HEIGHT = 72;
const ROW_STEP = ROW_HEIGHT + 8;
const RANK_START = 300;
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

// The bundled Inter is Latin. Keep names in the Discord text; for a name
// the image cannot render, use a synced public handle or a numbered label.
function imageName(value: string, fallback: string, max: number) {
  const name = clean(value.normalize("NFC"), max);
  return name && /^[\u0020-\u007e\u00a0-\u00ff\u2000-\u206f]*$/u.test(name) ? name : fallback;
}

function rankedRow(row: LeaderboardEntry, index: number) {
  const y = RANK_START + index * ROW_STEP;
  const value = formatCompactCount(row.views);
  const rank = index + 1;
  const name = imageName(row.name, row.imageHandle ? "@" + clean(row.imageHandle, 42) : `Creator #${rank}`, 42);
  const first = rank === 1;
  return `
    <rect x="${PAD}" y="${y}" width="${ROW_WIDTH}" height="${ROW_HEIGHT}" rx="12"
          fill="${first ? "#eef5ff" : "#fbfbfa"}" stroke="${first ? "#cfe2ff" : "#deddd9"}"/>
    <text x="${PAD + 40}" y="${y + 46}" text-anchor="middle" font-size="24" font-weight="700"
          fill="${first ? "#0a66ed" : "#6a6866"}">#${rank}</text>
    <text x="${PAD + 87}" y="${y + 46}" font-size="29" font-weight="700" fill="#08090a"
          clip-path="url(#creator-name)">${xml(name)}</text>
    <text x="${WIDTH - PAD - 23}" y="${y + 46}" text-anchor="end" font-size="26" fill="#3d3c3a">
      <tspan font-weight="700" fill="#08090a">${xml(value)}</tspan><tspan fill="#6a6866"> views</tspan>
    </text>`;
}

/** Render the daily ranked image from the same rank order as its Discord links. */
export async function renderDiscordLeaderboardImage(
  orgName: string,
  ranked: readonly LeaderboardEntry[],
  slot: Date,
  communityLogo: Buffer | null,
): Promise<Buffer> {
  const [fonts, ripple, community] = await Promise.all([
    loadDigestCardFontFiles(),
    getRippleLogo(),
    communityLogo ? imageUri(communityLogo, 146, 94, true).catch(() => null) : null,
  ]);
  const rows = ranked.slice(0, 10);
  const height = RANK_START + Math.max(1, rows.length) * ROW_STEP + 70;
  const org = imageName(orgName, "Coaching", 42);
  const initials = org.split(/\s+/u).slice(0, 2).map((part) => Array.from(part)[0]).join("").toUpperCase();
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${WIDTH}" height="${height}" viewBox="0 0 ${WIDTH} ${height}">
  <defs><clipPath id="creator-name"><rect x="${PAD + 87}" y="${RANK_START}" width="780" height="${height - RANK_START}"/></clipPath></defs>
  <rect width="${WIDTH}" height="${height}" fill="#f7f7f5"/>
  <g font-family="${DIGEST_CARD_FONT_FAMILY}, sans-serif">
    <rect x="${PAD}" y="38" width="78" height="58" rx="12" fill="#fff" stroke="#deddd9"/>
    ${community
      ? `<image x="${PAD + 7}" y="44" width="64" height="46" preserveAspectRatio="xMidYMid meet" xlink:href="${community}"/>`
      : `<text x="${PAD + 39}" y="76" text-anchor="middle" font-size="24" font-weight="700" fill="#0a66ed">${xml(initials)}</text>`}
    <text x="150" y="76" font-size="27" fill="#6a6866" text-anchor="middle">×</text>
    <image x="177" y="50" width="135" height="34" preserveAspectRatio="xMidYMid meet" xlink:href="${ripple}"/>
    <rect x="930" y="50" width="222" height="36" rx="18" fill="#eef5ff" stroke="#d7e7ff"/>
    <text x="1041" y="74" text-anchor="middle" font-size="17" font-weight="700" fill="#1253a8">LAST 30 DAYS</text>
    <line x1="${PAD}" y1="119" x2="${WIDTH - PAD}" y2="119" stroke="#deddd9"/>
    <text x="${PAD}" y="157" font-size="18" letter-spacing="1.8" font-weight="700" fill="#6a6866">${xml(org.toUpperCase())}</text>
    <text x="${PAD - 2}" y="219" font-size="60" font-weight="700" letter-spacing="-2" fill="#08090a">Creator leaderboard</text>
    <text x="${PAD}" y="254" font-size="20" fill="#6a6866">Daily rankings · ${xml(DATE.format(slot))} (UTC)</text>
    ${rows.length
      ? rows.map(rankedRow).join("")
      : `<rect x="${PAD}" y="${RANK_START}" width="${ROW_WIDTH}" height="${ROW_HEIGHT}" rx="12" fill="#fbfbfa" stroke="#deddd9"/>
         <text x="${PAD + 24}" y="${RANK_START + 46}" font-size="24" fill="#3d3c3a">No synced videos in this window yet.</text>`}
    <line x1="${PAD}" y1="${height - 55}" x2="${WIDTH - PAD}" y2="${height - 55}" stroke="#deddd9"/>
    <text x="${PAD}" y="${height - 25}" font-size="17" fill="#6a6866">Views on videos posted in this period · best platform per video</text>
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
