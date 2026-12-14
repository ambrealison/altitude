import { useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import { categoryLabel, envieLabel } from './config.ts';
import { duration, metaLine, typo } from './format.ts';
import { openVideo, showToast } from './nav.ts';
import { dismiss, isKept, toggleKept, undismiss, useAppState } from './store.ts';
import { Avatar, Thumb } from './Thumb.tsx';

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
  /** Short badge on the thumbnail (pistes, joker). */
  label?: string;
  footer?: string;
  /** Horizontal layout: thumbnail on the left (lists, "Dans cette édition"). */
  compact?: boolean;
}

export function Card({ video, viaPassage = false, label, footer, compact = false }: CardProps) {
  const app = useAppState();
  const vs = app.videos[video.id];
  const status = vs?.status ?? 'nouveau';
  const kept = isKept(video.id);
  const [menu, setMenu] = useState<'closed' | 'open' | 'reasons'>('closed');
  const progress = status === 'en_cours' && vs ? Math.min(1, vs.position_s / video.duree_s) : 0;
  const titleId = `t-${video.id}${compact ? '-c' : ''}`;
  const open = () => openVideo(video, viaPassage ? 'passage' : undefined);

  const onKeep = () => {
    const evicted = toggleKept(video);
    setMenu('closed');
    if (evicted) showToast({ message: `Gardées pleines : « ${evicted.titre_sobre} » en est sortie.` });
    else showToast({ message: isKept(video.id) ? 'Gardée pour plus tard.' : 'Retirée des gardées.' });
  };

  const onDismiss = (raison: string | null) => {
    dismiss(video, raison);
    setMenu('closed');
    showToast({ message: 'Vidéo écartée.', action: { label: 'Annuler', run: () => undismiss(video) } });
  };

  return (
    <article
      class={`card p-${video.pilier}${compact ? ' compact' : ''}${status === 'vu' ? ' is-vu' : ''}`}
      aria-labelledby={titleId}
    >
      <button type="button" class="thumb-button" tabIndex={-1} aria-hidden="true" onClick={open}>
        <Thumb video={video} progress={progress} seen={status === 'vu'} badge={label ?? null} />
      </button>
      <div class="card-info">
        {!compact && <Avatar video={video} />}
        <div class="card-text">
          <h3 id={titleId}>
            <button type="button" onClick={open}>
              {typo(video.titre_sobre)}
            </button>
          </h3>
          <p class="meta">
            {metaLine([
              video.chaine,
              duration(video.duree_s),
              video.langue.toUpperCase(),
              viaPassage && 'meilleur passage',
            ])}
          </p>
          {!compact && (
            <>
              <p class="meta cat">
                <span class="cat-name">{categoryLabel(video.pilier, video.categorie, true)}</span>
                {stateLabel(status) && <span class="state"> · {stateLabel(status)}</span>}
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
              {video.meilleur_passage && (
                <p class="passage">
                  Meilleur passage : {formatTimestamp(video.meilleur_passage.debut_s)} à{' '}
                  {formatTimestamp(video.meilleur_passage.fin_s)}
                </p>
              )}
            </>
          )}
          {footer && <p class="hint">{footer}</p>}
        </div>
        <button
          type="button"
          class="more"
          aria-label="Plus d’actions"
          aria-expanded={menu !== 'closed'}
          onClick={() => setMenu(menu === 'closed' ? 'open' : 'closed')}
        >
          <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
            <circle cx="12" cy="5" r="1.8" fill="currentColor" />
            <circle cx="12" cy="12" r="1.8" fill="currentColor" />
            <circle cx="12" cy="19" r="1.8" fill="currentColor" />
          </svg>
        </button>
      </div>
      {menu === 'open' && (
        <div class="menu">
          <button type="button" class="menu-item" onClick={open}>
            {status === 'en_cours' ? 'Reprendre' : 'Regarder'}
          </button>
          <button type="button" class="menu-item" aria-pressed={kept} onClick={onKeep}>
            {kept ? 'Gardée' : 'Garder'}
          </button>
          {status === 'ecarte' ? (
            <button
              type="button"
              class="menu-item"
              onClick={() => {
                undismiss(video);
                setMenu('closed');
              }}
            >
              Remettre
            </button>
          ) : (
            <button type="button" class="menu-item" onClick={() => setMenu('reasons')}>
              Pas pour moi
            </button>
          )}
        </div>
      )}
      {menu === 'reasons' && (
        <div class="menu">
          <p class="hint" style={{ margin: '0 0 10px' }}>
            Une raison ? C’est facultatif.
          </p>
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
            <button type="button" class="btn quiet" onClick={() => setMenu('closed')}>
              Annuler
            </button>
          </div>
        </div>
      )}
    </article>
  );
}
