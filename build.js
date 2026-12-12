import { build } from 'esbuild';
import { copyFile, mkdir } from 'node:fs/promises';

await mkdir('dist', { recursive: true });
await build({
  entryPoints: ['client/app.js', 'client/argon.js'],
  outdir: 'dist', bundle: true, minify: true, legalComments: 'inline', target: 'es2022'
});
await copyFile('client/index.html', 'dist/index.html');

await mkdir('dist/icons', { recursive: true });
for (const file of ['fin.webmanifest', 'icons/fin.svg', 'icons/apple-touch-icon.png', 'icons/fin-192.png', 'icons/fin-512.png']) {
  await copyFile('client/' + file, 'dist/' + file);
}
