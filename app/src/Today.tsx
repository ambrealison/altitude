import { useState } from 'preact/hooks';
import type { Pilier, Video } from '../../shared/schema.ts';
import { BalanceBars } from './Balance.tsx';
import { Card } from './Card.tsx';
import { categoryLabel, ENVIE_ORDER, envieLabel, PILIER_ORDER, pilierLabel, RETARD_JOURS } from './config.ts';
import { ageInDays, capitalize, dayLong, dayShort, duration, plural, typo } from './format.ts';
import { IconBalance, IconSettings } from './icons.tsx';
import { Landscape, PlayMark } from './Landscape.tsx';
import {
  allDone,
  balance,
  categoryCounts,
  type Filters,
  isEvening,
  isFiltering,
  NO_FILTERS,
  pruneCategories,
  rank,
  TEMPS_OPTIONS,
  type VideoStatus,
} from './logic.ts';
import { openOverlay } from './nav.ts';
import { type AppState, setSettings, useAppState } from './store.ts';

// Filters survive tab switches during a session, never across launches.
let rememberedFilters: Filters = NO_FILTERS;

export function isStandalone(): boolean {
  return (
    (navigator as Navigator & { standalone?: boolean }).standalone === true ||
    window.matchMedia('(display-mode: standalone)').matches
  );
}

function statuses(app: AppState): Record<string, VideoStatus> {
  return Object.fromEntries(Object.entries(app.videos).map(([id, v]) => [id, v.status]));
}

function toggle<T>(list: T[], value: T): T[] {
  return list.includes(value) ? list.filter((x) => x !== value) : [...list, value];
}

/** The sticky YouTube-like header: logo, two icons and the envie chips. */
export function TopBar({ children }: { children?: preact.ComponentChildren }) {
  return (
    <header class="topbar-yt">
      <div class="topbar-row">
        <span class="brand">
          <PlayMark size={30} /> Altitude
        </span>
        <div class="icon-buttons">
          <button
            type="button"
            class="icon-button"
            aria-label="Équilibre"
            onClick={() => openOverlay({ kind: 'balance' })}
          >
            <IconBalance />
          </button>
          <button
            type="button"
            class="icon-button"
            aria-label="Réglages"
            onClick={() => openOverlay({ kind: 'settings' })}
          >
            <IconSettings />
          </button>
        </div>
      </div>
      {children}
    </header>
  );
}

export function Today() {
  const app = useAppState();
  const [filters, setFiltersState] = useState<Filters>(rememberedFilters);
  const [showDismissed, setShowDismissed] = useState(false);
  const edition = app.edition;

  const setFilters = (f: Filters) => {
    rememberedFilters = f;
    setFiltersState(f);
  };

  if (!edition) {
    return (
      <main>
        <TopBar />
        <div class="screen">
          <p class="empty">L’édition se charge. Si rien n’apparaît, vérifie ta connexion.</p>
        </div>
      </main>
    );
  }

  const st = statuses(app);
  const prefs = { minDurationMin: app.settings.minDurationMin, langues: app.settings.langues };
  const now = new Date();
  const ranked = rank(edition.videos, filters, { prefs, statuses: st, now });
  const filtering = isFiltering(filters);
  const late = ageInDays(edition.publiee_le, now) > RETARD_JOURS;
  const done = allDone(edition.videos, st);
  const dismissed = edition.videos.filter((v) => st[v.id] === 'ecarte');
  const counts = categoryCounts(edition.videos, filters.piliers, { prefs, statuses: st });
  const nextDay = dayShort(edition.prochaine_le);
  const byId = new Map(edition.videos.map((v) => [v.id, v]));
  const evening = isEvening(now);
  const pistes = edition.pistes
    .map((id) => byId.get(id))
    .filter((v): v is Video => !!v && st[v.id] !== 'ecarte')
    .sort((a, b) => (evening ? Number(a.intense) - Number(b.intense) : 0));
  const joker = edition.joker ? byId.get(edition.joker) : undefined;
  const showWelcome = isStandalone() && !app.settings.token && !app.settings.welcomeDismissed;
  const visible = new Set(ranked.map((r) => r.video.id));

  return (
    <main class="home">
      <TopBar>
        <nav class="chips row moods" aria-label="De quoi as-tu envie ?">
          <button
            type="button"
            class="chip"
            aria-pressed={filters.envies.length === 0}
            onClick={() => setFilters({ ...filters, envies: [] })}
          >
            Tout
          </button>
          {ENVIE_ORDER.map((e) => (
            <button
              type="button"
              class="chip"
              key={e}
              aria-pressed={filters.envies.includes(e)}
              onClick={() => setFilters({ ...filters, envies: toggle(filters.envies, e) })}
            >
              {envieLabel(e)}
            </button>
          ))}
        </nav>
      </TopBar>

      <div class="screen">
        <section class="edition-head">
          <h1>Édition du {dayLong(`${edition.id}T12:00:00`)}</h1>
          <p class="subline">
            {plural(edition.videos.length, 'proposition', 'propositions')}, prochaine édition {nextDay}
          </p>
        </section>

        {showWelcome && (
          <div class="banner" role="note">
            <div>
              <p>
                Altitude est installée. Pour retrouver tes retours et ton carnet sur tous tes appareils,
                saisis ton jeton GitHub. Tu viens de Safari ? Importe tes données depuis les réglages.
              </p>
              <div class="actions">
                <button type="button" class="btn primary" onClick={() => openOverlay({ kind: 'settings' })}>
                  Configurer
                </button>
                <button
                  type="button"
                  class="btn quiet"
                  onClick={() => setSettings({ welcomeDismissed: true })}
                >
                  Plus tard
                </button>
              </div>
            </div>
          </div>
        )}

        {late && (
          <div class="banner" role="status">
            <p>L’édition a du retard, la précédente reste disponible.</p>
          </div>
        )}

        {edition.edito && (
          <details class="edito">
            <summary>Le mot de l’édition</summary>
            <p>{typo(edition.edito)}</p>
          </details>
        )}

        <section class="filters" aria-label="Filtres">
          <h2 class="sr-only" id="q-temps">
            Combien de temps as-tu ?
          </h2>
          <div class="chips row small">
            {TEMPS_OPTIONS.map((o) => (
              <button
                type="button"
                class="chip"
                key={o.key}
                aria-pressed={filters.temps === o.key && (o.key !== 'tout' || filtering)}
                onClick={() => setFilters({ ...filters, temps: filters.temps === o.key ? 'tout' : o.key })}
              >
                {o.label}
              </button>
            ))}
            <span class="chip-sep" aria-hidden="true" />
            {PILIER_ORDER.map((p) => (
              <button
                type="button"
                class={`chip pilier p-${p}`}
                key={p}
                aria-pressed={filters.piliers.includes(p)}
                onClick={() =>
                  setFilters(
                    pruneCategories({ ...filters, piliers: toggle(filters.piliers, p) }, edition.videos),
                  )
                }
              >
                <span class="dot" />
                {pilierLabel(p, true)}
              </button>
            ))}
          </div>
          {filters.piliers.length > 0 && (
            <div class="chips small subchips row">
              {[...counts.entries()]
                .sort((a, b) => PILIER_ORDER.indexOf(a[1].pilier) - PILIER_ORDER.indexOf(b[1].pilier))
                .map(([cat, { pilier, count }]) => (
                  <button
                    type="button"
                    class={`chip p-${pilier}`}
                    key={cat}
                    aria-pressed={filters.categories.includes(cat)}
                    onClick={() => setFilters({ ...filters, categories: toggle(filters.categories, cat) })}
                  >
                    {categoryLabel(pilier as Pilier, cat, true)} <span class="count">{count}</span>
                  </button>
                ))}
            </div>
          )}
        </section>

        {filtering ? (
          <section class="section" aria-live="polite">
            <div class="results-head">
              <h2 class="shelf-title">{plural(ranked.length, 'vidéo', 'vidéos')}</h2>
              <button type="button" class="clear" onClick={() => setFilters(NO_FILTERS)}>
                Effacer les filtres
              </button>
            </div>
            {ranked.length === 0 ? (
              <p class="empty">
                Rien ne correspond dans cette édition. Essaie une autre envie, ou plus de temps.
              </p>
            ) : (
              <div class="grid">
                {ranked.map((r) => (
                  <Card key={r.video.id} video={r.video} viaPassage={r.viaPassage} />
                ))}
              </div>
            )}
          </section>
        ) : (
          <>
            {pistes.length > 0 && !done && (
              <section class="section" aria-labelledby="pistes">
                <h2 class="shelf-title" id="pistes">
                  Si tu ne sais pas : les 3 pistes
                </h2>
                <p class="subline shelf-sub">
                  Une par pilier, {duration(pistes.reduce((a, v) => a + v.duree_s, 0))} au total.
                </p>
                <div class="shelf">
                  {pistes.map((v) => (
                    <Card key={v.id} video={v} label={pilierLabel(v.pilier, true)} />
                  ))}
                </div>
              </section>
            )}
            {joker && st[joker.id] !== 'ecarte' && !done && (
              <section class="section" aria-labelledby="joker">
                <h2 class="shelf-title" id="joker">
                  Le joker
                </h2>
                <p class="subline shelf-sub">Une vidéo hors de ta zone de confort, pour être bousculé.</p>
                <div class="grid">
                  <Card video={joker} label="Joker" />
                </div>
              </section>
            )}
            {PILIER_ORDER.map((p) => {
              const group = ranked.filter((r) => r.video.pilier === p);
              if (group.length === 0) return null;
              return (
                <section key={p} class={`section p-${p}`} aria-labelledby={`g-${p}`}>
                  <h2 class="shelf-title pillar-title" id={`g-${p}`}>
                    <span class="dot" />
                    {pilierLabel(p)}
                  </h2>
                  <div class="grid">
                    {group.map((r) => (
                      <Card key={r.video.id} video={r.video} viaPassage={r.viaPassage} />
                    ))}
                  </div>
                </section>
              );
            })}
          </>
        )}

        {done ? (
          <div class="done" role="status">
            <Landscape seed={`${edition.id}-fin`} class="done-art" />
            <h2>Tu as tout vu.</h2>
            <p>Prochaine édition {dayLong(edition.prochaine_le)}.</p>
            <BalanceBars balance={balance(app.watch, now)} mini />
          </div>
        ) : (
          <div class="end">
            <PlayMark size={28} />
            <p>C’est tout pour cette édition.</p>
          </div>
        )}

        {dismissed.length > 0 && (
          <section class="section">
            <button
              type="button"
              class="clear"
              onClick={() => setShowDismissed((v) => !v)}
              aria-expanded={showDismissed}
            >
              {showDismissed
                ? 'Masquer les vidéos écartées'
                : `${capitalize(plural(dismissed.length, 'vidéo écartée', 'vidéos écartées'))} : les revoir`}
            </button>
            {showDismissed && (
              <div class="list" style={{ marginTop: '12px' }}>
                {dismissed
                  .filter((v) => !visible.has(v.id))
                  .map((v) => (
                    <Card key={v.id} video={v} compact />
                  ))}
              </div>
            )}
          </section>
        )}
      </div>
    </main>
  );
}
