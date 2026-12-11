import { useEffect } from 'react';
import { Alert, AppState, Platform } from 'react-native';
import Constants from 'expo-constants';
import * as Notifications from 'expo-notifications';
import { useRootNavigationState, useRouter } from 'expo-router';
import { create } from 'zustand';
import { useAuthStore } from '@/stores/auth';
import { useConfigStore } from '@/stores/config';
import { useInboxStore } from '@/stores/inbox';
import {
  getAndroidPushBinding, revokeAndroidPush, saveAndroidPushBinding, updateAndroidPushDevice,
} from '@/lib/androidPushBinding';

const channel = 'buyer-messages';
const projectId = process.env.EXPO_PUBLIC_PUSH_PROJECT_ID || Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
export const androidPushSupported = Platform.OS === 'android' && Boolean(projectId);

type PushState = 'checking' | 'permission' | 'enabled' | 'error';
export const useAndroidPushState = create<{ status: PushState; error: string }>(() => ({ status: 'checking', error: '' }));

function setStatus(status: PushState, error = '') {
  useAndroidPushState.setState({ status, error });
}

function chatPayload(data: Record<string, unknown> | undefined) {
  if (data?.type !== 'inbox_chat' || typeof data.binding !== 'string' || !/^[a-f0-9]{32}$/.test(data.binding)
      || typeof data.accountId !== 'string' || !data.accountId || data.accountId.length > 80
      || typeof data.cid !== 'string' || !data.cid || data.cid.length > 128) return null;
  return { accountId: data.accountId, cid: data.cid, binding: data.binding };
}

if (Platform.OS === 'android') {
  Notifications.setNotificationHandler({
    handleNotification: async (notification) => {
      const payload = chatPayload(notification.request.content.data);
      const active = useInboxStore.getState().activeChat;
      const binding = payload ? await getAndroidPushBinding() : null;
      const show = !!payload && payload.binding === binding?.binding
        && !(AppState.currentState === 'active' && payload.accountId === active?.accountId && payload.cid === active.cid);
      return { shouldShowBanner: show, shouldShowList: show, shouldPlaySound: show, shouldSetBadge: false };
    },
  });
}

let registration: Promise<PushState> | undefined;

export function enableAndroidPush(prompt = true): Promise<PushState> {
  if (registration) return registration;
  if (!androidPushSupported) return Promise.resolve('error');

  const { token, user } = useAuthStore.getState();
  const server = useConfigStore.getState().serverUrl;
  if (!token || !user || !server) return Promise.resolve('checking');
  const current = () => useAuthStore.getState().token === token && useConfigStore.getState().serverUrl === server;

  async function register(): Promise<PushState> {
    await Notifications.setNotificationChannelAsync(channel, {
      name: '买家消息', importance: Notifications.AndroidImportance.HIGH,
      lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    });
    let permission = await Notifications.getPermissionsAsync();
    if (prompt && !permission.granted && permission.canAskAgain) permission = await Notifications.requestPermissionsAsync();
    if (!current()) return 'checking';
    if (!permission.granted) {
      setStatus('permission');
      await revokeAndroidPush(server, token);
      return 'permission';
    }

    const previous = await getAndroidPushBinding();
    const matching = previous?.server === server && previous.userId === user!.user_id;
    const expoToken = await Notifications.getExpoPushTokenAsync({ projectId });
    if (!current()) return 'checking';
    const binding = await updateAndroidPushDevice(server!, token!, {
      token: expoToken.data, previousBinding: matching ? previous.binding : undefined,
    });
    if (!binding) throw new Error('推送服务没有返回设备绑定');
    if (!current()) {
      await updateAndroidPushDevice(server!, token!, { binding });
      return 'checking';
    }
    await saveAndroidPushBinding({ server: server!, userId: user!.user_id, binding });
    if (current()) setStatus('enabled');
    return 'enabled';
  }

  registration = register().catch((error: Error) => {
    if (current()) setStatus('error', error.message);
    return 'error' as const;
  }).finally(() => { registration = undefined; });
  return registration;
}

export function useAndroidPush() {
  const router = useRouter();
  const navigationKey = useRootNavigationState()?.key;
  const token = useAuthStore((state) => state.token);
  const userId = useAuthStore((state) => state.user?.user_id);
  const server = useConfigStore((state) => state.serverUrl);

  useEffect(() => {
    if (!androidPushSupported || !token || !server || userId == null || !navigationKey) return;
    let mounted = true;
    let routing = false;
    let lastHandled: string | undefined;

    async function openNotification(response: Notifications.NotificationResponse | null) {
      if (!response || routing || response.actionIdentifier !== Notifications.DEFAULT_ACTION_IDENTIFIER) return;
      const request = response.notification.request;
      const payload = chatPayload(request.content.data);
      if (!payload || request.identifier === lastHandled) return;
      routing = true;
      try {
        const stored = await getAndroidPushBinding();
        if (!mounted) return;
        if (stored?.server !== server || stored.userId !== userId || payload.binding !== stored.binding) {
          Notifications.clearLastNotificationResponse();
          return;
        }
        router.navigate({ pathname: '/(tabs)/messages/[id]', params: { id: payload.cid, account_id: payload.accountId } },
          { withAnchor: true });
        lastHandled = request.identifier;
        Notifications.clearLastNotificationResponse();
        void Notifications.dismissNotificationAsync(request.identifier).catch(() => undefined);
      } catch {
        if (mounted) Alert.alert('暂时无法打开会话', '请返回消息页重试。');
      } finally {
        routing = false;
      }
    }

    setStatus('checking');
    const response = Notifications.addNotificationResponseReceivedListener((value) => void openNotification(value));
    void openNotification(Notifications.getLastNotificationResponse());
    void enableAndroidPush(false);
    const appState = AppState.addEventListener('change', (state) => {
      if (state === 'active') {
        void openNotification(Notifications.getLastNotificationResponse());
        void enableAndroidPush(false);
      }
    });
    const tokens = Notifications.addPushTokenListener(() => void enableAndroidPush(false));
    return () => {
      mounted = false;
      response.remove();
      appState.remove();
      tokens.remove();
    };
  }, [navigationKey, router, server, token, userId]);
}
