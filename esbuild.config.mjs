import { builtinModules } from 'node:module';
import { build, context } from 'esbuild';

const watch = process.argv.includes('--watch');
const options = {
  entryPoints: ['src/main.ts'],
  outfile: 'main.js',
  bundle: true,
  format: 'cjs',
  target: 'es2020',
  external: ['obsidian', 'electron', '@codemirror/*', '@lezer/*', 'node:*', ...builtinModules],
  minify: !watch,
  sourcemap: watch,
  logLevel: 'info',
};

if (watch) await (await context(options)).watch();
else await build(options);
