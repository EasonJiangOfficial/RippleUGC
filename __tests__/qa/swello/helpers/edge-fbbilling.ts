/**
 * Fixtures for __tests__/qa/swello/edge-fbbilling.db.test.ts (K14): an
 * Instagram target billed 2 units for its Facebook cross-post. The simulator
 * itself is the shared one (helpers/boosted-lifecycle.ts, read-only).
 */
import { prisma as db } from "@/lib/prisma";
import { cleanupWorld, type SimCall, type SwelloSim, type World } from "./boosted-lifecycle";
import { accept } from "./boosted-money";

type Respond = (call: SimCall, sim: SwelloSim) => Response | Promise<Response>;

/** Swello's POST /v1/schedule success, with the receipt's per-post
 * `facebook_crosspost` (left out when undefined). */
export const acceptFacebook = (facebook: boolean | undefined): Respond => async (call, sim) => {
  const body = await accept(call, sim).json();
  if (facebook !== undefined) body.data.posts[0].facebook_crosspost = facebook;
  return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
};

/** Answers the next `count` POST /v1/schedule calls: the Instagram account
 * gets `instagram` (a forced resend gets `forced`), every other account the
 * plain acceptance. Unused answers are harmless. */
export function routeInstagram(sim: SwelloSim, igRemote: number, instagram: Respond, forced: Respond = acceptFacebook(false), count = 8) {
  for (let i = 0; i < count; i++) {
    sim.once("POST", (call, s) => (call.body?.accounts as number[] | undefined)?.[0] !== igRemote ? accept(call, s) : call.body?.force === true ? forced(call, s) : instagram(call, s), /^\/v1\/schedule$/);
  }
}

/** The Instagram target asks for the Facebook cross-post and its account has
 * a linked Page, so authorization bills it 2 units. `only` drops the TikTok
 * and YouTube targets. `linked: false` is the downgrade case (1 unit). */
export async function facebookOn(w: World, pid: string, options: { only?: boolean; linked?: boolean } = {}) {
  await db.swelloAccountMapping.update({ where: { connectedAccountId: w.accounts.INSTAGRAM.id }, data: { facebookLinked: options.linked ?? true } });
  await db.postTarget.updateMany({ where: { scheduledPostId: pid, connectedAccountId: w.accounts.INSTAGRAM.id }, data: { igFacebookCrosspost: true } });
  if (options.only) await db.postTarget.deleteMany({ where: { scheduledPostId: pid, connectedAccountId: { not: w.accounts.INSTAGRAM.id } } });
}

/** cleanupWorld, after the confirmation attempts that restrict operation deletes. */
export async function cleanupFacebookWorld(world: World | null) {
  if (!world) return;
  await db.swelloConfirmationAttempt.deleteMany({ where: { userId: world.uid } });
  await cleanupWorld(world);
}
