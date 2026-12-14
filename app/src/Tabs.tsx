import { useState } from 'preact/hooks';
import type { Verdict } from '../../shared/schema.ts';
import { Card } from './Card.tsx';
import { categoryLabel, GARDEES_MAX, PILIER_ORDER, pilierLabel } from './config.ts';
import { datePlain, dayLong } from './format.ts';
import { Landscape, PlayMark } from './Landscape.tsx';
import { Markdown } from './markdown.tsx';
import { useAppState } from './store.ts';

const VERDICT_LABELS: Record<Verdict, string> = {
  pepite: 'Pépite',
  bien: 'Bien',
  bof: 'Bof',
  bullshit: 'Bullshit',
};

export function Kept() {
  const app = useAppState();
  const kept = [...app.kept].sort((a, b) => b.added.localeCompare(a.added));
  return (
    <main>
      <header class="page-head">
        <Landscape seed="gardees" />
        <div class="hero-text">
          <span class="brand">
            <PlayMark size={26} /> Altitude
          </span>
          <h1 style={{ marginTop: '14px' }}>Gardées</h1>
        </div>
      </header>
      <div class="screen">
        <p class="subline" style={{ marginTop: 0 }}>
          Tes vidéos mises de côté, {GARDEES_MAX} au maximum. Elles restent quand l’édition change.
        </p>
        {kept.length === 0 ? (
          <p class="empty">Rien de gardé pour l’instant. « Garder » sur une carte la met ici.</p>
        ) : (
          <div class="cards section">
            {kept.map((k) => (
              <Card key={k.video.id} video={k.video} footer={`Gardée le ${datePlain(k.added)}`} />
            ))}
          </div>
        )}
      </div>
    </main>
  );
}

export function LibraryTab() {
  const app = useAppState();
  const videos = app.library?.videos ?? [];
  return (
    <main>
      <header class="page-head">
        <Landscape seed="bibliotheque" />
        <div class="hero-text">
          <span class="brand">
            <PlayMark size={26} /> Altitude
          </span>
          <h1 style={{ marginTop: '14px' }}>Bibliothèque</h1>
        </div>
      </header>
      <div class="screen">
        <p class="subline" style={{ marginTop: 0 }}>
          Le fonds permanent : des vidéos intemporelles, classées par pilier et par catégorie.
        </p>
        {videos.length === 0 ? (
          <p class="empty">
            La bibliothèque est en cours de constitution : chaque vidéo y entre après ta validation.
          </p>
        ) : (
          PILIER_ORDER.map((p) => {
            const inPilier = videos.filter((v) => v.pilier === p);
            if (inPilier.length === 0) return null;
            const cats = [...new Set(inPilier.map((v) => v.categorie))];
            return (
              <section key={p} class={`p-${p}`}>
                <div class="group-title">
                  <h2>{pilierLabel(p)}</h2>
                </div>
                {cats.map((c) => (
                  <div key={c} class="section" style={{ marginTop: '14px' }}>
                    <p class="section-title">{categoryLabel(p, c)}</p>
                    <div class="cards">
                      {inPilier
                        .filter((v) => v.categorie === c)
                        .map((v) => (
                          <Card key={v.id} video={v} footer={`Pourquoi c’est un classique : ${v.pourquoi}`} />
                        ))}
                    </div>
                  </div>
                ))}
              </section>
            );
          })
        )}
        {videos.length > 0 && <p class="end">C’est toute la bibliothèque.</p>}
      </div>
    </main>
  );
}

interface Entry {
  key: string;
  date: string;
  titre: string;
  url: string;
  verdict: Verdict | null;
  raisons: string[];
  note: string | null;
  altera: boolean;
}

export function Carnet() {
  const app = useAppState();
  const [onlyAltera, setOnlyAltera] = useState(false);
  // Remote entries come from the data repo (all devices); local notes cover what is not synced yet.
  const seen = new Set<string>();
  const entries: Entry[] = [];
  for (const n of app.notes) {
    const key = `${n.date}|${n.video_id}`;
    seen.add(key);
    entries.push({
      key: n.id,
      date: n.date,
      titre: n.titre_sobre,
      url: n.url,
      verdict: n.verdict,
      raisons: n.raisons,
      note: n.note,
      altera: n.altera,
    });
  }
  for (const r of app.remoteCarnet) {
    const key = `${r.date}|${r.video_id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    entries.push({
      key,
      date: r.date,
      titre: r.titre_sobre ?? r.url,
      url: r.url,
      verdict: r.verdict,
      raisons: r.raisons,
      note: r.note,
      altera: r.altera,
    });
  }
  entries.sort((a, b) => b.date.localeCompare(a.date));
  const shown = onlyAltera ? entries.filter((e) => e.altera) : entries;

  return (
    <main>
      <header class="page-head">
        <Landscape seed="carnet" />
        <div class="hero-text">
          <span class="brand">
            <PlayMark size={26} /> Altitude
          </span>
          <h1 style={{ marginTop: '14px' }}>Carnet</h1>
        </div>
      </header>
      <div class="screen">
        <p class="subline" style={{ marginTop: 0 }}>
          Ce que tu as retenu, vidéo après vidéo.
        </p>

        {app.remoteSynthese && (
          <section class="section" aria-labelledby="synthese">
            <h2 class="section-title" id="synthese">
              Synthèse du mois
            </h2>
            <div class="synthese">
              <Markdown text={app.remoteSynthese.texte} />
            </div>
          </section>
        )}

        <div class="section chips">
          <button type="button" class="chip" aria-pressed={!onlyAltera} onClick={() => setOnlyAltera(false)}>
            Toutes les notes
          </button>
          <button type="button" class="chip" aria-pressed={onlyAltera} onClick={() => setOnlyAltera(true)}>
            Idées pour Altera
          </button>
        </div>

        {shown.length === 0 ? (
          <p class="empty">
            {onlyAltera
              ? 'Aucune idée pour Altera notée pour l’instant.'
              : 'Ton carnet est vide. Après chaque vidéo, une phrase suffit.'}
          </p>
        ) : (
          <ul class="entries section">
            {shown.map((e) => (
              <li key={e.key}>
                <div class="when">
                  {dayLong(`${e.date}T12:00:00`)}
                  {e.verdict ? ` · ${VERDICT_LABELS[e.verdict]}` : ''}
                  {e.altera ? ' · Idée pour Altera' : ''}
                </div>
                <p class="entry-title">
                  <a href={e.url} target="_blank" rel="noopener noreferrer">
                    {e.titre}
                  </a>
                </p>
                {e.note && <blockquote>{e.note}</blockquote>}
                {e.raisons.length > 0 && <p class="hint">{e.raisons.join(', ')}</p>}
              </li>
            ))}
          </ul>
        )}
      </div>
    </main>
  );
}
