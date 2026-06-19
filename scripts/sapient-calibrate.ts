/**
 * Full calibration RUNNER (user-approved ~$150 spend).
 *
 * Reads  scripts/output/sapient/calibration-sample.json (300 videos).
 * Writes scripts/output/sapient/calibration-state.json   (resume-safe state)
 *        scripts/output/sapient/cal/scan-<videoId>.json  (full result each)
 *        scripts/output/sapient/calibration-results.json (fit-ready summary)
 *
 * Resume-safe: re-running skips videos already submitted (state file) and
 * keeps polling their scans. Mary model, all 7 lenses, benchmark + raw
 * networks + reasons (moments feed the insights-layer prototyping); no fMRI
 * (not needed for fitting).
 *
 * SAPIENT_API_KEY from env; never logged.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";

const API = "https://www.thesapientcompany.com/api/v1/scans";
const KEY = process.env.SAPIENT_API_KEY;
if (!KEY) {
  console.error("SAPIENT_API_KEY missing");
  process.exit(1);
}

const OUT_DIR = "scripts/output/sapient";
const SCAN_DIR = `${OUT_DIR}/cal`;
const STATE_FILE = `${OUT_DIR}/calibration-state.json`;
const POLL_DEADLINE_MIN = 150;

const ALL_LENSES = [
  "attention",
  "purchase_intent",
  "manipulation",
  "emotion",
  "cognitive_effort",
  "memory",
  "surprise",
];

interface SampleVideo {
  band: string;
  videoId: string;
  platform: string | null;
  username: string | null;
  views: number;
  creatorMedian: number;
  multiple: number;
  postedAt: string;
  mediaUrl: string;
}

interface JobState {
  scanId?: string;
  submitError?: string;
  status: string; // submitted | complete | failed | not_submitted
}

type State = Record<string, JobState>;

function loadState(): State {
  if (!existsSync(STATE_FILE)) return {};
  try {
    return JSON.parse(readFileSync(STATE_FILE, "utf8")) as State;
  } catch {
    return {};
  }
}
function saveState(state: State) {
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
}

async function submit(v: SampleVideo): Promise<JobState> {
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
          include_fmri: false,
        },
      }),
    });
    const body = (await res.json().catch(() => null)) as {
      scan_id?: string;
    } | null;
    if (!res.ok || !body?.scan_id) {
      return {
        status: "not_submitted",
        submitError: `HTTP ${res.status}: ${JSON.stringify(body)?.slice(0, 160)}`,
      };
    }
    return { status: "submitted", scanId: body.scan_id };
  } catch (err) {
    return {
      status: "not_submitted",
      submitError: err instanceof Error ? err.message : String(err),
    };
  }
}

async function getScan(scanId: string): Promise<Record<string, unknown> | null> {
  try {
    const res = await fetch(`${API}/${encodeURIComponent(scanId)}`, {
      headers: { Authorization: `Bearer ${KEY}` },
    });
    if (res.status === 404) return { status: "failed", error: "scan_404" };
    if (!res.ok) return null; // transient — retry next round
    return (await res.json()) as Record<string, unknown>;
  } catch {
    return null;
  }
}

interface TimelineEntry {
  scores?: Record<string, number>;
  benchmark?: Record<string, { percentile?: number }>;
}

function avgBy(
  timeline: TimelineEntry[],
  pick: (t: TimelineEntry) => Record<string, number | undefined> | undefined,
): Record<string, number> {
  const sums: Record<string, { sum: number; n: number }> = {};
  for (const t of timeline ?? []) {
    for (const [k, v] of Object.entries(pick(t) ?? {})) {
      if (typeof v !== "number") continue;
      sums[k] = sums[k] ?? { sum: 0, n: 0 };
      sums[k].sum += v;
      sums[k].n += 1;
    }
  }
  return Object.fromEntries(
    Object.entries(sums).map(([k, { sum, n }]) => [k, Number((sum / n).toFixed(1))]),
  );
}

async function main() {
  mkdirSync(SCAN_DIR, { recursive: true });
  const { sample } = JSON.parse(
    readFileSync(`${OUT_DIR}/calibration-sample.json`, "utf8"),
  ) as { sample: SampleVideo[] };
  const state = loadState();

  // 1. Submit everything not yet submitted (resume-safe).
  const toSubmit = sample.filter((v) => !state[v.videoId]?.scanId);
  console.log(
    `sample ${sample.length}; already submitted ${sample.length - toSubmit.length}; submitting ${toSubmit.length}`,
  );
  let submitted = 0;
  for (const v of toSubmit) {
    state[v.videoId] = await submit(v);
    submitted += 1;
    if (submitted % 25 === 0) {
      saveState(state);
      console.log(`submitted ${submitted}/${toSubmit.length}`);
    }
    await new Promise((r) => setTimeout(r, 1200));
  }
  saveState(state);
  const submitFailures = sample.filter(
    (v) => state[v.videoId]?.status === "not_submitted",
  ).length;
  console.log(`submit phase done; failures ${submitFailures}`);

  // 2. Poll until settled or deadline; save each completed scan immediately.
  const deadline = Date.now() + POLL_DEADLINE_MIN * 60_000;
  const pendingIds = () =>
    sample.filter((v) => state[v.videoId]?.status === "submitted");
  while (pendingIds().length > 0 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 45_000));
    for (const v of pendingIds()) {
      const job = state[v.videoId];
      if (!job.scanId) continue;
      const scan = await getScan(job.scanId);
      const status = String(scan?.status ?? "");
      if (status === "complete" || status === "failed") {
        job.status = status;
        writeFileSync(
          `${SCAN_DIR}/scan-${v.videoId}.json`,
          JSON.stringify({ video: v, scan }, null, 2),
        );
      }
      await new Promise((r) => setTimeout(r, 80));
    }
    saveState(state);
    console.log(
      `pending ${pendingIds().length}/${sample.length} (${new Date().toISOString()})`,
    );
  }

  // 3. Fit-ready summary from the saved scans.
  const summaryRows = sample.map((v) => {
    const job = state[v.videoId] ?? { status: "unknown" };
    let scanBits: Record<string, unknown> = {};
    const path = `${SCAN_DIR}/scan-${v.videoId}.json`;
    if (job.status === "complete" && existsSync(path)) {
      const { scan } = JSON.parse(readFileSync(path, "utf8")) as {
        scan: Record<string, unknown>;
      };
      const timeline = (scan.timeline ?? []) as TimelineEntry[];
      scanBits = {
        overallScore: scan.overall_score ?? null,
        grade: scan.grade ?? null,
        durationSec: scan.duration_sec ?? null,
        lensAvg: avgBy(timeline, (t) => t.scores),
        lensPercentileAvg: avgBy(timeline, (t) =>
          Object.fromEntries(
            Object.entries(t.benchmark ?? {}).map(([k, b]) => [k, b?.percentile]),
          ),
        ),
        momentCount: Array.isArray(scan.moments)
          ? (scan.moments as unknown[]).length
          : 0,
      };
    }
    return {
      band: v.band,
      videoId: v.videoId,
      platform: v.platform,
      views: v.views,
      creatorMedian: v.creatorMedian,
      multiple: v.multiple,
      status: job.status,
      submitError: job.submitError ?? null,
      ...scanBits,
    };
  });

  const counts = summaryRows.reduce<Record<string, number>>((acc, r) => {
    acc[r.status] = (acc[r.status] ?? 0) + 1;
    return acc;
  }, {});
  writeFileSync(
    `${OUT_DIR}/calibration-results.json`,
    JSON.stringify(
      { finishedAt: new Date().toISOString(), counts, rows: summaryRows },
      null,
      2,
    ),
  );
  console.log("status counts:", JSON.stringify(counts));
  console.log(`results written to ${OUT_DIR}/calibration-results.json`);
}

main();
