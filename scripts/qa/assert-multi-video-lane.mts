/** Fail closed before constructing Prisma in any multi-video QA smoke. */
import { createRequire } from "node:module";

const requireGuard = createRequire(import.meta.url);
const { guardInstalled } = requireGuard("./guard/qa-preflight.cjs") as { guardInstalled: () => boolean };

export function assertMultiVideoQaLane(exactLane?: string): void {
  const lane = process.env.QA_LANE;
  if (!lane || !/^multivideo_backfill[a-z0-9_]*$/.test(lane) ||
      (exactLane && lane !== exactLane) || !guardInstalled()) {
    throw new Error("Sealed isolated multi-video QA lane required before database access.");
  }
  const expectedDb = `ripplev2_qa_${lane}`;
  for (const raw of [process.env.DATABASE_URL, process.env.DIRECT_URL]) {
    if (!raw) throw new Error("Isolated multi-video QA database URL required.");
    let url: URL;
    try { url = new URL(raw); } catch {
      throw new Error("Invalid isolated multi-video QA database URL.");
    }
    if ((url.protocol !== "postgresql:" && url.protocol !== "postgres:") ||
        !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) ||
        url.port !== "5434" || url.pathname !== `/${expectedDb}`) {
      throw new Error("Refusing database access outside the isolated multi-video QA lane.");
    }
  }
}
