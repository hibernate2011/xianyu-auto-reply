import { useCallback, useState } from 'react';
import {
  View,
  Text,
  StyleSheet,
  FlatList,
  Pressable,
  RefreshControl,
  Alert,
  type ViewStyle,
} from 'react-native';
import { useColorScheme } from 'react-native';
import { Button, Card, Loading } from '@/components/ui';
import { CustomerOrderDetailModal } from '@/components/CustomerOrderDetailModal';
import { colors, spacing, typography, radius, type ThemeColors } from '@/lib/theme';
import { formatDateTime, getStatusMeta, toneColors } from '@/lib/orderStatus';
import {
  cancelOrder,
  noLogisticsDelivery,
  manualDelivery,
  type CustomerOrder,
} from '@/api/wrappers/orders';

interface OrdersPanelProps {
  orders: CustomerOrder[] | null;
  refreshing: boolean;
  error: string;
  onRefresh: () => Promise<void>;
}

// ============ 订单操作状态判定 ============

/** 处于「待发货」语义、可执行发货/取消操作的状态集合 */
const SHIPPABLE_STATUSES = ['pending_ship', 'pending', 'paid', '待发货'];

/** 可执行取消的状态集合（含待付款） */
const CANCELLABLE_STATUSES = [
  'pending_payment',
  'pending_ship',
  'pending',
  'paid',
  '待付款',
  '待发货',
];

function isShippable(status: string): boolean {
  return SHIPPABLE_STATUSES.includes(status);
}

function isCancellable(status: string): boolean {
  return CANCELLABLE_STATUSES.includes(status);
}

// ============ 组件 ============

type ActionType = 'cancel' | 'noLogistics' | 'manual';

export function OrdersPanel({ orders, refreshing, error, onRefresh }: OrdersPanelProps) {
  const scheme = useColorScheme();
  const dark = scheme === 'dark';
  const c: ThemeColors = colors[dark ? 'dark' : 'light'];

  const [actionOrderNo, setActionOrderNo] = useState<string | null>(null);
  const [actionType, setActionType] = useState<ActionType | null>(null);
  const [selectedOrder, setSelectedOrder] = useState<CustomerOrder | null>(null);

  const anyActionRunning = actionOrderNo !== null;

  const runAction = useCallback(
    (order: CustomerOrder, type: ActionType) => {
      if (anyActionRunning) return;
      const fn =
        type === 'cancel'
          ? cancelOrder
          : type === 'noLogistics'
            ? noLogisticsDelivery
            : manualDelivery;
      const verb =
        type === 'cancel'
          ? '取消该订单'
          : type === 'noLogistics'
            ? '执行无物流发货'
            : '执行发卡发货';
      Alert.alert('操作确认', `确定${verb}？`, [
        { text: '取消', style: 'cancel' },
        {
          text: '确定',
          style: 'default',
          onPress: async () => {
            setActionOrderNo(order.order_no);
            setActionType(type);
            try {
              await fn(order.order_no);
              Alert.alert('操作成功', `${verb}已完成`);
              await onRefresh();
            } catch (e) {
              Alert.alert('操作失败', (e as Error).message);
            } finally {
              setActionOrderNo(null);
              setActionType(null);
            }
          },
        },
      ]);
    },
    [anyActionRunning, onRefresh],
  );

  const isThisAction = (orderNo: string, type: ActionType) =>
    actionOrderNo === orderNo && actionType === type;

  const renderItem = ({ item }: { item: CustomerOrder }) => {
    const meta = getStatusMeta(item.status);
    const tc = toneColors(meta.tone, dark);
    const shippable = isShippable(item.status);
    const cancellable = isCancellable(item.status);

    return (
      <Card style={styles.orderCard}>
        {/* 点击商品信息区打开详情（独立 Pressable，避免与按钮嵌套） */}
        <Pressable
          onPress={() => setSelectedOrder(item)}
          style={({ pressed }) => [
            styles.cardTop,
            pressed && { opacity: 0.85 } as ViewStyle,
          ]}
        >
          <Text style={[styles.title, { color: c.text }]} numberOfLines={2}>
            {item.match_type === 'history' ? '买家历史订单 · ' : ''}{item.item_title || item.item_id || item.order_no}
          </Text>
          <View style={styles.metaRow}>
            <Text style={[styles.amount, { color: c.error }]}>
              ¥{item.amount || '--'}
            </Text>
            <Text style={[styles.qty, { color: c.textSecondary }]}>
              ×{item.quantity}
            </Text>
            <View
              style={[styles.tag, { backgroundColor: tc.bg, borderRadius: radius.sm }]}
            >
              <Text style={[styles.tagText, { color: tc.fg }]}>{meta.label}</Text>
            </View>
          </View>
          {item.placed_at ? (
            <Text style={[styles.time, { color: c.textMuted }]}>
              {formatDateTime(item.placed_at)}
            </Text>
          ) : null}
          <Text style={[styles.orderNo, { color: c.textMuted }]} numberOfLines={1}>
            订单：{item.order_no}
          </Text>
          {item.delivery_fail_reason ? (
            <Text style={[styles.failReason, { color: c.error }]} numberOfLines={2}>
              {item.delivery_fail_reason}
            </Text>
          ) : null}
        </Pressable>

        {/* 操作区 */}
        <View style={styles.actions}>
          <Button
            label="订单详情"
            variant="secondary"
            onPress={() => setSelectedOrder(item)}
            disabled={anyActionRunning}
            style={styles.actionBtn}
          />
          {cancellable && (
            <Button
              label="取消订单"
              variant="danger"
              onPress={() => runAction(item, 'cancel')}
              loading={isThisAction(item.order_no, 'cancel')}
              disabled={anyActionRunning}
              style={styles.actionBtn}
            />
          )}
        </View>
        {shippable && (
          <Button
            label="无物流发货"
            onPress={() => runAction(item, 'noLogistics')}
            loading={isThisAction(item.order_no, 'noLogistics')}
            disabled={anyActionRunning}
            style={styles.fullBtn}
          />
        )}
        {shippable && (
          <Button
            label={item.card_only_delivered ? '卡券已发送' : '发卡发货'}
            variant="secondary"
            onPress={() => runAction(item, 'manual')}
            loading={isThisAction(item.order_no, 'manual')}
            disabled={anyActionRunning || item.card_only_delivered}
            style={styles.fullBtn}
          />
        )}
      </Card>
    );
  };

  if (orders === null && refreshing) {
    return <Loading label="加载订单..." />;
  }

  return (
    <View style={[styles.container, { backgroundColor: c.background }]}>
      <View style={[styles.header, { borderBottomColor: c.border }]}>
        <Text style={[styles.headerTitle, { color: c.text }]}>
          客户订单{orders?.length ? ` (${orders.length})` : ''}
        </Text>
        <Pressable
          onPress={onRefresh}
          disabled={refreshing}
          style={({ pressed }) => [
            styles.refreshBtn,
            pressed && { opacity: 0.6 } as ViewStyle,
          ]}
        >
          <Text style={[styles.refreshText, { color: c.primary }]}>
            {refreshing ? '刷新中...' : '刷新'}
          </Text>
        </Pressable>
      </View>

      {!!error && <Text style={[styles.error, { color: c.error }]}>{error}</Text>}

      <FlatList
        data={orders ?? []}
        keyExtractor={(item) => item.order_no}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        refreshControl={
          <RefreshControl
            refreshing={refreshing}
            onRefresh={onRefresh}
            colors={[c.primary]}
            tintColor={c.primary}
          />
        }
        ListEmptyComponent={error ? undefined : (
          <View style={styles.empty}>
            <Text style={[styles.emptyText, { color: c.textMuted }]}>
              暂无订单
            </Text>
          </View>
        )}
      />

      {selectedOrder && (
        <CustomerOrderDetailModal order={selectedOrder} onClose={() => setSelectedOrder(null)} />
      )}
    </View>
  );
}

// ============ 样式 ============

const styles = StyleSheet.create({
  container: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  headerTitle: { ...typography.heading, fontSize: 15 },
  refreshBtn: { paddingHorizontal: spacing.sm, paddingVertical: spacing.xs },
  refreshText: { ...typography.caption, fontWeight: '600' },
  error: { ...typography.caption, padding: spacing.md },
  list: { padding: spacing.md, gap: spacing.md },
  empty: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  emptyText: { ...typography.body },
  orderCard: { padding: spacing.md, gap: 0 },
  cardTop: { gap: spacing.xs },
  title: { ...typography.body, fontWeight: '600' },
  metaRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
  },
  amount: { ...typography.body, fontWeight: '700' },
  qty: { ...typography.caption },
  tag: {
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    marginLeft: 'auto',
  },
  tagText: { ...typography.small, fontWeight: '600' },
  time: { ...typography.small },
  orderNo: { ...typography.small },
  failReason: { ...typography.small },
  actions: {
    flexDirection: 'row',
    gap: spacing.sm,
    marginTop: spacing.sm,
  },
  actionBtn: { flex: 1, minHeight: 38 },
  fullBtn: { minHeight: 38, marginTop: spacing.xs },
});
