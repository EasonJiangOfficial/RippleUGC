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
