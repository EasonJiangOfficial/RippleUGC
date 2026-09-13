import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { install } from '../install-ship-review-gate.mjs';
import { parseUpdate, parseVerdict, permittedPath, checkContent, assertNodeOptions, runGate } from '../ship-review-gate.mjs';

const head = 'a'.repeat(40), base = 'b'.repeat(40);
const input = `refs/heads/work ${head} refs/heads/work ${'0'.repeat(40)}\n`;
const pass = '{"verdict":"pass","findings":[]}';
const exhausted = provider => ({ kind: 'quota-exhausted', provider });
function fixture(overrides = {}) {
  const calls = [];
  const options = { root: '/fake', input, runnerHash: 'runner',
    git: (...args) => {
      if (args[0] === 'status') return '';
      if (args[0] === 'symbolic-ref') return 'refs/heads/work';
      if (args[0] === 'rev-parse') return args[1] === 'HEAD' ? head : base;
      if (args[0] === 'diff') return args.includes('--name-only') ? 'app/page.ts\0' : '+const ok = true;';
      if (args[0] === 'ls-tree') return '100644 blob abc\tapp/page.ts';
      if (args[0] === 'show') return 'const ok = true;';
      return '';
    },
    review: async provider => { calls.push(provider); return pass; },
    typecheck: async () => { calls.push('tsc'); },
    fullsuite: async () => { calls.push('tests'); }, ...overrides };
  return { calls, options };
}
test('rejects deletion, tags, multiple refs and malformed input', () => {
  for (const text of ['', `${input}${input}`, input.replace(head, '0'.repeat(40)), input.replace('refs/heads/work', 'refs/tags/v1')]) assert.throws(() => parseUpdate(text));
});
test('strict reviewer schema rejects degraded or ambiguous responses', () => {
  assert.deepEqual(parseVerdict(pass), { verdict: 'pass', findings: [] });
  for (const value of ['garbage', '{}', '{"verdict":"needs-context","findings":[]}', '{"verdict":"pass","findings":["bug"]}', '{"verdict":"pass","findings":[],"error":true}']) assert.throws(() => parseVerdict(value));
});
test('packet path and secret guards', () => {
  for (const name of ['.env.local', 'private/data.json', 'handoffs/report.md', 'app/key.pem', 'tokens.json']) assert.equal(permittedPath(name), false);
  assert.equal(permittedPath('app/page.tsx'), true);
  assert.equal(permittedPath('lib/token.ts'), true);
  assert.throws(() => checkContent(['sw', 'live', 'a'.repeat(32)].join('_')));
  assert.throws(() => checkContent(['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ')));
  assert.throws(() => checkContent('abc\0def'));
});
test('safety preloads cannot be discarded by the legacy contract', () => {
  assert.throws(() => assertNodeOptions('--require /safe/preload.js'));
  assertNodeOptions('--no-experimental-webstorage');
});
test('reviews precede typecheck then mandatory full suite', async () => {
  const { calls, options } = fixture(); await runGate(options);
  assert.deepEqual(calls, ['grok', 'claude', 'tsc', 'tests']);
});
test('one confirmed quota uses other approval; both quotas skip only AI review', async () => {
  for (const quotaProviders of [['grok'], ['claude'], ['grok', 'claude']]) {
    const { calls, options } = fixture({ review: async provider => quotaProviders.includes(provider) ? exhausted(provider) : pass });
    const result = await runGate(options);
    assert.deepEqual(calls, ['tsc', 'tests']);
    assert.equal(result.reviewStatus, quotaProviders.length === 2 ? 'skipped-quota' : 'approved-available');
    assert.deepEqual(result.exhausted, quotaProviders);
  }
});
test('quota never hides wrong provider, errors, blockers or missing context', async () => {
  for (const other of [exhausted('claude'), 'bad JSON', '{"verdict":"block","findings":["weekly limit"]}', '{"verdict":"needs-context","findings":[]}']) {
    const { calls, options } = fixture({ review: async provider => provider === 'grok' ? other : exhausted('claude') });
    await assert.rejects(runGate(options)); assert.deepEqual(calls, []);
  }
});
test('quota skips are never cached and do not bypass failed tests', async t => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-quota-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  let probes = 0;
  const first = fixture({ cacheDir, review: async provider => { probes++; return exhausted(provider); } });
  await runGate(first.options); await runGate(first.options);
  assert.equal(probes, 4); assert.deepEqual(fs.readdirSync(cacheDir), []);
  const failed = fixture({ review: async provider => exhausted(provider), fullsuite: async () => { throw new Error('tests failed'); } });
  await assert.rejects(runGate(failed.options), /tests failed/);
});
test('cached approval plus quota is sufficient, but quota plus any error or blocker stops', async t => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-quota-cache-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const first = fixture({ cacheDir, review: async provider => provider === 'grok' ? pass : exhausted(provider) });
  await runGate(first.options);
  const probes = [];
  const second = fixture({ cacheDir, review: async provider => { probes.push(provider); return exhausted(provider); } });
  const result = await runGate(second.options);
  assert.deepEqual(probes, ['claude']); assert.deepEqual(result.approved, ['grok']);
  for (const quotaProvider of ['grok', 'claude']) {
    for (const failure of [null, '{"verdict":"block","findings":["bug"]}', '{"verdict":"needs-context","findings":[]}']) {
      const { calls, options } = fixture({ review: async provider => {
        if (provider === quotaProvider) return exhausted(provider);
        if (failure === null) throw new Error('sandbox startup denied');
        return failure;
      } });
      await assert.rejects(runGate(options)); assert.deepEqual(calls, []);
    }
  }
});
test('every reviewer failure stops before tests', async () => {
  for (const failure of ['bad json', '{"verdict":"block","findings":["bug"]}', null]) {
    const { calls, options } = fixture({ review: async () => { if (failure === null) throw new Error('quota'); return failure; } });
    await assert.rejects(runGate(options)); assert.deepEqual(calls, []);
  }
});
test('dirty tree and wrong HEAD stop before review', async () => {
  for (const broken of ['status', 'rev-parse']) {
    const { calls, options } = fixture(); const original = options.git;
    options.git = (...args) => args[0] === broken ? 'dirty' : original(...args);
    await assert.rejects(runGate(options)); assert.deepEqual(calls, []);
  }
});
test('mutation after review or typecheck stops the remaining stages', async () => {
  for (const stage of ['review', 'typecheck']) {
    const { calls, options } = fixture(); let dirty = false; const original = options.git;
    options.git = (...args) => args[0] === 'status' && dirty ? ' M app/page.ts' : original(...args);
    options[stage] = async () => { dirty = true; return pass; };
    await assert.rejects(runGate(options)); assert.ok(!calls.includes('tests'));
  }
});
test('nonzero typecheck stops full suite', async () => {
  const { calls, options } = fixture({ typecheck: async () => { throw new Error('exit 134'); } });
  await assert.rejects(runGate(options)); assert.deepEqual(calls, ['grok', 'claude']);
});
test('stale branch, oversized packet and moving main fail closed', async () => {
  for (const mode of ['stale', 'oversized', 'moving']) {
    const { calls, options } = fixture(); const original = options.git; let fetches = 0;
    options.git = (...args) => {
      if (args[0] === 'fetch') fetches++;
      if (mode === 'stale' && args[0] === 'merge-base') throw new Error('not ancestor');
      if (mode === 'oversized' && args[0] === 'show') return 'x'.repeat(180_001);
      if (mode === 'moving' && fetches > 1 && args[0] === 'rev-parse' && args[1] !== 'HEAD') return 'c'.repeat(40);
      return original(...args);
    };
    await assert.rejects(runGate(options));
    if (mode !== 'moving') assert.deepEqual(calls, []);
  }
});
test('full suite failure is never certified', async () => {
  const { options } = fixture({ fullsuite: async () => { throw new Error('exit 1'); } });
  await assert.rejects(runGate(options), /exit 1/);
});
test('per-provider cache preserves successful Grok after Claude quota; changed runner invalidates', async t => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-gate-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const first = fixture({ cacheDir, review: async provider => { if (provider === 'claude') throw new Error('quota'); return pass; } });
  await assert.rejects(runGate(first.options));
  const second = fixture({ cacheDir }); await runGate(second.options);
  assert.deepEqual(second.calls, ['claude', 'tsc', 'tests']);
  const third = fixture({ cacheDir, runnerHash: 'changed' }); await runGate(third.options);
  assert.deepEqual(third.calls, ['grok', 'claude', 'tsc', 'tests']);
});
test('installer preserves unknown hooks and snapshots current guarded QA hook with recoverable backup', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-install-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  execFileSync('git', ['init', '-q', root]);
  fs.mkdirSync(path.join(root, '.claude'));
  fs.mkdirSync(path.join(root, 'scripts/qa/infra'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts/qa/guard'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/test-gate.json'), '{}');
  fs.writeFileSync(path.join(root, 'scripts/qa/infra/qa.sh'), '# guard');
  fs.writeFileSync(path.join(root, 'scripts/qa/infra/env.sh'), '# sealed env');
  fs.writeFileSync(path.join(root, 'scripts/qa/guard/qa-preflight.cjs'), '// network guard');
  fs.writeFileSync(path.join(root, 'scripts/pre-push-ripple.mjs'), '// guarded QA runner');
  const hook = path.join(root, '.git/hooks/pre-push');
  fs.writeFileSync(hook, 'unknown hook');
  assert.throws(() => install(root));
  assert.equal(fs.readFileSync(hook, 'utf8'), 'unknown hook');
  const guarded = '#!/bin/sh\n# Ripple-only QA gate. Prior shared-hook link is preserved beside this file.\nset -eu\nripple_gate_root=$(git rev-parse --show-toplevel)\nexec node "$ripple_gate_root/scripts/pre-push-ripple.mjs" "$@"\n';
  fs.writeFileSync(hook, guarded, { mode: 0o755 });
  const { destination, backup } = install(root);
  assert.equal(fs.readFileSync(backup, 'utf8'), guarded);
  assert.ok(fs.lstatSync(backup).isFile());
  assert.equal(fs.readlinkSync(hook), path.join(destination, 'pre-push'));
  assert.ok(fs.readFileSync(path.join(destination, 'pre-push'), 'utf8').includes(path.join(destination, 'ship-review-gate.mjs')));
  fs.unlinkSync(hook); fs.renameSync(backup, hook);
  assert.equal(fs.readFileSync(hook, 'utf8'), guarded);
  fs.chmodSync(path.join(destination, 'pre-push'), 0o444);
  assert.throws(() => install(root), /mode/);
  assert.equal(fs.readFileSync(hook, 'utf8'), guarded);
  fs.chmodSync(path.join(destination, 'pre-push'), 0o755);
  fs.writeFileSync(path.join(destination, 'pre-push'), '#!/bin/sh\nexit 0\n');
  assert.throws(() => install(root), /contents differ/);
  assert.equal(fs.readFileSync(hook, 'utf8'), guarded);
  execFileSync('git', ['-C', root, 'config', 'core.hooksPath', 'other-hooks']);
  assert.throws(() => install(root), /core.hooksPath/);
  assert.equal(fs.readFileSync(hook, 'utf8'), guarded);
});
test('blocked verdict retains bounded private findings and redacts credential text', async t => {
  const cacheDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-block-test-'));
  t.after(() => fs.rmSync(cacheDir, { recursive: true, force: true }));
  const { options } = fixture({ cacheDir, review: async () => JSON.stringify({ verdict: 'block', findings: ['Fix retry behavior', ['sw', 'live', 'a'.repeat(32)].join('_')] }) });
  await assert.rejects(runGate(options), /Private report:/);
  const report = path.join(cacheDir, fs.readdirSync(cacheDir)[0]);
  const record = JSON.parse(fs.readFileSync(report));
  assert.equal(record.head, head); assert.equal(record.base, base);
  assert.deepEqual(record.findings, ['Fix retry behavior', '[Potential secret material redacted]']);
  assert.equal(fs.statSync(report).mode & 0o777, 0o600);
});
test('installed wrapper reaches CLI manifest, stdin, providers and command wiring in real Git repo', t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ship-wrapper-test-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const root = path.join(tmp, 'repo'), remote = path.join(tmp, 'remote.git'), source = path.join(tmp, 'source');
  fs.mkdirSync(source);
  const git = (...args) => execFileSync('git', ['-C', root, ...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
  execFileSync('git', ['init', '-q', '--bare', remote]);
  execFileSync('git', ['init', '-q', '-b', 'main', root]);
  git('config', 'user.email', 'test@example.invalid'); git('config', 'user.name', 'Fixture');
  fs.mkdirSync(path.join(root, '.claude')); fs.mkdirSync(path.join(root, 'scripts/qa/infra'), { recursive: true });
  fs.mkdirSync(path.join(root, 'scripts/qa/guard'), { recursive: true });
  fs.writeFileSync(path.join(root, '.claude/test-gate.json'), '{}');
  fs.writeFileSync(path.join(root, 'scripts/qa/infra/qa.sh'), '# fixture');
  fs.writeFileSync(path.join(root, 'scripts/qa/infra/env.sh'), '# sealed env fixture');
  fs.writeFileSync(path.join(root, 'scripts/qa/guard/qa-preflight.cjs'), '// network guard fixture');
  fs.writeFileSync(path.join(root, 'scripts/pre-push-ripple.mjs'), '// guarded QA fixture');
  git('add', '.'); git('commit', '-qm', 'base'); git('remote', 'add', 'origin', remote); git('push', '-q', 'origin', 'main');
  git('switch', '-qc', 'work'); fs.writeFileSync(path.join(root, 'page.ts'), 'export const value = 1;'); git('add', 'page.ts'); git('commit', '-qm', 'feature');
  const sha = git('rev-parse', 'HEAD');
  const log = path.join(tmp, 'calls.jsonl'), gatePath = path.join(tmp, 'fake-gate'); fs.writeFileSync(gatePath, 'fixture');
  const realModule = new URL('../ship-review-gate.mjs', import.meta.url).href;
  // The temporary launcher injects fakes through the module API. The production
  // CLI accepts no command/provider overrides from arguments or environment.
  fs.writeFileSync(path.join(source, 'ship-review-gate.mjs'), `import { main } from ${JSON.stringify(realModule)}; import { fileURLToPath } from 'node:url'; import { execFileSync } from 'node:child_process'; await main({ installedPath: fileURLToPath(import.meta.url), gatePath: ${JSON.stringify(gatePath)}, execute(command,args) { execFileSync(process.execPath,['-e', 'require("fs").appendFileSync(process.argv[1],process.argv[2]+String.fromCharCode(10))', ${JSON.stringify(log)}, JSON.stringify({command,args})]); } });`);
  fs.writeFileSync(path.join(source, 'ship-review-providers.mjs'), `import fs from 'node:fs'; export async function review(provider,packet) { JSON.parse(packet); fs.appendFileSync(${JSON.stringify(log)},JSON.stringify({provider})+'\\n'); return ${JSON.stringify(pass)}; }`);
  const hook = path.join(root, '.git/hooks/pre-push');
  fs.writeFileSync(hook, '#!/bin/sh\n# Ripple-only QA gate. Prior shared-hook link is preserved beside this file.\nset -eu\nripple_gate_root=$(git rev-parse --show-toplevel)\nexec node "$ripple_gate_root/scripts/pre-push-ripple.mjs" "$@"\n', { mode: 0o755 });
  install(root, source);
  execFileSync(hook, ['origin', remote], { cwd: root, input: `refs/heads/work ${sha} refs/heads/work ${'0'.repeat(40)}\n`, stdio: ['pipe', 'pipe', 'pipe'] });
  const records = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(records.slice(0, 2), [{ provider: 'grok' }, { provider: 'claude' }]);
  assert.equal(records[2].args[0], '--test'); assert.equal(records[2].args.length, 3);
  assert.equal(records[3].command, process.execPath);
  assert.equal(records[3].args[0], path.join(fs.realpathSync(root), 'scripts/pre-push-ripple.mjs'));
  for (const name of ['.claude/test-gate.json', 'scripts/qa/infra/env.sh', 'scripts/qa/guard/qa-preflight.cjs']) {
    const file = path.join(root, name), original = fs.readFileSync(file);
    fs.writeFileSync(file, `${original.toString()}\nchanged`);
    assert.throws(() => execFileSync(hook, ['origin', remote], { cwd: root, input, stdio: ['pipe', 'pipe', 'pipe'] }), /installed contract/);
    fs.writeFileSync(file, original);
  }
});
