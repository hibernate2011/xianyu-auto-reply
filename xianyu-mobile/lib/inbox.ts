import type { useRouter } from 'expo-router';
import type { InboxConversation } from '@/api/wrappers/inbox';

const notice = /^(?:[你您]有(?:一|\d+)条新消息|买家已拍下[，,]?\s*(?:待付款|等待付款)|等待[你您]发货)[！!。]?$/;
const placeholders = new Set([
  '系统', '系统消息', '交易消息', '未知用户', '买家', '闲鱼用户', '卡片消息',
  '我完成了评价', '对方完成了评价', '快给ta一个评价吧～',
  '卖家已发货', '买家已付款', '买家已确认收货', '超时未付款，系统关闭了订单',
]);

export function bestName(...names: (string | undefined)[]) {
  const valid = names.map((n) => n?.trim()).filter((n): n is string =>
    !!n && !placeholders.has(n) && !notice.test(n)
    && !/^(?:[0-9]+(?:@goofish)?|unknown|null|none|undefined|未知商品|\[.*\])$/i.test(n));
  return valid.find((n) => !n.includes('*')) || valid[0];
}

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
      name: bestName(conversation.otherUserName),
    },
  });
}
