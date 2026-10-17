/**
 * Door fixtures for __tests__/qa/swello/boosted-doors.db.test.ts: signed
 * Discord/Slack interactions, the slideout's finalize body, the routed approval
 * record, the decision email, and the worker's own Drive fill code.
 * The Swello simulator and the seeds are the shared ones
 * (helpers/boosted-lifecycle.ts, read-only).
 */
import { createHmac, generateKeyPairSync, sign } from "node:crypto";
import { readFileSync } from "node:fs";
import ts from "typescript";
import { NextRequest } from "next/server";
import { prisma as db } from "@/lib/prisma";
import { logs, notices, type World } from "./boosted-lifecycle";

// ─── Discord: a real Ed25519 signature over `timestamp + body` ────────────

/** A fresh key pair per suite. The route verifies against DISCORD_PUBLIC_KEY
 * exactly as in production; the test owns the private half, so the request is
 * genuinely signed and verification is never bypassed. */
export function discordSigner() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  const publicKeyHex = Buffer.from((publicKey.export({ format: "jwk" }) as { x: string }).x, "base64url").toString("hex");
  const request = (interaction: unknown, options: { tamper?: boolean } = {}) => {
    const body = JSON.stringify(interaction);
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = sign(null, Buffer.from(timestamp + body), privateKey).toString("hex");
    return new NextRequest("http://localhost/api/webhooks/discord", {
      method: "POST",
      headers: { "content-type": "application/json", "x-signature-ed25519": signature, "x-signature-timestamp": timestamp },
      body: options.tamper ? `${body} ` : body,
    });
  };
  return { publicKeyHex, request };
}

export const DISCORD_CHANNEL = "1300000000000000001";
export const DISCORD_GUILD = "1300000000000000000";
const discordMember = { user: { id: "1300000000000000009", username: "brandreviewer", global_name: "Brand Reviewer" } };
export const discordApprove = (pid: string) => ({ type: 3, data: { custom_id: `approve:${pid}` }, channel_id: DISCORD_CHANNEL, guild_id: DISCORD_GUILD, member: discordMember });
export const discordRejectButton = (pid: string) => ({ type: 3, data: { custom_id: `reject:${pid}` }, channel_id: DISCORD_CHANNEL, guild_id: DISCORD_GUILD, member: discordMember });
export const discordRejectModal = (pid: string, reason: string) => ({
  type: 5, data: { custom_id: `reject_modal:${pid}`, components: [{ type: 1, components: [{ type: 4, custom_id: "reason", value: reason }] }] },
  channel_id: DISCORD_CHANNEL, guild_id: DISCORD_GUILD, member: discordMember,
});

// ─── Slack: HMAC-SHA256 over `v0:{ts}:{rawBody}` ──────────────────────────

export const SLACK_SECRET = "synthetic-slack-signing-secret";
export const SLACK_CHANNEL = "C0SYNTHETIC1";
const slackUser = { id: "U0SYNTHETIC", name: "brand.reviewer" };
const slackTeam = { id: "T0SYNTHETIC" };

export function slackRequest(payload: unknown, options: { secret?: string } = {}) {
  const body = new URLSearchParams({ payload: JSON.stringify(payload) }).toString();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = "v0=" + createHmac("sha256", options.secret ?? SLACK_SECRET).update(`v0:${timestamp}:${body}`).digest("hex");
  return new NextRequest("http://localhost/api/webhooks/slack", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", "x-slack-signature": signature, "x-slack-request-timestamp": timestamp },
    body,
  });
}
export const slackApprove = (pid: string) => ({ type: "block_actions", user: slackUser, team: slackTeam, channel: { id: SLACK_CHANNEL }, actions: [{ action_id: `approve_post:${pid}`, value: pid }] });
export const slackRejectModal = (pid: string, reason: string) => ({
  type: "view_submission", user: slackUser, team: slackTeam,
  view: { callback_id: "reject_post_modal", private_metadata: JSON.stringify({ postId: pid, channelId: SLACK_CHANNEL }), state: { values: { reject_reason_block: { reason: { type: "plain_text_input", value: reason } } } } },
});

/** The approval message notifyApprovalRequest would have routed for this post. */
export async function routeApproval(pid: string, platform: "DISCORD" | "SLACK") {
  await db.approvalRecord.create({ data: { scheduledPostId: pid, platform, messageId: `synthetic-message-${pid}`, channelId: platform === "DISCORD" ? DISCORD_CHANNEL : SLACK_CHANNEL, status: "PENDING" } });
}
export const approvalRecords = (pid: string) => db.approvalRecord.findMany({ where: { scheduledPostId: pid }, select: { platform: true, status: true, decidedBy: true } });

/** The creator's decision email(s) for this post (one per decision). */
export const decisionEmails = (pid: string) =>
  db.emailOutbox.findMany({ where: { messageKey: { startsWith: `approval-decision:${pid}:` } }, select: { messageKey: true, subject: true, htmlBody: true }, orderBy: { createdAt: "asc" } });

/** Every sentence this creator can read about this post: in-app notices and
 * the post's Activity Log (PlannerSlideout renders PostLog messages). */
export async function creatorText(uid: string, pid: string, ...extra: unknown[]) {
  const [told, lines] = await Promise.all([notices(uid), logs(pid)]);
  return [...told.flatMap(n => [n.title, n.body]), ...lines.map(l => l.message), ...extra.filter((s): s is string => typeof s === "string")];
}
export const namesSwello = (texts: string[]) => texts.filter(text => /swello/i.test(text));

// ─── The slideout's finalize PATCH (components/posts/PlannerSlideout.tsx) ──

/** The body handleSubmit sends for a blank-draft row (PATCH /api/posts/{id}). */
export function slideoutFinalizeBody(w: World, input: { videoId: string; at: Date; held: boolean; description?: string }) {
  const ig = w.accounts.INSTAGRAM.id, tt = w.accounts.TIKTOK.id, yt = w.accounts.YOUTUBE.id;
  return {
    videoId: input.videoId,
    description: input.description ?? "Slideout save",
    scheduledAt: input.at.toISOString(),
    postToAccountIds: [ig, tt, yt],
    campaignId: w.cid,
    recordWarmup: false,
    runWarmup: false,
    postNow: false,
    creatorRequireApproval: input.held,
    premiumRail: true,
    tiktokSettings: { [tt]: { mode: "SWELLO_ACCOUNT_DEFAULTS", soundUrl: null } },
    youtubeSettings: { [yt]: { mode: "SWELLO_ACCOUNT_DEFAULTS", madeForKids: false } },
    instagramSettings: { [ig]: { mode: "SWELLO", facebookCrosspost: false } },
  };
}

// ─── The worker's own Drive fill code ─────────────────────────────────────

/**
 * worker/index.ts cannot be imported (it boots BullMQ workers and crons), and
 * its Drive fill is not exported. Like drive-consent.db.test.ts, run the ACTUAL
 * top-level declarations, transpiled from the source, with their imports bound
 * to the real modules. Never a mirrored copy: a renamed declaration throws.
 */
export function workerDeclarations<T extends Record<string, unknown>>(names: readonly string[], bindings: Record<string, unknown>): T {
  const source = ts.createSourceFile("worker.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const found = new Map<string, string>();
  for (const statement of source.statements) {
    if (ts.isFunctionDeclaration(statement) && statement.name && names.includes(statement.name.text)) found.set(statement.name.text, statement.getText(source));
    if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name) && names.includes(declaration.name.text)) found.set(declaration.name.text, statement.getText(source));
      }
    }
  }
  const missing = names.filter(name => !found.has(name));
  if (missing.length) throw Error(`worker/index.ts no longer declares ${missing.join(", ")}`);
  const js = ts.transpileModule(names.map(name => found.get(name)).join("\n"), { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(bindings), `${js}\nreturn { ${names.join(", ")} };`)(...Object.values(bindings)) as T;
}

/**
 * The smallest `async (tx) => …` callback in worker/index.ts whose text holds
 * `anchor`, run with its free variables bound to the real modules (as
 * worker/__tests__/drive-instagram-consent.test.ts does). For the Drive
 * NEW-ROW import, which lives inside processDriveWatchFolder (a Drive poll
 * that cannot run here). A moved anchor throws, never a mirrored copy.
 */
export function workerTxCallback(anchor: string, bindings: Record<string, unknown>): (tx: unknown) => Promise<unknown> {
  const source = ts.createSourceFile("worker.ts", readFileSync("worker/index.ts", "utf8"), ts.ScriptTarget.Latest, true);
  const found: ts.ArrowFunction[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isArrowFunction(node) && node.parameters[0]?.name.getText(source) === "tx" && node.getText(source).includes(anchor)) found.push(node);
    ts.forEachChild(node, visit);
  };
  visit(source);
  const callback = found.sort((a, b) => a.getWidth(source) - b.getWidth(source))[0];
  if (!callback) throw Error(`worker/index.ts has no tx callback holding ${anchor}`);
  const js = ts.transpileModule(`const callback = ${callback.getText(source)};`, { compilerOptions: { target: ts.ScriptTarget.ES2022 } }).outputText;
  return new Function(...Object.keys(bindings), `${js}\nreturn callback;`)(...Object.values(bindings));
}

/** What these doors write beside the shared world (cleanupWorld covers the rest). */
export async function cleanupDoors(world: World | null) {
  if (!world) return;
  const posts = await db.scheduledPost.findMany({ where: { userId: world.uid }, select: { id: true } });
  for (const post of posts) await db.emailOutbox.deleteMany({ where: { messageKey: { startsWith: `approval-decision:${post.id}:` } } });
  await db.batchOperation.deleteMany({ where: { userId: world.uid } });
  await db.driveWatchFolder.deleteMany({ where: { userId: world.uid } });
}
