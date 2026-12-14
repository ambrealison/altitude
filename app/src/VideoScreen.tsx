import { useEffect, useRef, useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import { categoryLabel, envieLabel, pilierLabel } from './config.ts';
import { datePlain, duration, metaLine, typo } from './format.ts';
import { IconBack, IconHeadphones, IconPlay, IconShare } from './icons.tsx';
import { Landscape } from './Landscape.tsx';
import { closeOverlay, showToast } from './nav.ts';
import {
  createEmbed,
  EMBED_HOST,
  loadYouTubeApi,
  playerErrorMessage,
  STATE_ENDED,
  STATE_PLAYING,
  type YTPlayer,
} from './player.ts';
import { Reflection } from './Reflection.tsx';
import { getState, logWatch, markSeen, queueEvent, savePosition, useAppState } from './store.ts';

type Phase = 'facade' | 'loading' | 'ready' | 'ended' | 'error';
const TICK_MS = 15_000;

export function VideoScreen({ video, start }: { video: Video; start?: 'debut' | 'passage' }) {
  useAppState();
  const saved = getState().videos[video.id];
  const resumeAt =
    saved && saved.status !== 'vu' && saved.position_s > 30 && saved.position_s < video.duree_s * 0.95
      ? saved.position_s
      : 0;
  const passage = video.meilleur_passage;
  const [phase, setPhase] = useState<Phase>(video.integrable ? 'facade' : 'error');
  const [errorCode, setErrorCode] = useState<number | null>(video.integrable ? null : 150);
  const [apiMissing, setApiMissing] = useState(false);
  const holder = useRef<HTMLDivElement>(null);
  const player = useRef<YTPlayer | null>(null);
  const iframe = useRef<HTMLIFrameElement | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | undefined>(undefined);
  const playingSince = useRef<number | null>(null);
  const watched = useRef(0);
  const lastPosition = useRef(resumeAt);

  const accumulate = () => {
    if (playingSince.current === null) return;
    const seconds = Math.min((Date.now() - playingSince.current) / 1000, TICK_MS / 1000 + 5);
    playingSince.current = Date.now();
    watched.current += seconds;
    logWatch(video.pilier, Math.round(seconds));
  };

  const tick = () => {
    const p = player.current;
    if (!p) return;
    try {
      const t = p.getCurrentTime();
      const d = p.getDuration() || video.duree_s;
      lastPosition.current = t;
      accumulate();
      savePosition(video, t);
      if (t / d >= 0.8) markSeen(video);
    } catch {
      // The player may be gone already.
    }
  };

  const teardown = () => {
    clearInterval(timer.current);
    try {
      player.current?.destroy();
    } catch {
      // ignore
    }
    player.current = null;
    iframe.current?.remove();
    iframe.current = null;
  };

  const onEnded = () => {
    accumulate();
    playingSince.current = null;
    // Remove the iframe at once, before YouTube can show its end screen suggestions.
    teardown();
    markSeen(video);
    savePosition(video, 0);
    setPhase('ended');
  };

  const begin = async (from: number) => {
    if (player.current) {
      player.current.seekTo(from, true);
      player.current.playVideo();
      return;
    }
    const el = createEmbed(video.id, from, video.titre_sobre);
    iframe.current = el;
    holder.current?.append(el);
    setPhase('loading');
    try {
      const YT = await loadYouTubeApi();
      if (!iframe.current) return;
      player.current = new YT.Player(el, {
        host: EMBED_HOST,
        events: {
          onReady: () => {
            setPhase('ready');
            player.current?.playVideo();
          },
          onStateChange: (e) => {
            if (e.data === STATE_PLAYING) {
              if (playingSince.current === null) playingSince.current = Date.now();
            } else {
              accumulate();
              playingSince.current = null;
            }
            if (e.data === STATE_ENDED) onEnded();
          },
          onError: (e) => {
            teardown();
            setErrorCode(e.data);
            setPhase('error');
          },
        },
      });
      timer.current = setInterval(tick, TICK_MS);
    } catch {
      // Without the API the embed still plays, but progress and the end card are unavailable.
      setApiMissing(true);
      setPhase('ready');
    }
  };

  useEffect(
    () => () => {
      tick();
      accumulate();
      teardown();
      if (watched.current >= 60) {
        queueEvent(video, {
          type: 'progression',
          position_s: Math.floor(lastPosition.current),
          regarde_s: Math.round(watched.current),
        });
      }
    },
    [],
  );

  const share = async () => {
    try {
      if (navigator.share) await navigator.share({ title: video.titre_sobre, url: video.url });
      else {
        await navigator.clipboard.writeText(video.url);
        showToast({ message: 'Lien copié.' });
      }
    } catch {
      // Share sheet dismissed.
    }
  };

  const playFrom = start === 'passage' && passage ? passage.debut_s : resumeAt;
  const playLabel =
    start === 'passage' && passage
      ? 'Lire le meilleur passage'
      : resumeAt > 0
        ? `Reprendre à ${formatTimestamp(resumeAt)}`
        : 'Lire';
  const listenFirst = video.envies.includes('ecouter') && video.podcast_url;

  return (
    <div class={`overlay p-${video.pilier}`} role="dialog" aria-modal="true" aria-labelledby="video-title">
      <main class="screen">
        <div class="topbar">
          <button type="button" class="back" onClick={closeOverlay}>
            <IconBack size={20} /> Retour
          </button>
        </div>

        {phase === 'ended' ? (
          <Reflection
            video={video}
            onDone={(didSave) => {
              closeOverlay();
              if (didSave) showToast({ message: 'C’est noté dans ton carnet.' });
            }}
          />
        ) : phase === 'error' ? (
          <div class="player-error" role="alert" data-player-state="error" data-error={errorCode ?? ''}>
            <p style={{ marginTop: 0 }}>{playerErrorMessage(errorCode ?? 0)}</p>
            <a class="btn" href={video.url} target="_blank" rel="noopener noreferrer">
              Ouvrir dans YouTube
            </a>
            <p class="hint">Attention, l’algorithme t’y attend.</p>
          </div>
        ) : (
          <>
            <div class="player" ref={holder} data-player-state={phase} hidden={phase === 'facade'} />
            {phase === 'facade' && (
              <div class="facade">
                <Landscape seed={video.id} />
                <div>
                  <span class="kicker">
                    {pilierLabel(video.pilier, true)} · {categoryLabel(video.pilier, video.categorie, true)}
                  </span>
                  <p class="facade-title">
                    {metaLine([video.chaine, duration(video.duree_s)])}
                    {start === 'passage' && passage
                      ? `, meilleur passage de ${formatTimestamp(passage.debut_s)} à ${formatTimestamp(passage.fin_s)}`
                      : ''}
                  </p>
                </div>
                <button type="button" class="play" onClick={() => void begin(playFrom)}>
                  <IconPlay size={20} /> {playLabel}
                </button>
              </div>
            )}
            {apiMissing && (
              <p class="hint">
                Le suivi de lecture est indisponible : la vidéo se lit, mais la progression ne sera pas
                enregistrée.
              </p>
            )}
          </>
        )}

        {phase !== 'ended' && (
          <>
            <h1 id="video-title" style={{ marginTop: '20px', fontSize: '27px' }}>
              {typo(video.titre_sobre)}
            </h1>
            <p class="original">{video.titre_original}</p>
            <p class="meta">
              {metaLine([
                video.chaine,
                duration(video.duree_s),
                video.langue.toUpperCase(),
                `publiée le ${datePlain(`${video.publiee_le}T12:00:00`)}`,
              ])}
            </p>
            <div class="tags">
              {video.envies.map((e) => (
                <span class="tag" key={e}>
                  {envieLabel(e)}
                </span>
              ))}
              {video.intense && <span class="tag intense">Contenu éprouvant</span>}
            </div>
            {video.note && <p class="note">{typo(video.note)}</p>}
            {video.pour_altera && (
              <p class="altera">
                <strong>Pour Altera :</strong> {typo(video.pour_altera)}
              </p>
            )}

            <div class="section stack">
              {listenFirst && (
                <>
                  <a class="btn primary" href={video.podcast_url!} target="_blank" rel="noopener noreferrer">
                    <IconHeadphones size={20} /> Écouter en podcast
                  </a>
                  <p class="hint" style={{ marginTop: 0 }}>
                    Sur iPhone, une vidéo intégrée s’arrête quand l’écran se verrouille : pour écouter en
                    marchant, le podcast est plus sûr.
                  </p>
                </>
              )}
              {phase !== 'error' && (resumeAt > 0 || (start === 'passage' && passage)) && (
                <button type="button" class="btn" onClick={() => void begin(0)}>
                  Commencer au début
                </button>
              )}
              {phase !== 'error' && passage && !(start === 'passage' && phase === 'facade') && (
                <button type="button" class="btn" onClick={() => void begin(passage.debut_s)}>
                  Commencer au meilleur passage ({formatTimestamp(passage.debut_s)} à{' '}
                  {formatTimestamp(passage.fin_s)})
                </button>
              )}
              {!listenFirst && video.podcast_url && (
                <a class="btn" href={video.podcast_url} target="_blank" rel="noopener noreferrer">
                  <IconHeadphones size={20} /> Écouter en podcast
                </a>
              )}
              <button type="button" class="btn" onClick={() => void share()}>
                <IconShare size={20} /> Partager
              </button>
              {phase !== 'error' && (
                <a class="btn" href={video.url} target="_blank" rel="noopener noreferrer">
                  Ouvrir dans YouTube
                </a>
              )}
              {phase !== 'error' && (
                <p class="hint" style={{ marginTop: 0 }}>
                  Attention, l’algorithme t’y attend.
                </p>
              )}
              <button
                type="button"
                class="btn quiet"
                onClick={() => {
                  accumulate();
                  teardown();
                  markSeen(video);
                  setPhase('ended');
                }}
              >
                Marquer comme vue
              </button>
            </div>

            {video.chapitres.length > 0 && phase !== 'error' && (
              <section class="section" aria-labelledby="chapitres">
                <h2 class="section-title" id="chapitres">
                  Chapitres
                </h2>
                <ol class="chapters">
                  {video.chapitres.map((c) => (
                    <li key={c.debut_s}>
                      <button type="button" onClick={() => void begin(c.debut_s)}>
                        <time>{formatTimestamp(c.debut_s)}</time>
                        <span>{c.titre}</span>
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            )}
          </>
        )}
      </main>
    </div>
  );
}
