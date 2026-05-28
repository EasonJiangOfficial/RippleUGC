import { Resend } from "resend";

let _resend: Resend | null = null;
function getResend(): Resend {
  if (!_resend) {
    if (!process.env.RESEND_API_KEY) {
      throw new Error("RESEND_API_KEY environment variable is not set");
    }
    _resend = new Resend(process.env.RESEND_API_KEY);
  }
  return _resend;
}

const fromAddress =
  process.env.RESEND_FROM ?? "RippleUGC <noreply@rippleugc.com>";

export interface BrandInviteEmailParams {
  to: string;
  brandName: string;
  brandLogo?: string | null;
  brandColors?: { primary?: string; secondary?: string } | null;
  inviteCode: string;
  acceptUrl: string;
  expiresAt: Date;
  paymentPerVideo?: number | null;
}

function escapeHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function isValidHexColor(value: string | undefined | null): value is string {
  if (!value) return false;
  return /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.test(value);
}

function hexToRgb(hex: string): { r: number; g: number; b: number } {
  const normalized = hex.replace("#", "");
  const full =
    normalized.length === 3
      ? normalized
          .split("")
          .map((c) => c + c)
          .join("")
      : normalized;
  return {
    r: parseInt(full.slice(0, 2), 16),
    g: parseInt(full.slice(2, 4), 16),
    b: parseInt(full.slice(4, 6), 16),
  };
}

function contrastTextColor(hex: string): string {
  const { r, g, b } = hexToRgb(hex);
  // Relative luminance
  const lum = (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  return lum > 0.6 ? "#111111" : "#ffffff";
}

export async function sendBrandInviteEmail(
  params: BrandInviteEmailParams
): Promise<void> {
  const brandName = escapeHtml(params.brandName);
  const inviteCode = escapeHtml(params.inviteCode);
  const acceptUrl = params.acceptUrl;
  const expiresLabel = params.expiresAt.toLocaleDateString("en-US", {
    month: "long",
    day: "numeric",
    year: "numeric",
  });

  const primary = isValidHexColor(params.brandColors?.primary)
    ? params.brandColors!.primary!
    : "#2563eb";
  const buttonText = contrastTextColor(primary);
  const logoUrl = params.brandLogo && /^https?:\/\//.test(params.brandLogo)
    ? params.brandLogo
    : null;

  const logoBlock = logoUrl
    ? `<div style="text-align:center;margin:0 0 24px;">
         <img src="${logoUrl}" alt="${brandName}" width="72" height="72" style="width:72px;height:72px;border-radius:16px;object-fit:cover;display:inline-block;" />
       </div>`
    : `<div style="text-align:center;margin:0 0 24px;">
         <div style="display:inline-block;width:72px;height:72px;border-radius:16px;background:${primary};color:${buttonText};line-height:72px;text-align:center;font-size:28px;font-weight:700;font-family:Inter,Arial,sans-serif;">
           ${escapeHtml(params.brandName.charAt(0).toUpperCase())}
         </div>
       </div>`;

  const paymentLine =
    params.paymentPerVideo && params.paymentPerVideo > 0
      ? `<p style="color:#3f3f46;margin:0 0 20px;line-height:1.6;text-align:center;">💸 Earn <strong style="color:#09090b;">$${params.paymentPerVideo.toFixed(2)}</strong> per approved video, plus view bonuses.</p>`
      : "";

  const html = `
    <div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:40px 24px;background:#ffffff;color:#09090b;border-radius:16px;border:1px solid #e4e4e7;">
      ${logoBlock}
      <h1 style="font-size:24px;color:#09090b;margin:0 0 12px;line-height:1.3;text-align:center;">Join <span style="color:${primary};font-style:italic;">${brandName}</span>'s UGC program</h1>
      <p style="color:#52525b;margin:0 0 24px;line-height:1.6;text-align:center;">${brandName} invited you as a creator in their UGC program on RippleUGC. Accept the invite to start creating and earning.</p>
      ${paymentLine}
      <div style="text-align:center;margin:32px 0;">
        <a href="${acceptUrl}" style="display:inline-block;background:${primary};color:${buttonText};padding:14px 28px;border-radius:10px;text-decoration:none;font-weight:600;font-size:16px;">Accept invite</a>
      </div>
      <p style="color:#52525b;font-size:14px;margin:24px 0 8px;line-height:1.6;">Or paste this invite code on your <a href="${process.env.NEXTAUTH_URL ?? "https://rippleugc.com"}/campaigns" style="color:${primary};">Campaigns page</a>:</p>
      <div style="background:#f4f4f5;border:1px solid #e4e4e7;border-radius:10px;padding:14px;text-align:center;font-size:20px;font-weight:700;letter-spacing:4px;color:#09090b;margin-bottom:24px;">
        ${inviteCode}
      </div>
      <p style="color:#a1a1aa;font-size:12px;margin-top:24px;text-align:center;">This invite expires on ${expiresLabel}. If you don't want to join, you can ignore this email.</p>
    </div>
  `;

  try {
    await getResend().emails.send({
      from: fromAddress,
      to: params.to,
      subject: `${params.brandName} invited you to join their UGC program`,
      html,
    });
  } catch (err) {
    console.error("[brand-invite-email] Failed to send invite email:", err);
    // Never throw — callers treat email sending as best-effort
  }
}
