import { readFile, writeFile } from 'node:fs/promises';

const read = async path => JSON.parse(await readFile(path, 'utf8'));
const write = (path, data) => writeFile(path, JSON.stringify(data, null, 2) + '\n');
const { version } = await read('package.json');
const lock = await read('package-lock.json');
const manifest = await read('manifest.json');
const versions = await read('versions.json');

if (lock.version !== version || lock.packages[''].version !== version) {
  throw new Error('package-lock.json 与 package.json 版本不一致');
}

if (process.argv.includes('--sync')) {
  manifest.version = version;
  versions[version] = manifest.minAppVersion;
  await write('manifest.json', manifest);
  await write('versions.json', versions);
}

if (manifest.version !== version || versions[version] !== manifest.minAppVersion) {
  throw new Error('请核对 manifest.json 的版本和 versions.json 的最低 Obsidian 版本');
}
console.log(`Reweave ${version} (Obsidian >= ${manifest.minAppVersion})`);
