import { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator, Alert, FlatList, Image, Modal, Pressable, RefreshControl, StyleSheet,
  Text, TextInput, View, useColorScheme,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useRouter } from 'expo-router';
import { Check, ChevronDown, MessageCircle, Search, X } from 'lucide-react-native';
import { EmptyState, SwipeableRow } from '@/components/ui';
import { getInbox, markConversationRead, syncInboxHistory, type InboxConversation } from '@/api/wrappers/inbox';
import { useInboxStore } from '@/stores/inbox';
import { useConfigStore } from '@/stores/config';
import { useAuthStore } from '@/stores/auth';
import { colors, radius, spacing, typography, type ThemeColors } from '@/lib/theme';
import { bestName, openInboxChat, unreadLabel } from '@/lib/inbox';
import { PushNotice } from '@/components/PushNotice';

const PAGE_SIZE = 40;

function conversationKey(row: InboxConversation) {
  return JSON.stringify([row.accountId, row.cid]);
}

function formatTime(timestamp: number) {
  if (!timestamp) return '';
  const date = new Date(timestamp);
  const now = new Date();
  if (now.getTime() - timestamp < 60_000) return '刚刚';
  if (date.toDateString() !== now.toDateString()) return `${date.getMonth() + 1}/${date.getDate()}`;
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export default function MessagesScreen() {
  const router = useRouter();
  const c = useColorScheme() === 'dark' ? colors.dark : colors.light;
  const { accounts, unreadCount, revision } = useInboxStore();
  const server = useConfigStore((state) => state.serverUrl);
  const authToken = useAuthStore((state) => state.token);
  const [accountId, setAccountId] = useState<string>();
  const [unreadOnly, setUnreadOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [search, setSearch] = useState('');
  const [accountQuery, setAccountQuery] = useState('');
  const [picker, setPicker] = useState(false);
  const [rows, setRows] = useState<InboxConversation[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');
  const [actionError, setActionError] = useState('');
  const nextCursor = useRef<string | null>(null);
  const loadedCount = useRef(PAGE_SIZE);
  const request = useRef(0);
  const inFlight = useRef(false);
  const account = accounts.find((item) => item.accountId === accountId);

  useEffect(() => {
    const timer = setTimeout(() => setSearch(query.trim()), 250);
    return () => clearTimeout(timer);
  }, [query]);

  const load = useCallback(async (mode: 'initial' | 'refresh' | 'update' | 'more') => {
    if (!server || !authToken || (mode === 'more' && (inFlight.current || !nextCursor.current))) return;
    const id = ++request.current;
    inFlight.current = true;
    setLoadingMore(mode === 'more');
    if (mode === 'initial') {
      setRows([]);
      setLoading(true);
      setActionError('');
      loadedCount.current = PAGE_SIZE;
      nextCursor.current = null;
    }
    if (mode === 'refresh') setRefreshing(true);
    try {
      const page = await getInbox({
        account_id: accountId, unread_only: unreadOnly, search,
        cursor: mode === 'more' ? nextCursor.current ?? undefined : undefined,
        limit: mode === 'update' ? Math.max(PAGE_SIZE, Math.min(loadedCount.current, 200)) : PAGE_SIZE,
      });
      if (id !== request.current) return;
      nextCursor.current = page.nextCursor;
      loadedCount.current = mode === 'more' ? loadedCount.current + page.conversations.length : page.conversations.length;
      setRows((previous) => {
        if (mode !== 'more') return page.conversations;
        const seen = new Set(previous.map(conversationKey));
        return [...previous, ...page.conversations.filter((row) => !seen.has(conversationKey(row)))];
      });
      setError('');
    } catch (cause) {
      if (id === request.current) setError((cause as Error).message || '收件箱暂时无法同步');
    } finally {
      if (id === request.current) {
        inFlight.current = false;
        setLoading(false);
        setRefreshing(false);
        setLoadingMore(false);
      }
    }
  }, [accountId, authToken, search, server, unreadOnly]);

  useEffect(() => {
    void load('initial');
    return () => { request.current += 1; };
  }, [load]);

  const previousRevision = useRef(revision);
  useEffect(() => {
    if (revision === previousRevision.current) return;
    previousRevision.current = revision;
    void load('update');
  }, [load, revision]);

  useEffect(() => { setAccountId(undefined); }, [server, authToken]);

  useFocusEffect(useCallback(() => {
    if (!server || !authToken) return;
    useInboxStore.getState().invalidate();
    void syncInboxHistory().catch(() => undefined);
  }, [authToken, server]));

  function refresh() {
    void syncInboxHistory().catch(() => undefined);
    void load('refresh');
  }

  const [markingAll, setMarkingAll] = useState(false);

  async function markAllRead() {
    const sameSession = () => useConfigStore.getState().serverUrl === server
      && useAuthStore.getState().token === authToken;
    setMarkingAll(true);
    setActionError('');
    try {
      // 先取完快照，避免写入已读后分页结果发生偏移。
      const pending = new Map<string, InboxConversation>();
      let cursor: string | undefined;
      do {
        if (!sameSession()) return;
        const page = await getInbox({ account_id: accountId, unread_only: true, search: '', limit: 200, cursor });
        for (const row of page.conversations) pending.set(conversationKey(row), row);
        cursor = page.nextCursor || undefined;
      } while (cursor);

      const snapshot = Array.from(pending.values());
      let failed = 0;
      for (let i = 0; i < snapshot.length; i += 4) {
        if (!sameSession()) return;
        const results = await Promise.allSettled(snapshot.slice(i, i + 4).map(markConversationRead));
        failed += results.filter((result) => result.status === 'rejected').length;
      }
      if (failed) setActionError(`${failed} 个会话标记失败，请重试`);
    } catch {
      setActionError('全部已读失败，请重试');
    } finally {
      setMarkingAll(false);
      useInboxStore.getState().invalidate();
    }
  }

  async function markRead(row: InboxConversation) {
    if (!row.unreadCount) return;
    setActionError('');
    const readRow = { ...row, unreadCount: 0 };
    setRows((previous) => previous.map((item) => item === row ? readRow : item));
    const before = useInboxStore.getState();
    const updated = before.accounts.map((item) => item.accountId === row.accountId
      ? { ...item, unreadCount: Math.max(0, item.unreadCount - row.unreadCount) }
      : item);
    before.setSummary({ accounts: updated, unreadCount: updated.reduce((sum, item) => sum + item.unreadCount, 0) });
    try {
      await markConversationRead(row);
    } catch {
      // 仅回滚本次乐观更新，避免覆盖新消息或其他会话的更新。
      setRows((previous) => previous.map((item) => item === readRow ? row : item));
      if (useInboxStore.getState().accounts === updated) {
        before.setSummary({ accounts: before.accounts, unreadCount: before.unreadCount });
      }
      setActionError('标记已读失败，请重试');
    } finally {
      useInboxStore.getState().invalidate();
    }
  }

  function selectAccount(next?: string) {
    setAccountId(next);
    setPicker(false);
    setAccountQuery('');
  }

  const filteredAccounts = accounts.filter((item) => item.name.toLowerCase().includes(accountQuery.trim().toLowerCase()))
    .sort((a, b) => Number(b.unreadCount > 0) - Number(a.unreadCount > 0));
  const activeUnread = account?.unreadCount ?? unreadCount;

  return (
    <SafeAreaView style={[styles.page, { backgroundColor: c.background }]} edges={['top', 'left', 'right']}>
      <View style={styles.header}>
        <Text style={[typography.largeTitle, { color: c.text }]}>消息</Text>
        <Pressable accessibilityRole="button" accessibilityLabel="按账号筛选" onPress={() => setPicker(true)}
          style={[styles.accountButton, { backgroundColor: c.surface, borderColor: c.border }]}>
          <Text numberOfLines={1} style={[typography.caption, { color: c.text, flexShrink: 1 }]}>{account?.name ?? '全部账号'}</Text>
          <ChevronDown size={16} color={c.textSecondary} />
        </Pressable>
      </View>

      <View style={[styles.search, { backgroundColor: c.surface, borderColor: c.border }]}>
        <Search size={18} color={c.textMuted} />
        <TextInput style={{ flex: 1, color: c.text, fontSize: 15 }} value={query} onChangeText={setQuery}
          maxLength={120} placeholder="搜索买家、商品或消息摘要" placeholderTextColor={c.textMuted} />
      </View>

      <View style={styles.controls}>
        {[false, true].map((value) => (
          <Pressable key={String(value)} accessibilityRole="button" accessibilityState={{ selected: unreadOnly === value }}
            onPress={() => setUnreadOnly(value)} style={[styles.filter, unreadOnly === value && { backgroundColor: c.primaryLight }]}>
            <Text style={[typography.caption, { color: unreadOnly === value ? c.primaryHover : c.textSecondary }]}>
              {value ? `未读${activeUnread ? ` ${unreadLabel(activeUnread)}` : ''}` : '全部会话'}
            </Text>
          </Pressable>
        ))}
        <Pressable accessibilityRole="button" disabled={markingAll || !activeUnread}
          style={[styles.filter, { marginLeft: 'auto' }]}
          onPress={() => Alert.alert('全部已读', `将「${account?.name ?? '全部账号'}」的所有会话标为已读？包括搜索结果以外的会话。`, [
            { text: '取消', style: 'cancel' },
            { text: '全部已读', onPress: () => void markAllRead() },
          ])}>
          <Text style={[typography.caption, { color: activeUnread ? c.primaryHover : c.textMuted }]}>
            {markingAll ? '处理中…' : '全部已读'}
          </Text>
        </Pressable>
      </View>

      <PushNotice />
      {!!(actionError || error) && <Text accessibilityRole="alert" style={[styles.feedback, { color: c.error }]}>{actionError || error}</Text>}
      {account && account.online === false && <Text style={[styles.feedback, { color: c.textSecondary }]}>当前账号接收中断，以下为最近同步的会话</Text>}

      {loading && rows.length === 0 ? <ActivityIndicator style={styles.loader} color={c.primary} /> : (
        <FlatList
          data={unreadOnly ? rows.filter((row) => row.unreadCount > 0) : rows}
          keyExtractor={conversationKey}
          style={{ backgroundColor: c.surface }}
          keyboardShouldPersistTaps="handled"
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={c.primary} />}
          onEndReached={() => void load('more')}
          onEndReachedThreshold={0.25}
          ListFooterComponent={loadingMore ? <ActivityIndicator style={styles.loader} color={c.primary} /> : undefined}
          ListEmptyComponent={<EmptyState icon={MessageCircle} title={error ? '收件箱同步失败' : unreadOnly ? '没有未读消息' : '暂无会话'}
            message={error ? '下拉重试' : search ? '试试其他搜索词' : !unreadOnly ? '已有会话同步后会出现在这里' : undefined} />}
          renderItem={({ item }) => (
            <SwipeableRow key={item.unreadCount > 0 ? 'unread' : 'read'}
              style={{ borderBottomColor: c.borderLight, borderBottomWidth: StyleSheet.hairlineWidth }}
              actions={[
                ...(item.unreadCount ? [{ label: '已读', bg: c.info, onPress: () => void markRead(item) }] : []),
                { label: '删除', bg: c.error, onPress: () => setRows((previous) => previous.filter(
                  (row) => row.accountId !== item.accountId || row.cid !== item.cid,
                )) },
              ]}
              onPress={() => {
                openInboxChat(router, item);
                void markRead(item);
              }}>
              <ConversationRow row={item} c={c} />
            </SwipeableRow>
          )}
        />
      )}

      <Modal visible={picker} transparent animationType="slide" onRequestClose={() => setPicker(false)}>
        <View style={[styles.modal, { backgroundColor: c.overlay }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={() => setPicker(false)} accessibilityLabel="关闭账号选择" />
          <SafeAreaView edges={['bottom']} style={[styles.sheet, { backgroundColor: c.surface }]}>
            <View style={styles.sheetHeader}>
              <Text style={[typography.heading, { color: c.text }]}>选择账号</Text>
              <Pressable hitSlop={10} onPress={() => setPicker(false)} accessibilityLabel="关闭"><X size={20} color={c.textSecondary} /></Pressable>
            </View>
            <TextInput style={[styles.accountSearch, { backgroundColor: c.surfaceAlt, color: c.text }]}
              placeholder="搜索账号" placeholderTextColor={c.textMuted} value={accountQuery} onChangeText={setAccountQuery} />
            <AccountRow name="全部账号" unread={unreadCount} selected={accountId === undefined} c={c} onPress={() => selectAccount()} />
            <FlatList data={filteredAccounts} keyExtractor={(item) => item.accountId} keyboardShouldPersistTaps="handled"
              renderItem={({ item }) => <AccountRow name={item.name} unread={item.unreadCount} selected={item.accountId === accountId}
                status={item.online === true ? '接收中' : item.status !== 'active' ? '账号已停用' : item.online === false ? '接收中断' : '状态未知'}
                c={c} onPress={() => selectAccount(item.accountId)} />} />
          </SafeAreaView>
        </View>
      </Modal>
    </SafeAreaView>
  );
}

function ConversationRow({ row, c }: { row: InboxConversation; c: ThemeColors }) {
  const name = bestName(row.otherUserName) || row.otherUserId || '买家';
  const unread = row.unreadCount > 0;
  return (
    <View style={styles.row}>
      {row.otherUserAvatar ? <Image source={{ uri: row.otherUserAvatar }} style={styles.avatar} /> : (
        <View style={[styles.avatar, { backgroundColor: c.primaryLight }]}>
          <Text style={[typography.heading, { color: c.primaryHover }]}>{Array.from(name)[0]}</Text>
        </View>
      )}
      <View style={styles.rowContent}>
        <View style={styles.rowLine}>
          <Text numberOfLines={1} style={[styles.buyer, { color: c.text }, unread && { fontWeight: '700' }]}>{name}</Text>
          <Text style={[typography.small, { color: c.textMuted }]}>{formatTime(row.lastMessageTime)}</Text>
        </View>
        <View style={styles.rowLine}>
          <Text numberOfLines={1} style={[typography.caption, { color: c.textSecondary, flex: 1 }]}>
            <Text style={{ color: c.primaryHover, fontWeight: '500' }}>{row.accountName}</Text>
            {row.lastMessageSummary ? ` · ${row.lastMessageSummary}` : row.itemTitle ? ` · ${row.itemTitle}` : ''}
          </Text>
          {unread && <UnreadBadge count={row.unreadCount} c={c} />}
        </View>
      </View>
    </View>
  );
}

function UnreadBadge({ count, c }: { count: number; c: ThemeColors }) {
  return <Text style={[styles.badge, { backgroundColor: c.primaryHover }]}>{unreadLabel(count)}</Text>;
}

function AccountRow({ name, status, unread, selected, c, onPress }: {
  name: string; status?: string; unread: number; selected: boolean; c: ThemeColors; onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ selected }} onPress={onPress}
      style={[styles.accountRow, { borderBottomColor: c.borderLight }]}>
      <View style={styles.rowContent}>
        <Text numberOfLines={1} style={[typography.body, { color: c.text }]}>{name}</Text>
        {!!status && <Text style={[typography.small, { color: status === '接收中' ? c.success : c.textSecondary }]}>{status}</Text>}
      </View>
      {unread > 0 && <UnreadBadge count={unread} c={c} />}
      {selected && <Check size={20} color={c.primaryHover} />}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  page: { flex: 1 },
  header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: spacing.xl },
  accountButton: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, maxWidth: '64%', minHeight: 42,
    borderWidth: 1, borderRadius: radius.full, paddingHorizontal: spacing.lg },
  search: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, minHeight: 44,
    borderWidth: 1, borderRadius: radius.lg, marginHorizontal: spacing.xl, paddingHorizontal: spacing.lg },
  controls: { flexDirection: 'row', gap: spacing.sm, paddingHorizontal: spacing.xl, paddingVertical: spacing.md },
  filter: { borderRadius: radius.full, paddingVertical: spacing.sm, paddingHorizontal: spacing.lg },
  feedback: { ...typography.small, paddingHorizontal: spacing.xl, paddingBottom: spacing.sm },
  loader: { margin: spacing.xl },
  row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: spacing.xl, paddingVertical: spacing.lg, gap: spacing.lg },
  avatar: { width: 46, height: 46, borderRadius: radius.full, alignItems: 'center', justifyContent: 'center' },
  rowContent: { flex: 1, gap: spacing.xs },
  rowLine: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  buyer: { ...typography.heading, flex: 1 },
  badge: { ...typography.small, fontWeight: '700', color: 'white', minWidth: 20, textAlign: 'center',
    borderRadius: radius.full, overflow: 'hidden', paddingVertical: 2, paddingHorizontal: 6 },
  modal: { flex: 1, justifyContent: 'flex-end' },
  sheet: { maxHeight: '76%', borderTopLeftRadius: radius.xl, borderTopRightRadius: radius.xl, paddingHorizontal: spacing.xl },
  sheetHeader: { paddingVertical: spacing.xl, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  accountSearch: { borderRadius: radius.lg, paddingHorizontal: spacing.lg, minHeight: 44 },
  accountRow: { minHeight: 56, paddingVertical: spacing.md, flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth },
});
