import { useEffect } from 'react';
import { AppState } from 'react-native';
import { getInboxSummary, syncInboxHistory } from '@/api/wrappers/inbox';
import { useInboxStore } from '@/stores/inbox';

export function useInboxSync(server: string | null, token: string | null) {
  useEffect(() => {
    const inbox = useInboxStore.getState();
    inbox.reset();
    if (!server || !token) return;

    let socket: WebSocket | undefined;
    let reconnect: ReturnType<typeof setTimeout> | undefined;
    let refresh: ReturnType<typeof setTimeout> | undefined;
    let disposed = false;
    let foreground = AppState.currentState !== 'background' && AppState.currentState !== 'inactive';
    let failedAttempts = 0;
    let request = 0;

    async function refreshSummary() {
      if (disposed || !foreground) return;
      const id = ++request;
      try {
        const summary = await getInboxSummary();
        if (!disposed && id === request) inbox.setSummary(summary);
      } catch {
        // Keep the most recent counts until the next foreground refresh.
      }
    }

    function invalidate() {
      if (!foreground || refresh !== undefined) return;
      refresh = setTimeout(() => {
        refresh = undefined;
        inbox.invalidate();
      }, 200);
    }

    function connect() {
      if (!foreground || disposed || socket || reconnect !== undefined) return;
      const origin = server!.replace(/^http/, 'ws').replace(/\/$/, '');
      const connection = new WebSocket(`${origin}/api/v1/mobile-inbox/ws?token=${encodeURIComponent(token!)}`);
      socket = connection;
      connection.onmessage = ({ data }) => {
        if (socket !== connection) return;
        try {
          failedAttempts = 0;
          const event = JSON.parse(data);
          if (event.type === 'changed') invalidate();
          if (event.type === 'orders') inbox.ordersChanged(event.accountId);
        } catch {
          // Ignore malformed events, a later snapshot reconciles state.
        }
      };
      connection.onclose = ({ code }) => {
        if (socket !== connection) return;
        socket = undefined;
        if (!foreground || disposed || code === 4401 || code === 4403) return;
        const delay = Math.min(30_000, 1_000 * 2 ** Math.min(failedAttempts++, 5));
        reconnect = setTimeout(() => {
          reconnect = undefined;
          connect();
        }, delay);
      };
    }

    function disconnect() {
      if (reconnect !== undefined) clearTimeout(reconnect);
      reconnect = undefined;
      const previous = socket;
      socket = undefined;
      previous?.close();
    }

    const unsubscribe = useInboxStore.subscribe((state, previous) => {
      if (state.revision !== previous.revision) void refreshSummary();
    });
    const poll = setInterval(() => {
      if (!foreground) return;
      invalidate();
      void syncInboxHistory().catch(() => undefined);
    }, 45_000);
    const stateSubscription = AppState.addEventListener('change', (state) => {
      const active = state === 'active';
      if (active === foreground) return;
      foreground = active;
      if (active) {
        invalidate();
        connect();
        void syncInboxHistory().catch(() => undefined);
      } else {
        disconnect();
      }
    });
    connect();
    invalidate();
    void syncInboxHistory().catch(() => undefined);
    return () => {
      disposed = true;
      disconnect();
      if (refresh !== undefined) clearTimeout(refresh);
      clearInterval(poll);
      stateSubscription.remove();
      unsubscribe();
    };
  }, [server, token]);
}
