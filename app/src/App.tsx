import { useEffect, useState } from 'preact/hooks';
import { BalanceScreen } from './Balance.tsx';
import { IconCarnet, IconClose, IconKept, IconLibrary, IconToday } from './icons.tsx';
import { hideToast, setTab, type Tab, useNav } from './nav.ts';
import { SettingsScreen } from './Settings.tsx';
import { setSettings, useAppState } from './store.ts';
import { Carnet, Kept, LibraryTab } from './Tabs.tsx';
import { isStandalone, Today } from './Today.tsx';
import { VideoScreen } from './VideoScreen.tsx';

const TABS: Array<{ key: Tab; label: string; Icon: typeof IconToday }> = [
  { key: 'today', label: 'Aujourd’hui', Icon: IconToday },
  { key: 'kept', label: 'Gardées', Icon: IconKept },
  { key: 'library', label: 'Bibliothèque', Icon: IconLibrary },
  { key: 'carnet', label: 'Carnet', Icon: IconCarnet },
];

function isIosSafari(): boolean {
  const ua = navigator.userAgent;
  return /iPhone|iPad|iPod/.test(ua) && /Safari/.test(ua) && !/CriOS|FxiOS|EdgiOS/.test(ua);
}

export function App({
  updateReady,
}: {
  updateReady: { subscribe: (fn: () => void) => void; apply: () => void };
}) {
  const app = useAppState();
  const nav = useNav();
  const [update, setUpdate] = useState(false);

  useEffect(() => updateReady.subscribe(() => setUpdate(true)), []);

  useEffect(() => {
    const root = document.documentElement;
    if (app.settings.theme === 'system') delete root.dataset.theme;
    else root.dataset.theme = app.settings.theme;
  }, [app.settings.theme]);

  // While an overlay is open, the page behind must not scroll or be reachable.
  useEffect(() => {
    document.body.style.overflow = nav.overlay ? 'hidden' : '';
  }, [nav.overlay]);

  const showInstall = !isStandalone() && isIosSafari() && !app.settings.installBannerDismissed;
  const behind = nav.overlay !== null;

  // Leave room under the last card while the install banner is shown.
  useEffect(() => {
    document.body.classList.toggle('has-install-banner', showInstall);
  }, [showInstall]);

  return (
    <>
      <div inert={behind} aria-hidden={behind ? 'true' : undefined}>
        {nav.tab === 'today' && <Today />}
        {nav.tab === 'kept' && <Kept />}
        {nav.tab === 'library' && <LibraryTab />}
        {nav.tab === 'carnet' && <Carnet />}
        <nav class="tabbar" aria-label="Navigation principale">
          {TABS.map(({ key, label, Icon }) => (
            <button
              type="button"
              class="tab"
              key={key}
              aria-current={nav.tab === key ? 'page' : undefined}
              onClick={() => setTab(key)}
            >
              <Icon />
              {label}
            </button>
          ))}
        </nav>
        {showInstall && (
          <div class="banner install-banner" role="note">
            <p>Pour l’installer : Partager, puis Sur l’écran d’accueil.</p>
            <button
              type="button"
              class="icon-button"
              aria-label="Fermer"
              onClick={() => setSettings({ installBannerDismissed: true })}
            >
              <IconClose size={20} />
            </button>
          </div>
        )}
      </div>

      {nav.overlay?.kind === 'video' && (
        <VideoScreen key={nav.overlay.video.id} video={nav.overlay.video} start={nav.overlay.start} />
      )}
      {nav.overlay?.kind === 'settings' && <SettingsScreen />}
      {nav.overlay?.kind === 'balance' && <BalanceScreen />}

      {update && (
        <div class="toast" role="status" style={{ bottom: 'calc(var(--safe-bottom) + 14px)', zIndex: 40 }}>
          <span>Nouvelle version disponible.</span>
          <button type="button" onClick={updateReady.apply}>
            Recharger
          </button>
        </div>
      )}
      {nav.toast && !update && (
        <div class="toast" role="status" aria-live="polite">
          <span>{nav.toast.message}</span>
          {nav.toast.action ? (
            <button
              type="button"
              onClick={() => {
                nav.toast?.action?.run();
                hideToast();
              }}
            >
              {nav.toast.action.label}
            </button>
          ) : (
            <button type="button" aria-label="Fermer" onClick={hideToast}>
              OK
            </button>
          )}
        </div>
      )}
    </>
  );
}
