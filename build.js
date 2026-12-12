import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['client/app.js', 'client/argon.js'],
  outdir: 'dist', bundle: true, minify: true, legalComments: 'inline', target: 'es2022'
});
await copyFile('client/index.html', 'dist/index.html');
