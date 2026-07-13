/**
 * Ultra daily script-drop email — one per creator × campaign × UTC day.
 */
import { emailShell, emailButton } from "@/lib/email/brand";
import { escapeHtml } from "@/lib/email/video-card";
import { appUrl } from "@/lib/email/app-url";

function firstName(name: string | null): string {
  return name?.trim().split(/\s+/)[0] || "there";
}

export interface UltraScriptDropEmailInput {
  creatorName: string | null;
  campaignName: string;
  scriptCount: number;
  /**
   * Ultra viral-script P3 — set when today's drop picked at least one row
   * from a currently-published TrendingFormat (P1 provenance). Names the
   * format so the creator knows what to look for before opening the
   * planner. Null/omitted renders the email exactly as it did before P3.
   */
  formatName?: string | null;
}

export function buildUltraScriptDropEmail(input: UltraScriptDropEmailInput): {
  subject: string;
  html: string;
} {
  const countLabel =
    input.scriptCount === 1
      ? "1 new script"
      : `${input.scriptCount} new scripts`;
  const inner = [
    `<p>Hi ${escapeHtml(firstName(input.creatorName))},</p>`,
    `<p>Your <strong>${escapeHtml(input.campaignName)}</strong> campaign has ${escapeHtml(countLabel)} ready to film in your planner.</p>`,
    input.formatName
      ? `<p style="color:#6b7280;margin:0 0 8px;">Today's format: <strong>${escapeHtml(input.formatName)}</strong></p>`
      : "",
    `<p style="color:#6b7280;margin:0 0 16px;">Each script is pulled from your brand's top inspiration videos — open the planner to see the reference and start filming.</p>`,
    emailButton(`${appUrl()}/posts`, "Open your planner"),
  ].join("");
  return {
    subject: `${countLabel} ready — ${input.campaignName}`,
    html: emailShell(inner),
  };
}

export function ultraScriptDropMessageKey(
  creatorId: string,
  campaignId: string,
  dayKey: string,
): string {
  return `ultra-script-drop:${creatorId}:${campaignId}:${dayKey}`;
}
