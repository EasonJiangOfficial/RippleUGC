#!/usr/bin/env node
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(import.meta.url);
const LIMIT = 180_000;
const POLICY = 'ship-review-v2:grok-4.6+opus:medium:available-pass:explicit-quota-only:review-before-tsc-before-full-suite';
const hash = value => createHash('sha256').update(value).digest('hex');
const fail = message => { throw new Error(message); };
export function parseUpdate(input) {
  const lines = input.trim().split('\n');
  if (lines.length !== 1) fail('Push exactly one branch at a time.');
  const fields = lines[0].trim().split(/\s+/);
  const [localRef, head, remoteRef, remoteHead] = fields;
  if (fields.length !== 4 || !localRef.startsWith('refs/heads/') || !remoteRef.startsWith('refs/heads/') ||
      !/^[a-f0-9]{40}$/.test(head) || /^0+$/.test(head) || !/^[a-f0-9]{40}$/.test(remoteHead)) {
    fail('Only a non-deletion branch push is supported.');
  }
  return { localRef, head, remoteRef };
}
export function parseVerdict(text) {
  let value;
  try { value = JSON.parse(text); } catch { fail('Reviewer returned malformed JSON.'); }
  if (!value || Object.keys(value).sort().join(',') !== 'findings,verdict' ||
      !['pass', 'block', 'needs-context'].includes(value.verdict) || !Array.isArray(value.findings) ||
      !value.findings.every(item => typeof item === 'string')) fail('Reviewer verdict schema is invalid.');
  if (value.verdict !== 'pass' || value.findings.length) {
    const error = new Error('Reviewer did not return an unqualified pass.');
    error.verdict = value;
    throw error;
  }
  return value;
}
export function permittedPath(name) {
  return /\.(?:[cm]?[jt]sx?|json|md|css|html|sh|prisma|ya?ml|toml)$/.test(name) &&
    !/(?:^|\/)(?:\.env[^/]*|scratchpad|handoffs?|private|artifacts?|transcripts?|\.git)(?:\/|$)/i.test(name) &&
    !/^(?:credentials?|secrets?|tokens?)(?:\.(?:json|ya?ml|toml|md))$|private[-_]?key/i.test(path.basename(name));
}
export function checkContent(text) {
  if (text.includes('\0') || /-----BEGIN [^-]*PRIVATE KEY-----|\b(?:sw_live_|sk_live_|sk_test_|ghp_|github_pat_|xai-)[A-Za-z0-9_-]{12,}|(?:api[_-]?key|password|secret|access[_-]?token)\s*[:=]\s*["'][^"'\s]{12,}["']/i.test(text)) {
    fail('Review packet contains binary or potential secret material.');
  }
}
export function gitClient(root) {
  const env = { ...process.env };
  for (const key of Object.keys(env)) if (key.startsWith('GIT_')) delete env[key];
  return (...args) => execFileSync('git', ['-C', root, ...args], { env, encoding: 'utf8', maxBuffer: 2_000_000 });
}
export function buildPacket(git, base, head) {
  const names = git('diff', '--name-only', '--no-renames', '-z', base, head).split('\0').filter(Boolean);
  if (!names.length) fail('No changed files to review.');
  if (names.length > 60 || names.some(name => !permittedPath(name))) fail('Changed files exceed review bounds or include private/unsupported material. Split or sanitize the change.');
  const files = names.map(name => {
    const blobs = {};
    for (const [label, ref] of [['before', base], ['after', head]]) {
      const entry = git('ls-tree', ref, '--', name).trim();
      if (!entry) { blobs[label] = null; continue; }
      if (!entry.startsWith('100644 blob ') && !entry.startsWith('100755 blob ')) fail('Symlinks and submodules are not reviewable.');
      blobs[label] = git('show', `${ref}:${name}`);
      checkContent(blobs[label]);
    }
    return { path: name, ...blobs };
  });
  const diff = git('diff', '--no-ext-diff', '--no-textconv', '--no-renames', '--unified=5', base, head, '--', ...names);
  checkContent(diff);
  const packet = JSON.stringify({ base, head, files, diff });
  if (Buffer.byteLength(packet) > LIMIT) fail(`Review packet exceeds ${LIMIT} bytes; split the change. Nothing was sent.`);
  return packet;
}
export function assertNodeOptions(options = '') {
  // The inherited legacy contract replaces NODE_OPTIONS. Refuse any option it
  // would discard; especially required QA --require/--import safety preloads.
  if (options.trim() && options.trim() !== '--no-experimental-webstorage') fail('Legacy test contract would discard caller NODE_OPTIONS. Resolve the contract before pushing.');
}
export async function runGate({ root, input, review, git = gitClient(root), typecheck, fullsuite, cacheDir, runnerHash = hash(fs.readFileSync(HERE)) }) {
  const update = parseUpdate(input);
  assertNodeOptions(process.env.NODE_OPTIONS);
  const assertTree = base => {
    if (git('rev-parse', 'HEAD').trim() !== update.head || git('symbolic-ref', 'HEAD').trim() !== update.localRef ||
        git('status', '--porcelain=v1', '--untracked-files=all').trim()) fail('Push must match the current clean branch and exact HEAD.');
    if (base && git('rev-parse', 'refs/remotes/origin/main').trim() !== base) fail('origin/main changed during the gate.');
  };
  assertTree();
  git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  const base = git('rev-parse', 'refs/remotes/origin/main').trim();
  git('merge-base', '--is-ancestor', base, update.head);
  assertTree(base);
  const packet = buildPacket(git, base, update.head);
  const key = hash(JSON.stringify({ head: update.head, base, packet: hash(packet), policy: POLICY, runnerHash }));
  const exhausted = [], approved = [];
  for (const provider of ['grok', 'claude']) {
    const receipt = cacheDir && path.join(cacheDir, `${key}-${provider}.json`);
    let cached = false;
    if (receipt) {
      try { const record = JSON.parse(fs.readFileSync(receipt, 'utf8')); cached = record.key === key && record.provider === provider && record.verdict === 'pass'; } catch {}
    }
    if (!cached) {
      console.error(`[ship-review] ${provider}: reviewing ${update.head.slice(0, 12)}`);
      try {
        const result = await review(provider, packet);
        if (result && typeof result === 'object' && result.kind === 'quota-exhausted' && result.provider === provider && Object.keys(result).sort().join(',') === 'kind,provider') {
          assertTree(base);
          exhausted.push(provider);
          console.error(`[ship-review] ${provider}: confirmed usage exhausted; AI review unavailable.`);
          continue;
        }
        parseVerdict(result);
      } catch (error) {
        if (error.verdict && cacheDir) {
          const findings = error.verdict.findings.slice(0, 20).map(item => {
            try { checkContent(item); return item.slice(0, 1000); } catch { return '[Potential secret material redacted]'; }
          });
          fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
          const report = path.join(cacheDir, `${key}-${provider}-blocked.json`);
          fs.writeFileSync(report, JSON.stringify({ provider, head: update.head, base, verdict: error.verdict.verdict, findings }), { mode: 0o600 });
          fail(`${provider}: ${error.verdict.verdict}; ${error.verdict.findings.length} finding(s). Private report: ${report}`);
        }
        throw error;
      }
      assertTree(base);
      if (receipt) {
      fs.mkdirSync(cacheDir, { recursive: true, mode: 0o700 });
      const tmp = `${receipt}.${process.pid}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ key, provider, verdict: 'pass' }), { mode: 0o600 });
      fs.renameSync(tmp, receipt);
      }
    }
    approved.push(provider);
  }
  const reviewStatus = exhausted.length === 2 ? 'skipped-quota' : exhausted.length ? 'approved-available' : 'approved-both';
  console.error(`[ship-review] AI review ${exhausted.length === 2 ? 'SKIPPED: both providers exhausted (not an approval)' : `approved by ${approved.join(' and ')}`}; typecheck and full suite remain mandatory.`);
  assertTree(base);
  await typecheck();
  assertTree(base);
  await fullsuite();
  assertTree(base);
  // Refresh again after potentially long reviews/tests; never certify a stale main.
  git('fetch', '--no-tags', 'origin', '+refs/heads/main:refs/remotes/origin/main');
  assertTree(base);
  console.error(`[ship-review] Typecheck and full suite passed for ${update.head}; AI review: ${reviewStatus}.`);
  return { reviewStatus, approved, exhausted };
}
function run(command, args, options = {}) {
  const result = spawnSync(command, args, { stdio: 'inherit', ...options });
  if (result.error || result.status !== 0) fail(`${path.basename(command)} failed (exit ${result.status ?? 'unavailable'}).`);
}
export async function main({ installedPath = HERE, execute = run } = {}) {
  const root = gitClient(process.cwd())('rev-parse', '--show-toplevel').trim();
  const adapter = path.join(path.dirname(installedPath), 'ship-review-providers.mjs');
  const manifest = JSON.parse(fs.readFileSync(path.join(path.dirname(installedPath), 'manifest.json'), 'utf8'));
  const contractFiles = ['.claude/test-gate.json', 'scripts/qa/infra/qa.sh', 'scripts/qa/infra/env.sh',
    'scripts/qa/guard/qa-preflight.cjs', 'scripts/pre-push-ripple.mjs'];
  for (const name of contractFiles) {
    if (hash(fs.readFileSync(path.join(root, name))) !== manifest[name]) fail(`${name} differs from the installed contract; inspect and reinstall the gate.`);
  }
  const { review } = await import(adapter);
  const git = gitClient(root);
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const combinedHash = hash(Buffer.concat([fs.readFileSync(HERE), fs.readFileSync(adapter),
    ...contractFiles.map(name => fs.readFileSync(path.join(root, name)))]));
  await runGate({ root, git, input: fs.readFileSync(0, 'utf8'), review,
    cacheDir: path.join(common, 'ship-review-cache'), runnerHash: combinedHash,
    typecheck: () => {
      execute(process.execPath, ['--test', path.join(root, 'scripts/__tests__/ship-review-gate.test.mjs'), path.join(root, 'scripts/__tests__/ship-review-providers.test.mjs')], { cwd: root });
    },
    fullsuite: () => execute(process.execPath, [path.join(root, 'scripts/pre-push-ripple.mjs')], { cwd: root }),
  });
}
if (process.argv[1] && path.resolve(process.argv[1]) === HERE) main().catch(error => { console.error(`[ship-review] BLOCKED: ${error.message}`); process.exitCode = 1; });
