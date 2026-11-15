/**
 * "Claude / ChatGPT was connected to your account" (MCP spec C28, SR-16).
 *
 * Catches consent phishing: an attacker can start an authorize request and send
 * the link to a victim. The victim then gets this mail with a link to the place
 * where the connection is removed. It goes through the outbox, after the token
 * response, so it never delays or fails /token.
 */
import { prisma } from "@/lib/prisma";
import { enqueueEmail } from "@/lib/email/outbox";
import { appUrl } from "@/lib/email/app-url";
import { mcpIssuer } from "@/lib/mcp/config";
import { EMAIL_BRAND, emailShell, emailEyebrow, emailHeading, emailParagraph, emailButton, emailFootnote } from "@/lib/email/brand";

const CLIENT_NAME: Record<string, string> = {
  claude: "Claude",
  "claude-code": "Claude Code",
  chatgpt: "ChatGPT",
  grok: "Grok",
  cursor: "Cursor",
  local: "A local AI app",
};

export function buildMcpNewConnectionEmail(clientKind: string, scopes: readonly string[]): { subject: string; html: string } {
  const name = CLIENT_NAME[clientKind] ?? "An AI app";
  const access = scopes.includes("ripple:write")
    ? "It can read your posts, accounts and deals, and it can schedule, change and cancel posts."
    : "It can read your posts, accounts and deals. It cannot change anything.";
  // The connector lives on MCP_ISSUER (spec §3.9); appUrl() is the fallback.
  const url = `${mcpIssuer() ?? appUrl()}/settings#ai`;
  return {
    subject: `${name} was connected to your RippleUGC account`,
    html: emailShell(
      `${emailEyebrow()}
       ${emailHeading(`${name} is connected`)}
       ${emailParagraph(`${name} was just connected to your RippleUGC account. ${access}`)}
       ${emailButton(url, "Review connections")}
       ${emailFootnote(`If you did not do this, disconnect it in Settings now and change your password. <span style="color:${EMAIL_BRAND.faint};">${url}</span>`)}`,
      480,
    ),
  };
}

/** Enqueue once per grant. Never throws: the token was already issued. */
export async function enqueueMcpNewConnectionEmail(grant: { id: string; userId: string; clientKind: string; scopes: readonly string[] }): Promise<void> {
  try {
    const user = await prisma.user.findUnique({ where: { id: grant.userId }, select: { email: true } });
    if (!user?.email) return;
    const { subject, html } = buildMcpNewConnectionEmail(grant.clientKind, grant.scopes);
    await enqueueEmail({ messageKey: `mcp-new-connection:${grant.id}`, to: user.email, subject, html, costOwnerUserId: grant.userId });
  } catch (error) {
    console.error(JSON.stringify({ evt: "mcp.email_failed", grantId: grant.id, error: error instanceof Error ? error.name : "unknown" }));
  }
}
