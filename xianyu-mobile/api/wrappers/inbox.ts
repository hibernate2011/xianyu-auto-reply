import { getApiClient } from './client';

const inboxPath = '/api/v1/mobile-inbox';

export interface InboxAccount {
  accountId: string;
  name: string;
  unreadCount: number;
  status: string;
  online: boolean | null;
}

export interface InboxSummary {
  accounts: InboxAccount[];
  unreadCount: number;
}

export interface InboxConversation {
  accountId: string;
  accountName: string;
  cid: string;
  otherUserId: string;
  otherUserName: string;
  otherUserAvatar: string;
  itemId?: string;
  itemTitle: string;
  lastMessageSummary: string;
  lastMessageTime: number;
  unreadCount: number;
  eventCursor: string;
  historyCursor: number | null;
}

export interface InboxPage {
  conversations: InboxConversation[];
  nextCursor: string | null;
}

interface InboxFilters {
  account_id?: string;
  unread_only: boolean;
  search: string;
  limit: number;
  cursor?: string;
}

interface ReadScope {
  event_cursor?: string;
  history_cursor?: number | null;
  message_ids?: string[];
  latest_time?: number;
}

function conversationPath(accountId: string, cid: string) {
  return `${inboxPath}/conversations/${encodeURIComponent(accountId)}/${encodeURIComponent(cid)}`;
}

export async function getInboxSummary(): Promise<InboxSummary> {
  const client = await getApiClient();
  const { data } = await (client.GET as any)(`${inboxPath}/summary`);
  return data;
}

export async function getInbox(filters: InboxFilters): Promise<InboxPage> {
  const client = await getApiClient();
  const { data } = await (client.GET as any)(`${inboxPath}/conversations`, { params: { query: filters } });
  return data;
}

export async function getInboxConversation(accountId: string, cid: string): Promise<InboxConversation> {
  const client = await getApiClient();
  const { data } = await (client.GET as any)(conversationPath(accountId, cid));
  return data;
}

export async function syncInboxHistory(): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)(`${inboxPath}/sync`);
}

export async function markInboxRead(accountId: string, cid: string, scope: ReadScope): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)(`${conversationPath(accountId, cid)}/read`, { body: scope });
}

/** 确认会话快照中的全部未读，包括聊天页尚未加载的历史消息。 */
export function markConversationRead(row: InboxConversation) {
  return markInboxRead(row.accountId, row.cid, {
    event_cursor: row.eventCursor,
    history_cursor: row.historyCursor,
  });
}

