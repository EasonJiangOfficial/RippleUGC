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

/** Whole dollars, never "$0": "~$65", "~$1,200". */
export function approxMoney(amount: number): string {
  return `~$${Math.max(1, Math.round(amount)).toLocaleString("en-US")}`;
}

const count = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

/** "Glow Serum: 1 of 2 · post 1 more or lose ~$65" */
export function shortLine(l: DealLine): string {
  return `${l.name}: ${l.done} of ${l.target} · post ${l.short} more or lose ${approxMoney(l.short * l.rate)}`;
}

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

/** 08:00 local. null when every deal is already done. */
export function buildDailyTargetMorning(
  lines: readonly DealLine[],
  unsubscribeUrl?: string,
): { subject: string; html: string } | null {
  const open = lines.filter((l) => l.short > 0);
  if (open.length === 0) return null;
  const videos = open.reduce((n, l) => n + l.short, 0);
  const rows = open.map((l) => ({
    name: l.name,
    detail: [count(l.target, "video"), l.done > 0 ? `${l.done} done` : null, `worth ${approxMoney(l.target * l.rate)}`]
      .filter(Boolean)
      .join(" · "),
  }));
  return {
    subject: `Today: ${count(videos, "video")} across ${count(open.length, "UGC deal")}`,
    html: emailShell(emailHeading("Your videos for today") + dealTable(rows) + openAutoPoster(), 520, { unsubscribeUrl }),
  };
}

/** 14:00 / 19:00 local. null when no deal is short. Biggest money first. */
export function buildDailyTargetCheck(
  lines: readonly DealLine[],
  unsubscribeUrl?: string,
): { title: string; body: string; subject: string; html: string } | null {
  const short = lines.filter((l) => l.short > 0).sort((a, b) => b.short * b.rate - a.short * a.rate);
  if (short.length === 0) return null;
  const title = `${count(short.length, "UGC deal")} still need${short.length === 1 ? "s" : ""} videos today`;
  const top = short.slice(0, 3).map(shortLine);
  if (short.length > 3) top.push(`+${short.length - 3} more`);
  const rows = short.map((l) => ({ name: l.name, detail: shortLine(l).slice(l.name.length + 2) }));
  return {
    title,
    body: top.join("; "),
    subject: title,
    html: emailShell(emailHeading("Still time to post today") + dealTable(rows) + openAutoPoster(), 520, { unsubscribeUrl }),
  };
}
