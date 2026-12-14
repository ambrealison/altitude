import { expect, test } from '@playwright/test';
import { useFakeYouTube } from './fake-youtube.ts';

// Sync to the private data repository, with the GitHub API stubbed (no real token, no real repo).
// Reproduces the case seen on the iPhone: "vu" is still being sent when the verdict is queued.
test('sends every queued event, including one queued while a send is in flight', async ({ page }) => {
  await useFakeYouTube(page);
  const puts: Array<{ path: string; type: string }> = [];
  await page.route('https://api.github.com/repos/compte/depot-test', (route) =>
    route.fulfill({ json: { private: true, permissions: { push: true } } }),
  );
  await page.route('https://api.github.com/repos/compte/depot-test/contents/**', async (route) => {
    const req = route.request();
    if (req.method() !== 'PUT') return route.fulfill({ status: 404, json: {} });
    const body = JSON.parse(req.postData() ?? '{}') as { content: string };
    const event = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8')) as { type: string };
    // A slow network: the next event is queued while this one is still in flight.
    await new Promise((r) => setTimeout(r, 1500));
    puts.push({ path: new URL(req.url()).pathname, type: event.type });
    return route.fulfill({ status: 201, json: {} });
  });

  await page.goto('./');
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page.getByRole('button', { name: 'Réglages' }).click();
  await page.getByLabel('Dépôt de données (compte/nom)').fill('compte/depot-test');
  await page.getByLabel('Jeton GitHub').fill('github_pat_test');
  await page.getByRole('button', { name: 'Tester la connexion' }).click();
  await expect(page.getByText('Connexion réussie : dépôt privé accessible.')).toBeVisible();
  await page.getByRole('button', { name: 'Retour' }).click();

  await page
    .getByRole('heading', { name: /Kevin Roose/ })
    .first()
    .getByRole('button')
    .click();
  await page.getByRole('button', { name: 'Marquer comme vue' }).click();
  await page.getByRole('button', { name: 'Bullshit' }).click();
  await page.getByRole('button', { name: 'putaclic' }).click();
  await page.getByRole('button', { name: 'Enregistrer' }).click();

  await expect.poll(() => puts.map((p) => p.type).sort(), { timeout: 15_000 }).toEqual(['verdict', 'vu']);
  for (const p of puts)
    expect(p.path).toMatch(/^\/repos\/compte\/depot-test\/contents\/feedback\/events\/.+\.json$/);
  await page.getByRole('button', { name: 'Réglages' }).click();
  await expect(page.getByText(/Tout est synchronisé/)).toBeVisible();
});

test('says when sync is not configured on this device', async ({ page }) => {
  await useFakeYouTube(page);
  await page.goto('./');
  await page.getByRole('button', { name: 'Fermer' }).click();
  await page
    .getByRole('heading', { name: /Kevin Roose/ })
    .first()
    .getByRole('button')
    .click();
  await page.getByRole('button', { name: 'Marquer comme vue' }).click();
  await page.getByRole('button', { name: 'Passer' }).click();
  await page.getByRole('button', { name: 'Réglages' }).click();
  await expect(page.getByText(/la synchronisation n’est pas configurée sur cet appareil/)).toBeVisible();
});
