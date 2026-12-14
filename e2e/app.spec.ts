import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from '@playwright/test';
import { useFakeYouTube } from './fake-youtube.ts';

const edition = JSON.parse(readFileSync(join(import.meta.dirname, '../data/latest.json'), 'utf8'));
const ids: string[] = edition.videos.map((v: { id: string }) => v.id);

test.beforeEach(async ({ page }) => {
  await useFakeYouTube(page);
});

// Titles use a no-break space before ":" (French typography): match any whitespace.
const COMTE = /Comte-Sponville\s:\speut-on/;

test('shows the edition, with a visible end and no popularity numbers', async ({ page }) => {
  await page.goto('./');
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Édition du lundi 14 décembre');
  await expect(page.getByText(`${ids.length} propositions, prochaine édition jeudi 17`)).toBeVisible();
  await expect(page.getByRole('heading', { name: /les 3 pistes/ })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Le joker' })).toBeVisible();
  await expect(page.getByText('C’est tout pour cette édition.')).toBeVisible();
  const text = (await page.locator('body').innerText()).toLowerCase();
  for (const word of ['vues', 'abonnés', 'likes', 'j’aime', 'commentaires']) expect(text).not.toContain(word);
  await expect(page.locator('iframe')).toHaveCount(0);
});

test('filters by envie, time, pillar and category', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('button', { name: 'Juste écouter' }).click();
  const cards = page.locator('article.card');
  const n = await cards.count();
  expect(n).toBeGreaterThan(3);
  for (let i = 0; i < n; i++)
    await expect(cards.nth(i).locator('.tag', { hasText: 'Juste écouter' })).toBeVisible();
  await page.getByRole('button', { name: 'Juste écouter' }).click();

  await page.getByRole('button', { name: '20 min' }).click();
  await expect(cards).toHaveCount(1);
  await expect(cards.first()).toContainText('23 min');
  await page.getByRole('button', { name: '20 min' }).click();

  await expect(page.getByRole('button', { name: /^Sagesse/ })).toHaveCount(0);
  await page.getByRole('button', { name: 'Intériorité' }).click();
  await expect(page.getByRole('button', { name: /^Sagesse/ })).toContainText('2');
  await page.getByRole('button', { name: /^Sagesse/ }).click();
  await expect(cards).toHaveCount(2);
  await page.getByRole('button', { name: 'Effacer les filtres' }).click();
  await expect(page.getByRole('heading', { name: /les 3 pistes/ })).toBeVisible();
});

test('plays only on tap, removes the player at the end and shows the reflection card', async ({ page }) => {
  await page.goto('./');
  await page
    .getByRole('heading', { name: /Alexandre Bompard/ })
    .first()
    .getByRole('button')
    .click();
  await expect(page.locator('iframe')).toHaveCount(0);
  await page.getByRole('button', { name: 'Lire', exact: true }).click();
  const frame = page.locator('iframe.player-frame');
  await expect(frame).toHaveAttribute('src', /^https:\/\/www\.youtube-nocookie\.com\/embed\/Pi-lW1DWd3s\?/);
  await expect(frame).toHaveAttribute('src', /playsinline=1/);
  await expect(frame).toHaveAttribute('src', /rel=0/);
  await expect(frame).toHaveAttribute('src', /enablejsapi=1/);
  expect(await frame.evaluate((f: HTMLIFrameElement) => f.referrerPolicy)).toBe(
    'strict-origin-when-cross-origin',
  );
  await expect(page.locator('[data-player-state="ready"]')).toBeVisible();

  await page.evaluate(() => (window as unknown as { __fakePlayer: { end(): void } }).__fakePlayer.end());
  await expect(page.locator('iframe')).toHaveCount(0);
  await expect(page.getByText('Vidéo terminée')).toBeVisible();
  await page.getByLabel(/ce que tu retiens/).fill('Les données clients pilotent la marque propre.');
  await page.getByRole('button', { name: 'Bullshit' }).click();
  await page.getByRole('button', { name: 'putaclic' }).click();
  await page.getByLabel('Idée pour Altera').check();
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await expect(page.getByText('C’est noté dans ton carnet.')).toBeVisible();

  await expect(page.locator('article.card').filter({ hasText: 'Alexandre Bompard' }).first()).toContainText(
    'Vu',
  );
  await page.getByRole('button', { name: 'Carnet' }).click();
  await expect(page.getByText('Les données clients pilotent la marque propre.')).toBeVisible();
  await page.getByRole('button', { name: 'Idées pour Altera' }).click();
  await expect(page.getByText(/Bullshit · Idée pour Altera/)).toBeVisible();
});

test('resumes where the user stopped', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('heading', { name: COMTE }).first().getByRole('button').click();
  await page.getByRole('button', { name: 'Lire', exact: true }).click();
  await expect(page.locator('[data-player-state="ready"]')).toBeVisible();
  await page.evaluate(() => {
    (window as unknown as { __fakePlayer: { t: number } }).__fakePlayer.t = 600;
  });
  await page.getByRole('button', { name: 'Retour' }).click();
  await expect(
    page.locator('article.card').filter({ hasText: 'peut-on être spirituel' }).first(),
  ).toContainText('En cours');
  await page.waitForTimeout(400);
  await page.reload();
  await page.getByRole('heading', { name: COMTE }).first().getByRole('button').click();
  await page.getByRole('button', { name: 'Reprendre à 10:00' }).click();
  await expect(page.locator('iframe.player-frame')).toHaveAttribute('src', /start=600/);
});

test('chapters seek inside the player', async ({ page }) => {
  await page.goto('./');
  await page.getByRole('heading', { name: COMTE }).first().getByRole('button').click();
  await page.locator('ol.chapters button').nth(2).click();
  await expect(page.locator('iframe.player-frame')).toHaveAttribute('src', /start=230/);
});

test('keeps and dismisses videos from the card menu', async ({ page }) => {
  await page.goto('./');
  const card = page.locator('article.card').filter({ hasText: 'Kevin Roose' }).first();
  await card.getByRole('button', { name: 'Plus d’actions' }).click();
  await card.getByRole('button', { name: 'Garder', exact: true }).click();
  await expect(page.getByText('Gardée pour plus tard.')).toBeVisible();
  await page.getByRole('button', { name: 'Gardées' }).click();
  await expect(page.locator('article.card')).toHaveCount(1);
  await page.getByRole('button', { name: 'Aujourd’hui' }).click();

  const target = page.locator('article.card').filter({ hasText: 'Faunalytics' }).first();
  await target.getByRole('button', { name: 'Plus d’actions' }).click();
  await target.getByRole('button', { name: 'Pas pour moi' }).click();
  await target.getByRole('button', { name: 'hors sujet' }).click();
  await expect(page.locator('article.card').filter({ hasText: 'Faunalytics' })).toHaveCount(0);
  await expect(page.getByText(/vidéo écartée\s:\sles revoir/)).toBeVisible();
});

test('shows thumbnails with their duration, and only the edition after a video', async ({ page }) => {
  await page.goto('./');
  const first = page.locator('article.card').first();
  await expect(first.locator('.thumb .duration')).toHaveText(/^\d{1,2}:\d{2}(:\d{2})?$/);
  await page.getByRole('heading', { name: COMTE }).first().getByRole('button').click();
  await expect(page.getByRole('heading', { name: 'Dans cette édition' })).toBeVisible();
  const ids = new Set(edition.videos.map((v: { id: string }) => v.id));
  const srcs = await page
    .locator('.watch-body .card .thumb img')
    .evaluateAll((imgs) => imgs.map((i) => (i as HTMLImageElement).src));
  expect(srcs.length).toBeGreaterThan(0);
  for (const src of srcs) expect(ids.has(/\/vi\/([^/]+)\//.exec(src)?.[1] ?? '')).toBe(true);
});

test('says "Tu as tout vu" when everything is seen or dismissed (import)', async ({ page }) => {
  await page.goto('./');
  const videos = Object.fromEntries(
    ids.map((id, i) => [
      id,
      { status: i % 3 ? 'vu' : 'ecarte', position_s: 0, updated: '2026-12-14T10:00:00Z' },
    ]),
  );
  const file = JSON.stringify({ app: 'altitude', exported: '2026-12-14T10:00:00Z', state: { videos } });
  await page.getByRole('button', { name: 'Réglages' }).click();
  await page
    .locator('input[type=file]')
    .setInputFiles({ name: 'a.json', mimeType: 'application/json', buffer: Buffer.from(file) });
  await expect(page.getByText('Données importées.')).toBeVisible();
  await page.getByRole('button', { name: 'Retour' }).click();
  await expect(page.getByRole('heading', { name: 'Tu as tout vu.' })).toBeVisible();
  await expect(page.getByText('Prochaine édition jeudi 17 décembre.')).toBeVisible();
});

test('is installable: manifest, icons, iOS meta, CSP and referrer policy', async ({ page, request }) => {
  await page.goto('./');
  const manifest = await (await request.get('manifest.webmanifest')).json();
  expect(manifest.display).toBe('standalone');
  expect(manifest.start_url).toBe('/altitude/');
  expect(manifest.icons.map((i: { sizes: string }) => i.sizes)).toEqual(
    expect.arrayContaining(['192x192', '512x512']),
  );
  expect(manifest.icons.some((i: { purpose: string }) => i.purpose === 'maskable')).toBe(true);
  for (const icon of [
    'icons/apple-touch-icon-180.png',
    'icons/icon-192.png',
    'icons/icon-512.png',
    'icons/icon-maskable-512.png',
  ]) {
    expect((await request.get(icon)).status()).toBe(200);
  }
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute('href', /180/);
  await expect(page.locator('meta[name="apple-mobile-web-app-capable"]')).toHaveAttribute('content', 'yes');
  await expect(page.locator('meta[name="apple-mobile-web-app-status-bar-style"]')).toHaveAttribute(
    'content',
    'default',
  );
  await expect(page.locator('meta[name="referrer"]')).toHaveAttribute(
    'content',
    'strict-origin-when-cross-origin',
  );
  const csp = await page.locator('meta[http-equiv="Content-Security-Policy"]').getAttribute('content');
  expect(csp).toContain('frame-src https://www.youtube-nocookie.com https://www.youtube.com');
  expect(csp).toContain("connect-src 'self' https://api.github.com");
  expect(csp).toContain("script-src 'self' https://www.youtube.com");
  await expect(page.locator('meta[name="viewport"]')).toHaveAttribute('content', /viewport-fit=cover/);
});

test('opens offline once the service worker is installed', async ({ page, context }) => {
  await page.goto('./');
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
  await context.setOffline(true);
  await page.reload();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('Édition du lundi 14 décembre');
  await expect(page.locator('article.card').first()).toBeVisible();
  await context.setOffline(false);
});
