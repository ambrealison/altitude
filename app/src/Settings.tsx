import { useState } from 'preact/hooks';
import { APP_VERSION } from './config.ts';
import { datePlain, dayLong, plural } from './format.ts';
import { IconAddHome, IconBack, IconShare } from './icons.tsx';
import { closeOverlay, showToast } from './nav.ts';
import { exportData, importData, setSettings, useAppState } from './store.ts';
import { flushQueue, pullRemote, syncConfigured, testConnection } from './sync.ts';

export function InstallSteps() {
  return (
    <ol class="steps">
      <li>
        <span>
          Ouvre Altitude dans <strong>Safari</strong> sur ton iPhone.
        </span>
      </li>
      <li>
        <span>
          Touche{' '}
          <span class="step-icon">
            <IconShare size={20} />
          </span>{' '}
          <strong>Partager</strong>, en bas de l’écran.
        </span>
      </li>
      <li>
        <span>
          Choisis{' '}
          <span class="step-icon">
            <IconAddHome size={20} />
          </span>{' '}
          <strong>Sur l’écran d’accueil</strong>, puis Ajouter.
        </span>
      </li>
    </ol>
  );
}

export function SettingsScreen() {
  const app = useAppState();
  const s = app.settings;
  const [repo, setRepo] = useState(s.dataRepo ?? '');
  const [token, setToken] = useState(s.token ?? '');
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [testing, setTesting] = useState(false);

  const saveAndTest = async () => {
    setTesting(true);
    const cleanRepo = repo.trim();
    const cleanToken = token.trim();
    const r = await testConnection(cleanToken, cleanRepo);
    setResult(r);
    setTesting(false);
    if (r.ok) {
      setSettings({ dataRepo: cleanRepo, token: cleanToken, welcomeDismissed: true });
      void flushQueue();
      void pullRemote();
    }
  };

  const forget = () => {
    setSettings({ token: null });
    setToken('');
    setResult(null);
  };

  const doExport = async () => {
    const json = exportData();
    const name = `altitude-${new Date().toISOString().slice(0, 10)}.json`;
    const file = new File([json], name, { type: 'application/json' });
    try {
      if (navigator.canShare?.({ files: [file] })) {
        await navigator.share({ files: [file], title: 'Données Altitude' });
        return;
      }
    } catch {
      return;
    }
    const url = URL.createObjectURL(file);
    const a = document.createElement('a');
    a.href = url;
    a.download = name;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  };

  const doImport = async (e: Event) => {
    const input = e.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      importData(await file.text());
      showToast({ message: 'Données importées.' });
    } catch (err) {
      showToast({ message: err instanceof Error ? err.message : 'Import impossible.' });
    }
    input.value = '';
  };

  const toggleLangue = (l: 'fr' | 'en') => {
    const next = s.langues.includes(l) ? s.langues.filter((x) => x !== l) : [...s.langues, l];
    setSettings({ langues: next.length ? next : [l === 'fr' ? 'en' : 'fr'] });
  };

  return (
    <div class="overlay" role="dialog" aria-modal="true" aria-labelledby="settings-title">
      <main class="screen">
        <div class="topbar">
          <button type="button" class="back" onClick={closeOverlay}>
            <IconBack size={20} /> Retour
          </button>
        </div>
        <h1 id="settings-title">Réglages</h1>

        <section class="section" aria-labelledby="sync">
          <h2 class="section-title" id="sync">
            Synchronisation des retours
          </h2>
          <p class="hint" style={{ marginTop: 0, marginBottom: '14px' }}>
            Tes retours et tes notes vont dans ton dépôt GitHub privé, avec un jeton à granularité fine limité
            à ce dépôt (droit Contents en lecture et écriture). Le jeton reste sur cet appareil.
          </p>
          <div class="field">
            <label for="repo">Dépôt de données (compte/nom)</label>
            <input
              id="repo"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              placeholder="compte/depot-prive"
              value={repo}
              onInput={(e) => setRepo((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="field">
            <label for="token">Jeton GitHub</label>
            <input
              id="token"
              type="password"
              autocomplete="off"
              autocapitalize="off"
              spellcheck={false}
              placeholder="github_pat_..."
              value={token}
              onInput={(e) => setToken((e.target as HTMLInputElement).value)}
            />
          </div>
          <div class="actions">
            <button
              type="button"
              class="btn primary"
              disabled={testing || !repo || !token}
              onClick={() => void saveAndTest()}
            >
              {testing ? 'Test en cours' : 'Tester la connexion'}
            </button>
            {s.token && (
              <button type="button" class="btn quiet" onClick={forget}>
                Oublier le jeton
              </button>
            )}
          </div>
          {result && (
            <p class="result" role="status">
              {result.message}
            </p>
          )}
          <p class="hint">
            {app.queue.length > 0 && !syncConfigured()
              ? `${plural(app.queue.length, 'retour', 'retours')} en attente : la synchronisation n’est pas configurée sur cet appareil. Saisis le dépôt et le jeton ci-dessus.`
              : app.queue.length > 0
                ? `${plural(app.queue.length, 'retour', 'retours')} en attente d’envoi.`
                : app.lastSync
                  ? `Tout est synchronisé (dernier envoi le ${datePlain(app.lastSync)}).`
                  : 'Aucun retour envoyé pour l’instant.'}
            {app.syncError && app.queue.length > 0 ? ` ${app.syncError}` : ''}
          </p>
        </section>

        <section class="section" aria-labelledby="affichage">
          <h2 class="section-title" id="affichage">
            Affichage
          </h2>
          <fieldset class="field">
            <legend class="label">Durée minimale des vidéos</legend>
            <div class="segmented three">
              {[20, 30, 45].map((m) => (
                <button
                  type="button"
                  class="chip"
                  key={m}
                  aria-pressed={s.minDurationMin === m}
                  onClick={() => setSettings({ minDurationMin: m })}
                >
                  {m} min
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset class="field">
            <legend class="label">Langues</legend>
            <div class="chips">
              <button
                type="button"
                class="chip"
                aria-pressed={s.langues.includes('fr')}
                onClick={() => toggleLangue('fr')}
              >
                Français
              </button>
              <button
                type="button"
                class="chip"
                aria-pressed={s.langues.includes('en')}
                onClick={() => toggleLangue('en')}
              >
                Anglais
              </button>
            </div>
          </fieldset>
          <fieldset class="field">
            <legend class="label">Thème</legend>
            <div class="segmented three">
              {(
                [
                  ['light', 'Clair'],
                  ['dark', 'Sombre'],
                  ['system', 'Système'],
                ] as const
              ).map(([value, label]) => (
                <button
                  type="button"
                  class="chip"
                  key={value}
                  aria-pressed={s.theme === value}
                  onClick={() => setSettings({ theme: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
          <fieldset class="field">
            <legend class="label">Miniatures</legend>
            <div class="segmented three">
              {(
                [
                  ['couleur', 'Couleur'],
                  ['desaturees', 'Désaturées'],
                  ['masquees', 'Masquées'],
                ] as const
              ).map(([value, label]) => (
                <button
                  type="button"
                  class="chip"
                  key={value}
                  aria-pressed={s.miniatures === value}
                  onClick={() => setSettings({ miniatures: value })}
                >
                  {label}
                </button>
              ))}
            </div>
          </fieldset>
        </section>

        <section class="section" aria-labelledby="donnees">
          <h2 class="section-title" id="donnees">
            Tes données
          </h2>
          <p class="hint" style={{ marginTop: 0, marginBottom: '12px' }}>
            Sur iPhone, l’app installée a son propre stockage, séparé de Safari. Exporte depuis Safari, puis
            importe ici (le jeton n’est jamais exporté).
          </p>
          <div class="actions" style={{ marginTop: 0 }}>
            <button type="button" class="btn" onClick={() => void doExport()}>
              Exporter
            </button>
            <label class="btn">
              Importer
              <input
                type="file"
                accept="application/json,.json"
                class="sr-only"
                onChange={(e) => void doImport(e)}
              />
            </label>
          </div>
        </section>

        <section class="section" aria-labelledby="installer">
          <h2 class="section-title" id="installer">
            Installer Altitude sur ton iPhone
          </h2>
          <InstallSteps />
        </section>

        <section class="section" aria-labelledby="apropos">
          <h2 class="section-title" id="apropos">
            À propos
          </h2>
          <p class="hint" style={{ marginTop: 0 }}>
            Version {APP_VERSION}
            {app.edition ? `, édition du ${dayLong(`${app.edition.id}T12:00:00`)}` : ''}
            {app.status && !app.status.ok ? '. Le dernier rafraîchissement a échoué.' : '.'}
          </p>
        </section>
      </main>
    </div>
  );
}
