import { useEffect, useState } from 'react';
import * as Clipboard from 'expo-clipboard';
import { Alert, Image, Linking, ScrollView, Text, View, useColorScheme } from 'react-native';
import { getMonitorItemDetail, type MonitoredItem } from '@/api/wrappers/products';
import { Button, FormModal } from '@/components/ui';
import { colors, spacing, typography } from '@/lib/theme';

export function MonitorItemDetail({ item, onClose }: { item: MonitoredItem; onClose: () => void }) {
  const c = colors[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const [detail, setDetail] = useState({ title: '', description: item.recordId ? '正在加载描述…' : '' });
  const { title, description } = detail;

  useEffect(() => {
    if (!item.recordId) return;
    let current = true;
    getMonitorItemDetail(item.recordId).then(
      (value) => { if (current) setDetail(value); },
      () => { if (current) setDetail({ title: '', description: '描述加载失败，可前往闲鱼查看原商品。' }); },
    );
    return () => { current = false; };
  }, [item.recordId]);

  const h5Url = item.item_id ? `https://h5.m.goofish.com/item?id=${encodeURIComponent(item.item_id)}` : '';

  async function copyLink() {
    try {
      if (await Clipboard.setStringAsync(h5Url)) {
        Alert.alert('已复制宝贝 H5 链接');
        return;
      }
    } catch {
      // 下方保留可长按选择的链接。
    }
    Alert.alert('复制失败', '请长按链接手动复制');
  }

  const fields = [
    ['卖家', item.seller_nick],
    ['地区', item.area],
    ['标签', item.tags],
    ['监控任务', item.monitor_task_keyword],
    ['发布时间', item.publish_time.replace('T', ' ').slice(0, 19)],
    ['商品 ID', item.item_id],
  ];

  return (
    <FormModal visible title="商品详情" onClose={onClose}>
      <ScrollView contentContainerStyle={{ gap: spacing.sm }}>
        {!!item.pic_url && (
          <Image source={{ uri: item.pic_url }} resizeMode="contain" style={{ height: 220, width: '100%' }} />
        )}
        <Text selectable style={[typography.heading, { color: c.text }]}>{title || item.title || '未命名商品'}</Text>
        <Text style={[typography.heading, { color: c.primary }]}>¥{item.price}</Text>
        {!!description && <Text selectable style={[typography.body, { color: c.text }]}>{description}</Text>}
        {fields.map(([label, value]) => value ? (
          <Text selectable key={label} style={[typography.caption, { color: c.textSecondary }]}>
            {label}　{value}
          </Text>
        ) : null)}
      </ScrollView>
      {!!h5Url && (
        <View style={{ gap: spacing.sm }}>
          <Text style={[typography.caption, { color: c.textSecondary }]}>宝贝 H5 链接</Text>
          <Text selectable style={[typography.caption, { color: c.primary }]}>{h5Url}</Text>
          <View style={{ flexDirection: 'row', gap: spacing.sm }}>
            <Button label="在闲鱼查看商品" variant="secondary" style={{ flex: 1 }} onPress={() => {
              Linking.openURL(h5Url).catch(() => Alert.alert('无法打开闲鱼商品链接'));
            }} />
            <Button label="一键复制链接" onPress={copyLink} style={{ flex: 1 }} />
          </View>
        </View>
      )}
    </FormModal>
  );
}
