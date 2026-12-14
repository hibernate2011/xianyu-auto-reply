import { useEffect, useState } from 'react';
import { FlatList, Text, View, useColorScheme } from 'react-native';
import { getMonitoredItems, type MonitoredItem } from '@/api/wrappers/products';
import { Button } from '@/components/ui';
import { MonitorItemDetail } from '@/components/MonitorItemDetail';
import { MonitorItemCard } from '@/components/MonitorItemCard';
import { colors, spacing } from '@/lib/theme';

export function CollectedItems({ taskId }: { taskId?: number }) {
  const c = colors[useColorScheme() === 'dark' ? 'dark' : 'light'];
  const [selected, setSelected] = useState<MonitoredItem | null>(null);
  const [items, setItems] = useState<MonitoredItem[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  useEffect(() => {
    let current = true;
    setLoading(true);
    setError('');
    getMonitoredItems(taskId, page).then(
      (result) => {
        if (!current) return;
        setItems((prev) => page === 1 ? result.items : [...prev, ...result.items]);
        setHasMore(result.hasMore);
      },
      (e) => { if (current) setError(e.message || '加载失败'); },
    ).finally(() => { if (current) setLoading(false); });
    return () => { current = false; };
  }, [taskId, page, refresh]);

  const row = (item: MonitoredItem) => (
    <MonitorItemCard
      key={item.recordId || item.item_id}
      item={item}
      inline={taskId != null}
      onPress={() => setSelected(item)}
    />
  );
  const footer = loading ? <Text style={{ color: c.textMuted }}>加载商品中…</Text>
    : error ? (
      <View>
        <Text style={{ color: c.error }}>{error}</Text>
        <Button label="重试" variant="ghost" onPress={() => setRefresh((n) => n + 1)} />
      </View>
    ) : hasMore ? <Button label="加载更多" variant="ghost" onPress={() => setPage(page + 1)} />
    : !items.length ? <Text style={{ color: c.textMuted }}>暂无采集商品</Text> : undefined;

  return (
    <>
      {taskId != null ? <View>{items.map(row)}{footer}</View> : (
        <FlatList
          data={items}
          keyExtractor={(item) => item.recordId || item.item_id}
          renderItem={({ item }) => row(item)}
          contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
          ListFooterComponent={footer}
          refreshing={loading && page === 1}
          onRefresh={() => { setPage(1); setRefresh((n) => n + 1); }}
        />
      )}
      {selected && <MonitorItemDetail item={selected} onClose={() => setSelected(null)} />}
    </>
  );
}
