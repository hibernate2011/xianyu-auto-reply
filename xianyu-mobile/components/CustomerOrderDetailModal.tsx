import { useEffect, useState } from 'react';
import { Modal, Pressable, ScrollView, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { X } from 'lucide-react-native';
import { Button, DetailRow, Loading } from '@/components/ui';
import type { CustomerOrder } from '@/api/wrappers/orders';
import { getOrderDetail, type OrderDetail } from '@/api/wrappers/orders-tab';
import { formatDateTime, getStatusMeta } from '@/lib/orderStatus';
import { colors, radius, spacing, typography } from '@/lib/theme';

export function CustomerOrderDetailModal({ order, onClose }: {
  order: CustomerOrder;
  onClose: () => void;
}) {
  const c = colors[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const [detail, setDetail] = useState<OrderDetail | null>(null);
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);
  const orderNo = order.order_no;

  useEffect(() => {
    let active = true;
    void getOrderDetail(orderNo).then(
      (result) => { if (active) setDetail(result); },
      (failure: unknown) => {
        if (active) setError(failure instanceof Error && failure.message ? failure.message : '获取订单详情失败');
      },
    );
    return () => { active = false; };
  }, [orderNo, attempt]);

  return (
    <Modal transparent animationType="fade" onRequestClose={onClose}>
      <View style={[styles.overlay, { backgroundColor: c.overlay }]}>
        <View style={[styles.card, { backgroundColor: c.surface, borderColor: c.border }]}>
          <View style={[styles.header, { borderBottomColor: c.border }]}>
            <Text style={[typography.heading, { color: c.text }]}>订单详情</Text>
            <Pressable
              onPress={onClose}
              accessibilityRole="button"
              accessibilityLabel="关闭订单详情"
              hitSlop={spacing.sm}
            >
              <X size={22} color={c.textSecondary} />
            </Pressable>
          </View>

          {detail ? (
            <ScrollView contentContainerStyle={styles.body}>
              <Text style={[typography.heading, { color: c.text }]}>{detail.item_title || order.item_title || orderNo}</Text>
              <DetailRow label="买家昵称" value={detail.buyer_nick || order.buyer_nick || order.buyer_id || '未获取'} c={c} />
              <DetailRow label="订单编号" value={detail.order_no || orderNo} c={c} />
              <DetailRow label="订单状态" value={getStatusMeta(detail.status).label} c={c} />
              <DetailRow label="实收金额" value={`¥${detail.amount || '--'}`} c={c} />
              <DetailRow label="数量" value={String(detail.quantity)} c={c} />
              <DetailRow label="规格" value={[detail.spec_name, detail.spec_value].filter(Boolean).join('：') || '无'} c={c} />
              <DetailRow label="下单时间" value={formatDateTime(detail.placed_at || order.placed_at) || '--'} c={c} />
              <DetailRow label="收货人" value={detail.receiver_name || '未获取'} c={c} />
              <DetailRow label="联系电话" value={detail.receiver_phone || '未获取'} c={c} />
              <DetailRow label="收货地址" value={detail.receiver_address || '未获取'} c={c} />
            </ScrollView>
          ) : error ? (
            <View style={styles.body}>
              <Text style={[typography.caption, { color: c.error }]}>{error}</Text>
              <Button label="重试" variant="secondary" onPress={() => {
                setError('');
                setAttempt((value) => value + 1);
              }} />
            </View>
          ) : (
            <View style={styles.loading}>
              <Loading label="加载详情..." />
            </View>
          )}
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: spacing.lg },
  card: {
    width: '100%',
    maxWidth: 420,
    maxHeight: '80%',
    borderRadius: radius.lg,
    borderWidth: StyleSheet.hairlineWidth,
    overflow: 'hidden',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: spacing.lg,
    borderBottomWidth: StyleSheet.hairlineWidth,
  },
  body: { padding: spacing.lg, gap: spacing.sm },
  loading: { height: 180 },
});
