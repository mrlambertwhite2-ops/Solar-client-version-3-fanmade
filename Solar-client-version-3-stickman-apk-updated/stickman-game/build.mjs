// Bundles the game into dist/ as plain files that work from file:// (Android WebView).
// Images are inlined as data URLs so WebGL never sees a cross-origin texture.
import * as esbuild from 'esbuild';
import { mkdirSync, copyFileSync } from 'node:fs';

mkdirSync('dist', { recursive: true });
await esbuild.build({
  entryPoints: ['web/src/main.js'],
  bundle: true,
  minify: true,
  format: 'iife',
  target: ['chrome80', 'safari14'],
  outfile: 'dist/game.js',
  loader: { '.png': 'dataurl', '.mp3': 'dataurl', '.bin': 'binary', '.glb': 'binary' },
  logLevel: 'info',
});
copyFileSync('web/index.html', 'dist/index.html');
copyFileSync('web/style.css', 'dist/style.css');
copyFileSync('web/manifest.json', 'dist/manifest.json');
// launcher icon doubles as the iPhone home-screen icon
copyFileSync('android/app/src/main/res/mipmap-xxxhdpi/ic_launcher.png', 'dist/icon.png');
console.log('built dist/');
