import { useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import { categoryLabel, envieLabel } from './config.ts';
import { duration, metaLine, typo } from './format.ts';
import { IconKept, IconPlay } from './icons.tsx';
import { CardRidge } from './Landscape.tsx';
import { openVideo, showToast } from './nav.ts';
import { dismiss, isKept, toggleKept, undismiss, useAppState } from './store.ts';

export const DISMISS_REASONS = [
  'trop basique',
  'trop long',
  'putaclic',
  'anxiogène',
  'hors sujet',
  'déjà vu',
  'trop technique',
  'intervenant pas fiable',
];

export function stateLabel(status: string): string | null {
  if (status === 'en_cours') return 'En cours';
  if (status === 'vu') return 'Vu';
  if (status === 'ecarte') return 'Écartée';
  return null;
}

interface CardProps {
  video: Video;
  viaPassage?: boolean;
  label?: string;
  footer?: string;
}

export function Card({ video, viaPassage = false, label, footer }: CardProps) {
  const app = useAppState();
  const vs = app.videos[video.id];
  const status = vs?.status ?? 'nouveau';
  const kept = isKept(video.id);
  const [askReason, setAskReason] = useState(false);
  const progress = status === 'en_cours' && vs ? Math.min(1, vs.position_s / video.duree_s) : 0;
  const hasPassage = video.meilleur_passage !== null;
  const titleId = `t-${video.id}`;

  const onKeep = () => {
    const evicted = toggleKept(video);
    if (evicted) showToast({ message: `Gardées pleines : « ${evicted.titre_sobre} » en est sortie.` });
  };

  const onDismiss = (raison: string | null) => {
    dismiss(video, raison);
    setAskReason(false);
    showToast({ message: 'Vidéo écartée.', action: { label: 'Annuler', run: () => undismiss(video) } });
  };

  return (
    <article class={`card p-${video.pilier}${status === 'vu' ? ' is-vu' : ''}`} aria-labelledby={titleId}>
      {app.settings.thumbnails && (
        <img class="thumb" src={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`} alt="" loading="lazy" />
      )}
      <CardRidge seed={video.id} />
      <div class="card-body">
        <div class="kicker">
          <span>{label ?? categoryLabel(video.pilier, video.categorie, true)}</span>
          {stateLabel(status) && <span class="state">{stateLabel(status)}</span>}
        </div>
        <h3 id={titleId}>
          <button type="button" onClick={() => openVideo(video, viaPassage ? 'passage' : undefined)}>
            {typo(video.titre_sobre)}
          </button>
        </h3>
        <p class="original">{video.titre_original}</p>
        <p class="meta">
          {metaLine([
            video.chaine,
            duration(video.duree_s),
            video.langue.toUpperCase(),
            viaPassage && 'meilleur passage',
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
        {hasPassage && (
          <p class="passage">
            Meilleur passage : {formatTimestamp(video.meilleur_passage!.debut_s)} à{' '}
            {formatTimestamp(video.meilleur_passage!.fin_s)}
          </p>
        )}
        {progress > 0 && (
          <div
            class="progress"
            role="progressbar"
            aria-label="Progression"
            aria-valuenow={Math.round(progress * 100)}
            aria-valuemin={0}
            aria-valuemax={100}
          >
            <span style={{ width: `${progress * 100}%` }} />
          </div>
        )}
        {footer && <p class="hint">{footer}</p>}
        <div class="actions">
          <button
            type="button"
            class="btn primary"
            onClick={() => openVideo(video, viaPassage ? 'passage' : undefined)}
          >
            <IconPlay size={16} />
            {status === 'en_cours' ? 'Reprendre' : 'Regarder'}
          </button>
          <button type="button" class="btn" aria-pressed={kept} onClick={onKeep}>
            <IconKept size={17} />
            {kept ? 'Gardée' : 'Garder'}
          </button>
          {status === 'ecarte' ? (
            <button type="button" class="btn quiet" onClick={() => undismiss(video)}>
              Remettre
            </button>
          ) : (
            <button
              type="button"
              class="btn quiet"
              aria-expanded={askReason}
              onClick={() => setAskReason((v) => !v)}
            >
              Pas pour moi
            </button>
          )}
        </div>
        {askReason && (
          <div class="dismiss-box">
            <p>Une raison ? C’est facultatif.</p>
            <div class="chips small">
              {DISMISS_REASONS.map((r) => (
                <button type="button" class="chip" key={r} onClick={() => onDismiss(r)}>
                  {r}
                </button>
              ))}
            </div>
            <div class="actions">
              <button type="button" class="btn" onClick={() => onDismiss(null)}>
                Écarter sans raison
              </button>
              <button type="button" class="btn quiet" onClick={() => setAskReason(false)}>
                Annuler
              </button>
            </div>
          </div>
        )}
      </div>
    </article>
  );
}
