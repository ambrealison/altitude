import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { type Page, test } from '@playwright/test';
import { useFakeYouTube } from './fake-youtube.ts';

// Mobile screenshots for docs/captures (iPhone 15 viewport). Run with: npm run screenshots
test.skip(!process.env.CAPTURES, 'set CAPTURES=1 (npm run screenshots) to write docs/captures');
test.use({ deviceScaleFactor: 2 });

const OUT = join(import.meta.dirname, '../docs/captures');
mkdirSync(OUT, { recursive: true });

async function shot(page: Page, name: string) {
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(OUT, `${name}.png`) });
}

async function open(page: Page) {
  await useFakeYouTube(page, { realThumbnails: true });
  await page.goto('./');
  await page.getByRole('button', { name: 'Fermer' }).click();
}

test('captures', async ({ page }) => {
  await open(page);
  await shot(page, '01-aujourdhui');

  await page.evaluate(() => {
    const h = document.getElementById('g-impact');
    if (h) window.scrollTo(0, h.getBoundingClientRect().top + window.scrollY - 130);
  });
  await shot(page, '02-pilier-impact');

  await page.getByRole('button', { name: 'Ralentir, me recentrer' }).click();
  await page.getByRole('button', { name: 'Intériorité' }).click();
  await page.getByRole('heading', { name: /Combien de temps/ }).scrollIntoViewIfNeeded();
  await shot(page, '03-filtres');
  await page.getByRole('button', { name: 'Effacer les filtres' }).click();

  await page
    .getByRole('heading', { name: /Comte-Sponville\s:\speut-on/ })
    .first()
    .getByRole('button')
    .click();
  await shot(page, '04-video');
  await page.getByRole('button', { name: 'Lire', exact: true }).click();
  await page.locator('[data-player-state="ready"]').waitFor();
  await page.evaluate(() => (window as unknown as { __fakePlayer: { end(): void } }).__fakePlayer.end());
  await page
    .getByLabel(/ce que tu retiens/)
    .fill('Une spiritualité de l’immanence : le silence plutôt que la croyance.');
  await page.getByRole('button', { name: 'Pépite' }).click();
  await shot(page, '05-carte-de-reflexion');
  await page.getByRole('button', { name: 'Enregistrer' }).click();
  await page.getByRole('button', { name: 'Fermer' }).click();

  await page.getByRole('button', { name: 'Carnet' }).click();
  await shot(page, '06-carnet');

  await page.getByRole('button', { name: 'Aujourd’hui' }).click();
  await page.getByRole('button', { name: 'Équilibre' }).click();
  await shot(page, '07-equilibre');
  await page.getByRole('button', { name: 'Retour' }).click();

  await page.getByRole('button', { name: 'Réglages' }).click();
  await shot(page, '08-reglages');
  await page.getByRole('button', { name: 'Sombre' }).click();
  await page.getByRole('button', { name: 'Retour' }).click();
  await page.evaluate(() => window.scrollTo(0, 0));
  await shot(page, '09-sombre');
  await page.evaluate(() => window.scrollTo(0, 420));
  await shot(page, '10-sombre-cartes');
});
