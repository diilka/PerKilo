import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const entryPoint = resolve(__dirname, '../apps/desktop/src/renderer/editor/cm-entry.mjs');
const outfile = resolve(__dirname, '../apps/desktop/src/renderer/editor/codemirror-bundle.mjs');

await esbuild.build({
  entryPoints: [entryPoint],
  outfile,
  bundle: true,
  format: 'esm',
  platform: 'browser',
  target: ['chrome130'],
  minify: true,
  sourcemap: false,
  legalComments: 'none',
});

console.log(`Built ${outfile}`);
