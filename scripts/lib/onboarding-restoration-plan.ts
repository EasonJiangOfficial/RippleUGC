import { createHash } from "node:crypto";
import { lessonUploadKey, isLessonUploadPath } from "../../lib/community/lesson-upload-limits";
import { parseCreatorRoadmapOverrides, stepLessonIds } from "../../lib/creator/onboarding-roadmap-overrides";

export const PRODUCTION_PROJECT = "tsvfsdtcvxfwqqogjtab";
export const PINNED_SOURCE_PLAN_SHA256 = "7ab9a88a471c173cbfd694007743acce914a8c2986a057b2615e4aaffb152d3d";
export const PINNED_VIDEOS = [
  {
    "slug": "discord",
    "stepId": "discord",
    "title": "Joining the Ripple Discord",
    "bytes": 16120663,
    "durationSeconds": 118.82,
    "sha256": "4f25b2af1aaa39f02fcabb774c283df04778f277c3c3684c3b601759a622404c"
  },
  {
    "slug": "campaign-boosted-vs-normal",
    "stepId": "credits",
    "title": "Boosted vs normal posting, and UGC deals",
    "bytes": 21428945,
    "durationSeconds": 237.56,
    "sha256": "6b86b3cb3a512e8c0f9b933b9008b25755c05f4aead1d40affb6e1229add5528"
  },
  {
    "slug": "credits",
    "stepId": "credits",
    "title": "How credits work",
    "bytes": 27129286,
    "durationSeconds": 216.88,
    "sha256": "9ffafb18c25d08c1cf417c8665e8694034dc556276d200a70c3221a2a487d78e"
  },
  {
    "slug": "accounts-connect-to-deals",
    "stepId": "campaign",
    "title": "Connecting your accounts to UGC deals",
    "bytes": 18341085,
    "durationSeconds": 204.0,
    "sha256": "a9f70bc8fb723beef5f29ff6be9d55915cb9bb26b6280482c3a23d84a95d5f31"
  },
  {
    "slug": "accounts-social-media",
    "stepId": "accounts",
    "title": "Connecting your social media accounts",
    "bytes": 20516057,
    "durationSeconds": 155.18,
    "sha256": "4d364af8c0391f5dda70dd6438a845105a7c6d2968da6553b026b7a9c03837f3"
  },
  {
    "slug": "inspiration",
    "stepId": "inspiration",
    "title": "Finding ideas in the inspiration section",
    "bytes": 50003533,
    "durationSeconds": 342.94,
    "sha256": "81a164e3cbd8f1808445a926790f7cb52bcb8edea6236f1e38d90e7bdfccbfa7"
  },
  {
    "slug": "editing",
    "stepId": "editing",
    "title": "Sending a post to editing",
    "bytes": 18029418,
    "durationSeconds": 161.73,
    "sha256": "490523c38d05d4a3c344648d3d69261b1a5a7e41560ed4ffc7c292ce96b7e832"
  },
  {
    "slug": "finances",
    "stepId": "finances",
    "title": "Your finances page",
    "bytes": 16251880,
    "durationSeconds": 86.67,
    "sha256": "29b3028274be0a3625377f5bc29716a25d4a8f91d33d6639ce7e0c9507c70e50"
  },
  {
    "slug": "publish-posting-and-planning",
    "stepId": "publish",
    "title": "Posting and planning",
    "bytes": 18012714,
    "durationSeconds": 218.19,
    "sha256": "7f62a8bd7c9907fb6a9465db7082187f99f96089a21ecb6a7cffc75e60048368"
  }
] as const;
export type PinnedVideo = typeof PINNED_VIDEOS[number];
export interface PlannedVideo { slug: string; stepId: string; title: string; sha256: string; bytes: number; durationSec: number; sourcePath: string; lessonId: string; storageKey: string; sortOrder: number; transcodeAction: string; lessonExisted: boolean; }
export interface RestorationPlan {
  version: 1;
  sourcePlanSha256: string;
  project: string;
  bucket: string;
  region: string;
  redisHost: string;
  orgId: string;
  courseId: string;
  moduleId: string;
  courseExisted: boolean;
  moduleExisted: boolean;
  baseline: unknown;
  baselineSqlNull: boolean;
  baselineHash: string;
  afterHash: string;
  videos: PlannedVideo[];
}
export function sha256(value: string | Buffer): string { return createHash("sha256").update(value).digest("hex"); }
export function canonicalJson(value: unknown): string {
  const sort = (v: unknown): unknown => Array.isArray(v) ? v.map(sort) : v && typeof v === "object"
    ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => a.localeCompare(b)).map(([k, x]) => [k, sort(x)])) : v;
  return JSON.stringify(sort(value));
}
export function rawHash(value: unknown): string { return sha256(canonicalJson(value)); }
export function stableId(identity: string): string { return `c${sha256(`ripple-onboarding-restore-20260907:${identity}`).slice(0, 24)}`; }
export function stableStorageKey(orgId: string, lessonId: string, digest: string): string {
  const h = sha256(`${orgId}:${lessonId}:${digest}`).slice(0, 32);
  const uuid = `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`;
  return lessonUploadKey(orgId, lessonId, uuid, "mp4");
}
function plainObject(v: unknown): v is Record<string, unknown> { return !!v && typeof v === "object" && !Array.isArray(v); }
/** Adds ordered IDs without round-tripping raw settings through a lossy parser. */
export function addLessonMappings(baseline: unknown, videos: readonly PlannedVideo[]): Record<string, unknown> {
  if (baseline !== null && !plainObject(baseline)) throw new Error("Malformed roadmap baseline");
  const next = structuredClone(baseline ?? {}) as Record<string, unknown>;
  if (next.steps !== undefined && !plainObject(next.steps)) throw new Error("Malformed roadmap steps");
  const steps = (next.steps ??= {}) as Record<string, unknown>;
  const parsed = parseCreatorRoadmapOverrides(baseline);
  for (const video of videos) {
    if (steps[video.stepId] !== undefined && !plainObject(steps[video.stepId])) throw new Error("Malformed roadmap step");
    const step = (steps[video.stepId] ??= {}) as Record<string, unknown>;
    const current = Array.isArray(step.lessonIds) && step.lessonIds.length > 0 ? step.lessonIds : stepLessonIds(parsed.steps?.[video.stepId]);
    if (!current.every(id => typeof id === "string" && id.length > 0)) throw new Error("Malformed existing lesson IDs");
    step.lessonIds = [...current, ...(current.includes(video.lessonId) ? [] : [video.lessonId])];
  }
  return next;
}
/** No localhost escape hatch, no project substring check, no implicit credentials. */
export function productionTarget(env: NodeJS.ProcessEnv): { databaseUrl: string; bucket: string; region: string; redisHost: string } {
  if (env.NODE_ENV !== "production") throw new Error("Production restoration requires explicit NODE_ENV=production");
  if (env.VERCEL_ENV !== "production" && env.RAILWAY_ENVIRONMENT_NAME !== "production") throw new Error("Production BullMQ namespace marker is required");
  const raw = env.ONBOARDING_RESTORE_DATABASE_URL;
  if (!raw) throw new Error("Explicit ONBOARDING_RESTORE_DATABASE_URL is required");
  const db = new URL(raw);
  const username = decodeURIComponent(db.username);
  const direct = db.hostname === `db.${PRODUCTION_PROJECT}.supabase.co` && ["postgres", `postgres.${PRODUCTION_PROJECT}`].includes(username);
  const pool = db.hostname.endsWith(".pooler.supabase.com") && username === `postgres.${PRODUCTION_PROJECT}`;
  if (!["postgres:", "postgresql:"].includes(db.protocol) || (!direct && !pool) || db.pathname !== "/postgres") throw new Error("Wrong production database project");
  const projectUrl = new URL(env.SUPABASE_URL || env.NEXT_PUBLIC_SUPABASE_URL || "https://invalid.local");
  if (projectUrl.protocol !== "https:" || projectUrl.hostname !== `${PRODUCTION_PROJECT}.supabase.co`) throw new Error("Supabase project URL does not match production");
  if (!env.S3_BUCKET_NAME || !env.AWS_REGION || !env.REDIS_URL) throw new Error("Production storage/queue target configuration missing");
  const redis = new URL(env.REDIS_URL);
  if (!["redis:", "rediss:"].includes(redis.protocol) || ["localhost", "127.0.0.1", "::1"].includes(redis.hostname)) throw new Error("Production Redis target required");
  db.searchParams.set("sslmode", "require"); db.searchParams.set("connection_limit", "2"); db.searchParams.set("pool_timeout", "5");
  return { databaseUrl: db.toString(), bucket: env.S3_BUCKET_NAME, region: env.AWS_REGION, redisHost: redis.hostname };
}
export function validateRestorationPlan(plan: RestorationPlan): void {
  if (plan.version !== 1 || plan.project !== PRODUCTION_PROJECT || plan.sourcePlanSha256 !== PINNED_SOURCE_PLAN_SHA256) throw new Error("Unrecognized production restoration plan");
  if (plan.videos.length !== PINNED_VIDEOS.length || new Set(plan.videos.map(v => v.lessonId)).size !== 9) throw new Error("All nine unique lessons are required");
  for (const [index, pin] of PINNED_VIDEOS.entries()) {
    const video = plan.videos[index];
    if (["slug", "stepId", "title", "sha256", "bytes"].some(key => (video as unknown as Record<string, unknown>)[key] !== (pin as unknown as Record<string, unknown>)[key])) throw new Error("Source mapping differs from pinned owner recordings");
    if (video.durationSec !== Math.round(pin.durationSeconds) || !Number.isInteger(video.sortOrder) || video.sortOrder < 0) throw new Error("Invalid lesson metadata");
    if (!isLessonUploadPath(video.storageKey, plan.orgId, video.lessonId) || video.storageKey !== stableStorageKey(plan.orgId, video.lessonId, video.sha256)) throw new Error("Invalid or foreign lesson storage key");
  }
  if (plan.baselineHash !== rawHash(plan.baseline) || plan.afterHash !== rawHash(addLessonMappings(plan.baseline, plan.videos))) throw new Error("Roadmap baseline/expected result changed");
}
