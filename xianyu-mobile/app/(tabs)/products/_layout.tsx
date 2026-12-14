import { Stack } from 'expo-router';
import { useColorScheme } from 'react-native';
import { colors, typography } from '@/lib/theme';

export default function ProductsStackLayout() {
  const scheme = useColorScheme();
  const c = colors[scheme === 'dark' ? 'dark' : 'light'];

  return (
    <Stack
      screenOptions={{
        contentStyle: { backgroundColor: c.background },
        headerStyle: { backgroundColor: c.surface },
        headerTintColor: c.text,
        headerTitleStyle: { ...typography.heading },
        headerShadowVisible: false,
        headerBackButtonDisplayMode: 'minimal',
      }}
    >
      <Stack.Screen name="index" options={{ headerShown: false }} />
      <Stack.Screen name="listing-monitor" options={{ title: '上新监控' }} />
      <Stack.Screen name="active-tasks" options={{ title: '活跃任务' }} />
      <Stack.Screen name="collected-items" options={{ title: '采集商品' }} />
    </Stack>
  );
}
