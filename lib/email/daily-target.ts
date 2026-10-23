/**
 * Daily video target copy: the 08:00 plan email and the 14:00 / 19:00 "still
 * short" email + inbox row. Owner rules: short and plain, "UGC deal" (never
 * "campaign"), no figure said twice in one message. Money is an ESTIMATE for
 * display only (the earnings calendar's Money Lost rate ladder).
 */
import { emailButton, emailHeading, emailShell, EMAIL_BRAND } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

/** One UGC deal's day: target, done so far, still to post, $ per missed video. */
export interface DealLine {
  name: string;
  target: number;
  done: number;
  short: number;
  rate: number;
}

/** Whole dollars ("~$65", "~$1,200"); cents under a dollar ("~$0.40"), never "$0". */
export function approxMoney(amount: number): string {
  if (amount < 1) return `~$${Math.max(0.01, amount).toFixed(2)}`;
  return `~$${Math.round(amount).toLocaleString("en-US")}`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "1 more or lose ~$65": the shortfall and its price (no "1 of 2": the shortfall already says it). */
const moreOrLose = (l: DealLine) => `${l.short} more or lose ${approxMoney(l.short * l.rate)}`;

function dealTable(rows: { name: string; detail: string }[]): string {
  const cells = rows
    .map(
      (r) =>
        `<tr><td style="padding:12px 0;border-top:1px solid ${EMAIL_BRAND.border};">` +
        `<div style="font-weight:600;font-size:15px;color:${EMAIL_BRAND.ink};">${escapeHtml(r.name)}</div>` +
        `<div style="font-size:14px;color:${EMAIL_BRAND.body};margin-top:2px;">${escapeHtml(r.detail)}</div></td></tr>`,
    )
    .join("");
  return `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="border-collapse:collapse;margin:4px 0 20px;">${cells}</table>`;
}

const openAutoPoster = () => emailButton(`${appUrl()}/posts/create`, "Open Auto Poster");

/** "2 UGC deals need" / "1 UGC deal needs". */
const dealsNeed = (n: number) => `${count(n, "UGC deal")} need${n === 1 ? "s" : ""}`;

/**
 * 08:00 local. null when every deal is already done. Each row is what is
 * still to post and what it is worth; the subject names only how many deals,
 * so no number is said twice.
 */
export function buildDailyTargetMorning(
  lines: readonly DealLine[],
  unsubscribeUrl?: string,
): { subject: string; html: string } | null {
  const open = lines.filter((l) => l.short > 0);
  if (open.length === 0) return null;
  const rows = open.map((l) => ({
    name: l.name,
    detail: `${count(l.short, "video")} · worth ${approxMoney(l.short * l.rate)}`,
  }));
  return {
    subject: `${dealsNeed(open.length)} videos today`,
    html: emailShell(emailHeading("Your videos for today") + dealTable(rows) + openAutoPoster(), 520, { unsubscribeUrl }),
  };
}

/**
 * The bell clips its body at two lines (a 351px panel on a phone): two deals,
 * short names, no "post" (the title already says it), then "+N more".
 * "Glow Serum: 1 more or lose ~$65 · Frase: 2 more or lose ~$36 · +1 more"
 */
const BELL_DEALS = 2;
const BELL_NAME_MAX = 20;
const clipName = (name: string) =>
  name.length > BELL_NAME_MAX ? `${name.slice(0, BELL_NAME_MAX - 1).trimEnd()}…` : name;

/** 14:00 / 19:00 local. null when no deal is short. Biggest money first. */
export function buildDailyTargetCheck(
  lines: readonly DealLine[],
  unsubscribeUrl?: string,
): { title: string; body: string; subject: string; html: string } | null {
  const short = lines.filter((l) => l.short > 0).sort((a, b) => b.short * b.rate - a.short * a.rate);
  if (short.length === 0) return null;
  const title = `${count(short.length, "UGC deal")} still need${short.length === 1 ? "s" : ""} videos today`;
  const top = short
    .slice(0, BELL_DEALS)
    .map((l) => `${clipName(l.name)}: ${moreOrLose(l)}`);
  if (short.length > BELL_DEALS) top.push(`+${short.length - BELL_DEALS} more`);
  const rows = short.map((l) => ({ name: l.name, detail: `Post ${moreOrLose(l)}` }));
  return {
    title,
    body: top.join(" · "),
    subject: title,
    html: emailShell(emailHeading("Still time to post today") + dealTable(rows) + openAutoPoster(), 520, { unsubscribeUrl }),
  };
}
