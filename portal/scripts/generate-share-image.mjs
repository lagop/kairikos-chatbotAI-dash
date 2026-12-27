// =============================================================================
// 26/12/2026 — la imagen de /calculadora al compartirla (1200×630).
//
// Se genera en el equipo de quien la cambia y se compromete el PNG, como los
// iconos (generate-icons.mjs, donde está el porqué de no usar next/og). Usa el
// Chromium que ya instala Playwright para los e2e y las tipografías de
// public/fuentes: no sale a internet.
//
// Regenerar:  node scripts/generate-share-image.mjs
// =============================================================================
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';

const asset = (path) => readFileSync(new URL(`../public/${path}`, import.meta.url)).toString('base64');

const html = `<!doctype html><meta charset="utf-8"><style>
  @font-face { font-family: Manrope; font-weight: 200 800; src: url(data:font/woff2;base64,${asset('fuentes/manrope/normal-200-800-latin.woff2')}); }
  * { margin: 0; box-sizing: border-box; }
  body { width: 1200px; height: 630px; padding: 72px 80px; color: #fff; font-family: Manrope; display: flex; flex-direction: column; justify-content: space-between;
         background: linear-gradient(135deg, #6d3ff2, #0b6f8c); }
  .marca { display: flex; align-items: center; gap: 20px; font-size: 34px; font-weight: 700; }
  .marca img { width: 64px; height: 64px; border-radius: 14px; box-shadow: 0 0 0 2px rgb(255 255 255 / .35); }
  h1 { font-size: 76px; line-height: 1.1; font-weight: 800; letter-spacing: -.02em; text-wrap: balance; }
  p { font-size: 32px; font-weight: 500; }
</style>
<div class="marca"><img src="data:image/png;base64,${asset('icons/icon-192.png')}">Kairikos</div>
<h1>¿Cuánto te cuestan las llamadas que no contestas?</h1>
<p>Tres preguntas y el número, sin dejar tus datos.</p>`;

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(html);
await page.evaluate(() => document.fonts.ready);
await page.screenshot({ path: fileURLToPath(new URL('../public/icons/compartir-calculadora.png', import.meta.url)) });
await browser.close();
console.log('public/icons/compartir-calculadora.png  1200x630');
