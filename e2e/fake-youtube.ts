import type { Page } from '@playwright/test';

// A stand-in for the YouTube IFrame API: no network, no sound, and a handle to end the video.
const FAKE_API = `
window.YT = {
  Player: class {
    constructor(el, opts) {
      this.el = el; this.opts = opts; this.t = Number(new URL(el.src).searchParams.get('start') || 0); this.state = -1;
      window.__fakePlayer = this;
      setTimeout(() => opts.events.onReady && opts.events.onReady(), 30);
    }
    playVideo() { this.state = 1; this.opts.events.onStateChange && this.opts.events.onStateChange({ data: 1 }); }
    pauseVideo() { this.state = 2; this.opts.events.onStateChange && this.opts.events.onStateChange({ data: 2 }); }
    seekTo(s) { this.t = s; }
    getCurrentTime() { return this.t; }
    getDuration() { return 3218; }
    getPlayerState() { return this.state; }
    destroy() { this.el.remove(); }
    end() { this.state = 0; this.opts.events.onStateChange && this.opts.events.onStateChange({ data: 0 }); }
    fail(code) { this.opts.events.onError && this.opts.events.onError({ data: code }); }
  },
};
window.onYouTubeIframeAPIReady && window.onYouTubeIframeAPIReady();
`;

// A 1x1 grey PNG standing in for YouTube thumbnails (no network in tests).
const PIXEL = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
);

export async function useFakeYouTube(page: Page, opts: { realThumbnails?: boolean } = {}): Promise<void> {
  await page.route('https://www.youtube.com/iframe_api', (route) =>
    route.fulfill({ contentType: 'text/javascript', body: FAKE_API }),
  );
  await page.route('https://www.youtube-nocookie.com/**', (route) =>
    route.fulfill({ contentType: 'text/html', body: '<!doctype html><title>fake embed</title>' }),
  );
  if (!opts.realThumbnails) {
    await page.route('https://i.ytimg.com/**', (route) =>
      route.fulfill({ contentType: 'image/png', body: PIXEL }),
    );
  }
}
