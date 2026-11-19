import { createHash } from "node:crypto";
import { z } from "zod";
import { POST as createPost } from "@/app/api/posts/route";
import { GET as getPost, PATCH as patchPost } from "@/app/api/posts/[id]/route";
import { POST as approvePost } from "@/app/api/posts/[id]/self-approve/route";
import { POST as planPosts } from "@/app/api/posts/batch-plan/route";
import { GET as getAccounts } from "@/app/api/accounts/route";
import { GET as getDeal } from "@/app/api/campaigns/[id]/route";
import { POST as startImport } from "@/app/api/videos/import/route";
import { POST as presignUpload } from "@/app/api/videos/presign/route";
import { prisma } from "@/lib/prisma";
import { POSTING_PAUSED_MESSAGE } from "@/lib/posting/maintenance";
import { nativeTikTokSettingsSchema } from "@/lib/swello/tiktok-settings";
import { postingBlock, type PostingBlock } from "@/lib/connected-account/deal-posting";
import { uploadNotFinished } from "@/lib/videos/upload-state";
import { ALLOWED_VIDEO_MIME, MAX_VIDEO_SIZE_BYTES, MAX_VIDEO_SIZE_LABEL } from "@/lib/videos/upload-limits";
import type { McpActor, McpClientKind } from "../actor";
import { callRoute, type RouteResult } from "../call-route";
import { defineTool, type ToolDef, type RouteToolResult } from "../define-tool";
import { appUrl, clip, fail, localTime, NOT_FOUND, ok, mapHandlerResult, resolveTimezone } from "../result";
import { redactMcpSecrets } from "../redact";
import { tiktokPostingOptions } from "./read";

const id = z.string().cuid().max(40);
// Video ids are minted by cuid2 (presign, multipart, from-drive, import), which
// zod's cuid() refuses whenever the first letter is not "c". Accept both forms.
const videoRef = z.string().regex(/^[a-z][a-z0-9]{19,39}$/, "Use a videoId from list_videos, get_video_import or create_upload.");
const link = z.string().url().max(2048);
const time = z.string().datetime({ offset: true, message: "Send an ISO-8601 time with an offset. Call get_me for your time zone and current offset." });
const caption = z.string().max(2200);
const accounts = z.array(id).min(1).max(10);
const platforms = z.array(z.enum(["INSTAGRAM", "TIKTOK", "YOUTUBE", "FACEBOOK"])).min(1).max(4).optional();
const youtube = z.array(z.object({
  accountId: id, title: z.string().trim().min(1).max(100),
  privacy: z.enum(["public", "unlisted", "private"]), categoryId: z.string().min(1),
  madeForKids: z.boolean({ required_error: "Ask the user for madeForKids." }),
}).strict()).max(10).optional();
const instagram = z.array(z.object({
  accountId: id, trialReel: z.boolean(), trialReelType: z.enum(["manual", "performance"]).optional(),
}).strict()).max(10).optional();
// Spec Q1 option (b): the native TikTok fields, every one required, no defaults.
// userConfirmed means the user saw consentText and chose each value.
const TIKTOK_FIELDS = Object.keys(nativeTikTokSettingsSchema.shape);
const tiktok = z.array(nativeTikTokSettingsSchema.extend({
  accountId: id,
  userConfirmed: z.literal(true, { errorMap: () => ({ message: "Send true only after the user saw consentText and chose every value." }) }),
}).strict()).max(10).optional();
// The SDK strips unknown top-level fields. Explicit never fields ensure these
// dangerous inputs are refused there, before they can disappear during parsing.
const forbidden = { postNow: z.never().optional() };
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
const UPLOAD_NOT_FINISHED = "Video upload not finished: Ripple has no complete file for this videoId. PUT the exact file to the uploadUrl from create_upload (or add it with import_video), then try again.";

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
function scheduleProjection(value: unknown, timezone: string, fallback: Row = {}, accountRows: Row[] = [], replay = false, extraWarnings: string[] = []) {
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
  warnings.push(...extraWarnings);
  return {
    postId, status: str(post.status) ?? str(fallback.status), heldBy: heldBy(post), scheduledAt,
    scheduledAtLocal: scheduledAt ? localTime(new Date(scheduledAt), timezone).local : null,
    inHours: scheduledAt ? (new Date(scheduledAt).getTime() - Date.now()) / 3600000 : null,
    targets, replay, warnings, appUrl: postUrl(postId),
  };
}

async function selectedAccounts(accountIds: string[]) {
  const response = await callRoute(getAccounts, { method: "GET", path: "/api/accounts" });
  if (!successful(response)) return { error: routeError(response) };
  const all = rows(response.json);
  const selected = accountIds.map(accountId => all.find(a => a.id === accountId));
  if (selected.some(a => !a)) return { error: fail(NOT_FOUND) };
  return { accounts: selected as Row[] };
}
const handle = (account: Row) => `@${str(account.username) ?? "account"}`;
const label = (account: Row) => `${handle(account)} (${str(account.platform) ?? "account"})`;
const dealOf = (account: Row) => str(account.campaignId) ?? str(row(account.campaign).id);
// A function, not a module constant: appUrl() needs MCP_ISSUER, which preview
// builds lack, and `next build` imports this module to collect page data.
const blockText = (block: PostingBlock): string => ({
  disconnected: "is disconnected",
  tracking_only: "cannot post through Ripple (added by username, a Boosted handle, or Snapchat)",
  needs_reconnect: `needs reconnecting in Settings (${appUrl("/settings")})`,
} satisfies Record<PostingBlock, string>)[block];
const dealListing = (offered: Row[]) => offered.map(a => {
  const block = postingBlock(a);
  return `${label(a)}${block ? ` ${blockText(block)}` : ""}`;
}).join("; ") || "none";
/**
 * The accounts a deal offers, read from the deal payload as the composer reads
 * `campaign.connectedAccounts`. GET /api/accounts collapses duplicate live rows
 * into one card, so a deal's row hidden behind a card would be invisible there.
 */
async function dealAccounts(dealId: string) {
  const deal = await callRoute(getDeal, { method: "GET", path: `/api/campaigns/${dealId}`, params: { id: dealId } });
  if (!successful(deal)) return { error: routeError(deal) };
  return { accounts: rows(row(deal.json).connectedAccounts) };
}
const blocked = (chosen: Row[]) => {
  for (const account of chosen) {
    const block = postingBlock(account);
    if (block) return fail(`${label(account)} ${blockText(block)}. Choose another account.`);
  }
};
/**
 * Named accounts, checked the composer's way (lib/connected-account/deal-posting.ts):
 * with a deal, each must be one of that deal's accounts; never a blocked one.
 * With no deal, an account on a deal is refused with that deal's id. `onPost`:
 * the caller edits an existing post, which cannot take a dealId.
 */
async function namedAccounts(accountIds: string[], dealId: string | null, onPost = false) {
  if (dealId) {
    const deal = await dealAccounts(dealId);
    if (deal.error) return { error: deal.error };
    const offered = deal.accounts!;
    const outside = accountIds.filter(accountId => !offered.some(a => a.id === accountId));
    if (outside.length) {
      // Name the account when it is the user's; otherwise the same not-found text.
      const mine = await selectedAccounts(outside);
      if (mine.error) return { error: mine.error };
      return { error: fail(`${label(mine.accounts![0])} is not connected to this deal. This deal's accounts: ${dealListing(offered)}.`) };
    }
    const chosen = accountIds.map(accountId => offered.find(a => a.id === accountId)!);
    const refusal = blocked(chosen);
    return refusal ? { error: refusal } : { accounts: chosen };
  }
  const selected = await selectedAccounts(accountIds);
  if (selected.error) return { error: selected.error };
  for (const account of selected.accounts!) {
    if (!dealOf(account)) continue;
    const deal = `the deal "${str(row(account.campaign).name) ?? "a deal"}" (dealId ${dealOf(account)})`;
    return { error: fail(onPost
      ? `${label(account)} is connected to ${deal}. This post has no deal, so it cannot post to that account. Choose an account on no deal, or schedule a new post with schedule_post and that dealId.`
      : `${label(account)} is connected to ${deal}. Pass that dealId to post for it; ask the user which deal when they have more than one.`) };
  }
  const refusal = blocked(selected.accounts!);
  return refusal ? { error: refusal } : { accounts: selected.accounts! };
}
/** schedule_post's accounts: the explicit list checked against the deal, or every account the deal offers that can post now. */
async function postAccounts(args: Row) {
  const dealId = args.dealId as string | undefined;
  const wanted = args.platforms as string[] | undefined;
  if (args.accountIds === undefined && !dealId) return { error: fail("Send accountIds, or dealId to post to every account on that deal.") };
  if (args.accountIds !== undefined && wanted) return { error: fail("Send accountIds or platforms, not both.") };
  if (args.accountIds !== undefined) return namedAccounts(args.accountIds as string[], dealId ?? null);
  const deal = await dealAccounts(dealId!);
  if (deal.error) return { error: deal.error };
  const offered = deal.accounts!;
  if (!offered.length) return { error: fail(`This deal has no connected accounts. Connect one to it in Settings: ${appUrl("/settings")}`) };
  const postable = offered.filter(a => !postingBlock(a) && (!wanted || wanted.includes(String(a.platform))));
  if (!postable.length) return { error: fail(`No account on this deal can post now${wanted ? ` on ${wanted.join(", ")}` : ""}. This deal's accounts: ${dealListing(offered)}.`) };
  if (postable.length > 10) return { error: fail(`This deal has ${postable.length} accounts that can post. Pass platforms or accountIds to choose at most 10.`) };
  return { accounts: postable };
}
type CheckResult = RouteToolResult | ReturnType<typeof fail> | undefined;
/**
 * A video's length: a number, `null` when Ripple has not read it yet
 * (Video.durationSec is written only after upload, worker/filmstrip.ts, and old
 * videos may never get one), or `undefined` when the post has no video.
 */
type Duration = number | null | undefined;
const unreadLength = (account: Row) => `Ripple has not read this video's length yet, so TikTok's length limit for ${handle(account)} was not checked. If the video is too long, the TikTok post will fail.`;
/** A video over the account's limit fails. An unread length is not refused: the user is warned instead. */
function tooLong(account: Row, durationSec: Duration, max: number | null, warnings: string[]) {
  if (max === null || durationSec === undefined) return;
  if (durationSec === null) {
    warnings.push(unreadLength(account));
    return;
  }
  if (durationSec > max) return fail(`TikTok ${handle(account)}: this video is ${durationSec} s and this account allows at most ${max} s. Use a shorter video.`);
}
/** TikTok CSG checks against creator_info, before any write. The model never picks these values. */
async function checkTikTok(entries: Row[], selected: Row[], durationSec: Duration, warnings: string[]): Promise<CheckResult> {
  for (const s of entries) {
    const account = selected.find(a => a.id === s.accountId) ?? {};
    const who = `TikTok ${handle(account)}`;
    if (s.disclosureEnabled !== (s.isBrandOrganic === true || s.isBrandedContent === true)) {
      return fail(`${who}: disclosureEnabled is true only when isBrandOrganic or isBrandedContent is true. Ask the user whether it promotes their own brand, branded content, or neither.`);
    }
    if (s.isBrandedContent === true && s.privacyLevel === "SELF_ONLY") return fail(`${who}: branded content cannot use SELF_ONLY (Only me). Ask the user for another privacy level.`);
    // The composer forces all three off for Only me; TikTok rejects any interaction on it.
    const on = (["allowComment", "allowDuet", "allowStitch"] as const).filter(field => s[field] === true);
    if (s.privacyLevel === "SELF_ONLY" && on.length) return fail(`${who}: SELF_ONLY (Only me) posts allow no comments, duets or stitches. Send ${on.join(", ")}: false.`);
    const result = await tiktokPostingOptions(String(s.accountId), handle(account));
    if ("error" in result) return result.error;
    const o = result.options;
    // The composer blocks submit when creator_info lists no privacy level.
    if (!o.privacyLevelOptions.length) return fail(`${who}: TikTok returned no privacy options for this account, so it cannot post now. Reconnect it in Settings (${appUrl("/settings")}) or try again later.`);
    if (!o.privacyLevelOptions.includes(String(s.privacyLevel))) return fail(`${who}: privacyLevel ${String(s.privacyLevel)} is not offered. Ask the user to choose one of: ${o.privacyLevelOptions.join(", ")}.`);
    for (const [field, off, noun] of [["allowComment", o.commentDisabled, "comments"], ["allowDuet", o.duetDisabled, "duets"], ["allowStitch", o.stitchDisabled, "stitches"]] as const) {
      if (off && s[field] === true) return fail(`${who}: this account has ${noun} turned off in TikTok. Send ${field}: false.`);
    }
    const long = tooLong(account, durationSec, o.maxVideoDurationSec, warnings);
    if (long) return long;
  }
}
/**
 * A new video on a post: its saved TikTok targets must still allow its length (CSG point 1).
 * An unread length makes no creator-info call: there is nothing to check, so a
 * TikTok outage or a reconnect must not fail the edit; the user is warned instead.
 */
async function checkTikTokDuration(accounts: Row[], durationSec: number | null, warnings: string[]): Promise<CheckResult> {
  for (const account of accounts) {
    if (durationSec === null) {
      warnings.push(unreadLength(account));
      continue;
    }
    const result = await tiktokPostingOptions(String(account.id), handle(account));
    if ("error" in result) return result.error;
    const long = tooLong(account, durationSec, result.options.maxVideoDurationSec, warnings);
    if (long) return long;
  }
}
async function platformSettings(args: Row, selected: Row[], existingIds: string[], durationSec: Duration) {
  const yt = rows(args.youtube);
  const ig = rows(args.instagram);
  const tt = rows(args.tiktok);
  for (const settings of [...yt, ...ig, ...tt]) {
    const account = selected.find(a => a.id === settings.accountId);
    if (!account) return { error: fail(`A settings entry's accountId ${String(settings.accountId)} is not one of the accounts this post goes to (${selected.map(a => `${label(a)} ${String(a.id)}`).join("; ") || "none"}). Send settings only for those accounts.`) };
    if (account.platform !== (yt.includes(settings) ? "YOUTUBE" : ig.includes(settings) ? "INSTAGRAM" : "TIKTOK")) return { error: fail("Settings must match the account platform.") };
  }
  if ([yt, ig, tt].some(list => new Set(list.map(a => a.accountId)).size !== list.length)) return { error: fail("Send settings only once per account.") };
  for (const account of selected) {
    if (account.platform === "YOUTUBE" && !existingIds.includes(String(account.id)) && !yt.some(s => s.accountId === account.id)) {
      return { error: fail(`YouTube ${handle(account)} (accountId ${String(account.id)}) needs a youtube entry. Ask the user for its title, privacy, categoryId and madeForKids.`) };
    }
    if (account.platform === "TIKTOK" && !existingIds.includes(String(account.id)) && !tt.some(s => s.accountId === account.id)) {
      return { error: fail(`TikTok ${handle(account)} (accountId ${String(account.id)}) needs a tiktok entry with ${TIKTOK_FIELDS.join(", ")} and userConfirmed. Call get_tiktok_posting_options for this account and ask the user to choose each value. Never choose them yourself.`) };
    }
  }
  const warnings: string[] = [];
  const tiktokError = await checkTikTok(tt, selected, durationSec, warnings);
  if (tiktokError) return { error: tiktokError };
  const body: Row = {};
  if (args.tiktok !== undefined) body.tiktokSettings = Object.fromEntries(tt.map(s => [String(s.accountId), Object.fromEntries(TIKTOK_FIELDS.map(field => [field, s[field]]))]));
  if (args.youtube !== undefined) body.youtubeSettings = Object.fromEntries(yt.map(s => [String(s.accountId), { title: s.title, privacy: s.privacy, categoryId: s.categoryId, madeForKids: s.madeForKids }]));
  // The native route requires trialReelType even when trialReel is false.
  // Manual graduation is the conservative default for the optional tool field.
  if (args.instagram !== undefined) body.instagramSettings = Object.fromEntries(ig.map(s => [String(s.accountId), { trialReel: s.trialReel, trialReelType: s.trialReelType ?? "manual" }]));
  if (args.requireMyApproval === true) body.creatorRequireApproval = true;
  return { body, warnings };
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
  description: "Schedule your uploaded video at least 15 minutes ahead. To post for a deal, pass dealId: leave accountIds out to post to every account on that deal that can post now, or pass platforms to pick some. Accounts must be on the deal; an account on a deal needs that dealId. Ask the user for YouTube madeForKids. For each TikTok account, call get_tiktok_posting_options and send a tiktok entry with the user's own choices; never choose them.",
  inputSchema: { videoId: videoRef, accountIds: accounts.optional(), platforms, scheduledAt: time, dealId: id.optional(), caption: caption.optional(), hashtags: caption.optional(), firstComment: caption.optional(), requireMyApproval: approval, youtube, instagram, tiktok, idempotencyKey: key },
  async handler(args, actor) {
    const timezone = await zone(actor);
    const scheduledAt = new Date(String(args.scheduledAt)).toISOString();
    const early = leadTime(scheduledAt, timezone);
    if (early) return early;
    const video = await prisma.video.findFirst({ where: { id: String(args.videoId), userId: actor.userId }, select: { clipsDeletedAt: true, durationSec: true } });
    if (!video) return fail(NOT_FOUND);
    if (video.clipsDeletedAt) return fail(`Re-upload this video in the app. uploadUrl: ${appUrl("/posts/create")}`);
    if (await uploadNotFinished(String(args.videoId), actor.userId)) return fail(UPLOAD_NOT_FINISHED);
    const selected = await postAccounts(args);
    if (selected.error) return selected.error;
    const settings = await platformSettings(args, selected.accounts!, [], video.durationSec ?? null);
    if (settings.error) return settings.error;
    if (!actor.grantId) return fail("Reconnect before scheduling a post.");
    const body: Row = { videoId: args.videoId, accountIds: selected.accounts!.map(a => a.id), scheduledAt, description: args.caption ?? "", ...settings.body };
    if (args.dealId !== undefined) body.campaignId = args.dealId;
    if (args.hashtags !== undefined) body.hashtags = args.hashtags;
    if (args.firstComment !== undefined) body.firstComment = args.firstComment;
    body.batchItemRef = hash(`${canonical(body)}|${args.idempotencyKey ?? ""}`);
    body.batchRunId = `mcp_${actor.grantId}`;
    const create = () => callRoute(createPost, { method: "POST", path: "/api/posts", body });
    const project = (json: unknown) => scheduleProjection(json, timezone, { scheduledAt }, selected.accounts, false, settings.warnings);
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
        return mapHandlerResult(found, json => scheduleProjection(json, timezone, {}, selected.accounts, true, settings.warnings), { userId: actor.userId, tool: "schedule_post" });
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

const targetAccounts = (post: Row): Row[] => rows(post.targets).map(t => {
  const account = row(t.connectedAccount);
  return { ...account, id: String(t.connectedAccountId ?? account.id), platform: str(account.platform) ?? str(t.platform) };
});
/** Targets and per-platform settings for a PATCH: shared by reschedule_post and update_post. */
async function retarget(args: Row, post: Row, durationSec: Duration) {
  const existing = targetAccounts(post);
  const existingIds = existing.map(a => String(a.id));
  const accountIds = args.accountIds as string[] ?? existingIds;
  const newIds = accountIds.filter(accountId => !existingIds.includes(accountId));
  const added = newIds.length ? await namedAccounts(newIds, str(post.campaignId) ?? str(row(post.campaign).id), true) : { accounts: [] as Row[] };
  if (added.error) return { error: added.error };
  const selected = accountIds.map(accountId => existing.find(a => a.id === accountId) ?? added.accounts!.find(a => a.id === accountId)!);
  const settings = await platformSettings(args, selected, existingIds, durationSec);
  if (settings.error) return { error: settings.error };
  const body: Row = { ...settings.body };
  if (args.accountIds !== undefined) body.postToAccountIds = args.accountIds;
  return { body, selected, warnings: settings.warnings! };
}
/** A PATCH 400 about TikTok: say how to fix it from chat, and keep the app link. */
function tiktokPatchError(response: RouteResult): RouteToolResult | undefined {
  const json = row(response.json);
  if (response.status !== 400 || !(/tiktok/i.test(str(json.error) ?? "") || Object.keys(row(json.fieldErrors)).some(key => /tiktok/i.test(key)))) return;
  return routeError({ status: 400, json: { error: `${str(json.error) ?? "TikTok settings are needed."} Call get_tiktok_posting_options, ask the user, and send a tiktok entry, or finish in the app: ${appUrl("/posts/create")}`, fieldErrors: json.fieldErrors } });
}

const videoDuration = (post: Row): Duration => {
  if (!str(post.videoId) && !str(row(post.video).id)) return undefined;
  const seconds = row(post.video).durationSec;
  return typeof seconds === "number" && Number.isFinite(seconds) ? seconds : null;
};
const reschedulePost = write({
  name: "reschedule_post", title: "Reschedule a post", openWorldHint: true,
  description: "Move one post, including a failed post, to a time at least 15 minutes ahead. Existing TikTok targets keep their settings. Adding a TikTok account needs a tiktok entry with the user's own choices (get_tiktok_posting_options).",
  inputSchema: { postId: id, scheduledAt: time, accountIds: accounts.optional(), youtube, instagram, tiktok, requireMyApproval: approval },
  async handler(args, actor) {
    const timezone = await zone(actor);
    const scheduledAt = new Date(String(args.scheduledAt)).toISOString();
    const early = leadTime(scheduledAt, timezone);
    if (early) return early;
    const postId = String(args.postId);
    const found = await readPost(postId);
    if (!successful(found)) return routeError(found);
    const post = row(found.json);
    if (!rows(post.targets).length && args.accountIds === undefined) return fail("accountIds is required for a post with no targets.");
    const targets = await retarget(args, post, videoDuration(post));
    if (targets.error) return targets.error;
    const body: Row = { scheduledAt, ...targets.body };
    if (post.status === "FAILED") body.status = "SCHEDULED";
    const response = await patch(postId, body);
    const tiktokError = tiktokPatchError(response);
    if (tiktokError) return tiktokError;
    if (!successful(response)) return { ...routeError(response), postingPaused: patchPaused };
    await audit(actor, postId, "reschedule_post", "Rescheduled", scheduledAt);
    const refreshed = await readPost(postId);
    return { ...refreshed, project: json => scheduleProjection(json, timezone, {}, [], false, targets.warnings) };
  },
});

const updatePost = write({
  // openWorldHint: attaching a video to a SCHEDULED post means it can publish.
  name: "update_post", title: "Update a post", openWorldHint: true,
  description: "Edit the caption, hashtags or script of one post, attach a video (videoId from get_video_import, list_videos or create_upload), or change its accounts (accountIds is the full new list) and their settings. Adding a TikTok account or changing TikTok settings needs a tiktok entry with the user's own choices (get_tiktok_posting_options). When the post has TikTok targets and Ripple knows the video's length, attaching a video needs TikTok to answer for each, to check that length; if TikTok does not answer, tell the user why it failed. When Ripple has not read the length yet, the video is attached with a warning for every saved TikTok target you send no new tiktok entry for, also one with no length limit (a target with a new tiktok entry, and schedule_post and reschedule_post, warn only for an account that has a limit). The first comment is set only when the post is scheduled.",
  inputSchema: { postId: id, caption: caption.optional(), hashtags: caption.nullable().optional(), script: z.string().max(5000).nullable().optional(), videoId: videoRef.optional(), accountIds: accounts.optional(), youtube, instagram, tiktok },
  async handler(args, actor) {
    const fields = ["caption", "hashtags", "script", "videoId", "accountIds", "youtube", "instagram", "tiktok"];
    if (!fields.some(k => args[k] !== undefined)) return fail("Send at least one of caption, hashtags, script, videoId, accountIds, youtube, instagram or tiktok.");
    const postId = String(args.postId);
    const body: Row = {};
    const warnings: string[] = [];
    let durationSec: number | null = null;
    if (args.videoId !== undefined) {
      // The same pre-check as schedule_post: never attach footage whose clips are gone.
      const video = await prisma.video.findFirst({ where: { id: String(args.videoId), userId: actor.userId }, select: { clipsDeletedAt: true, durationSec: true } });
      if (!video) return fail(NOT_FOUND);
      if (video.clipsDeletedAt) return fail(`Re-upload this video in the app. uploadUrl: ${appUrl("/posts/create")}`);
      if (await uploadNotFinished(String(args.videoId), actor.userId)) return fail(UPLOAD_NOT_FINISHED);
      body.videoId = args.videoId;
      durationSec = video.durationSec ?? null;
    }
    const retargets = ["accountIds", "youtube", "instagram", "tiktok"].some(k => args[k] !== undefined);
    if (retargets || args.videoId !== undefined) {
      const found = await readPost(postId);
      if (!successful(found)) return routeError(found);
      const post = row(found.json);
      let selected = targetAccounts(post);
      if (retargets) {
        const targets = await retarget(args, post, args.videoId !== undefined ? durationSec : videoDuration(post));
        if (targets.error) return targets.error;
        Object.assign(body, targets.body);
        selected = targets.selected!;
        warnings.push(...targets.warnings!);
      }
      // TikTok targets with a new entry were checked in retarget; the rest keep
      // their saved settings and need only the new video's length checked.
      if (args.videoId !== undefined) {
        const checked = rows(args.tiktok).map(s => s.accountId);
        const duration = await checkTikTokDuration(selected.filter(a => a.platform === "TIKTOK" && !checked.includes(a.id)), durationSec, warnings);
        if (duration) return duration;
      }
    }
    if (args.caption !== undefined) body.description = args.caption;
    if (args.hashtags !== undefined) body.hashtags = args.hashtags;
    if (args.script !== undefined) body.script = args.script;
    const response = await patch(postId, body);
    const tiktokError = tiktokPatchError(response);
    if (tiktokError) return tiktokError;
    if (successful(response)) await audit(actor, postId, "update_post", "Updated", String(row(response.json).status));
    return { ...response, postingPaused: patchPaused, project: json => {
      const post = row(json);
      return { postId, status: str(post.status), phase: str(post.creativePhase), caption: str(post.description) ?? "", videoId: str(post.videoId), warnings, appUrl: postUrl(postId) };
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

const PRESIGN_RATE_LIMITED = "Too many upload requests. Please slow down.";
const createUpload = write({
  name: "create_upload", title: "Upload a video file", openWorldHint: true, idempotentHint: false,
  // Each new call makes a Video row before any byte arrives: keep a retry loop slow.
  limit: { maxRequests: 5, windowSec: 60 },
  description: `For agents that can read a local file and make an HTTP PUT (Claude Code, Codex, Cursor). Returns a signed uploadUrl and a videoId. PUT the exact file bytes with the given Content-Type within 15 minutes, then pass the videoId to schedule_post or update_post. Uploading does not use the daily post limit, but a user already at the daily post limit cannot start an upload: they get the plan message. Call it once per file. If the PUT fails, retry the PUT to the same uploadUrl. Calling again for the same file within 60 minutes, before its PUT finished, returns the same videoId with a new uploadUrl, so a retry does not leave an empty extra video. Chat apps that cannot PUT a file should use import_video with a public link, or get_upload_link. Up to ${MAX_VIDEO_SIZE_LABEL}.`,
  inputSchema: { filename: z.string().trim().min(1).max(255), contentType: z.enum(ALLOWED_VIDEO_MIME), sizeBytes: z.number().int().positive().max(MAX_VIDEO_SIZE_BYTES) },
  async handler(args) {
    const response = await callRoute(presignUpload, { method: "POST", path: "/api/videos/presign", body: { filename: args.filename, contentType: args.contentType, sizeBytes: args.sizeBytes, reuseUnfinished: true } });
    // presign answers 429 for its own burst limit AND for the daily post cap; the
    // shared map would call both a rate limit. Send the cap as the plan message.
    const json = row(response.json);
    if (response.status === 429 && str(json.error) !== PRESIGN_RATE_LIMITED) {
      return { status: 403, json: { error: str(json.error) ?? "Daily post limit reached.", upgradeRequired: true }, project: () => ({}) };
    }
    const contentType = String(args.contentType);
    return { ...response, project: body => ({
      videoId: str(row(body).videoId), uploadUrl: str(row(body).uploadUrl), method: "PUT", headers: { "Content-Type": contentType },
      // createSignedUploadUrl signs for 900 s (lib/storage.ts).
      expiresInSeconds: 900,
      next: `PUT the exact bytes to uploadUrl (e.g. curl -T <file> -H 'Content-Type: ${contentType}' '<uploadUrl>'), then pass videoId to schedule_post or update_post. If the PUT fails, retry the PUT to the same uploadUrl.`,
    }) };
  },
});

export const writeTools: ToolDef[] = [schedulePost, reschedulePost, updatePost, setPostPhase, cancelPost, approveOwnPost, addPlannerRows, importVideo, createUpload];
