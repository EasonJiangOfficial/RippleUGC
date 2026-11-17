import { createHash } from "node:crypto";
import { z } from "zod";
import { POST as createPost } from "@/app/api/posts/route";
import { GET as getPost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as approvePost } from "@/app/api/posts/[id]/self-approve/route";
import { POST as planPosts } from "@/app/api/posts/batch-plan/route";
import { GET as getAccounts } from "@/app/api/accounts/route";
import { POST as startImport } from "@/app/api/videos/import/route";
import { prisma } from "@/lib/prisma";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";
import type { McpActor, McpClientKind } from "../actor";
import { callRoute, type RouteResult } from "../call-route";
import { defineTool, type ToolDef, type RouteToolResult } from "../define-tool";
import { appUrl, clip, fail, localTime, NOT_FOUND, ok, mapHandlerResult, resolveTimezone } from "../result";
import { redactMcpSecrets } from "../redact";
import { storeMcpPostReview, type McpPostReviewDraft } from "../post-review";
import { postingBlock } from "../account-availability";

const id = z.string().cuid().max(40);
// Video ids are minted by cuid2 (presign, multipart, from-drive, import), which
// zod's cuid() refuses whenever the first letter is not "c". Accept both forms.
const videoRef = z.string().regex(/^[a-z][a-z0-9]{19,39}$/, "Use a videoId from list_videos or get_video_import.");
const link = z.string().url().max(2048);
const time = z.string().datetime({ offset: true, message: "Send an ISO-8601 time with an offset. Call get_me for your time zone and current offset." });
const caption = z.string().max(2200);
const accounts = z.array(id).min(1).max(10);
const youtube = z.array(z.object({
  accountId: id, title: z.string().trim().min(1).max(100),
  privacy: z.enum(["public", "unlisted", "private"]), categoryId: z.string().min(1),
  madeForKids: z.boolean({ required_error: "Ask the user for madeForKids." }),
}).strict()).max(10).optional();
const instagram = z.array(z.object({
  accountId: id, trialReel: z.boolean(), trialReelType: z.enum(["manual", "performance"]).optional(),
}).strict()).max(10).optional();
// The SDK strips unknown top-level fields. Explicit never fields ensure these
// dangerous inputs are refused there, before they can disappear during parsing.
const forbidden = { postNow: z.never().optional(), tiktok: z.never().optional(), tiktokSettings: z.never().optional() };
const approval = z.literal(true).optional();
const key = z.string().max(64).optional();
const MIN_LEAD_MS = 15 * 60 * 1000;
type Row = Record<string, unknown>;
const row = (value: unknown): Row => value !== null && typeof value === "object" && !Array.isArray(value) ? value as Row : {};
const rows = (value: unknown): Row[] => Array.isArray(value) ? value.map(row) : [];
const str = (value: unknown): string | null => typeof value === "string" ? value : null;
const successful = (response: RouteResult) => response.status >= 200 && response.status < 300;
const postPath = (postId: string) => `/api/posts/${postId}`;
const postUrl = (postId: string) => appUrl(`/posts/${postId}`);
const readPost = (postId: string) => callRoute(getPost, { method: "GET", path: postPath(postId), params: { id: postId } });
const patch = (postId: string, body: Row) => callRoute(patchPost, { method: "PATCH", path: postPath(postId), params: { id: postId }, body });
const routeError = (response: RouteResult): RouteToolResult => ({ ...response, project: () => ({}) });
const patchPaused = async () => fail("Not changed: posting is paused right now. Try again later.");

async function zone(actor: McpActor) {
  const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: { timezone: true } });
  return resolveTimezone(user?.timezone ?? null).timezone;
}
function leadTime(scheduledAt: string, timezone: string) {
  if (new Date(scheduledAt).getTime() < Date.now() + MIN_LEAD_MS) {
    return fail(`Choose a time at least 15 minutes ahead: ${localTime(new Date(Date.now() + MIN_LEAD_MS), timezone).local} or later. It is now ${localTime(new Date(), timezone).local}.`);
  }
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const object = row(value);
    return `{${Object.keys(object).filter(k => object[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(object[k])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}
const hash = (value: string) => createHash("sha256").update(value).digest("hex");

const AUDIT_APP_LABEL: Record<McpClientKind, string> = {
  claude: "Claude",
  "claude-code": "Claude",
  chatgpt: "ChatGPT",
  grok: "Grok",
  cursor: "Cursor",
  local: "a local AI app",
};

async function audit(actor: McpActor, postId: string, tool: string, action: string, state: string) {
  try {
    await prisma.postLog.create({ data: {
      scheduledPostId: postId, level: "INFO",
      message: `${action} from ${AUDIT_APP_LABEL[actor.clientKind] ?? "Claude"} to ${state}`,
    } });
  } catch (error) {
    console.error(redactMcpSecrets({ evt: "mcp.audit_failed", tool, error: error instanceof Error ? error.name : "unknown" }));
  }
}
function heldBy(post: Row) {
  if (post.status !== "PENDING_APPROVAL") return null;
  const campaign = row(post.campaign);
  if (campaign.brandId && campaign.requireApproval === true && campaign.approvalMode !== "NONE") return "brand";
  return post.creatorRequireApproval === true ? "you" : "brand";
}
function scheduleProjection(value: unknown, timezone: string, fallback: Row = {}, accountRows: Row[] = [], replay = false) {
  const post = row(value);
  const postId = str(post.id) ?? str(fallback.id)!;
  const scheduledAt = str(post.scheduledAt) ?? str(fallback.scheduledAt);
  const targets = rows(post.targets).map(target => {
    const accountId = str(target.connectedAccountId) ?? str(row(target.connectedAccount).id);
    const account = accountRows.find(a => a.id === accountId) ?? row(target.connectedAccount);
    return { accountId, platform: str(account.platform) ?? str(target.platform), username: str(account.username) };
  });
  const warnings = accountRows.filter(a => a.tokenExpired === true || a.needsReauthAt).map(a => `@${str(a.username) ?? "account"} needs reconnecting before ${scheduledAt ? localTime(new Date(scheduledAt), timezone).local : "posting"}. ${appUrl("/settings")}`);
  if (typeof post.scheduleWarning === "string") warnings.push(clip(post.scheduleWarning));
  return {
    postId, status: str(post.status) ?? str(fallback.status), heldBy: heldBy(post), scheduledAt,
    scheduledAtLocal: scheduledAt ? localTime(new Date(scheduledAt), timezone).local : null,
    inHours: scheduledAt ? (new Date(scheduledAt).getTime() - Date.now()) / 3600000 : null,
    targets, replay, warnings, appUrl: postUrl(postId),
  };
}

async function selectedAccounts(accountIds: string[], campaignId?: string) {
  const response = await callRoute(getAccounts, { method: "GET", path: "/api/accounts", query: { campaignId } });
  if (!successful(response)) return { error: routeError(response) };
  const selected = accountIds.map(accountId => rows(response.json).find(a => a.id === accountId));
  if (selected.some(a => !a)) return { error: fail(NOT_FOUND), missing: true };
  return { accounts: selected as Row[] };
}
function platformSettings(args: Row, selected: Row[], existingIds: string[] = []) {
  const yt = rows(args.youtube);
  const ig = rows(args.instagram);
  for (const settings of [...yt, ...ig]) {
    const account = selected.find(a => a.id === settings.accountId);
    if (!account) return { error: fail(NOT_FOUND) };
    if (account.platform !== (yt.includes(settings) ? "YOUTUBE" : "INSTAGRAM")) return { error: fail("Settings must match the account platform.") };
  }
  if (new Set(yt.map(a => a.accountId)).size !== yt.length || new Set(ig.map(a => a.accountId)).size !== ig.length) return { error: fail("Send settings only once per account.") };
  for (const account of selected) {
    if (account.platform === "YOUTUBE" && !existingIds.includes(String(account.id)) && !yt.some(s => s.accountId === account.id)) {
      return { error: fail("Ask the user for YouTube title, privacy, categoryId and madeForKids for each YouTube account.") };
    }
  }
  const body: Row = {};
  if (args.youtube !== undefined) body.youtubeSettings = Object.fromEntries(yt.map(s => [String(s.accountId), { title: s.title, privacy: s.privacy, categoryId: s.categoryId, madeForKids: s.madeForKids }]));
  // The native route requires trialReelType even when trialReel is false.
  // Manual graduation is the conservative default for the optional tool field.
  if (args.instagram !== undefined) body.instagramSettings = Object.fromEntries(ig.map(s => [String(s.accountId), { trialReel: s.trialReel, trialReelType: s.trialReelType ?? "manual" }]));
  if (args.requireMyApproval === true) body.creatorRequireApproval = true;
  return { body };
}

// Validate direct executor calls as well as SDK calls. Keep the raw shape for
// tools/list, and put cross-field rules in the handler (ToolDef takes a shape).
function write(def: Omit<ToolDef, "scope">) {
  const shape = { ...def.inputSchema, ...forbidden };
  return defineTool({ ...def, scope: "ripple:write", idempotentHint: def.idempotentHint ?? true, inputSchema: shape,
    async handler(args, actor) {
      const parsed = z.object(shape).strict().safeParse(args);
      if (!parsed.success) {
        if (parsed.error.issues.some(issue => issue.path.includes("scheduledAt"))) {
          const timezone = await zone(actor);
          return fail(`Send an ISO-8601 time with an offset. Your zone is ${timezone} (UTC${localTime(new Date(), timezone).offset}) and it is now ${localTime(new Date(), timezone).local}.`);
        }
        return fail(parsed.error.issues.map(issue => `${issue.path.join(".")}: ${issue.message}`).join("; "));
      }
      return def.handler(parsed.data, actor);
    },
  });
}

const schedulePost = write({
  name: "schedule_post", title: "Schedule a post", openWorldHint: true,
  description: "Schedule an uploaded video on the exact accountIds you select, at least 15 minutes ahead. Use list_accounts with dealId and platform for campaign accounts. Ask for YouTube madeForKids. If any target is TikTok, this prepares a review link; the user completes TikTok settings and schedules all selected targets together in Ripple.",
  inputSchema: { videoId: videoRef, accountIds: accounts, scheduledAt: time, dealId: id.optional(), caption: caption.optional(), hashtags: caption.optional(), firstComment: caption.optional(), requireMyApproval: approval, youtube, instagram, idempotencyKey: key },
  async handler(args, actor) {
    const timezone = await zone(actor);
    const scheduledAt = new Date(String(args.scheduledAt)).toISOString();
    const early = leadTime(scheduledAt, timezone);
    if (early) return early;
    const video = await prisma.video.findFirst({ where: { id: String(args.videoId), userId: actor.userId }, select: { clipsDeletedAt: true } });
    if (!video) return fail(NOT_FOUND);
    if (video.clipsDeletedAt) return fail(`Re-upload this video in the app. uploadUrl: ${appUrl("/posts/create")}`);
    const accountIds = args.accountIds as string[];
    const campaignId = args.dealId as string | undefined;
    let selected = await selectedAccounts(accountIds, campaignId);
    // Keep the native non-TikTok scheduling behavior if the supplied deal
    // lacks one of these accounts. The TikTok review checks membership below.
    if (campaignId && selected.missing) selected = await selectedAccounts(accountIds);
    if (selected.error) return selected.error;
    const settings = platformSettings(args, selected.accounts!);
    if (settings.error) return settings.error;
    if (!actor.grantId) return fail("Reconnect before scheduling a post.");
    if (selected.accounts!.some(a => a.platform === "TIKTOK")) {
      if (campaignId && selected.accounts!.some(a => a.campaignId !== campaignId)) {
        return fail("Choose only accounts linked to this deal. Use list_accounts with dealId and the requested platform.");
      }
      if (new Set(accountIds).size !== accountIds.length) return fail("Select each account only once.");
      for (const account of selected.accounts!) {
        const block = postingBlock(account);
        const handle = str(account.username) ? `@${account.username}` : String(account.platform);
        if (block === "boosted_retired") return fail(`Boosted posting has ended for ${handle}. Choose a connected posting account in Settings: ${appUrl("/settings")}`);
        if (block === "tracking_only") return fail(`${handle} can't post. Choose a posting account or connect it in Settings: ${appUrl("/settings")}`);
        if (block) return fail(`Reconnect ${handle} in Settings: ${appUrl("/settings")}`);
      }

      const draft: McpPostReviewDraft = {
        videoId: String(args.videoId),
        campaignId: campaignId ?? null,
        accountIds: [...accountIds].sort(),
        scheduledAt,
        caption: String(args.caption ?? ""),
        hashtags: String(args.hashtags ?? ""),
        firstComment: String(args.firstComment ?? ""),
      };
      if (args.requireMyApproval === true) draft.requireMyApproval = true;
      const youtubeSettings = settings.body?.youtubeSettings as McpPostReviewDraft["youtubeSettings"];
      const instagramSettings = settings.body?.instagramSettings as McpPostReviewDraft["instagramSettings"];
      if (youtubeSettings && Object.keys(youtubeSettings).length) draft.youtubeSettings = youtubeSettings;
      if (instagramSettings && Object.keys(instagramSettings).length) draft.instagramSettings = instagramSettings;

      const reviewId = hash(canonical(["mcp-post-review-v1", actor.userId, actor.grantId, draft, args.idempotencyKey ?? ""]));
      await storeMcpPostReview(reviewId, actor.userId, draft);
      return ok({
        requiresReview: true,
        reviewUrl: appUrl(`/posts/create?review=${reviewId}`),
        scheduledAt,
        scheduledAtLocal: localTime(new Date(scheduledAt), timezone).local,
        targets: draft.accountIds.map(accountId => {
          const account = selected.accounts!.find(a => a.id === accountId)!;
          return { accountId, platform: str(account.platform), username: str(account.username) };
        }),
      });
    }

    const body: Row = { videoId: args.videoId, accountIds: args.accountIds, scheduledAt, description: args.caption ?? "", ...settings.body };
    if (args.dealId !== undefined) body.campaignId = args.dealId;
    if (args.hashtags !== undefined) body.hashtags = args.hashtags;
    if (args.firstComment !== undefined) body.firstComment = args.firstComment;
    body.batchItemRef = hash(`${canonical(body)}|${args.idempotencyKey ?? ""}`);
    body.batchRunId = `mcp_${actor.grantId}`;
    const create = () => callRoute(createPost, { method: "POST", path: "/api/posts", body });
    const project = (json: unknown) => scheduleProjection(json, timezone, { scheduledAt }, selected.accounts);
    const response = await create();
    if (successful(response) && row(response.json).idempotentReplay !== true) {
      await audit(actor, String(row(response.json).id), "schedule_post", "Scheduled", scheduledAt);
    }
    return { ...response, project,
      async idempotentReplay(replay) {
        const found = await readPost(String(row(replay.json).id));
        if (found.status === 404) return fail("An identical post was created earlier and no longer exists. Change the time or pass a new idempotencyKey.");
        if (successful(found) && row(found.json).status === "CANCELLED") {
          const cancelled = str(row(found.json).updatedAt);
          return fail(`An identical post was created and cancelled at ${cancelled ? localTime(new Date(cancelled), timezone).local : "an unknown time"}. Change the time or pass a new idempotencyKey.`);
        }
        return mapHandlerResult(found, json => scheduleProjection(json, timezone, {}, selected.accounts, true), { userId: actor.userId, tool: "schedule_post" });
      },
      async postingPaused(paused) {
        if (row(paused.json).code !== "POSTING_PAUSED" && row(paused.json).error !== POSTING_PAUSED_MESSAGE) return fail(str(row(paused.json).error) ?? "Request failed");
        const retried = await create();
        if (!successful(retried) || typeof row(retried.json).id !== "string") return mapHandlerResult(retried, project, { userId: actor.userId, tool: "schedule_post" });
        const postId = String(row(retried.json).id);
        // The initial attempt saved this row before returning the pause error.
        await audit(actor, postId, "schedule_post", "Scheduled", scheduledAt);
        return ok({ saved: true, postId, warning: POSTING_PAUSED_MESSAGE });
      },
    };
  },
});

const reschedulePost = write({
  name: "reschedule_post", title: "Reschedule a post", openWorldHint: true,
  description: "Move one post, including a failed post, to a time at least 15 minutes ahead. Existing TikTok targets may keep their app settings.",
  inputSchema: { postId: id, scheduledAt: time, accountIds: accounts.optional(), youtube, instagram, requireMyApproval: approval },
  async handler(args, actor) {
    const timezone = await zone(actor);
    const scheduledAt = new Date(String(args.scheduledAt)).toISOString();
    const early = leadTime(scheduledAt, timezone);
    if (early) return early;
    const postId = String(args.postId);
    const found = await readPost(postId);
    if (!successful(found)) return routeError(found);
    const post = row(found.json);
    const existingIds = rows(post.targets).map(t => String(t.connectedAccountId ?? row(t.connectedAccount).id));
    if (!existingIds.length && args.accountIds === undefined) return fail("accountIds is required for a post with no targets.");
    const accountIds = args.accountIds as string[] ?? existingIds;
    const newIds = accountIds.filter(accountId => !existingIds.includes(accountId));
    const added = newIds.length ? await selectedAccounts(newIds) : { accounts: [] };
    if (added.error) return added.error;
    const selected = accountIds.map(accountId => {
      const target = rows(post.targets).find(t => (t.connectedAccountId ?? row(t.connectedAccount).id) === accountId);
      return target ? { ...row(target.connectedAccount), id: accountId } : added.accounts!.find(a => a.id === accountId)!;
    });
    if (added.accounts!.some(a => a.platform === "TIKTOK")) {
      return fail(`Add TikTok accounts from this post in Ripple: ${postUrl(postId)}`);
    }
    const settings = platformSettings(args, selected, existingIds);
    if (settings.error) return settings.error;
    const body: Row = { scheduledAt, ...settings.body };
    if (args.accountIds !== undefined) body.postToAccountIds = args.accountIds;
    if (post.status === "FAILED") body.status = "SCHEDULED";
    const response = await patch(postId, body);
    if (response.status === 400 && (/tiktok/i.test(str(row(response.json).error) ?? "") || Object.keys(row(row(response.json).fieldErrors)).some(key => /tiktok/i.test(key)))) {
      return routeError({ status: response.status, json: { error: `${str(row(response.json).error) ?? "Update TikTok settings in the app."} ${appUrl("/posts/create")}`, fieldErrors: row(response.json).fieldErrors } });
    }
    if (!successful(response)) return { ...routeError(response), postingPaused: patchPaused };
    await audit(actor, postId, "reschedule_post", "Rescheduled", scheduledAt);
    const refreshed = await readPost(postId);
    return { ...refreshed, project: json => scheduleProjection(json, timezone) };
  },
});

const updatePost = write({
  // openWorldHint: attaching a video to a SCHEDULED post means it can publish.
  name: "update_post", title: "Update a post", openWorldHint: true,
  description: "Edit the caption, hashtags or script of one post, or attach a video (videoId from get_video_import or list_videos). The first comment is set only when the post is scheduled.",
  inputSchema: { postId: id, caption: caption.optional(), hashtags: caption.nullable().optional(), script: z.string().max(5000).nullable().optional(), videoId: videoRef.optional() },
  async handler(args, actor) {
    if (!["caption", "hashtags", "script", "videoId"].some(k => args[k] !== undefined)) return fail("Send at least one of caption, hashtags, script or videoId.");
    const postId = String(args.postId);
    const body: Row = {};
    if (args.videoId !== undefined) {
      // The same pre-check as schedule_post: never attach footage whose clips are gone.
      const video = await prisma.video.findFirst({ where: { id: String(args.videoId), userId: actor.userId }, select: { clipsDeletedAt: true } });
      if (!video) return fail(NOT_FOUND);
      if (video.clipsDeletedAt) return fail(`Re-upload this video in the app. uploadUrl: ${appUrl("/posts/create")}`);
      body.videoId = args.videoId;
    }
    if (args.caption !== undefined) body.description = args.caption;
    if (args.hashtags !== undefined) body.hashtags = args.hashtags;
    if (args.script !== undefined) body.script = args.script;
    const response = await patch(postId, body);
    if (successful(response)) await audit(actor, postId, "update_post", "Updated", String(row(response.json).status));
    return { ...response, postingPaused: patchPaused, project: json => {
      const post = row(json);
      return { postId, status: str(post.status), phase: str(post.creativePhase), caption: str(post.description) ?? "", videoId: str(post.videoId), appUrl: postUrl(postId) };
    } };
  },
});
const setPostPhase = write({
  name: "set_post_phase", title: "Set a post's planner phase", openWorldHint: false,
  description: "Set one post's planner label. POSTED can include manual Instagram or TikTok URLs; it does not publish the post.",
  inputSchema: { postId: id, phase: z.enum(["NOT_STARTED", "FILMING", "EDITING", "FEEDBACK", "ERROR", "POSTED"]), postedUrls: z.object({
    instagram: z.string().url().regex(/^https:\/\/(?:www\.)?instagram\.com(?::[0-9]+)?(?:[/?#]|$)/i, "Use an HTTPS Instagram URL.").optional(),
    tiktok: z.string().url().regex(/^https:\/\/(?:(?:www|vm)\.)?tiktok\.com(?::[0-9]+)?(?:[/?#]|$)/i, "Use an HTTPS TikTok URL.").optional(),
  }).strict().optional() },
  async handler(args, actor) {
    if (args.postedUrls !== undefined && args.phase !== "POSTED") return fail("postedUrls is only allowed with phase POSTED.");
    const postId = String(args.postId);
    const body: Row = { creativePhase: args.phase };
    if (args.postedUrls !== undefined) body.manualPostUrls = args.postedUrls;
    const response = await patch(postId, body);
    if (successful(response)) await audit(actor, postId, "set_post_phase", "Changed phase", String(args.phase));
    return { ...response, postingPaused: patchPaused, project: json => ({ postId, phase: str(row(json).creativePhase), status: str(row(json).status), appUrl: postUrl(postId) }) };
  },
});
const cancelPost = write({
  name: "cancel_post", title: "Cancel a post", openWorldHint: false,
  description: "Cancel exactly one post. Cancellation cannot be undone and does not delete the uploaded video.",
  inputSchema: { postId: id },
  async handler(args, actor) {
    const postId = String(args.postId);
    const found = await readPost(postId);
    if (!successful(found)) return routeError(found);
    const status = row(found.json).status;
    if (status === "CANCELLED") return ok({ postId, status, alreadyCancelled: true });
    if (status === "PUBLISHING") return fail("Publishing now; check get_post in a few minutes");
    if (status === "PUBLISHED" || status === "PARTIALLY_PUBLISHED") return fail("It is live; remove it on the platform");
    const response = await patch(postId, { status: "CANCELLED" });
    if (!successful(response)) {
      const current = await readPost(postId);
      if (successful(current) && row(current.json).status === "CANCELLED") return ok({ postId, status: "CANCELLED", alreadyCancelled: true });
    } else await audit(actor, postId, "cancel_post", "Cancelled", "CANCELLED");
    return { ...response, postingPaused: patchPaused, project: () => ({ postId, status: "CANCELLED", alreadyCancelled: false }) };
  },
});
const approveOwnPost = write({
  name: "approve_own_post", title: "Approve your own held post", openWorldHint: true,
  description: "Release your own approval hold on one post at least 15 minutes away. Brand holds cannot be released from chat.",
  inputSchema: { postId: id },
  async handler(args, actor) {
    const postId = String(args.postId);
    const found = await readPost(postId);
    if (!successful(found)) return routeError(found);
    const post = row(found.json);
    const scheduledAt = str(post.scheduledAt);
    if (!scheduledAt || !Number.isFinite(Date.parse(scheduledAt)) || Date.parse(scheduledAt) < Date.now() + MIN_LEAD_MS) {
      console.info({ evt: "mcp.approve_floor", outcome: "approve_floor", userId: actor.userId, postId });
      return fail(`Too close to posting time to approve from chat. Approve it in the app: ${postUrl(postId)}`);
    }
    if (heldBy(post) === "brand") return fail(`Only ${str(row(row(post.campaign).brand).name) ?? "the brand"} can approve this post.`);
    const timezone = await zone(actor);
    const response = await callRoute(approvePost, { method: "POST", path: `${postPath(postId)}/self-approve`, params: { id: postId } });
    if (successful(response)) await audit(actor, postId, "approve_own_post", "Approved", `SCHEDULED at ${scheduledAt}`);
    return { ...response, project: () => ({ postId, status: "SCHEDULED", scheduledAt, scheduledAtLocal: localTime(new Date(scheduledAt), timezone).local }) };
  },
});
const addPlannerRows = write({
  name: "add_planner_rows", title: "Add planner rows", openWorldHint: false,
  description: "Add up to 20 planner rows without publishing or requesting paid edits. Repeating the same items reuses the saved rows; use a new idempotencyKey to add them again.",
  inputSchema: { items: z.array(z.object({ scheduledAt: time, caption: caption.optional(), dealId: id.optional(), videoId: videoRef.optional() }).strict()).min(1).max(20), idempotencyKey: key },
  async handler(args, actor) {
    if (!actor.grantId) return fail("Reconnect before adding planner rows.");
    const timezone = await zone(actor);
    const items: (Row & { ref: string })[] = rows(args.items).map((item, index) => {
      const body: Row = { scheduledAt: new Date(String(item.scheduledAt)).toISOString(), description: item.caption ?? "" };
      if (item.dealId !== undefined) body.campaignId = item.dealId;
      if (item.videoId !== undefined) body.videoId = item.videoId;
      return { ...body, ref: hash(`${index}|${canonical(body)}|${args.idempotencyKey ?? ""}`) };
    });
    const response = await callRoute(planPosts, { method: "POST", path: "/api/posts/batch-plan", body: { batchRunId: `mcp_${actor.grantId}`, items } });
    const created: Row[] = [];
    const refused: Row[] = [];
    if (successful(response)) {
      for (const [index, item] of items.entries()) {
        const outcome = rows(row(response.json).outcomes).find(o => o.ref === item.ref);
        if (outcome?.status === "planned" && typeof outcome.postId === "string") {
          if (outcome.replayed === true) {
            const found = await readPost(outcome.postId);
            if (found.status === 404 || (successful(found) && row(found.json).status === "CANCELLED")) {
              refused.push({ index, reason: "This row was cancelled or deleted. Pass a new idempotencyKey to create it again." });
              continue;
            }
            if (!successful(found)) {
              const error = await mapHandlerResult(found, () => ({}), { userId: actor.userId, tool: "add_planner_rows" });
              refused.push({ index, reason: error.content.filter(c => c.type === "text").map(c => c.text).join(" ") });
              continue;
            }
          }
          const scheduledAt = String(item.scheduledAt);
          created.push({ postId: outcome.postId, scheduledAt, scheduledAtLocal: localTime(new Date(scheduledAt), timezone).local, appUrl: postUrl(outcome.postId), ...(outcome.replayed === true ? { replay: true } : {}) });
          if (outcome.replayed !== true) await audit(actor, outcome.postId, "add_planner_rows", "Planned", scheduledAt);
        } else refused.push({ index, reason: clip(str(outcome?.message) ?? str(outcome?.error) ?? str(outcome?.reason) ?? "Row was not created.") });
      }
    }
    return { ...response, project: () => ({ created, refused }) };
  },
});

const importVideo = write({
  name: "import_video", title: "Import a video", openWorldHint: true, idempotentHint: false,
  description: "Import a video from a public https download link: a Google Drive link shared as \"Anyone with the link\" (driveUrl), or a file download URL your chat app gives you for an attached file (fileUrl). Send exactly one. Never invent a URL: if the user attached a file and you have no download URL for it, call get_upload_link and give them that link. This does not attach the video to a post: poll get_video_import, then pass the videoId to update_post or schedule_post.",
  inputSchema: { driveUrl: link.optional(), fileUrl: link.optional() },
  async handler(args) {
    if ((args.driveUrl === undefined) === (args.fileUrl === undefined)) return fail("Send exactly one of driveUrl or fileUrl.");
    const source = args.driveUrl !== undefined ? { kind: "drive", url: args.driveUrl } : { kind: "url", url: args.fileUrl };
    const response = await callRoute(startImport, { method: "POST", path: "/api/videos/import", body: { source } });
    return { ...response, project: json => ({ importId: str(row(json).importId), next: "call get_video_import" }) };
  },
});

export const writeTools: ToolDef[] = [schedulePost, reschedulePost, updatePost, setPostPhase, cancelPost, approveOwnPost, addPlannerRows, importVideo];
