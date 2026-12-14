import { useState } from 'preact/hooks';
import { VERDICTS, type Verdict, type Video } from '../../shared/schema.ts';
import { DISMISS_REASONS } from './Card.tsx';
import { typo } from './format.ts';
import { saveReflection } from './store.ts';

const VERDICT_LABELS: Record<Verdict, string> = {
  pepite: 'Pépite',
  bien: 'Bien',
  bof: 'Bof',
  bullshit: 'Bullshit',
};

export function Reflection({ video, onDone }: { video: Video; onDone: (saved: boolean) => void }) {
  const [texte, setTexte] = useState('');
  const [verdict, setVerdict] = useState<Verdict | null>(null);
  const [raisons, setRaisons] = useState<string[]>([]);
  const [altera, setAltera] = useState(false);

  const save = () => {
    saveReflection(video, { texte, verdict, raisons, altera });
    onDone(Boolean(texte.trim() || verdict || altera || raisons.length));
  };

  return (
    <section class="reflection" aria-labelledby="reflection-title">
      <p class="section-title" id="reflection-title">
        Vidéo terminée
      </p>
      <p class="original" style={{ marginTop: '-6px', marginBottom: '14px' }}>
        {typo(video.titre_sobre)}
      </p>
      <label class="question" for="retiens" style={{ display: 'block' }}>
        En une phrase, ce que tu retiens ?
      </label>
      <textarea
        id="retiens"
        value={texte}
        onInput={(e) => setTexte((e.target as HTMLTextAreaElement).value)}
        placeholder="Facultatif"
      />
      <fieldset>
        <legend class="section-title" style={{ marginTop: '18px' }}>
          Ton verdict
        </legend>
        <div class="segmented">
          {VERDICTS.map((v) => (
            <button
              type="button"
              class="chip"
              key={v}
              aria-pressed={verdict === v}
              onClick={() => setVerdict(verdict === v ? null : v)}
            >
              {VERDICT_LABELS[v]}
            </button>
          ))}
        </div>
      </fieldset>
      <p class="section-title" style={{ marginTop: '18px' }}>
        Des raisons ?
      </p>
      <div class="chips small">
        {DISMISS_REASONS.map((r) => (
          <button
            type="button"
            class="chip"
            key={r}
            aria-pressed={raisons.includes(r)}
            onClick={() => setRaisons(raisons.includes(r) ? raisons.filter((x) => x !== r) : [...raisons, r])}
          >
            {r}
          </button>
        ))}
      </div>
      <label class="check" style={{ marginTop: '12px' }}>
        <input
          type="checkbox"
          checked={altera}
          onChange={(e) => setAltera((e.target as HTMLInputElement).checked)}
        />
        Idée pour Altera
      </label>
      <div class="actions">
        <button type="button" class="btn primary" onClick={save}>
          Enregistrer
        </button>
        <button type="button" class="btn quiet" onClick={() => onDone(false)}>
          Passer
        </button>
      </div>
    </section>
  );
}
