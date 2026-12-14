// Render the SVG icons to the PNG sizes iOS and the web manifest need (uses Playwright's Chromium).
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { chromium } from '@playwright/test';

const DIR = join(import.meta.dirname, '../app/public/icons');
const jobs = [
  { svg: 'icon.svg', out: 'apple-touch-icon-180.png', size: 180 },
  { svg: 'icon.svg', out: 'icon-192.png', size: 192 },
  { svg: 'icon.svg', out: 'icon-512.png', size: 512 },
  { svg: 'icon-maskable.svg', out: 'icon-maskable-512.png', size: 512 },
  { svg: 'icon.svg', out: 'icon-60.png', size: 60 },
];

const browser = await chromium.launch();
const page = await browser.newPage({ deviceScaleFactor: 1 });
for (const job of jobs) {
  const svg = readFileSync(join(DIR, job.svg), 'utf8');
  await page.setViewportSize({ width: job.size, height: job.size });
  await page.setContent(
    `<html><body style="margin:0"><div style="width:${job.size}px;height:${job.size}px">${svg.replace('<svg ', `<svg width="${job.size}" height="${job.size}" `)}</div></body></html>`,
  );
  await page.screenshot({ path: join(DIR, job.out), omitBackground: false });
  console.log(job.out);
}
await browser.close();
