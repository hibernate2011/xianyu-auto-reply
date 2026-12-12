import { getApiClient } from './client';

/** 客户订单（会话对方买家视角的订单摘要） */
export interface CustomerOrder {
  order_no: string;
  item_id: string;
  item_title: string;
  buyer_id: string;
  buyer_nick?: string;
  match_type?: 'related' | 'history';
  quantity: number;
  amount: string;
  status: string;
  delivery_method: string;
  delivery_fail_reason: string;
  card_only_delivered: boolean;
  placed_at: string;
}

/**
 * 获取客户订单列表
 *
 * 后端响应可能为裸数组，也可能包一层 `{ data: [...] }`，
 * 两种形态都兼容（与 chat.ts 中 accounts 的处理方式保持一致）。
 */
export async function getCustomerOrders(
  accountId: string,
  buyerId: string | undefined,
  chatId: string,
  signal?: AbortSignal,
): Promise<CustomerOrder[]> {
  const client = await getApiClient();
  const response = buyerId
    ? await client.GET('/api/v1/chat-new/customer-orders/{account_id}/{buyer_id}', {
        params: { path: { account_id: accountId, buyer_id: buyerId }, query: { chat_id: chatId } },
        signal,
      })
    : await (client.GET as any)(`/api/v1/chat-new/customer-orders/${encodeURIComponent(accountId)}`, {
        params: { query: { chat_id: chatId } }, signal,
      });
  const data = response.data as CustomerOrder[] | {
    data?: CustomerOrder[];
    success?: boolean;
    message?: string;
  } | undefined;
  if (Array.isArray(data)) return data;
  if (!data || data.success === false) throw new Error(data?.message || '获取客户订单失败');
  return data.data ?? [];
}

/**
 * 同步闲鱼订单到数据库
 *
 * 注意：该接口可能耗时较长，这里通过 AbortController 给到 10 分钟超时，
 * 与原前端 600s 超时一致。任务描述中请求体写作 `{ account_id }`，
 * 但仓库 OpenAPI 生成的 schema（FetchXianyuOrdersRequest）字段为 `cookie_id`，
 * 原生产前端也发送 `cookie_id`，故此处按 schema 发送 `cookie_id`。
 */
export async function fetchXianyuOrders(accountId: string): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)('/api/v1/orders/fetch-xianyu', {
    body: { cookie_id: accountId },
  });
}

/** 取消订单（待付款/待发货状态可取消） */
export async function cancelOrder(orderNo: string): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)('/api/v1/orders/cancel', {
    body: { order_no: orderNo },
  });
}

/** 无物流发货：仅在闲鱼确认发货，不发卡券/聊天内容 */
export async function noLogisticsDelivery(orderNo: string): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)('/api/v1/orders/no-logistics-delivery', {
    body: { order_no: orderNo },
  });
}

/** 手动发卡发货：通过 WebSocket 把卡券发给买家 */
export async function manualDelivery(orderNo: string): Promise<void> {
  const client = await getApiClient();
  await (client.POST as any)('/api/v1/orders/manual-delivery', {
    body: { order_no: orderNo },
  });
}
