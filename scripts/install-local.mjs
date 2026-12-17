import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));
const files = ['main.js', 'styles.css', 'manifest.json'];
const localConfigPath = join(source, '.reweave-local.json');

async function exists(p) {
  return Boolean(await stat(p).catch(() => null));
}

async function isDir(p) {
  return Boolean((await stat(p).catch(() => null))?.isDirectory());
}

async function readJson(p) {
  try {
    return JSON.parse(await readFile(p, 'utf8'));
  } catch {
    return null;
  }
}

function obsidianConfigPath() {
  if (process.platform === 'win32' && process.env.APPDATA) {
    return join(process.env.APPDATA, 'obsidian', 'obsidian.json');
  }
  if (process.platform === 'darwin' && process.env.HOME) {
    return join(process.env.HOME, 'Library', 'Application Support', 'obsidian', 'obsidian.json');
  }
  if (process.env.XDG_CONFIG_HOME) {
    return join(process.env.XDG_CONFIG_HOME, 'obsidian', 'obsidian.json');
  }
  return process.env.HOME ? join(process.env.HOME, '.config', 'obsidian', 'obsidian.json') : null;
}

async function detectVaultFromObsidian(pluginId) {
  const cfgPath = obsidianConfigPath();
  if (!cfgPath) return null;
  const cfg = await readJson(cfgPath);
  const vaults = Object.values(cfg?.vaults ?? {}).filter(v => typeof v?.path === 'string');
  const candidates = [];
  for (const v of vaults) {
    if (await exists(join(v.path, '.obsidian', 'plugins', pluginId))) {
      candidates.push(v);
    }
  }
  const openMatch = candidates.find(v => v.open);
  if (openMatch) return openMatch.path;
  if (candidates.length === 1) return candidates[0].path;
  return null;
}

async function resolveVault(argVault, localConfig, pluginId) {
  const vault = argVault?.trim()
    || process.env.REWEAVE_VAULT?.trim()
    || localConfig?.vault?.trim()
    || await detectVaultFromObsidian(pluginId);
  if (!vault) {
    throw new Error('未找到目标 Vault，请传入路径：npm run install:vault -- "<vault 根路径>"，或在 .reweave-local.json 中配置 vault');
  }
  if (!(await isDir(vault))) {
    throw new Error(`Vault 路径不存在或不是目录：${vault}`);
  }
  return resolve(vault);
}

async function resolveObsidianCli(localConfig) {
  const candidates = [
    process.env.REWEAVE_OBSIDIAN_CLI?.trim(),
    localConfig?.obsidianCli?.trim(),
  ].filter(Boolean);

  if (process.platform === 'win32') {
    if (process.env.LOCALAPPDATA) {
      candidates.push(join(process.env.LOCALAPPDATA, 'Programs', 'Obsidian', 'Obsidian.com'));
      candidates.push(join(process.env.LOCALAPPDATA, 'Obsidian', 'Obsidian.com'));
    }
    candidates.push('C:\\Program Files\\Obsidian\\Obsidian.com');
  } else if (process.platform === 'darwin') {
    candidates.push('/Applications/Obsidian.app/Contents/MacOS/obsidian');
  }

  for (const candidate of candidates) {
    if (await exists(candidate)) return candidate;
  }
  return 'obsidian';
}

async function reloadPlugin(vaultPath, pluginId, version, localConfig) {
  const cli = await resolveObsidianCli(localConfig);
  const invoke = (...args) => execFileAsync(cli, [`vault=${basename(vaultPath)}`, ...args], {
    timeout: 10000, windowsHide: true,
  });

  await invoke('plugin:reload', `id=${pluginId}`);
  const code = `'reweave-version=' + app.plugins.getPlugin(${JSON.stringify(pluginId)})?.manifest.version`;
  const { stdout } = await invoke('eval', `code=${code}`);
  const loaded = stdout.match(/reweave-version=([\w.-]+)/)?.[1];
  if (loaded !== version) {
    throw new Error(`已复制 ${version}，Obsidian 加载的版本为 ${loaded ?? '未知'}`);
  }
  console.log(`Obsidian 已加载 ${pluginId} ${loaded}`);
}

async function checkInstalledVersion(target, version) {
  const previous = await readJson(join(target, 'manifest.json'));
  if (previous?.version !== version) return;
  for (const name of files) {
    const installed = join(target, name);
    if (!await exists(installed)) continue;
    const next = await readFile(join(source, name));
    if (!next.equals(await readFile(installed))) {
      throw new Error(`${name} 已变化，版本号仍为 ${version}。请先核对已安装内容并按 patch 或 minor 升版。`);
    }
  }
}

async function install() {
  const args = process.argv.slice(2);
  const noReload = args.includes('--no-reload');
  const positional = args.filter(a => !a.startsWith('--'));
  if (positional.length > 1) {
    throw new Error('用法：npm run install:vault -- ["<vault 根路径>"] [--no-reload]');
  }

  const manifest = await readJson(join(source, 'manifest.json'));
  const { id: pluginId, version } = manifest;

  for (const name of files) {
    const file = await stat(join(source, name)).catch(() => null);
    if (!file?.isFile() || !file.size) {
      throw new Error(`缺少 ${name}，请先运行 npm run build`);
    }
  }

  const localConfig = await readJson(localConfigPath);
  const vault = await resolveVault(positional[0], localConfig, pluginId);
  const target = resolve(vault, '.obsidian', 'plugins', pluginId);

  await checkInstalledVersion(target, version);
  await mkdir(target, { recursive: true });
  for (const name of files) {
    await copyFile(join(source, name), join(target, name));
  }

  console.log(`已安装 ${pluginId} ${version} 到 ${target}`);
  console.log(`已复制 ${files.join(', ')}`);

  if (!noReload) {
    await reloadPlugin(vault, pluginId, version, localConfig);
  }
}

install().catch(error => {
  console.error('安装失败', error.message);
  process.exitCode = 1;
});
