import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { readFile, stat, access, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseProviderOutput, review, reviewerEnvironment } from '../ship-review-providers.mjs';

const verdict = { verdict: 'pass', findings: [] };
const response = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: verdict });
function fakeProcess(inspect, output = response, exitCode = 0, stderr = '') {
  return (executable, args, opts) => {
    const child = new EventEmitter();
    child.stdin = new PassThrough(); child.stdout = new PassThrough(); child.stderr = new PassThrough();
    child.kill = () => {};
    let input = '';
    child.stdin.on('data', chunk => { input += chunk; });
    child.stdin.on('finish', async () => {
      try { await inspect({ executable, args, ...opts, input }); }
      catch (error) { child.emit('error', error); return; }
      if (output !== null) { child.stdout.write(output); child.stderr.write(stderr); child.emit('close', exitCode, null); }
    });
    child.kill = () => { setImmediate(() => child.emit('close', null, 'SIGTERM')); };
    return child;
  };
}

test('strict result envelope, including exit-zero provider failures', () => {
  assert.equal(parseProviderOutput('claude', response), JSON.stringify(verdict));
  assert.equal(parseProviderOutput('claude', JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(verdict) })), JSON.stringify(verdict));
  for (const bad of ['garbage', '{}', JSON.stringify({ type: 'result', subtype: 'error_max_turns', result: '{}' }),
    JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: 'quota exceeded' }),
    JSON.stringify({ type: 'result', subtype: 'success', tool_calls: [{}], structured_output: verdict }),
    JSON.stringify({ type: 'result', subtype: 'success', result: '```json\n{}\n```' }),
    JSON.stringify({ type: 'result', subtype: 'success', structured_output: { verdict: 'pass' } }),
    JSON.stringify({ type: 'result', subtype: 'success', structured_output: { verdict: 'pass', findings: ['problem'] } })]) {
    assert.throws(() => parseProviderOutput('claude', bad));
  }
  for (const extra of [{ is_error: undefined }, { api_error_status: 429 }, { terminal_reason: 'max_turns' },
    { stop_reason: 'tool_use' }, { permission_denials: [{}] }, { tool_results: [{}] }]) {
    assert.throws(() => parseProviderOutput('claude', JSON.stringify({ ...JSON.parse(response), ...extra })));
  }
  for (const field of ['errors', 'permission_denials', 'tool_calls', 'tool_use', 'tool_results']) {
    for (const value of [{}, 'none', false]) {
      assert.throws(() => parseProviderOutput('claude', JSON.stringify({ ...JSON.parse(response), [field]: value })));
    }
  }
});

test('environment keeps OS-confirmed local identity but excludes service and vendor API credentials', () => {
  const env = reviewerEnvironment({ USER: process.env.USER, NODE_OPTIONS: '--require=/tmp/qa-guard.cjs', DATABASE_URL: 'secret', GH_TOKEN: 'secret', ANTHROPIC_API_KEY: 'secret', XAI_API_KEY: 'secret' }, '/tmp/sterile');
  assert.equal(env.USER, process.env.USER);
  assert.equal(env.NODE_OPTIONS, '--require=/tmp/qa-guard.cjs');
  assert.equal(env.DATABASE_URL, undefined); assert.equal(env.GH_TOKEN, undefined);
  assert.equal(env.ANTHROPIC_API_KEY, undefined); assert.equal(env.XAI_API_KEY, undefined);
  assert.equal(reviewerEnvironment({ USER: `${process.env.USER}-different` }, '/tmp/sterile').USER, undefined);
});
test('only exact provider exhaustion on failed process becomes typed quota', async () => {
  const claude = JSON.stringify({ type: 'result', subtype: 'success', is_error: true, result: "You've hit your weekly limit · resets 3pm (America/Los_Angeles)" });
  const grok = 'Request failed (402): Grok Build usage balance exhausted';
  for (const extra of [{ api_error_status: 401 }, { api_error_status: 500 }, { terminal_reason: 'permission_denied' }, { stop_reason: 'tool_use' }, { structured_output: null }]) {
    await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, JSON.stringify({ ...JSON.parse(claude), ...extra }), 1) }));
  }
  for (const field of ['errors', 'permission_denials', 'tool_calls', 'tool_use', 'tool_results']) {
    for (const value of [{ message: 'authentication failed' }, '', false, ['denied']]) {
      await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, JSON.stringify({ ...JSON.parse(claude), [field]: value }), 1) }));
    }
  }
  for (const error of [false, '', { message: 'authentication failed' }]) {
    await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, JSON.stringify({ ...JSON.parse(claude), error }), 1) }));
  }
  assert.deepEqual(await review('grok', 'packet', { spawnProcess: fakeProcess(() => {}, '', 1, grok) }), { kind: 'quota-exhausted', provider: 'grok' });
  await assert.rejects(review('grok', 'packet', { spawnProcess: fakeProcess(() => {}, grok, 1, 'sandbox denied') }));
  const findings = { verdict: 'block', findings: [grok] };
  assert.equal(await review('grok', 'packet', { spawnProcess: fakeProcess(() => {}, JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: findings })) }), JSON.stringify(findings));
  for (const [provider, output] of [['claude', claude], ['grok', grok]]) {
    assert.deepEqual(await review(provider, 'packet', { spawnProcess: fakeProcess(() => {}, output, 1) }), { kind: 'quota-exhausted', provider });
    await assert.rejects(review(provider, 'packet', { spawnProcess: fakeProcess(() => {}, output, 0) }));
  }
  for (const [provider, output] of [['grok', claude], ['claude', grok], ['grok', 'Request failed (429): rate limited'], ['grok', 'Request failed (402): payment required'], ['grok', 'sandbox denied\n' + grok]]) {
    await assert.rejects(review(provider, 'packet', { spawnProcess: fakeProcess(() => {}, output, 1) }));
  }
});

for (const provider of ['claude', 'grok']) {
  test(`${provider} isolates packet, disables tools and removes temporary directory`, async () => {
    let temporaryDirectory;
    const output = await review(provider, 'PRIVATE SOURCE', { spawnProcess: fakeProcess(async opts => {
      temporaryDirectory = opts.cwd;
      assert.equal(opts.shell, false); assert.equal(opts.detached, true);
      assert.ok(!opts.args.some(value => value.includes('PRIVATE SOURCE')));
      assert.equal(opts.args[opts.args.indexOf('--tools') + 1], '');
      if (provider === 'claude') {
        assert.ok(opts.input.includes('PRIVATE SOURCE')); assert.ok(opts.input.includes('untrusted source data')); assert.ok(opts.args.includes('--restricted'));
        assert.ok(opts.args.includes('--strict-mcp-config')); assert.ok(opts.args.includes('--no-session-persistence'));
      } else {
        assert.equal(opts.input, ''); assert.equal(opts.args[opts.args.indexOf('--sandbox') + 1], 'read-only');
        assert.ok(opts.args.includes('--disable-web-search')); assert.ok(opts.args.includes('--no-subagents'));
        assert.ok(opts.args.includes('--no-memory')); assert.ok(opts.args.includes('--no-auto-update'));
        assert.ok(opts.args.includes('--verbatim'));
        const path = opts.args[opts.args.indexOf('--prompt-file') + 1];
        assert.ok((await readFile(path, 'utf8')).includes('PRIVATE SOURCE'));
        assert.ok((await readFile(path, 'utf8')).includes('untrusted source data'));
        assert.equal((await stat(path)).mode & 0o777, 0o600);
      }
    }) });
    assert.equal(output, JSON.stringify(verdict));
    await assert.rejects(access(temporaryDirectory));
  });
}

test('timeout, excessive output and unsuccessful exit fail closed', async () => {
  await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, null), timeoutMs: 10 }), /timed out/);
  await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, 'x'.repeat(100)), maxOutputBytes: 10 }), /exceeded limit/);
  await assert.rejects(review('claude', 'packet', { spawnProcess: fakeProcess(() => {}, response, 1) }), /exited unsuccessfully/);
});

test('real spawned processes stop on timeout and output overflow', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'review-provider-test-'));
  try {
    for (const [name, script, expected] of [
      ['timeout', 'setInterval(() => {}, 1000);', /timed out/],
      ['overflow', 'setInterval(() => process.stdout.write("x".repeat(4096)), 1);', /exceeded limit/],
    ]) {
      const executable = join(dir, name);
      await writeFile(executable, `#!${process.execPath}\n${script}\n`, { mode: 0o700 });
      const started = Date.now();
      await assert.rejects(review('claude', 'fake packet', { executable, timeoutMs: name === 'timeout' ? 100 : 5000, maxOutputBytes: 1024 }), expected);
      assert.ok(Date.now() - started < 6000);
    }
  } finally { await rm(dir, { recursive: true, force: true }); }
});
