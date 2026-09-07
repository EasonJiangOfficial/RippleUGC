/** Explicit production restoration, separate from the localhost-only helper.
 * prepare is READ-ONLY remotely; apply requires the exact reviewed plan SHA.
 * Never use this to upload arbitrary files or to create a platform organization.
 */
import { PrismaClient } from "@prisma/client";
import { readFile, open, rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectRestoration } from "./lib/onboarding-restoration-db";
import { stageOwnerSources, privateJson } from "./lib/onboarding-restoration-files";
import { applyRestoration, type RestorationReceipt } from "./lib/onboarding-restoration-apply";
import { addLessonMappings, productionTarget, validateRestorationPlan, sha256, rawHash, PINNED_SOURCE_PLAN_SHA256, PRODUCTION_PROJECT, type RestorationPlan } from "./lib/onboarding-restoration-plan";

function option(args: string[], name: string): string {
  const index = args.indexOf(name);
  if (index < 0 || !args[index + 1] || args[index + 1].startsWith("--")) throw new Error(`Required argument: ${name}`);
  return resolve(args[index + 1]);
}
export async function main(args = process.argv.slice(2)): Promise<void> {
  const mode = args[0];
  if (!["prepare", "apply"].includes(mode)) throw new Error("Use prepare --source-plan PATH --out PATH, or apply --plan PATH --sha256 HEX --receipt PATH");
  const target = productionTarget(process.env);
  const db = new PrismaClient({ datasources: { db: { url: target.databaseUrl } } });
  try {
    if (mode === "prepare") {
      const output = option(args, "--out");
      const sources = await stageOwnerSources(option(args, "--source-plan"), output);
      const inventory = await inspectRestoration(db);
      const videos = inventory.videos.map((row, index) => ({ ...row, sourcePath: sources[index].sourcePath, durationSec: sources[index].durationSec, transcodeAction: sources[index].transcodeAction }));
      const plan: RestorationPlan = { version: 1, sourcePlanSha256: PINNED_SOURCE_PLAN_SHA256, project: PRODUCTION_PROJECT,
        bucket: target.bucket, region: target.region, redisHost: target.redisHost, ...inventory, videos,
        baselineHash: rawHash(inventory.baseline), afterHash: rawHash(addLessonMappings(inventory.baseline, videos)) };
      validateRestorationPlan(plan);
      await privateJson(output, plan);
      console.log(JSON.stringify({ mode: "read-only-plan", videos: videos.length, steps: new Set(videos.map(v => v.stepId)).size, bytes: videos.reduce((n, v) => n + v.bytes, 0), planSha256: sha256(await readFile(output)), transcodes: videos.filter(v => v.transcodeAction !== "skip").length }));
      return;
    }
    const bytes = await readFile(option(args, "--plan"));
    const hashIndex = args.indexOf("--sha256");
    const expected = args[hashIndex + 1];
    if (hashIndex < 0 || !/^[a-f0-9]{64}$/.test(expected ?? "") || sha256(bytes) !== expected) throw new Error("Exact reviewed execution plan SHA256 is required");
    const plan = JSON.parse(bytes.toString()) as RestorationPlan;
    validateRestorationPlan(plan);
    if (plan.bucket !== target.bucket || plan.region !== target.region || plan.redisHost !== target.redisHost) throw new Error("Production storage/queue target changed since review");
    const receiptPath = option(args, "--receipt");
    const lock = await open(`${receiptPath}.lock`, "wx", 0o600);
    try {
      let receipt: RestorationReceipt;
      try { receipt = JSON.parse(await readFile(receiptPath, "utf8")); }
      catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        receipt = { planSha256: expected, videos: {} };
        await privateJson(receiptPath, receipt);
      }
      if (receipt.planSha256 !== expected) throw new Error("Receipt belongs to a different reviewed plan");
      const storage = await import("../lib/storage");
      const { enqueueLessonTranscode } = await import("../lib/queue");
      await applyRestoration({ db, storage, plan, receipt, enqueue: enqueueLessonTranscode, saveReceipt: value => privateJson(receiptPath, value, true) });
      console.log(JSON.stringify({ completed: receipt.complete, videos: 9, steps: 8, mapping: receipt.mapping, playback: Object.values(receipt.videos).map(v => v.playback) }));
    } finally { await lock.close(); await rm(`${receiptPath}.lock`); }
  } finally { await db.$disconnect(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then(() => process.exit(0)).catch(error => {
    // Do not print SDK objects, connection strings or private signed URLs.
    console.error("Onboarding restoration stopped:", error instanceof Error ? error.message.split("\n")[0] : "operation failed");
    process.exit(1);
  });
}
