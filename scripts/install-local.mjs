import { copyFile, mkdir, stat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const source = fileURLToPath(new URL('../', import.meta.url));
const files = ['manifest.json', 'main.js', 'styles.css'];

async function install(vault) {
  if (!vault?.trim() || process.argv.length !== 3) throw new Error('用法 npm run install:vault -- "<vault 根路径>"');
  if (!(await stat(vault)).isDirectory()) throw new Error('请选择 vault 根目录');
  for (const name of files) {
    const file = await stat(join(source, name)).catch(() => null);
    if (!file?.isFile() || !file.size) throw new Error('缺少 ' + name + '，请先运行 npm run build');
  }
  const target = resolve(vault, '.obsidian', 'plugins', 'obsidian-reweave');
  await mkdir(target, { recursive: true });
  for (const name of files) await copyFile(join(source, name), join(target, name));
  console.log('已安装 Reweave 到 ' + target);
  console.log('已复制 ' + files.join(', '));
  console.log('在 Obsidian 设置 → 第三方插件中启用或重新加载 Reweave，然后运行 Open review sidebar。');
}

install(process.argv[2]).catch(error => {
  console.error('安装失败', error.message);
  process.exitCode = 1;
});
