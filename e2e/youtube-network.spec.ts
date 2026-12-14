import { expect, test } from '@playwright/test';

// Real YouTube embed (network, audio muted by the launch flag): checks there is no error 153.
// Opt-in because it depends on YouTube: E2E_NETWORK=1 npm run test:e2e
test.skip(!process.env.E2E_NETWORK, 'set E2E_NETWORK=1 to run against the real YouTube player');

test('the real embed loads without error 153', async ({ page }) => {
  await page.goto('./');
  await page
    .getByRole('heading', { name: /Comte-Sponville : peut-on/ })
    .first()
    .getByRole('button')
    .click();
  await page.getByRole('button', { name: 'Lire', exact: true }).click();
  await expect(page.locator('[data-player-state="ready"]')).toBeVisible({ timeout: 20_000 });
  await expect(page.locator('[data-player-state="error"]')).toHaveCount(0);
  // The real API (not a stub) is loaded and the embed comes from youtube-nocookie.com.
  expect(await page.evaluate(() => (window as unknown as { YT?: { loaded?: number } }).YT?.loaded)).toBe(1);
  await expect(page.locator('iframe.player-frame')).toHaveAttribute(
    'src',
    /youtube-nocookie\.com\/embed\/-6ul7qHkICQ/,
  );
  // Pause right away: nothing needs to play for this check.
  await page.evaluate(() => {
    const frame = document.querySelector('iframe.player-frame') as HTMLIFrameElement | null;
    frame?.contentWindow?.postMessage(
      JSON.stringify({ event: 'command', func: 'pauseVideo', args: [] }),
      '*',
    );
  });
});
