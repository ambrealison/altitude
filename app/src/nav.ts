// Navigation state: the current tab, an optional overlay screen, and a transient toast.
import { useEffect, useState } from 'preact/hooks';
import type { Video } from '../../shared/schema.ts';

export type Tab = 'today' | 'kept' | 'library' | 'carnet';
export type Overlay =
  | { kind: 'video'; video: Video; start?: 'debut' | 'passage' }
  | { kind: 'settings' }
  | { kind: 'balance' }
  | null;
export interface Toast {
  message: string;
  action?: { label: string; run: () => void };
}

interface NavState {
  tab: Tab;
  overlay: Overlay;
  toast: Toast | null;
}

let nav: NavState = { tab: 'today', overlay: null, toast: null };
const listeners = new Set<() => void>();
let toastTimer: ReturnType<typeof setTimeout> | undefined;
let revision = 0;

function emit(next: NavState) {
  nav = next;
  revision++;
  for (const l of listeners) l();
}

export function useNav(): NavState {
  const [, force] = useState(0);
  const renderedAt = revision;
  useEffect(() => {
    const l = () => force((n) => n + 1);
    listeners.add(l);
    if (revision !== renderedAt) l();
    return () => {
      listeners.delete(l);
    };
  }, []);
  return nav;
}

export function setTab(tab: Tab): void {
  emit({ ...nav, tab });
  window.scrollTo(0, 0);
}

export function openOverlay(overlay: Exclude<Overlay, null>): void {
  // One history entry per overlay so the browser back gesture closes it.
  if (!nav.overlay) history.pushState({ altitudeOverlay: true }, '');
  emit({ ...nav, overlay });
}

export function closeOverlay(): void {
  if (!nav.overlay) return;
  emit({ ...nav, overlay: null });
  if (history.state?.altitudeOverlay) history.back();
}

window.addEventListener('popstate', () => {
  if (nav.overlay) emit({ ...nav, overlay: null });
});

export function openVideo(video: Video, start?: 'debut' | 'passage'): void {
  openOverlay({ kind: 'video', video, start });
}

export function showToast(toast: Toast, ms = 5000): void {
  clearTimeout(toastTimer);
  emit({ ...nav, toast });
  toastTimer = setTimeout(() => emit({ ...nav, toast: null }), ms);
}

export function hideToast(): void {
  clearTimeout(toastTimer);
  emit({ ...nav, toast: null });
}
