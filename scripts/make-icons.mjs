// Génère les icônes de l'appli (PWA, iOS, favicon) à partir d'un dessin SVG.
// Usage : node scripts/make-icons.mjs   (nécessite Playwright)
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
const require = createRequire(import.meta.url);
const { chromium } = require(process.env.PLAYWRIGHT_PATH ?? 'playwright');

const root = resolve(import.meta.dirname, '..');
const font = readFileSync(resolve(root, 'node_modules/@fontsource/barlow-condensed/files/barlow-condensed-latin-800-normal.woff2')).toString('base64');
const NIGHT = '#0C1B33', BOARD = '#FFC824', CHALK = '#F4F7FB';

// safe = part de l'icône réservée au dessin (icônes « maskable » : 80 % au centre)
const svg = ({ safe = 1, bg = NIGHT, fg = BOARD, bar = CHALK } = {}) => {
  const s = 512 * safe, o = (512 - s) / 2, k = s / 512;
  return `<svg xmlns="http://www.w3.org/2000/svg" width="512" height="512" viewBox="0 0 512 512">
  <rect width="512" height="512" fill="${bg}"/>
  <g transform="translate(${o} ${o}) scale(${k})">
    <text x="256" y="360" text-anchor="middle" font-family="BC" font-weight="800" font-size="400" fill="${fg}">C</text>
    <rect x="96" y="392" width="320" height="34" rx="17" fill="${bar}"/>
  </g></svg>`;
};
const page = (inner, size) => `<!doctype html><html><head><style>
@font-face{font-family:BC;src:url(data:font/woff2;base64,${font}) format('woff2');font-weight:800}
html,body{margin:0;background:transparent}svg{width:${size}px;height:${size}px;display:block}</style></head><body>${inner}</body></html>`;

const out = [
  ['public/icons/icon-192.png', 192, svg()],
  ['public/icons/icon-512.png', 512, svg()],
  ['public/icons/maskable-512.png', 512, svg({ safe: 0.72 })],
  ['public/icons/badge-96.png', 96, svg({ bg: 'transparent', fg: '#FFFFFF', bar: '#FFFFFF' })],
  ['src/app/apple-icon.png', 180, svg({ safe: 0.86 })],
  ['src/app/icon.png', 64, svg()],
];
const b = await chromium.launch();
const p = await b.newPage();
for (const [file, size, s] of out) {
  await p.setViewportSize({ width: size, height: size });
  await p.setContent(page(s, size));
  await p.evaluate(() => document.fonts.ready);
  await p.locator('svg').screenshot({ path: resolve(root, file), omitBackground: true });
  console.log(file, size);
}
await b.close();
