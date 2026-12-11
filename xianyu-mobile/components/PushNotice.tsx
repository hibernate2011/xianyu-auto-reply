import { useState } from 'react';
import { Linking, Pressable, StyleSheet, Text, View, useColorScheme } from 'react-native';
import { Bell, X } from 'lucide-react-native';
import { androidPushSupported, enableAndroidPush, useAndroidPushState } from '@/hooks/useAndroidPush';
import { colors, radius, spacing, typography } from '@/lib/theme';

export function PushNotice() {
  const status = useAndroidPushState((state) => state.status);
  const error = useAndroidPushState((state) => state.error);
  const [dismissed, setDismissed] = useState(false);
  const [busy, setBusy] = useState(false);
  const c = useColorScheme() === 'dark' ? colors.dark : colors.light;
  if (!androidPushSupported || dismissed || status === 'enabled' || status === 'checking') return null;

  async function enable() {
    setBusy(true);
    try {
      if ((await enableAndroidPush()) === 'permission') await Linking.openSettings().catch(() => undefined);
    } finally {
      setBusy(false);
    }
  }

  return (
    <View style={[styles.notice, { backgroundColor: c.surfaceAlt }]}>
      <Bell size={18} color={c.primaryHover} />
      <Pressable accessibilityRole="button" disabled={busy} style={{ flex: 1 }} onPress={() => void enable()}>
        <Text style={[typography.caption, { color: c.primaryHover }]}>
          {busy ? '正在设置…' : status === 'error' ? '消息通知连接失败，点此重试' : '开启锁屏消息提醒'}
        </Text>
        {!!error && <Text style={[typography.small, { color: c.textSecondary }]} numberOfLines={2}>{error}</Text>}
      </Pressable>
      <Pressable onPress={() => setDismissed(true)} hitSlop={10} accessibilityLabel="暂时关闭提示">
        <X size={16} color={c.textMuted} />
      </Pressable>
    </View>
  );
}

const styles = StyleSheet.create({
  notice: { flexDirection: 'row', alignItems: 'center', gap: spacing.md,
    marginHorizontal: spacing.xl, marginBottom: spacing.sm, padding: spacing.md, borderRadius: radius.lg },
});
