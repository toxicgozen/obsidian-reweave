import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { expect, it } from 'vitest';

function fixture(onTestFinished) {
  const cwd = mkdtempSync(join(tmpdir(), 'reweave-'));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  for (const path of ['package.json', 'package-lock.json', 'manifest.json', 'versions.json', 'scripts']) {
    cpSync(path, join(cwd, path), { recursive: true });
  }
  const read = file => JSON.parse(readFileSync(join(cwd, file), 'utf8'));
  const run = (...args) => execFileSync(process.execPath, args, {
    cwd, encoding: 'utf8', stdio: 'pipe',
    env: { ...process.env, REWEAVE_OBSIDIAN_CLI: process.execPath },
  });
  writeFileSync(join(cwd, 'main.js'), 'first');
  writeFileSync(join(cwd, 'styles.css'), 'body {}');
  return { cwd, read, run };
}

it('syncs patch and minor bumps and rejects mismatched metadata', ({ onTestFinished }) => {
  const { cwd, read, run } = fixture(onTestFinished);
  const { version, minAppVersion } = read('manifest.json');
  const [major, minor, patch] = version.split('.').map(Number);
  for (const [kind, expected] of [
    ['patch', `${major}.${minor}.${patch + 1}`],
    ['minor', `${major}.${minor + 1}.0`],
  ]) {
    run(process.env.npm_execpath, 'version', kind, '--no-git-tag-version');
    run('scripts/version.mjs');
    expect(read('manifest.json').version).toBe(expected);
    expect(read('versions.json')).toMatchObject({ [version]: minAppVersion, [expected]: minAppVersion });
  }

  writeFileSync(join(cwd, 'manifest.json'), JSON.stringify({ ...read('manifest.json'), version }));
  expect(() => run('scripts/version.mjs')).toThrow(/manifest.json/);
  expect(() => run('scripts/install-local.mjs', cwd, '--no-reload')).toThrow(/manifest\.json 的版本/);
}, 30000);

it('allows redeploys but protects an installed build with the same version', ({ onTestFinished }) => {
  const { cwd, read, run } = fixture(onTestFinished);
  const install = () => run('scripts/install-local.mjs', cwd, '--no-reload');
  install();
  install();
  writeFileSync(join(cwd, 'main.js'), 'changed');
  expect(install).toThrow(/版本号/);
  const installed = join('.obsidian', 'plugins', read('manifest.json').id);
  expect(readFileSync(join(cwd, installed, 'main.js'), 'utf8')).toBe('first');
});

it('checks the running plugin after reload', ({ onTestFinished }) => {
  const { cwd, read, run } = fixture(onTestFinished);
  const { version } = read('manifest.json');
  const cli = join(cwd, `vault=${basename(cwd)}`);
  writeFileSync(cli, `
    if (process.argv[2] === 'plugin:reload') require('node:fs').writeFileSync('reloaded', 'yes');
    if (process.argv[2] === 'eval' && require('node:fs').existsSync('reloaded')) {
      console.log('=> reweave-version=' + require('./manifest.json').version);
    }
  `);
  const install = () => run('scripts/install-local.mjs', cwd);
  expect(install()).toContain(`已加载 obsidian-reweave ${version}`);
  writeFileSync(cli, "console.log('=> reweave-version=0.0.0')");
  expect(install).toThrow(/加载的版本为 0.0.0/);
});
