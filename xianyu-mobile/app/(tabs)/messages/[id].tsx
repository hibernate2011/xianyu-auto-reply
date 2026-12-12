import { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  TextInput,
  Pressable,
  KeyboardAvoidingView,
  Platform,
  Image,
  Modal,
  TouchableOpacity,
  Alert,
  ActivityIndicator,
  AppState,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { Stack, useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useColorScheme } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import {
  ChevronRight,
  Image as ImageIcon,
  MessageSquareText,
  Plus,
  ShoppingBag,
  Trash2,
  X,
} from 'lucide-react-native';
import { OrdersPanel } from '@/components/OrdersPanel';
import { CustomerOrderDetailModal } from '@/components/CustomerOrderDetailModal';
import { BlacklistButton } from '@/components/BlacklistButton';
import { Loading, Button, Input } from '@/components/ui';
import { colors, spacing, typography, radius } from '@/lib/theme';
import { wsManager } from '@/lib/ws';
import { chatTimeLabel } from '@/lib/chatTime';
import { getInboxConversation, markConversationRead, markInboxRead } from '@/api/wrappers/inbox';
import { getCustomerOrders, type CustomerOrder } from '@/api/wrappers/orders';
import { useInboxStore } from '@/stores/inbox';
import { useAuthStore } from '@/stores/auth';
import { useConfigStore } from '@/stores/config';
import {
  connectAccount,
  getMessages,
  sendMessage,
  sendImageMessage,
  recallMessage,
  getQuickPhrases,
  createQuickPhrase,
  updateQuickPhrase,
  deleteQuickPhrase,
  type ChatMessage,
  type QuickPhrase,
} from '@/api/wrappers/chat';

/** 消息撤回时间窗口（2 分钟） */
const RECALL_WINDOW_MS = 2 * 60 * 1000;

export default function ChatDetailScreen() {
  const route = useLocalSearchParams<ChatParams>();
  return <ChatDetail key={JSON.stringify([route.account_id, route.id])} {...route} />;
}

type ChatParams = { id: string; account_id: string; name?: string; buyer_id?: string; account_name?: string };

function peerId(id?: string) {
  const value = id?.trim().replace(/@goofish$/, '');
  return value && !/^(0|unknown|null|undefined|2222880673631)$/i.test(value) ? value : undefined;
}

function bestName(...names: (string | undefined)[]) {
  const valid = names.map((n) => n?.trim()).filter((n): n is string =>
    !!n && !/^(?:[0-9]+(?:@goofish)?|unknown|系统|系统消息|交易消息|未知用户|买家|闲鱼用户|卡片消息|\[.*\])$/i.test(n));
  return valid.find((n) => !n.includes('*')) || valid[0];
}

function mergeMessages(left: ChatMessage[], right: ChatMessage[]) {
  const merged = new Map<string, ChatMessage>();
  for (const message of [...left, ...right]) {
    const key = message.messageId || JSON.stringify([message.time, message.senderId, message.text, message.images]);
    merged.set(key, message.messageId ? message : { ...message, messageId: key });
  }
  return [...merged.values()].sort((a, b) => a.time - b.time);
}

function ChatDetail({ id, account_id, name: initialName, buyer_id: initialBuyer, account_name }: ChatParams) {
  const scheme = useColorScheme();
  const c = colors[scheme === 'dark' ? 'dark' : 'light'];
  const server = useConfigStore((state) => state.serverUrl);
  const authToken = useAuthStore((state) => state.token);
  const [name, setName] = useState(bestName(initialName));
  const [buyer_id, setBuyer] = useState(peerId(initialBuyer));
  const [accountName, setAccountName] = useState(account_name);
  const [chatError, setChatError] = useState('');

  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [inputText, setInputText] = useState('');
  const [loading, setLoading] = useState(true);
  const [sending, setSending] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [previewImage, setPreviewImage] = useState<string | null>(null);
  const [showOrders, setShowOrders] = useState(false);
  const [orders, setOrders] = useState<CustomerOrder[] | null>(null);
  const [ordersLoading, setOrdersLoading] = useState(false);
  const [ordersError, setOrdersError] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<CustomerOrder | null>(null);
  const ordersRequest = useRef<AbortController | null>(null);

  // 快捷短语
  const [phrases, setPhrases] = useState<QuickPhrase[]>([]);
  const [phrasesLoading, setPhrasesLoading] = useState(false);
  const [showPhrases, setShowPhrases] = useState(false);
  const [phraseModalVisible, setPhraseModalVisible] = useState(false);
  const [editingPhrase, setEditingPhrase] = useState<QuickPhrase | null>(null);
  const [phraseTitle, setPhraseTitle] = useState('');
  const [phraseContent, setPhraseContent] = useState('');
  const [savingPhrase, setSavingPhrase] = useState(false);

  // 消息撤回操作菜单
  const [recallTarget, setRecallTarget] = useState<ChatMessage | null>(null);
  const [recalling, setRecalling] = useState(false);

  const listRef = useRef<FlatList>(null);
  // 头部插入历史消息时保持阅读位置（onContentSizeChange 不滚到底部）
  const prependingRef = useRef(false);
  const cursorRef = useRef<number | null>(null);
  const hasMoreRef = useRef(true);
  // 头部插入历史消息的并发锁（同步 ref，state 异步更新拦不住快速二次触发）
  const loadingMoreRef = useRef(false);
  const active = useRef(false);
  const session = useRef(0);
  const loadingLatest = useRef(false);
  const observed = useRef<ChatMessage[]>([]);

  const acknowledge = useCallback((loaded: ChatMessage[]) => {
    if (!active.current || AppState.currentState !== 'active' || loaded.length === 0) return;
    if (useConfigStore.getState().serverUrl !== server || useAuthStore.getState().token !== authToken) return;
    const seen = mergeMessages(observed.current, loaded);
    observed.current = seen.slice(-40);
    const messageIds = [...new Set(seen.filter((item) => !item.isSelf && item.messageId.length <= 200)
      .map((item) => item.messageId))];
    const latestTime = seen[seen.length - 1].time;
    void markInboxRead(account_id, id, { message_ids: messageIds, latest_time: latestTime }).catch(() => undefined);
  }, [account_id, authToken, id, server]);

  // Re-evaluate on history pagination, live events and late order responses.
  useEffect(() => {
    const peers = messages.filter((m) => !m.isSelf && m.type !== 'system' && peerId(m.senderId));
    const ids = new Set(peers.map((m) => peerId(m.senderId)));
    const buyer = buyer_id || (ids.size === 1 ? peerId(peers[0].senderId) : undefined);
    if (!buyer) return;
    if (!buyer_id) setBuyer(buyer);
    let messageName: string | undefined;
    for (let i = peers.length - 1; i >= 0; i--) {
      if (peerId(peers[i].senderId) !== buyer) continue;
      messageName = bestName(messageName, peers[i].senderName);
      if (messageName && !messageName.includes('*')) break;
    }
    const fromOrders = orders?.filter((o) => peerId(o.buyer_id) === buyer).map((o) => o.buyer_nick) ?? [];
    setName((current) => bestName(current, messageName, ...fromOrders));
  }, [messages, buyer_id, orders]);

  const loadMessages = useCallback(
    async (append: boolean, showLoading = true) => {
      if (!account_id || !id || !server || !authToken || !active.current) return;
      if (append && !hasMoreRef.current) return;
      // 头部插入防抖：用同步 ref 拦截并发，避免在 cursor 更新前重复触发导致同一页历史被预插两遍
      if (loadingLatest.current || loadingMoreRef.current) return;
      const epoch = session.current;

      try {
        if (!append) {
          loadingLatest.current = true;
          if (showLoading) setLoading(true);
          wsManager.configure(server, authToken);
          await connectAccount(account_id);
          if (epoch !== session.current) return;
          wsManager.connect(account_id);
        }
        else {
          setLoadingMore(true);
          loadingMoreRef.current = true;
          // 标记本次是头部插入历史消息，onContentSizeChange 时保持阅读位置不滚底
          prependingRef.current = true;
        }

        const resp = await getMessages(
          account_id,
          id,
          append ? cursorRef.current : null,
        );

        if (epoch !== session.current) return;
        setChatError('');
        setMessages((prev) => mergeMessages(prev, resp.messages));
        acknowledge(resp.messages);
        if (append || cursorRef.current == null) {
          cursorRef.current = resp.nextCursor;
          hasMoreRef.current = resp.hasMore;
        }
      } catch (e) {
        if (epoch === session.current) {
          setChatError((e as Error).message || '加载消息失败');
          prependingRef.current = false;
        }
      } finally {
        if (epoch === session.current) {
          loadingLatest.current = false;
          loadingMoreRef.current = false;
          setLoading(false);
          setLoadingMore(false);
          if (append) setTimeout(() => { prependingRef.current = false; }, 400);
        }
      }
    },
    [account_id, acknowledge, authToken, id, server],
  );

  useFocusEffect(useCallback(() => {
    if (!account_id || !id) return;
    active.current = true;
    const epoch = ++session.current;
    useInboxStore.getState().setActiveChat({ accountId: account_id, cid: id });
    if (!peerId(initialBuyer) || !account_name || !bestName(initialName)) {
      void getInboxConversation(account_id, id).then((row) => {
        if (epoch !== session.current) return;
        setBuyer((value) => peerId(row.otherUserId) || value);
        setName((value) => bestName(row.otherUserName, value));
        setAccountName((value) => row.accountName || value);
        // 从推送直接进入时没有列表快照，使用刚获取的会话游标。
        if (row.unreadCount > 0 && AppState.currentState === 'active') {
          return markConversationRead(row).then(() => useInboxStore.getState().invalidate());
        }
      }).catch(() => undefined);
    }
    const unsub = wsManager.onMessage((accountId, cid, message) => {
      if (accountId !== account_id || cid !== id) return;
      setMessages((prev) => mergeMessages(prev, [message]));
      acknowledge([message]);
    });
    // A live chat event can reach the detail socket just before the inbox transaction commits.
    const unsubscribeInbox = useInboxStore.subscribe((value, previous) => {
      if (value.revision !== previous.revision) acknowledge(observed.current);
    });
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') void loadMessages(false, false);
    });
    void loadMessages(false);
    return () => {
      session.current += 1;
      active.current = false;
      loadingLatest.current = false;
      loadingMoreRef.current = false;
      unsub();
      unsubscribeInbox();
      appState.remove();
      wsManager.disconnect(account_id);
      useInboxStore.getState().setActiveChat(null);
    };
  }, [account_id, account_name, acknowledge, id, initialBuyer, initialName, loadMessages]));

  const refreshOrders = useCallback(async () => {
    if (!account_id || !id || !server || !authToken || !active.current) return;
    ordersRequest.current?.abort();
    const request = new AbortController();
    ordersRequest.current = request;
    setOrdersLoading(true);
    setOrdersError('');
    try {
      const list = await getCustomerOrders(account_id, buyer_id, id, request.signal);
      if (!request.signal.aborted) {
        setOrders(list);
        const buyers = new Set(list.filter((o) => o.match_type === 'related')
          .map((o) => peerId(o.buyer_id)).filter(Boolean));
        if (!buyer_id && buyers.size === 1) setBuyer([...buyers][0]);
      }
    } catch (e) {
      if (!request.signal.aborted) {
        setOrdersError(e instanceof Error && e.message ? e.message : '加载订单失败');
      }
    } finally {
      if (ordersRequest.current === request) {
        ordersRequest.current = null;
        setOrdersLoading(false);
      }
    }
  }, [account_id, authToken, buyer_id, id, server]);

  useFocusEffect(useCallback(() => {
    void refreshOrders();
    let delayed: ReturnType<typeof setTimeout> | undefined;
    let retry: ReturnType<typeof setTimeout> | undefined;
    function schedule(delay: number) {
      clearTimeout(delayed);
      delayed = setTimeout(() => void refreshOrders(), delay);
    }
    const unsubscribe = useInboxStore.subscribe((state, previous) => {
      if (state.orderRevision !== previous.orderRevision) {
        schedule(300);
        const epoch = session.current;
        void getInboxConversation(account_id, id).then((row) => {
          if (epoch !== session.current) return;
          setBuyer((value) => peerId(row.otherUserId) || value);
          setName((value) => bestName(row.otherUserName, value));
        }).catch(() => undefined);
      }
    });
    const unsubscribeMessages = wsManager.onMessage((account, cid, message) => {
      if (account !== account_id || cid !== id) return;
      if (message.type === 'card' || /付款|拍下|发货|退款|订单|确认收货/.test(message.text)) {
        schedule(900);
        clearTimeout(retry);
        retry = setTimeout(() => schedule(0), 4500);
      }
    });
    const foreground = AppState.addEventListener('change', (state) => {
      if (state === 'active') schedule(300);
    });
    return () => {
      clearTimeout(delayed);
      clearTimeout(retry);
      unsubscribe();
      unsubscribeMessages();
      foreground.remove();
      ordersRequest.current?.abort();
      ordersRequest.current = null;
    };
  }, [account_id, id, refreshOrders]));

  function openOrders() {
    setShowOrders(true);
    if (!ordersRequest.current) void refreshOrders();
  }

  // 加载快捷短语
  const loadPhrases = useCallback(async () => {
    setPhrasesLoading(true);
    try {
      const list = await getQuickPhrases();
      setPhrases(list);
    } catch (e) {
      console.error('加载快捷短语失败', e);
    } finally {
      setPhrasesLoading(false);
    }
  }, []);

  useEffect(() => {
    loadPhrases();
  }, [loadPhrases]);

  /** 标记某条乐观消息为发送失败 */
  function markFailed(messageId: string, reason: string) {
    setMessages((prev) =>
      prev.map((m) =>
        m.messageId === messageId ? { ...m, failed: true, failReason: reason } : m,
      ),
    );
  }

  async function handleSend() {
    if (!inputText.trim() || !account_id || !id || !buyer_id || sending) return;
    const text = inputText.trim();
    setInputText('');
    setSending(true);

    const optimisticMsg: ChatMessage = {
      messageId: `local-${Date.now()}`,
      senderId: 'self',
      senderName: '我',
      isSelf: true,
      type: 'text',
      text,
      images: [],
      time: Date.now(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      const res = await sendMessage(account_id, id, buyer_id, text);
      if (!res.success) markFailed(optimisticMsg.messageId, res.message || '发送失败');
    } catch (e) {
      markFailed(optimisticMsg.messageId, (e as Error).message);
    } finally {
      setSending(false);
    }
  }

  /** 发送一条文本内容（用于快捷短语） */
  async function handleSendPhrase(content: string) {
    const text = content.trim();
    if (!text || !account_id || !id || !buyer_id || sending) return;
    setSending(true);

    const optimisticMsg: ChatMessage = {
      messageId: `local-${Date.now()}`,
      senderId: 'self',
      senderName: '我',
      isSelf: true,
      type: 'text',
      text,
      images: [],
      time: Date.now(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      const res = await sendMessage(account_id, id, buyer_id, text);
      if (!res.success) markFailed(optimisticMsg.messageId, res.message || '发送失败');
    } catch (e) {
      markFailed(optimisticMsg.messageId, (e as Error).message);
    } finally {
      setSending(false);
    }
  }

  /** 选择并发送图片 */
  async function handleImagePick() {
    if (!account_id || !id || !buyer_id || sending) return;

    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'],
      allowsEditing: false,
      quality: 0.8,
    });
    if (result.canceled || !result.assets || result.assets.length === 0) return;

    const asset = result.assets[0];
    const uri = asset.uri;
    setSending(true);

    const optimisticMsg: ChatMessage = {
      messageId: `local-img-${Date.now()}`,
      senderId: 'self',
      senderName: '我',
      isSelf: true,
      type: 'image',
      text: '',
      images: [uri],
      time: Date.now(),
    };
    setMessages((prev) => [...prev, optimisticMsg]);

    try {
      await sendImageMessage(account_id, id, buyer_id, uri);
    } catch (e) {
      markFailed(optimisticMsg.messageId, (e as Error).message);
    } finally {
      setSending(false);
    }
  }

  /** 长按自己的消息：弹出撤回操作菜单 */
  function handleMessageLongPress(message: ChatMessage) {
    // 仅自己发送的、非系统、未失败的消息可撤回
    if (!message.isSelf || message.type === 'system' || message.failed) return;
    if (Date.now() - message.time >= RECALL_WINDOW_MS) {
      Alert.alert('提示', '该消息已超过 2 分钟，无法撤回');
      return;
    }
    setRecallTarget(message);
  }

  /** 执行撤回 */
  async function handleRecall() {
    const target = recallTarget;
    if (!target || !account_id || recalling) return;
    setRecalling(true);
    try {
      await recallMessage(account_id, target.messageId, target.time);
      setMessages((prev) =>
        prev.map((m) =>
          m.messageId === target.messageId
            ? { ...m, type: 'system', text: '你撤回了一条消息', images: [] }
            : m,
        ),
      );
      setRecallTarget(null);
    } catch (e) {
      Alert.alert('撤回失败', (e as Error).message);
    } finally {
      setRecalling(false);
    }
  }

  /** 打开快捷短语编辑/新建弹窗 */
  function openPhraseEditor(phrase?: QuickPhrase) {
    setEditingPhrase(phrase ?? null);
    setPhraseTitle(phrase?.title ?? '');
    setPhraseContent(phrase?.content ?? '');
    setPhraseModalVisible(true);
  }

  /** 长按快捷短语：编辑/删除菜单 */
  function handlePhraseLongPress(phrase: QuickPhrase) {
    Alert.alert(phrase.title, undefined, [
      { text: '编辑', onPress: () => openPhraseEditor(phrase) },
      {
        text: '删除',
        style: 'destructive',
        onPress: () => handleDeletePhrase(phrase),
      },
      { text: '取消', style: 'cancel' },
    ]);
  }

  /** 保存（新建或更新）快捷短语 */
  async function savePhrase() {
    const title = phraseTitle.trim();
    const content = phraseContent.trim();
    if (!title || !content || savingPhrase) return;
    setSavingPhrase(true);
    try {
      if (editingPhrase) {
        await updateQuickPhrase(editingPhrase.id, title, content);
      } else {
        await createQuickPhrase(title, content);
      }
      setPhraseModalVisible(false);
      await loadPhrases();
    } catch (e) {
      Alert.alert('保存失败', (e as Error).message);
    } finally {
      setSavingPhrase(false);
    }
  }

  /** 删除快捷短语 */
  async function handleDeletePhrase(phrase: QuickPhrase) {
    Alert.alert('删除快捷短语', `确定删除"${phrase.title}"吗？`, [
      { text: '取消', style: 'cancel' },
      {
        text: '删除',
        style: 'destructive',
        onPress: async () => {
          try {
            await deleteQuickPhrase(phrase.id);
            await loadPhrases();
          } catch (e) {
            Alert.alert('删除失败', (e as Error).message);
          }
        },
      },
    ]);
  }

  const renderBubble = useCallback(
    (item: ChatMessage) => (
      <Pressable
        onLongPress={() => handleMessageLongPress(item)}
        delayLongPress={400}
        style={[styles.msgRow, item.isSelf ? styles.msgRowSelf : styles.msgRowOther]}
      >
        {!item.isSelf && (
          <View style={[styles.msgAvatar, { backgroundColor: c.primary }]}>
            <Text style={styles.msgAvatarText}>{(name || '?').charAt(0)}</Text>
          </View>
        )}
        <View
          style={[
            styles.msgBubble,
            {
              backgroundColor: item.isSelf ? c.primary : c.surface,
              borderColor: c.border,
            },
          ]}
        >
          {item.type === 'text' && (
            <Text style={[styles.msgText, { color: item.isSelf ? '#FFF' : c.text }]}>
              {item.text}
            </Text>
          )}
          {item.type === 'image' && item.images.length > 0 && (
            <TouchableOpacity
              onPress={() => item.images[0] && setPreviewImage(item.images[0])}
            >
              <Image
                source={{ uri: item.images[0] }}
                style={styles.msgImage}
                resizeMode="cover"
              />
            </TouchableOpacity>
          )}
          {item.type === 'system' && (
            <Text style={[styles.msgSystem, { color: c.textMuted }]}>{item.text}</Text>
          )}
          {item.failed && (
            <Text style={[styles.msgFailed, { color: c.error }]}>
              ⚠ {item.failReason || '发送失败'}
            </Text>
          )}
        </View>
      </Pressable>
    ),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [id, account_id, name, c.primary, c.surface, c.border, c.text, c.textMuted, c.error, recalling],
  );

  const renderMessage = useCallback(
    ({ item, index }: { item: ChatMessage; index: number }) => {
      const label = chatTimeLabel(item.time, messages[index - 1]?.time, new Date());
      return (
        <>
          {!!label && <Text style={[styles.msgTime, { color: c.textMuted }]}>{label}</Text>}
          {renderBubble(item)}
        </>
      );
    },
    [messages, renderBubble, c.textMuted],
  );

  const navigationOptions = useMemo(() => ({
    headerTitle: () => (
      <View style={styles.navigationTitle}>
        <Text style={[styles.navigationName, { color: c.text }]} numberOfLines={1}>{name || buyer_id || '聊天'}</Text>
        {!!(accountName || account_id) && (
          <Text style={[styles.navigationAccount, { color: c.textSecondary }]} numberOfLines={1}>
            {accountName || account_id}
          </Text>
        )}
      </View>
    ),
  }), [accountName, account_id, buyer_id, c.text, c.textSecondary, name]);
  const screenOptions = <Stack.Screen options={navigationOptions} />;

  if (loading) {
    return (
      <>
        {screenOptions}
        <SafeAreaView style={[styles.container, { backgroundColor: c.background }]}>
          <Loading label="加载消息..." />
        </SafeAreaView>
      </>
    );
  }

  const latestOrder = orders?.[0];
  const orderCount = orders?.length ?? 0;
  const orderTitle = latestOrder && (latestOrder.item_title || latestOrder.item_id || latestOrder.order_no);

  return (
    <SafeAreaView style={[styles.container, { backgroundColor: c.background }]} edges={['bottom']}>
      {screenOptions}
      <KeyboardAvoidingView
        style={styles.container}
        behavior={Platform.OS === 'ios' ? 'padding' : undefined}
        keyboardVerticalOffset={90}
      >
        <View style={[styles.chatHeader, { backgroundColor: c.surface, borderBottomColor: c.border }]}>
          {latestOrder && !ordersError ? (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={`查看订单详情，${orderTitle}`}
              onPress={() => setSelectedOrder(latestOrder)}
              style={({ pressed }) => [styles.orderLink, pressed && styles.pressed]}
            >
              <ShoppingBag size={18} color={c.primary} />
              <Text style={[styles.orderTitle, { color: c.text }]} numberOfLines={2}>{latestOrder.match_type === 'history' ? '买家历史订单 · ' : ''}{orderTitle}</Text>
              <ChevronRight size={16} color={c.textSecondary} />
            </Pressable>
          ) : ordersError && !ordersLoading ? (
            <Pressable accessibilityRole="button" onPress={refreshOrders} style={styles.orderLink}>
              <Text style={[styles.orderHint, { color: c.error }]}>加载订单失败，点此重试</Text>
            </Pressable>
          ) : (
            <View style={styles.orderLink}>
              <ShoppingBag size={18} color={c.textMuted} />
              <Text style={[styles.orderHint, { color: c.textSecondary }]}>
                {ordersLoading || orders === null ? '正在查询订单…' : '暂无关联订单'}
              </Text>
            </View>
          )}
          {orderCount > 1 && (
            <Pressable
              accessibilityRole="button"
              accessibilityLabel="查看关联订单列表"
              onPress={openOrders}
              style={styles.orderCount}
            >
              <Text style={[typography.small, { color: c.primary }]}>{orderCount} 笔</Text>
            </Pressable>
          )}
          {account_id && id && (
            <BlacklistButton accountId={account_id} cid={id} />
          )}
        </View>

        {!!chatError && <Pressable onPress={() => { void loadMessages(false, messages.length === 0); }} style={styles.loadMoreBar}>
          <Text style={[typography.small, { color: c.error }]}>{chatError}，点此重试</Text>
        </Pressable>}

        {hasMoreRef.current && messages.length > 0 && (
          <Pressable
            onPress={() => loadMessages(true)}
            style={styles.loadMoreBar}
          >
            <Text style={[styles.loadMoreText, { color: c.primary }]}>
              {loadingMore ? '加载中...' : '加载更早的消息'}
            </Text>
          </Pressable>
        )}

        <FlatList
          ref={listRef}
          data={messages}
          keyExtractor={(item) => item.messageId}
          renderItem={renderMessage}
          // 聊天消息频繁追加，保留稍大的渲染窗口保证滚动流畅
          windowSize={11}
          contentContainerStyle={styles.msgList}
          onContentSizeChange={() => {
            if (prependingRef.current) {
              // 历史消息头部插入完成，保持当前阅读位置
              prependingRef.current = false;
              return;
            }
            listRef.current?.scrollToEnd({ animated: true });
          }}
          ListEmptyComponent={
            <View style={styles.empty}>
              <Text style={[styles.emptyText, { color: c.textMuted }]}>
                暂无消息，发送第一条消息吧
              </Text>
            </View>
          }
        />

        {/* 快捷短语面板 */}
        {showPhrases && (
          <View
            style={[styles.phrasePanel, { backgroundColor: c.surface, borderTopColor: c.border }]}
          >
            {phrasesLoading && phrases.length === 0 ? (
              <Text style={[styles.phraseEmpty, { color: c.textMuted }]}>加载中...</Text>
            ) : phrases.length === 0 ? (
              <Pressable
                style={[styles.phraseAddFirst, { borderColor: c.border }]}
                onPress={() => openPhraseEditor()}
              >
                <Plus size={16} color={c.primary} />
                <Text style={[styles.phraseAddFirstText, { color: c.primary }]}>
                  添加快捷短语
                </Text>
              </Pressable>
            ) : (
              <FlatList
                horizontal
                style={styles.phraseScroll}
                data={phrases}
                keyExtractor={(p) => String(p.id)}
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.phraseList}
                ListFooterComponent={
                  <Pressable
                    style={[styles.phraseAddChip, { borderColor: c.border }]}
                    onPress={() => openPhraseEditor()}
                  >
                    <Plus size={16} color={c.textSecondary} />
                  </Pressable>
                }
                renderItem={({ item: p }) => (
                  <TouchableOpacity
                    style={[styles.phraseChip, { backgroundColor: c.background, borderColor: c.border }]}
                    onPress={() => handleSendPhrase(p.content)}
                    onLongPress={() => handlePhraseLongPress(p)}
                    delayLongPress={400}
                  >
                    <Text style={[styles.phraseChipTitle, { color: c.text }]} numberOfLines={1}>
                      {p.title}
                    </Text>
                    <Text style={[styles.phraseChipContent, { color: c.textMuted }]} numberOfLines={1}>
                      {p.content}
                    </Text>
                  </TouchableOpacity>
                )}
              />
            )}
          </View>
        )}

        <View style={[styles.inputBar, { backgroundColor: c.surface, borderTopColor: c.border }]}>
          {/* 图片发送按钮 */}
          <Pressable
            onPress={handleImagePick}
            disabled={sending}
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: pressed || sending ? 0.5 : 1 },
            ]}
          >
            <ImageIcon size={24} color={c.text} />
          </Pressable>

          {/* 快捷短语展开/收起 */}
          <Pressable
            onPress={() => setShowPhrases((v) => !v)}
            style={({ pressed }) => [
              styles.iconBtn,
              {
                backgroundColor: showPhrases ? c.primaryLight : 'transparent',
                opacity: pressed ? 0.6 : 1,
              },
            ]}
          >
            <MessageSquareText size={24} color={showPhrases ? c.primary : c.text} />
          </Pressable>

          {/* 客户订单面板 */}
          <Pressable
            onPress={openOrders}
            accessibilityRole="button"
            accessibilityLabel="查看客户订单"
            style={({ pressed }) => [
              styles.iconBtn,
              { opacity: pressed ? 0.6 : 1 },
            ]}
          >
            <ShoppingBag size={24} color={c.text} />
          </Pressable>

          <TextInput
            value={inputText}
            onChangeText={setInputText}
            placeholder="输入消息..."
            placeholderTextColor={c.textMuted}
            style={[styles.input, { color: c.text, backgroundColor: c.background }]}
            multiline
            maxLength={500}
            editable={!sending}
          />
          <Pressable
            onPress={handleSend}
            disabled={!inputText.trim() || sending}
            style={[styles.sendBtn, { backgroundColor: inputText.trim() ? c.primary : c.border }]}
          >
            {sending ? (
              <ActivityIndicator color="#FFF" />
            ) : (
              <Text style={styles.sendBtnText}>发送</Text>
            )}
          </Pressable>
        </View>
      </KeyboardAvoidingView>

      {/* 图片预览 */}
      <Modal visible={previewImage !== null} transparent onRequestClose={() => setPreviewImage(null)}>
        <View style={styles.previewOverlay}>
          <TouchableOpacity style={styles.previewClose} onPress={() => setPreviewImage(null)}>
            <Text style={styles.previewCloseText}>✕</Text>
          </TouchableOpacity>
          {previewImage && (
            <Image
              source={{ uri: previewImage }}
              style={styles.previewImage}
              resizeMode="contain"
            />
          )}
        </View>
      </Modal>

      {/* 客户订单面板 */}
      <Modal visible={showOrders} animationType="slide" onRequestClose={() => setShowOrders(false)}>
        <View style={[styles.ordersModal, { backgroundColor: c.background }]}>
          <View style={[styles.ordersHeader, { backgroundColor: c.surface, borderBottomColor: c.border }]}>
            <Text style={[styles.ordersTitle, { color: c.text }]}>客户订单</Text>
            <Pressable onPress={() => setShowOrders(false)} style={styles.ordersClose}>
              <X size={24} color={c.text} />
            </Pressable>
          </View>
          {showOrders && account_id && id ? (
            <OrdersPanel orders={orders} refreshing={ordersLoading} error={ordersError} onRefresh={refreshOrders} />
          ) : (
            <View style={styles.empty}><Text style={{ color: c.textMuted }}>无订单信息</Text></View>
          )}
        </View>
      </Modal>

      {selectedOrder && (
        <CustomerOrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} />
      )}

      {/* 消息撤回操作菜单 */}
      <Modal
        visible={recallTarget !== null}
        transparent
        animationType="slide"
        onRequestClose={() => (recalling ? undefined : setRecallTarget(null))}
      >
        <Pressable style={styles.sheetOverlay} onPress={() => (recalling ? undefined : setRecallTarget(null))}>
          <Pressable style={[styles.sheet, { backgroundColor: c.surface }]} onPress={() => {}}>
            <View style={[styles.sheetHandle, { backgroundColor: c.border }]} />
            <Pressable
              style={[styles.sheetItem, styles.sheetItemBorder, { borderColor: c.border }]}
              onPress={handleRecall}
              disabled={recalling}
            >
              {recalling ? (
                <ActivityIndicator color={c.error} />
              ) : (
                <Text style={[styles.sheetItemText, { color: c.error }]}>撤回</Text>
              )}
            </Pressable>
            <Pressable
              style={styles.sheetItem}
              onPress={() => setRecallTarget(null)}
              disabled={recalling}
            >
              <Text style={[styles.sheetItemText, { color: c.text }]}>取消</Text>
            </Pressable>
          </Pressable>
        </Pressable>
      </Modal>

      {/* 快捷短语编辑/新建弹窗 */}
      <Modal
        visible={phraseModalVisible}
        transparent
        animationType="slide"
        onRequestClose={() => setPhraseModalVisible(false)}
      >
        <Pressable style={styles.sheetOverlay} onPress={() => setPhraseModalVisible(false)}>
          <Pressable
            style={[styles.sheet, styles.phraseEditorSheet, { backgroundColor: c.surface }]}
            onPress={() => {}}
          >
            <View style={styles.phraseEditorHeader}>
              <Text style={[styles.phraseEditorTitle, { color: c.text }]}>
                {editingPhrase ? '编辑短语' : '新建短语'}
              </Text>
              <Pressable onPress={() => setPhraseModalVisible(false)} disabled={savingPhrase}>
                <X size={20} color={c.text} />
              </Pressable>
            </View>

            <Text style={[styles.fieldLabel, { color: c.textSecondary }]}>标题</Text>
            <Input
              value={phraseTitle}
              onChangeText={setPhraseTitle}
              placeholder="短语标题（如：包邮）"
              maxLength={20}
              editable={!savingPhrase}
            />

            <Text style={[styles.fieldLabel, { color: c.textSecondary }]}>内容</Text>
            <Input
              value={phraseContent}
              onChangeText={setPhraseContent}
              placeholder="短语内容（如：亲，这款包邮哦~）"
              multiline
              maxLength={200}
              editable={!savingPhrase}
              style={styles.phraseContentInput}
            />

            <View style={styles.phraseEditorActions}>
              {editingPhrase && (
                <Pressable
                  style={[styles.editorDangerBtn, { borderColor: c.error }]}
                  onPress={() => {
                    const target = editingPhrase;
                    setPhraseModalVisible(false);
                    if (target) handleDeletePhrase(target);
                  }}
                  disabled={savingPhrase}
                >
                  <Trash2 size={16} color={c.error} />
                  <Text style={[styles.editorDangerText, { color: c.error }]}>删除</Text>
                </Pressable>
              )}
              <View style={{ flex: 1 }} />
              <Button
                label="取消"
                variant="ghost"
                onPress={() => setPhraseModalVisible(false)}
                disabled={savingPhrase}
              />
              <Button
                label={savingPhrase ? '保存中...' : '保存'}
                onPress={savePhrase}
                disabled={savingPhrase || !phraseTitle.trim() || !phraseContent.trim()}
              />
            </View>
          </Pressable>
        </Pressable>
      </Modal>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1 },
  loadMoreBar: { paddingVertical: spacing.sm, alignItems: 'center' },
  navigationTitle: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm, maxWidth: '100%' },
  navigationName: { ...typography.heading, flexShrink: 1 },
  navigationAccount: { ...typography.small, maxWidth: '48%', flexShrink: 1 },
  chatHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  orderLink: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: spacing.xs, minHeight: 44 },
  orderTitle: { ...typography.caption, fontWeight: '600', flexShrink: 1 },
  orderHint: { ...typography.caption, flexShrink: 1 },
  orderCount: { minHeight: 44, justifyContent: 'center', paddingHorizontal: spacing.xs },
  pressed: { opacity: 0.65 },
  loadMoreText: { ...typography.caption },
  msgList: { padding: spacing.md, gap: spacing.sm },
  msgTime: { ...typography.caption, textAlign: 'center', marginVertical: spacing.md },
  msgRow: { flexDirection: 'row', gap: spacing.sm, maxWidth: '100%' },
  msgRowSelf: { justifyContent: 'flex-end' },
  msgRowOther: { justifyContent: 'flex-start' },
  msgAvatar: {
    width: 32,
    height: 32,
    borderRadius: 16,
    alignItems: 'center',
    justifyContent: 'center',
  },
  msgAvatarText: { color: '#FFF', fontSize: 14, fontWeight: '600' },
  msgBubble: {
    maxWidth: '75%',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  msgText: { ...typography.body },
  msgImage: { width: 200, height: 200, borderRadius: radius.sm },
  msgSystem: { ...typography.caption, textAlign: 'center' },
  msgFailed: { ...typography.small, marginTop: spacing.xs },
  // 快捷短语面板
  phrasePanel: {
    paddingVertical: spacing.sm,
    borderTopWidth: 1,
  },
  // 横向列表必须给显式高度：默认 flexGrow:1 会撑满整屏；仅 flexGrow:0 时安卓初始测量会把文字压扁
  phraseScroll: { flexGrow: 0, minHeight: 64 },
  phraseList: { paddingHorizontal: spacing.md, gap: spacing.sm, alignItems: 'center' },
  phraseEmpty: { ...typography.body, textAlign: 'center', paddingVertical: spacing.md },
  phraseAddFirst: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: spacing.xs,
    marginHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  phraseAddFirstText: { ...typography.body, fontWeight: '600' },
  phraseChip: {
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.lg,
    borderWidth: 1,
    minWidth: 88,
    maxWidth: 160,
  },
  phraseChipTitle: { ...typography.caption, fontWeight: '600', marginBottom: 2 },
  phraseChipContent: { ...typography.small },
  phraseAddChip: {
    width: 40,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.lg,
    borderWidth: 1,
    borderStyle: 'dashed',
  },
  // 输入栏
  inputBar: {
    flexDirection: 'row',
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    gap: spacing.sm,
    borderTopWidth: 1,
    alignItems: 'flex-end',
  },
  iconBtn: {
    width: 36,
    height: 36,
    alignItems: 'center',
    justifyContent: 'center',
    borderRadius: radius.md,
  },
  input: {
    ...typography.body,
    flex: 1,
    minHeight: 36,
    maxHeight: 100,
    borderRadius: radius.md,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
  },
  sendBtn: {
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    minHeight: 36,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendBtnText: { color: '#FFF', fontWeight: '600' },
  empty: { alignItems: 'center', justifyContent: 'center', paddingVertical: 60 },
  emptyText: { ...typography.body },
  // 图片预览
  previewOverlay: {
    flex: 1,
    backgroundColor: 'rgba(0,0,0,0.9)',
    justifyContent: 'center',
    alignItems: 'center',
  },
  previewClose: { position: 'absolute', top: 50, right: 20, zIndex: 1 },
  previewCloseText: { color: '#FFF', fontSize: 28 },
  previewImage: { width: '90%', height: '70%' },
  // 操作菜单（底部弹窗）
  sheetOverlay: {
    flex: 1,
    justifyContent: 'flex-end',
    backgroundColor: 'rgba(0,0,0,0.4)',
  },
  sheet: {
    borderTopLeftRadius: radius.xl,
    borderTopRightRadius: radius.xl,
    paddingBottom: spacing.xl,
  },
  sheetHandle: {
    width: 36,
    height: 4,
    borderRadius: 2,
    alignSelf: 'center',
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  sheetItem: {
    paddingVertical: spacing.lg,
    alignItems: 'center',
  },
  sheetItemBorder: {
    borderTopWidth: 0,
    borderBottomWidth: 1,
  },
  sheetItemText: { ...typography.body, fontWeight: '600' },
  // 快捷短语编辑弹窗
  phraseEditorSheet: {
    padding: spacing.lg,
    maxHeight: '80%',
  },
  phraseEditorHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    marginBottom: spacing.md,
  },
  phraseEditorTitle: { ...typography.heading },
  fieldLabel: {
    ...typography.small,
    marginTop: spacing.sm,
    marginBottom: spacing.xs,
  },
  phraseContentInput: {
    minHeight: 72,
    maxHeight: 120,
    textAlignVertical: 'top',
  },
  phraseEditorActions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    marginTop: spacing.lg,
  },
  editorDangerBtn: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    paddingHorizontal: spacing.md,
    paddingVertical: spacing.sm,
    borderRadius: radius.md,
    borderWidth: 1,
  },
  editorDangerText: { ...typography.body, fontWeight: '600' },
  ordersModal: { flex: 1, marginTop: 50 },
  ordersHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: spacing.lg, paddingVertical: spacing.md, borderBottomWidth: 1 },
  ordersTitle: { ...typography.title },
  ordersClose: { padding: spacing.sm },
});
