// Cross-model, read-only verification of hunt findings: Codex (gpt-5.6-sol) and Grok (grok-4.6)
// each read the cited code in the sealed QA worktree and return a verdict per finding.
// Usage: node run.mjs <triage.json> <stream> [codex|grok|both]
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
const [,, triagePath, stream, which = "both"] = process.argv;
const WT = "/Users/easonjiangabc/Documents/Local Dev Projects/RippleUGC/.claude/worktrees/v2-qa";
const HERE = path.dirname(new URL(import.meta.url).pathname);
const SCHEMA = path.join(HERE, "schema.json");
const OUT = path.join(HERE, "results");
fs.mkdirSync(OUT, { recursive: true });
const triage = JSON.parse(fs.readFileSync(triagePath, "utf8"));
const findings = (triage.confirmed || triage.findings || []).filter((f) => !stream || f.stream === stream || (f.id || "").startsWith(stream + "-"));
if (!findings.length) { console.error("no findings for", stream); process.exit(2); }
const brief = `You are an independent reviewer. Below are bug findings from a QA hunt on this repository (branch v2/qa, the launch code of a Next.js + Prisma app). For EACH finding, read the cited files and lines in this worktree (read-only; never edit, never run the app, never touch the network), decide whether the described defect is REAL as stated (confirmed), NOT real (refuted, with the exact reason and file:line that contradicts it), or cannot be judged from code alone (unsure, say what would settle it). Re-rate severity with this rubric: BLOCKER = silent money loss, a paid request that can strand, a post published twice or never, cross-tenant read or write, a boosted row reaching the publish worker, a user stuck with nothing telling them; SERIOUS = wrong status or amount shown, missing notification, a flow completable only by reload; MINOR = the rest. Be adversarial: a finding survives only if the code path you read actually does what the finding says. Return ONLY JSON of the shape {"verdicts":[{"id","verdict","severity","reason"}]} with one entry per finding id, in order.

FINDINGS:
${findings.map((f) => `--- ${f.id} [${f.severity}] ${f.title}
symptom: ${f.symptom}
repro: ${(f.repro || "").slice(0, 1500)}
suspected cause: ${f.cause}
invariant: ${f.invariant}
failing test: ${f.testPath || "(none)"}`).join("\n\n")}`;
const results = {};
if (which === "codex" || which === "both") {
  const last = path.join(os.tmpdir(), `xverify-codex-${Date.now()}.json`);
  const r = spawnSync("/Users/easonjiangabc/.local/bin/codex", ["exec", "-m", "gpt-5.6-sol", "-c", 'model_reasoning_effort="high"', "-s", "read-only", "--output-schema", SCHEMA, "--output-last-message", last, "--ephemeral", brief], { cwd: WT, encoding: "utf8", timeout: 20 * 60 * 1000, env: { ...process.env, SHIP_AGENT: "0" } });
  let raw = ""; try { raw = fs.readFileSync(last, "utf8"); fs.unlinkSync(last); } catch {}
  results.codex = { status: r.status, raw, stderrTail: (r.stderr || "").slice(-600) };
}
if (which === "grok" || which === "both") {
  const r = spawnSync("/Users/easonjiangabc/.grok/bin/grok", ["-p", brief, "-m", "grok-4.6", "--output-format", "json", "--max-turns", "40", "--effort", "high", "--permission-mode", "plan"], { cwd: WT, encoding: "utf8", timeout: 20 * 60 * 1000, env: { ...process.env, SHIP_AGENT: "0" } });
  results.grok = { status: r.status, raw: r.stdout, stderrTail: (r.stderr || "").slice(-600) };
}
const outPath = path.join(OUT, `${stream || "all"}.json`);
fs.writeFileSync(outPath, JSON.stringify({ stream, ids: findings.map((f) => f.id), results }, null, 1));
for (const [k, v] of Object.entries(results)) console.log(k, "exit", v.status, "raw bytes", (v.raw || "").length, v.status !== 0 ? "stderr: " + v.stderrTail : "");
console.log("wrote", outPath);
