// YouTube-like thumbnail with its duration badge, progress bar and a drawn fallback.
import { useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';
import { formatTimestamp } from '../../shared/text.ts';
import { Landscape } from './Landscape.tsx';
import { useAppState } from './store.ts';

interface ThumbProps {
  video: Video;
  progress?: number;
  seen?: boolean;
  badge?: string | null;
}

export function Thumb({ video, progress = 0, seen = false, badge = null }: ThumbProps) {
  const app = useAppState();
  const mode = app.settings.miniatures;
  const [failed, setFailed] = useState(false);
  const showImage = mode !== 'masquees' && !failed;
  return (
    <div class={`thumb p-${video.pilier}${mode === 'desaturees' ? ' grey' : ''}`}>
      {showImage ? (
        <img
          src={`https://i.ytimg.com/vi/${video.id}/hqdefault.jpg`}
          alt=""
          loading="lazy"
          decoding="async"
          referrerpolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <Landscape seed={video.id} />
      )}
      {badge && <span class="thumb-badge">{badge}</span>}
      {seen && <span class="thumb-seen">Vu</span>}
      <span class="duration">{formatTimestamp(video.duree_s)}</span>
      {progress > 0 && (
        <span class="thumb-progress" aria-hidden="true">
          <span style={{ width: `${Math.min(100, progress * 100)}%` }} />
        </span>
      )}
    </div>
  );
}

/** Channel "avatar": the channel's first letter on the pillar tint (no extra request). */
export function Avatar({ video }: { video: Video }) {
  const letter = (video.chaine.replace(/^[^A-Za-zÀ-ÿ0-9]+/, '')[0] ?? '?').toUpperCase();
  return (
    <span class={`avatar p-${video.pilier}`} aria-hidden="true">
      {letter}
    </span>
  );
}
