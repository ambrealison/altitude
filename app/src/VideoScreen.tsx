import { useEffect, useRef, useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import { Card } from './Card.tsx';
import { categoryLabel, envieLabel, pilierLabel } from './config.ts';
import { datePlain, duration, metaLine, typo } from './format.ts';
import { IconBack, IconHeadphones, IconKept, IconPlay, IconShare } from './icons.tsx';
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
import {
  getState,
  isKept,
  logWatch,
  markSeen,
  queueEvent,
  savePosition,
  toggleKept,
  useAppState,
} from './store.ts';
import { Avatar, Thumb } from './Thumb.tsx';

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
  const kept = isKept(video.id);
  const app = getState();
  const statusOf = (id: string) => app.videos[id]?.status ?? 'nouveau';
  // "Dans cette édition": the rest of the edition only, never anything else. Same pillar first.
  const upNext = (app.edition?.videos ?? [])
    .filter((v) => v.id !== video.id && statusOf(v.id) !== 'ecarte' && statusOf(v.id) !== 'vu')
    .sort(
      (a, b) => Number(b.pilier === video.pilier) - Number(a.pilier === video.pilier) || b.score - a.score,
    )
    .slice(0, 8);

  const onKeep = () => {
    const evicted = toggleKept(video);
    if (evicted) showToast({ message: `Gardées pleines : « ${evicted.titre_sobre} » en est sortie.` });
  };

  return (
    <div
      class={`overlay watch p-${video.pilier}`}
      role="dialog"
      aria-modal="true"
      aria-labelledby="video-title"
    >
      <div class="watch-bar">
        <button type="button" class="back" onClick={closeOverlay}>
          <IconBack size={20} /> Retour
        </button>
      </div>

      <div class="watch-player">
        {phase === 'ended' ? (
          <div class="screen-inner">
            <Reflection
              video={video}
              onDone={(didSave) => {
                closeOverlay();
                if (didSave) showToast({ message: 'C’est noté dans ton carnet.' });
              }}
            />
          </div>
        ) : phase === 'error' ? (
          <div class="player-error" role="alert" data-player-state="error" data-error={errorCode ?? ''}>
            <p style={{ marginTop: 0 }}>{playerErrorMessage(errorCode ?? 0)}</p>
            <a class="btn primary" href={video.url} target="_blank" rel="noopener noreferrer">
              Ouvrir dans YouTube
            </a>
            <p class="hint">Attention, l’algorithme t’y attend.</p>
          </div>
        ) : (
          <>
            <div class="player" ref={holder} data-player-state={phase} hidden={phase === 'facade'} />
            {phase === 'facade' && (
              <div class="facade">
                <Thumb video={video} />
                <button type="button" class="play" onClick={() => void begin(playFrom)}>
                  <IconPlay size={22} /> {playLabel}
                </button>
              </div>
            )}
          </>
        )}
      </div>

      {phase !== 'ended' && (
        <main class="watch-body">
          {apiMissing && (
            <p class="hint">
              Le suivi de lecture est indisponible : la vidéo se lit, mais la progression ne sera pas
              enregistrée.
            </p>
          )}
          <h1 id="video-title" class="watch-title">
            {typo(video.titre_sobre)}
          </h1>
          <p class="meta">
            {metaLine([
              duration(video.duree_s),
              video.langue.toUpperCase(),
              `publiée le ${datePlain(`${video.publiee_le}T12:00:00`)}`,
            ])}
          </p>

          <div class="channel-row">
            <Avatar video={video} />
            <div>
              <p class="channel-name">{video.chaine}</p>
              <p class="meta cat">
                <span class="cat-name">
                  {pilierLabel(video.pilier, true)} · {categoryLabel(video.pilier, video.categorie, true)}
                </span>
              </p>
            </div>
          </div>

          <div class="chips row pills">
            {phase !== 'error' && (resumeAt > 0 || (start === 'passage' && passage)) && (
              <button type="button" class="chip" onClick={() => void begin(0)}>
                Commencer au début
              </button>
            )}
            {phase !== 'error' && passage && !(start === 'passage' && phase === 'facade') && (
              <button type="button" class="chip" onClick={() => void begin(passage.debut_s)}>
                Meilleur passage ({formatTimestamp(passage.debut_s)})
              </button>
            )}
            <button type="button" class="chip" aria-pressed={kept} onClick={onKeep}>
              <IconKept size={17} /> {kept ? 'Gardée' : 'Garder'}
            </button>
            {video.podcast_url && (
              <a class="chip" href={video.podcast_url} target="_blank" rel="noopener noreferrer">
                <IconHeadphones size={17} /> Écouter en podcast
              </a>
            )}
            <button type="button" class="chip" onClick={() => void share()}>
              <IconShare size={17} /> Partager
            </button>
            {phase !== 'error' && (
              <a class="chip" href={video.url} target="_blank" rel="noopener noreferrer">
                Ouvrir dans YouTube
              </a>
            )}
            <button
              type="button"
              class="chip"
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
          {phase !== 'error' && (
            <p class="hint">« Ouvrir dans YouTube » : attention, l’algorithme t’y attend.</p>
          )}
          {listenFirst && (
            <p class="hint">
              Sur iPhone, une vidéo intégrée s’arrête quand l’écran se verrouille : pour écouter en marchant,
              le podcast est plus sûr.
            </p>
          )}

          <section class="description">
            <p class="original">{video.titre_original}</p>
            {video.note && <p class="note">{typo(video.note)}</p>}
            {video.pour_altera && (
              <p class="altera">
                <strong>Pour Altera :</strong> {typo(video.pour_altera)}
              </p>
            )}
            <div class="tags">
              {video.envies.map((e) => (
                <span class="tag" key={e}>
                  {envieLabel(e)}
                </span>
              ))}
              {video.intense && <span class="tag intense">Contenu éprouvant</span>}
            </div>
          </section>

          {video.chapitres.length > 0 && phase !== 'error' && (
            <section class="section" aria-labelledby="chapitres">
              <h2 class="shelf-title" id="chapitres">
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

          {upNext.length > 0 && (
            <section class="section" aria-labelledby="suite">
              <h2 class="shelf-title" id="suite">
                Dans cette édition
              </h2>
              <p class="subline shelf-sub">Rien d’autre que ta sélection. Rien ne démarre seul.</p>
              <div class="list">
                {upNext.map((v) => (
                  <Card key={v.id} video={v} compact />
                ))}
              </div>
            </section>
          )}
        </main>
      )}
    </div>
  );
}
