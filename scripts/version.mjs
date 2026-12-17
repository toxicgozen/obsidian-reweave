import { readFile, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';

const root = new URL('../', import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path, root), 'utf8'));
const write = (path, data) => writeFile(new URL(path, root), JSON.stringify(data, null, 2) + '\n');
const { version } = await read('package.json');
const lock = await read('package-lock.json');
export const manifest = await read('manifest.json');
const versions = await read('versions.json');

if (lock.version !== version || lock.packages[''].version !== version) {
  throw new Error('package-lock.json 与 package.json 版本不一致');
}

if (basename(process.argv[1]) === 'version.mjs' && process.argv.includes('--sync')) {
  manifest.version = version;
  versions[version] = manifest.minAppVersion;
  await write('manifest.json', manifest);
  await write('versions.json', versions);
}

if (manifest.version !== version || versions[version] !== manifest.minAppVersion) {
  throw new Error('请核对 manifest.json 的版本和 versions.json 的最低 Obsidian 版本');
}
console.log(`Reweave ${version} (Obsidian >= ${manifest.minAppVersion})`);
