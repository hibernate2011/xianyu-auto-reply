import { create } from 'zustand';
import type { InboxSummary } from '@/api/wrappers/inbox';

interface InboxState extends InboxSummary {
  revision: number;
  orderRevision: number;
  ordersChanged: (accountId: string) => void;
  activeChat: { accountId: string; cid: string } | null;
  setSummary: (summary: InboxSummary) => void;
  invalidate: () => void;
  setActiveChat: (chat: InboxState['activeChat']) => void;
  reset: () => void;
}

export const useInboxStore = create<InboxState>((set) => ({
  accounts: [],
  unreadCount: 0,
  revision: 0,
  orderRevision: 0,
  ordersChanged: (accountId) => {
    if (useInboxStore.getState().activeChat?.accountId === accountId) {
      set((state) => ({ orderRevision: state.orderRevision + 1 }));
    }
  },
  activeChat: null,
  setSummary: (summary) => set(summary),
  invalidate: () => set((state) => ({ revision: state.revision + 1 })),
  setActiveChat: (activeChat) => set({ activeChat }),
  reset: () => set((state) => ({ accounts: [], unreadCount: 0, activeChat: null, revision: state.revision + 1 })),
}));
