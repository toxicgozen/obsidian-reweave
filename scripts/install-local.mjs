import { execFile } from 'node:child_process';
import { copyFile, mkdir, readFile, stat } from 'node:fs/promises';
import { basename, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const source = fileURLToPath(new URL('../', import.meta.url));
const files = ['manifest.json', 'main.js', 'styles.css'];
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

async function reloadPlugin(vaultPath, pluginId, localConfig) {
  const cli = await resolveObsidianCli(localConfig);
  const vaultName = basename(vaultPath);
  try {
    const { stdout, stderr } = await execFileAsync(
      cli,
      [`vault=${vaultName}`, 'plugin:reload', `id=${pluginId}`],
      { timeout: 10000, windowsHide: true },
    );
    const out = [stdout, stderr].map(s => s?.trim()).filter(Boolean).join(' ');
    console.log(`已触发 Obsidian 重载 (${vaultName} / ${pluginId})${out ? `: ${out}` : ''}`);
    return true;
  } catch (error) {
    const reason = error?.stderr?.trim() || error?.stdout?.trim() || error?.message || String(error);
    console.warn(`已复制文件，但自动重载 Obsidian 失败（请手动在 Obsidian 中重载插件）：${reason}`);
    return false;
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
  const pluginId = manifest?.id || 'obsidian-reweave';

  for (const name of files) {
    const file = await stat(join(source, name)).catch(() => null);
    if (!file?.isFile() || !file.size) {
      throw new Error(`缺少 ${name}，请先运行 npm run build`);
    }
  }

  const localConfig = await readJson(localConfigPath);
  const vault = await resolveVault(positional[0], localConfig, pluginId);
  const target = resolve(vault, '.obsidian', 'plugins', pluginId);

  await mkdir(target, { recursive: true });
  for (const name of files) {
    await copyFile(join(source, name), join(target, name));
  }

  console.log(`已安装 ${pluginId} 到 ${target}`);
  console.log(`已复制 ${files.join(', ')}`);

  if (!noReload) {
    await reloadPlugin(vault, pluginId, localConfig);
  }
}

install().catch(error => {
  console.error('安装失败', error.message);
  process.exitCode = 1;
});
