// YouTube IFrame Player API, loaded only when the user taps play.
// The iframe is created by us (not by the API) so that its referrer policy is set before
// it loads: YouTube refuses embeds without a Referer header (error 153).

export interface YTPlayer {
  playVideo(): void;
  pauseVideo(): void;
  seekTo(seconds: number, allowSeekAhead: boolean): void;
  getCurrentTime(): number;
  getDuration(): number;
  getPlayerState(): number;
  destroy(): void;
}

interface YTNamespace {
  Player: new (
    el: HTMLIFrameElement,
    opts: {
      host?: string;
      events: {
        onReady?: () => void;
        onStateChange?: (e: { data: number }) => void;
        onError?: (e: { data: number }) => void;
      };
    },
  ) => YTPlayer;
}

declare global {
  interface Window {
    YT?: YTNamespace;
    onYouTubeIframeAPIReady?: () => void;
  }
}

export const STATE_ENDED = 0;
export const STATE_PLAYING = 1;
export const EMBED_HOST = 'https://www.youtube-nocookie.com';

let apiPromise: Promise<YTNamespace> | null = null;

export function loadYouTubeApi(): Promise<YTNamespace> {
  if (window.YT?.Player) return Promise.resolve(window.YT);
  if (!apiPromise) {
    apiPromise = new Promise((resolve, reject) => {
      const previous = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        previous?.();
        if (window.YT) resolve(window.YT);
      };
      const script = document.createElement('script');
      script.src = 'https://www.youtube.com/iframe_api';
      script.async = true;
      script.onerror = () => {
        apiPromise = null;
        reject(new Error('YouTube API unavailable'));
      };
      document.head.append(script);
    });
  }
  return apiPromise;
}

export function createEmbed(videoId: string, startS: number, title: string): HTMLIFrameElement {
  const params = new URLSearchParams({
    playsinline: '1',
    rel: '0',
    enablejsapi: '1',
    origin: window.location.origin,
    start: String(Math.max(0, Math.floor(startS))),
    modestbranding: '1',
  });
  const iframe = document.createElement('iframe');
  iframe.referrerPolicy = 'strict-origin-when-cross-origin';
  iframe.allow = 'autoplay; encrypted-media; picture-in-picture; fullscreen';
  iframe.allowFullscreen = true;
  iframe.title = title;
  iframe.className = 'player-frame';
  iframe.src = `${EMBED_HOST}/embed/${videoId}?${params.toString()}`;
  return iframe;
}

/** Human message for the player's error codes. */
export function playerErrorMessage(code: number): string {
  if (code === 101 || code === 150)
    return 'Cette vidéo ne peut pas être lue dans Altitude : son auteur l’interdit.';
  if (code === 153) return 'YouTube a refusé l’intégration (en-tête Referer manquant).';
  if (code === 100) return 'Cette vidéo n’existe plus ou est devenue privée.';
  return 'Le lecteur YouTube a rencontré une erreur.';
}
