import { prisma } from "@/lib/prisma";
import { canCreatePost, remainingPostsToday, todayWindow } from "@/lib/plan";
import { isPostingPaused } from "@/lib/posting/maintenance";
import { requireCommunityLeader } from "@/lib/community/auth";
import { hasCreatorIdentity, isPlanEligible } from "../lenses";
import { defineTool } from "../define-tool";
import { fail, localTime, NOT_FOUND, ok, resolveTimezone } from "../result";

export const getMe = defineTool({
  name: "get_me",
  title: "Your Ripple account",
  description: "Get your account, time zone, current time, available lenses and posting limits. Call this first.",
  inputSchema: {},
  scope: "ripple:read",
  planGate: false,
  async handler(_args, actor) {
    const user = await prisma.user.findUnique({ where: { id: actor.userId }, select: {
      id: true, name: true, email: true, timezone: true,
    } });
    if (!user) return fail(NOT_FOUND);
    const { timezone, timezoneAssumed } = resolveTimezone(user.timezone);
    const [posting, planEligible, allowance, creator, community] = await Promise.all([
      canCreatePost(actor.userId), isPlanEligible(actor.userId), remainingPostsToday(actor.userId),
      hasCreatorIdentity(actor.userId), requireCommunityLeader(),
    ]);
    const now = new Date();
    return ok({
      user: { id: user.id, name: user.name, email: user.email, timezone, timezoneAssumed },
      now: { utc: now.toISOString(), ...localTime(now, timezone) },
      lenses: { creator, community: community.error ? null : { id: community.communityId, name: community.communityName } },
      posting: {
        allowed: posting.allowed, reason: posting.allowed ? null : posting.reason, planEligible,
        postsPerDay: Number.isFinite(allowance.limit) ? allowance.limit : null, usedToday: allowance.usedToday,
        resetsAtLocal: localTime(todayWindow(now).end, timezone).local,
        pausedPlatformWide: isPostingPaused(),
      },
      scopes: [...actor.scopes], client: actor.clientKind,
    });
  },
});
