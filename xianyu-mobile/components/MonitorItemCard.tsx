import { useState } from 'react';
import { Image, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import type { MonitoredItem } from '@/api/wrappers/products';
import { colors, radius, shadow, spacing, typography } from '@/lib/theme';

interface Props {
  item: MonitoredItem;
  inline?: boolean;
  onPress: () => void;
}

export function MonitorItemCard({ item, inline = false, onPress }: Props) {
  const c = colors[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const [failedUrl, setFailedUrl] = useState('');
  const seller = [item.seller_nick, item.area].filter(Boolean).join(' · ');
  const published = item.publish_time.replace('T', ' ').slice(0, 16);

  return (
    <Pressable
      accessibilityRole="button"
      accessibilityHint="查看商品详情"
      onPress={onPress}
      style={({ pressed }) => [
        inline ? styles.inline : [styles.card, shadow.card, { backgroundColor: c.surface }],
        { borderColor: c.borderLight, opacity: pressed ? 0.75 : 1 },
      ]}
    >
      <View style={styles.row}>
        {!!item.pic_url && failedUrl !== item.pic_url && (
          <Image
            source={{ uri: item.pic_url }}
            style={[styles.photo, { backgroundColor: c.surfaceAlt }]}
            onError={() => setFailedUrl(item.pic_url)}
          />
        )}
        <View style={styles.info}>
          <Text numberOfLines={2} style={[styles.title, { color: c.text }]}>
            {item.title || '未命名商品'}
          </Text>
          <Text numberOfLines={1} style={[styles.price, { color: c.primary }]}>¥{item.price}</Text>
          {!!seller && (
            <Text numberOfLines={1} style={[typography.small, { color: c.textSecondary }]}>{seller}</Text>
          )}
        </View>
      </View>
      {!!item.tags && (
        <Text numberOfLines={1} style={[typography.small, { color: c.textSecondary }]}>
          {item.tags.split(/[,，]/).filter(Boolean).join(' · ')}
        </Text>
      )}
      <View style={[styles.row, styles.footer, { borderTopColor: c.borderLight }]}>
        <View style={styles.info}>
          {!inline && !!item.monitor_task_keyword && (
            <Text numberOfLines={1} style={[typography.small, { color: c.textSecondary }]}>
              任务 · {item.monitor_task_keyword}
            </Text>
          )}
          <Text numberOfLines={1} style={[typography.small, { color: c.textMuted }]}>
            {published ? `发布于 ${published}` : `ID: ${item.item_id}`}
          </Text>
        </View>
        <Text style={[typography.caption, { color: c.primary }]}>查看详情 ›</Text>
      </View>
    </Pressable>
  );
}

const styles = StyleSheet.create({
  card: { gap: spacing.sm, padding: spacing.md, borderRadius: radius.lg, borderWidth: 1 },
  inline: { gap: spacing.sm, paddingVertical: spacing.md, borderTopWidth: 1 },
  row: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  photo: { width: 88, height: 88, borderRadius: radius.md },
  info: { flex: 1, gap: spacing.xs },
  title: { ...typography.body, lineHeight: 21, fontWeight: '500' },
  price: { ...typography.heading },
  footer: { paddingTop: spacing.sm, borderTopWidth: StyleSheet.hairlineWidth },
});
