/**
 * Sapient PILOT: scan the 10 stratified sample videos (2 per performance-
 * multiple bucket) to validate the pipeline end-to-end before the full
 * calibration run. User-approved spend: ~$5 (Mary, $0.50/scan).
 *
 * Validates: scraped CDN URL liveness, scan completion rate, result shapes
 * (timeline/moments/benchmark/raw networks), and the fMRI artifact type.
 *
 * Reads  scripts/output/sapient/pilot-sample.json (from sapient-audit.ts).
 * Writes scripts/output/sapient/scan-<videoId>.json (full result each) and
 *        scripts/output/sapient/pilot-results.json (summary table).
 *
 * SAPIENT_API_KEY comes from the environment; it is never logged.
 */
import { readFileSync, writeFileSync } from "fs";

// NOTE: api.thesapientcompany.com is the DOCS host; the API itself lives on
// www (verified from the official MCP client's BASE_URL).
const API = "https://www.thesapientcompany.com/api/v1/scans";
const KEY = process.env.SAPIENT_API_KEY;
if (!KEY) {
  console.error("SAPIENT_API_KEY missing");
  process.exit(1);
}

const ALL_LENSES = [
  "attention",
  "purchase_intent",
  "manipulation",
  "emotion",
  "cognitive_effort",
  "memory",
  "surprise",
];

interface PilotVideo {
  bucket: string;
  videoId: string;
  platform: string | null;
  username: string | null;
  views: number;
  creatorMedian: number;
  multiple: number;
  postedAt: string;
  mediaUrl: string;
}

async function submit(v: PilotVideo): Promise<{ scanId?: string; error?: string }> {
  try {
    const res = await fetch(API, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        input: { type: "video", video_url: v.mediaUrl },
        model: "mary",
        lenses: ALL_LENSES,
        options: {
          include_reasons: true,
          include_benchmark: true,
          include_raw: true,
          include_fmri: true,
        },
      }),
    });
    const body = await res.json().catch(() => null);
    if (!res.ok) {
      return { error: `HTTP ${res.status}: ${JSON.stringify(body)?.slice(0, 200)}` };
    }
    return { scanId: (body as { scan_id?: string })?.scan_id };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}

async function getScan(scanId: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${API}/${encodeURIComponent(scanId)}`, {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    if (!res.ok) return { status: `http_${res.status}` };
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function lensAverages(timeline: Array<{ scores?: Record<string, number> }>) {
  const sums: Record<string, { sum: number; n: number }> = {};
  for (const t of timeline ?? []) {
    for (const [lens, val] of Object.entries(t.scores ?? {})) {
      sums[lens] = sums[lens] ?? { sum: 0, n: 0 };
      sums[lens].sum += val;
      sums[lens].n += 1;
    }
  }
  return Object.fromEntries(
    Object.entries(sums).map(([k, { sum, n }]) => [k, Math.round(sum / n)]),
  );
}

async function main() {
  const { pilot } = JSON.parse(
    readFileSync("scripts/output/sapient/pilot-sample.json", "utf8"),
  ) as { pilot: PilotVideo[] };

  console.log(`submitting ${pilot.length} pilot scans (mary, 7 lenses)…`);
  const jobs: Array<{ v: PilotVideo; scanId?: string; error?: string }> = [];
  for (const v of pilot) {
    const r = await submit(v);
    jobs.push({ v, ...r });
    console.log(
      `submit ${v.bucket} ${v.videoId}: ${r.scanId ? `scan ${r.scanId}` : `ERROR ${r.error}`}`,
    );
    await new Promise((r2) => setTimeout(r2, 1500)); // gentle pacing
  }

  // Poll until every submitted scan settles (complete/failed) or 25 min cap.
  const deadline = Date.now() + 25 * 60_000;
  const results: Record<string, Record<string, unknown>> = {};
  const pending = new Set(jobs.filter((j) => j.scanId).map((j) => j.scanId as string));
  while (pending.size > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 20_000));
    for (const scanId of [...pending]) {
      const scan = await getScan(scanId);
      const status = String(scan?.status ?? "unknown");
      if (status === "complete" || status === "failed" || status.startsWith("http_4")) {
        results[scanId] = scan ?? { status: "fetch_failed" };
        pending.delete(scanId);
        console.log(`settled ${scanId}: ${status}`);
      }
    }
    console.log(`pending: ${pending.size}`);
  }

  const summary = jobs.map((j) => {
    const scan = j.scanId ? results[j.scanId] : undefined;
    const timeline = (scan?.timeline ?? []) as Array<{ scores?: Record<string, number> }>;
    return {
      bucket: j.v.bucket,
      videoId: j.v.videoId,
      platform: j.v.platform,
      multiple: j.v.multiple,
      views: j.v.views,
      scanId: j.scanId ?? null,
      submitError: j.error ?? null,
      status: scan ? String(scan.status) : j.scanId ? "timeout" : "not_submitted",
      overallScore: (scan?.overall_score as number) ?? null,
      grade: (scan?.grade as string) ?? null,
      durationSec: (scan?.duration_sec as number) ?? null,
      lensAverages: timeline.length ? lensAverages(timeline) : null,
      momentCount: Array.isArray(scan?.moments) ? (scan?.moments as unknown[]).length : null,
      hasFmri: Boolean(scan?.fmri_url),
      hasRawNetworks: timeline.some((t) => (t as Record<string, unknown>).raw),
    };
  });

  for (const [scanId, scan] of Object.entries(results)) {
    const job = jobs.find((j) => j.scanId === scanId);
    writeFileSync(
      `scripts/output/sapient/scan-${job?.v.videoId ?? scanId}.json`,
      JSON.stringify({ video: job?.v, scan }, null, 2),
    );
  }
  writeFileSync(
    "scripts/output/sapient/pilot-results.json",
    JSON.stringify({ finishedAt: new Date().toISOString(), summary }, null, 2),
  );
  console.log(JSON.stringify(summary, null, 2));
  console.log("pilot results written to scripts/output/sapient/pilot-results.json");
}

main();
