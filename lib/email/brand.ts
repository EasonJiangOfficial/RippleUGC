/**
 * Shared email brand tokens + tiny HTML builders.
 *
 * Keeps every transactional email visually consistent with the app's
 * brand: blue primary accent (matches --color-primary #2563eb), Inter
 * body font, Libre Caslon Display headings, light surfaces. Previously
 * the notification emails were dark-themed with a purple (#7c3aed)
 * accent that matched nothing in the product.
 *
 * Pure string helpers — no escaping is done here; callers must escape
 * any user-controlled content (see `esc()` in notifications.ts) before
 * passing it in.
 */

import { appUrl } from "@/lib/email/app-url";

export const EMAIL_BRAND = {
  // Primary accent — matches app --color-primary (light mode).
  accent: "#2563eb",
  accentHover: "#1d4ed8",
  // Text.
  ink: "#111111",
  body: "#52525b",
  faint: "#71717a",
  // Surfaces.
  card: "#ffffff",
  surface: "#f7f7f8",
  headerBg: "#f4f4f5",
  border: "#e4e4e7",
  // Status.
  success: "#059669",
  danger: "#dc2626",
  warning: "#d97706",
} as const;

/**
 * Body font stack. Inter first (loaded via the FONT_LINK below in clients
 * that honor <link>, e.g. Apple Mail), then native system fonts so Gmail /
 * Outlook still render a clean sans-serif without the web font.
 */
export const FONT_SANS =
  "'Inter',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif";

/** Display font for headings — editorial serif matching the app's --font-display. */
export const FONT_DISPLAY =
  "'Libre Caslon Display',Georgia,'Times New Roman',serif";

/**
 * Google Fonts <link> — progressive enhancement. Email clients that
 * support remote stylesheets (Apple Mail, some webmail) pull Inter +
 * Libre Caslon; everyone else falls back to the stacks above. Gmail
 * strips this silently, which is fine.
 */
const FONT_LINK =
  '<link href="https://fonts.googleapis.com/css2?family=Inter:wght@400;500;600;700&family=Libre+Caslon+Display&display=swap" rel="stylesheet">';

/** Settings URL the unsubscribe control opens. Hash lands on Email notifications. */
export function emailSettingsEmailsUrl(): string {
  return `${appUrl()}/settings#emails`;
}

/**
 * Unsubscribe control on every Ripple email. Owner, 2026-09-17: a button that
 * opens Email notifications in Settings so the recipient can turn the mail off.
 * Shared so a template cannot forget it.
 */
export function emailUnsubscribeBlock(oneClickUrl?: string): string {
  // A one-click link (lib/email/unsubscribe.ts) turns this email type off
  // directly; it is already absolute and URL-safe. Without one, Settings.
  const url = oneClickUrl ?? emailSettingsEmailsUrl();
  const note = oneClickUrl
    ? "Turns these emails off. You can turn them back on in Settings."
    : "Opens Email notifications in Settings, where you can turn these emails off.";
  return `<p style="margin:28px 0 0;text-align:center;"><a href="${url}" style="display:inline-block;padding:11px 22px;border:1px solid ${EMAIL_BRAND.border};background:${EMAIL_BRAND.surface};color:${EMAIL_BRAND.ink};text-decoration:none;border-radius:10px;font-weight:600;font-size:13px;">Unsubscribe</a></p><p style="color:${EMAIL_BRAND.faint};font-size:12px;margin:10px 0 0;text-align:center;line-height:1.5;">${note}</p>`;
}

/** Outer branded card wrapper. `inner` is raw HTML (already escaped by caller). */
export function emailShell(
  inner: string,
  maxWidth = 520,
  opts: { unsubscribeUrl?: string } = {},
): string {
  // Use the existing PNG rather than WebP for older email clients. Explicit
  // dimensions reserve space; alt text keeps the brand readable with images off.
  const logo = '<img src="https://www.rippleugc.com/Full-black-transparent.png" alt="Ripple" width="159" height="40" style="display:block;width:159px;height:40px;max-width:100%;border:0;color:#111111;font-size:24px;font-weight:700;">';
  return `${FONT_LINK}<div style="font-family:${FONT_SANS};max-width:${maxWidth}px;margin:0 auto;padding:40px 32px;background:${EMAIL_BRAND.card};color:${EMAIL_BRAND.ink};border-radius:16px;border:1px solid ${EMAIL_BRAND.border};"><div style="margin:0 0 24px;">${logo}</div>${inner}${emailUnsubscribeBlock(opts.unsubscribeUrl)}</div>`;
}

/** Small uppercase brand eyebrow above the heading. */
export function emailEyebrow(
  text = "RippleUGC",
  color: string = EMAIL_BRAND.accent,
): string {
  // The shared shell now supplies the brand header. Keep non-brand labels.
  if (text === "RippleUGC") return "";
  return `<p style="margin:0 0 6px;color:${color};font-size:12px;font-weight:700;letter-spacing:1.5px;text-transform:uppercase;">${text}</p>`;
}

/** Editorial serif heading. */
export function emailHeading(text: string): string {
  return `<h1 style="margin:0 0 10px;font-family:${FONT_DISPLAY};font-size:26px;font-weight:400;color:${EMAIL_BRAND.ink};line-height:1.25;">${text}</h1>`;
}

/** Muted body paragraph. */
export function emailParagraph(text: string): string {
  return `<p style="color:${EMAIL_BRAND.body};margin:0 0 16px;line-height:1.55;font-size:15px;">${text}</p>`;
}

/** Primary CTA button. `url` must be pre-escaped by the caller. */
export function emailButton(url: string, label: string): string {
  return `<a href="${url}" style="display:inline-block;margin-top:8px;padding:13px 26px;background:${EMAIL_BRAND.accent};color:#ffffff;text-decoration:none;border-radius:10px;font-weight:600;font-size:14px;">${label}</a>`;
}

/** Small faint footnote. */
export function emailFootnote(text: string): string {
  return `<p style="color:${EMAIL_BRAND.faint};font-size:12px;margin-top:24px;line-height:1.5;">${text}</p>`;
}
