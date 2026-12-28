import { useSyncExternalStore } from 'react';

// All messages and tooltips observe the same device capability.
const TOUCH_QUERY = '(hover: none), (pointer: coarse)';
const listeners = new Set<() => void>();
let query: MediaQueryList | undefined;

const getQuery = () => {
  if (typeof window === 'undefined' || !window.matchMedia) return undefined;
  return query ??= window.matchMedia(TOUCH_QUERY);
};

const notify = () => listeners.forEach(listener => listener());
const subscribe = (listener: () => void) => {
  if (listeners.size === 0) getQuery()?.addEventListener('change', notify);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      query?.removeEventListener('change', notify);
      query = undefined;
    }
  };
};

const getMatch = () => getQuery()?.matches ?? false;
export const useIsTouchDevice = () => useSyncExternalStore(subscribe, getMatch, () => false);
