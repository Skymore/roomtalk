// Socket events are hints. Each open surface re-reads its own HTTP resource.
type AccountUpdates = {
  listeners: Set<() => void>;
  timer?: number;
  resume: () => void;
};
const accounts = new Map<string, AccountUpdates>();
const canRefresh = (clientId: string) => !document.hidden && localStorage.getItem('clientId') === clientId;

export function signalPersonalAgentUpdate(clientId: string) {
  const account = accounts.get(clientId);
  if (!account || account.timer !== undefined || !canRefresh(clientId)) return;
  account.timer = window.setTimeout(() => {
    account.timer = undefined;
    if (!canRefresh(clientId)) return;
    account.listeners.forEach(refresh => refresh());
  }, 120);
}

export function subscribePersonalAgentUpdates(clientId: string, refresh: () => Promise<unknown>) {
  let account = accounts.get(clientId);
  if (!account) {
    const listeners = new Set<() => void>();
    let lastWake = -Infinity;
    account = {
      listeners,
      resume() {
        // A tab activation can deliver visibilitychange and focus together.
        if (!account || !canRefresh(clientId)) return;
        const now = performance.now();
        if (now - lastWake < 100) return;
        lastWake = now;
        window.clearTimeout(account.timer);
        account.timer = undefined;
        listeners.forEach(listener => listener());
      },
    };
    accounts.set(clientId, account);
    window.addEventListener('focus', account.resume);
    document.addEventListener('visibilitychange', account.resume);
  }
  // Let each view finish its current read. Replacing it on every hint can
  // prevent a slow view from ever displaying a response during a burst.
  const {listeners} = account;
  let running = false, trailing = false;
  const update = async () => {
    if (running) {
      trailing = true;
      return;
    }
    running = true;
    try {
      do {
        trailing = false;
        await refresh();
      } while (trailing && listeners.has(update) && canRefresh(clientId));
    } finally {
      running = false;
    }
  };
  listeners.add(update);
  return () => {
    listeners.delete(update);
    if (listeners.size) return;
    window.clearTimeout(account.timer);
    window.removeEventListener('focus', account.resume);
    document.removeEventListener('visibilitychange', account.resume);
    accounts.delete(clientId);
  };
}
