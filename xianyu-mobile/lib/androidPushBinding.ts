import { Platform } from 'react-native';
import * as SecureStore from 'expo-secure-store';

const bindingKey = 'android_inbox_push_binding';

interface Binding {
  server: string;
  userId: number;
  binding: string;
}

export async function getAndroidPushBinding(): Promise<Binding | null> {
  if (Platform.OS !== 'android') return null;
  const raw = await SecureStore.getItemAsync(bindingKey);
  return raw ? JSON.parse(raw) : null;
}

export async function saveAndroidPushBinding(value: Binding) {
  await SecureStore.setItemAsync(bindingKey, JSON.stringify(value));
}

export async function updateAndroidPushDevice(
  server: string, authToken: string, options: { token: string; previousBinding?: string } | { binding: string },
) {
  const base = `${server.replace(/\/$/, '')}/api/v1/mobile-inbox/push-devices`;
  const remove = 'binding' in options;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), remove ? 3500 : 10_000);
  try {
    const response = await fetch(remove ? `${base}/${encodeURIComponent(options.binding)}` : base, {
      method: remove ? 'DELETE' : 'POST',
      headers: { Authorization: `Bearer ${authToken}`, 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: remove ? undefined : JSON.stringify({ token: options.token, previous_binding: options.previousBinding }),
    });
    if (remove && (response.ok || response.status === 401)) return null;
    if (!response.ok) throw new Error(`消息通知配置失败 (${response.status})`);
    const data: { binding: string } = await response.json();
    return data.binding;
  } finally {
    clearTimeout(timeout);
  }
}

export async function revokeAndroidPush(server: string | null, authToken: string | null) {
  const previous = await getAndroidPushBinding();
  if (!previous) return;
  await SecureStore.deleteItemAsync(bindingKey);
  if (server === previous.server && authToken) {
    await updateAndroidPushDevice(server, authToken, { binding: previous.binding });
  }
}
