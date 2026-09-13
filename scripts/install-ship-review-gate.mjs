#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { gitClient } from './ship-review-gate.mjs';

const GUARDED_QA_HOOK = '#!/bin/sh\n# Ripple-only QA gate. Prior shared-hook link is preserved beside this file.\nset -eu\nripple_gate_root=$(git rev-parse --show-toplevel)\nexec node "$ripple_gate_root/scripts/pre-push-ripple.mjs" "$@"\n';

export function install(root, source = path.dirname(fileURLToPath(import.meta.url))) {
  const git = gitClient(root);
  const common = git('rev-parse', '--path-format=absolute', '--git-common-dir').trim();
  const hooks = path.join(common, 'hooks');
  let configured;
  try { configured = git('config', '--get', 'core.hooksPath').trim(); } catch (error) { if (error.status !== 1) throw error; }
  if (configured && path.resolve(root, configured) !== hooks) throw new Error('Nondefault core.hooksPath is configured; refusing an ineffective installation.');
  const hook = path.join(hooks, 'pre-push');
  const hookStat = fs.lstatSync(hook);
  if (!hookStat.isFile() || hookStat.isSymbolicLink() || fs.readFileSync(hook, 'utf8') !== GUARDED_QA_HOOK) {
    throw new Error('Existing pre-push is not the known guarded Ripple QA hook; refusing to replace it.');
  }
  const files = ['ship-review-gate.mjs', 'ship-review-providers.mjs'];
  const contents = files.map(name => fs.readFileSync(path.join(source, name)));
  const contractFiles = ['.claude/test-gate.json', 'scripts/qa/infra/qa.sh', 'scripts/qa/infra/env.sh',
    'scripts/qa/guard/qa-preflight.cjs', 'scripts/pre-push-ripple.mjs'];
  const manifest = JSON.stringify(Object.fromEntries(contractFiles.map(name => [name, createHash('sha256').update(fs.readFileSync(path.join(root, name))).digest('hex')])));
  files.push('manifest.json'); contents.push(Buffer.from(manifest));
  const digest = createHash('sha256').update(Buffer.concat(contents)).update(process.execPath).update('wrapper-v2-guarded-qa').digest('hex');
  const destination = path.join(hooks, `ship-review-${digest}`);
  const quotedRunner = `'${path.join(destination, 'ship-review-gate.mjs').replaceAll("'", "'\\''")}'`;
  const quotedNode = `'${process.execPath.replaceAll("'", "'\\''")}'`;
  const wrapper = Buffer.from(`#!/bin/sh\nexec ${quotedNode} ${quotedRunner} "$@"\n`);
  if (!fs.existsSync(destination)) {
    const temporary = fs.mkdtempSync(path.join(hooks, '.ship-review-install-'));
    files.forEach((name, index) => fs.writeFileSync(path.join(temporary, name), contents[index], { mode: 0o444 }));
    fs.writeFileSync(path.join(temporary, 'pre-push'), wrapper, { mode: 0o555 });
    fs.renameSync(temporary, destination);
  }
  // Check an existing digest directory before making it executable authority.
  if (!fs.lstatSync(destination).isDirectory() || fs.lstatSync(destination).isSymbolicLink()) throw new Error('Installed digest directory is unsafe.');
  [...files, 'pre-push'].forEach((name, index) => {
    const file = path.join(destination, name);
    if (!fs.lstatSync(file).isFile() || !fs.readFileSync(file).equals([...contents, wrapper][index])) throw new Error('Installed digest contents differ or are symlinks.');
    const expectedMode = name === 'pre-push' ? 0o555 : 0o444;
    if ((fs.lstatSync(file).mode & 0o777) !== expectedMode) throw new Error(`Installed ${name} mode differs from the immutable snapshot contract.`);
  });
  const backup = path.join(hooks, `pre-push.guarded-qa-${Date.now()}-${process.pid}`);
  fs.copyFileSync(hook, backup, fs.constants.COPYFILE_EXCL);
  fs.chmodSync(backup, hookStat.mode & 0o777);
  const replacement = path.join(hooks, `.pre-push-${process.pid}`);
  fs.symlinkSync(path.join(destination, 'pre-push'), replacement);
  if (!fs.lstatSync(hook).isFile() || fs.lstatSync(hook).isSymbolicLink() || fs.readFileSync(hook, 'utf8') !== GUARDED_QA_HOOK) throw new Error('Hook changed while installing.');
  fs.renameSync(replacement, hook);
  console.log(`Installed ${destination}\nRecoverable legacy hook: ${backup}`);
  return { destination, backup };
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { install(process.cwd()); } catch (error) { console.error(error.message); process.exitCode = 1; }
}
