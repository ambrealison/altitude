import { PILIER_ORDER, pilierLabel } from './config.ts';
import { duration } from './format.ts';
import { IconBack } from './icons.tsx';
import { type Balance, balance } from './logic.ts';
import { closeOverlay } from './nav.ts';
import { useAppState } from './store.ts';

export function BalanceBars({ balance: b, mini = false }: { balance: Balance; mini?: boolean }) {
  return (
    <div>
      <div class={`gauge${mini ? ' mini' : ''}`}>
        {PILIER_ORDER.map((p) => (
          <div class={`gauge-row p-${p}`} key={p}>
            <div class="gauge-label">
              <span>{pilierLabel(p, mini)}</span>
              <span>
                {b.total > 0 ? `${Math.round(b.part[p] * 100)} %` : '0 %'}
                {!mini && b.parPilier[p] > 0 ? `, ${duration(b.parPilier[p])}` : ''}
              </span>
            </div>
            <div class="gauge-track" aria-hidden="true">
              <div class="gauge-fill" style={{ width: `${b.part[p] * 100}%` }} />
              <div class="gauge-target" aria-hidden="true" />
            </div>
          </div>
        ))}
      </div>
      <p class="phrase">{b.phrase}</p>
    </div>
  );
}

export function BalanceScreen() {
  const app = useAppState();
  const b = balance(app.watch, new Date());
  return (
    <div class="overlay" role="dialog" aria-modal="true" aria-labelledby="balance-title">
      <main class="screen">
        <div class="topbar">
          <button type="button" class="back" onClick={closeOverlay}>
            <IconBack size={20} /> Retour
          </button>
        </div>
        <h1 id="balance-title">Équilibre</h1>
        <p class="subline">
          Temps regardé sur les 30 derniers jours, comparé à la cible d’un tiers par pilier (trait vertical).
        </p>
        <div class="section">
          <BalanceBars balance={b} />
        </div>
        <p class="hint">Mesuré sur cet appareil, pendant la lecture dans Altitude.</p>
      </main>
    </div>
  );
}
