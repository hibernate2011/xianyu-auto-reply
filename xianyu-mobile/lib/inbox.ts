import type { useRouter } from 'expo-router';
import type { InboxConversation } from '@/api/wrappers/inbox';

export function unreadLabel(count: number) {
  return count > 99 ? '99+' : String(count);
}

export function openInboxChat(router: ReturnType<typeof useRouter>, conversation: InboxConversation) {
  router.navigate({
    pathname: '/(tabs)/messages/[id]',
    params: {
      id: conversation.cid,
      account_id: conversation.accountId,
      account_name: conversation.accountName,
      buyer_id: conversation.otherUserId,
      name: conversation.otherUserName || conversation.otherUserId,
    },
  });
}
