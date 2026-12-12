"""Offline regressions. Run with repository root and backend-web on PYTHONPATH."""
import unittest
from fastapi import BackgroundTasks
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from sqlalchemy import select
from sqlalchemy.ext.asyncio import async_sessionmaker, create_async_engine
from sqlalchemy.schema import CreateTable

from app.api.routes.chat_customer_order import get_customer_orders
from app.api.routes.chat_new import _parse_conversation, _parse_message
from common.models.xy_account import XYAccount
from common.services.conversation_info import (
    Conversation, Item, Log, Order, best_name, buyer_key, merge_item, repair_batch,
)
from common.services.order_service import OrderService, OrderDetailService


class ConversationTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        engine = create_async_engine("sqlite+aiosqlite://")
        self.addAsyncCleanup(engine.dispose)
        async with engine.begin() as conn:
            for model in (XYAccount, Order, Item, Conversation, Log):
                sql = str(CreateTable(model.__table__).compile(dialect=conn.dialect))
                await conn.exec_driver_sql(sql.replace("BIGINT", "INTEGER"))
        self.sessions = async_sessionmaker(engine, expire_on_commit=False)
        self.db = self.sessions()
        self.addAsyncCleanup(self.db.close)
        self.account = XYAccount(id=1, owner_id=10, account_id="shop", cookie="", login_method="cookie")
        self.db.add(self.account)
        self.user = SimpleNamespace(id=10, role="USER")
        await self.db.commit()

    def order(self, number, **values):
        attrs = dict(owner_id=10, account_id="shop", order_no=str(number), status="paid",
                     buyer_id="22", item_id="product")
        self.db.add(Order(**{**attrs, **values}))

    def log(self, **values):
        attrs = dict(owner_id=10, account_id="shop", chat_id="chat", item_id="product",
                     sender_user_id="22", item_title="旧商品")
        self.db.add(Log(**{**attrs, **values}))

    async def query(self, buyer=""):
        await self.db.commit()
        return await get_customer_orders("shop", BackgroundTasks(), buyer, "chat", self.user, self.db)

    async def test_cid_only_and_isolation(self):
        self.order(1, chat_id="chat@goofish", buyer_nick="小雪")
        self.order(2, chat_id="chat", owner_id=11)
        self.order(3, chat_id="chat", account_id="other")
        self.order(4, buyer_id="unknown")
        self.log()
        self.log(account_id="other", item_title="其他账号")
        result = await self.query("unknown")
        self.assertEqual([o["order_no"] for o in result.data], ["1"])
        self.assertEqual(result.data[0]["item_title"], "旧商品")
        self.assertEqual(result.data[0]["buyer_nick"], "小雪")
        self.user.id = 11
        self.assertFalse((await self.query()).success)

    async def test_both_api_paths(self):
        from fastapi import FastAPI
        from httpx import AsyncClient, ASGITransport
        from app.api.routes import chat_customer_order as route

        app = FastAPI()
        app.include_router(route.router)
        app.dependency_overrides[route.get_current_active_user] = lambda: self.user
        app.dependency_overrides[route.get_db_session] = lambda: self.db
        self.order(1, chat_id="chat")
        await self.db.commit()
        async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
            for suffix in ("", "/22"):
                res = await client.get("/chat-new/customer-orders/shop" + suffix, params={"chat_id": "chat"})
                self.assertEqual(res.status_code, 200)
                self.assertEqual(res.json()["data"][0]["order_no"], "1")
            res = await client.get("/chat-new/customer-orders/shop")
            self.assertFalse(res.json()["success"])

    async def test_rank_before_limit(self):
        self.db.add(Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22", item_id="product"))
        self.order(1, item_snapshot={"title": "原商品"})
        self.order(2, chat_id="chat", buyer_id="99")
        for n in range(3, 30):
            self.order(n, item_id="unrelated")
        self.log(order_no="1")
        result = await self.query()
        self.assertEqual(len(result.data), 20)
        self.assertEqual(result.data[0]["item_title"], "原商品")
        self.assertEqual(result.data[1]["match_type"], "history")
        self.assertNotIn("2", [o["order_no"] for o in result.data])

    async def test_repair_and_replay(self):
        row = Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22", unread=7)
        self.db.add(row)
        self.order(1, buyer_id="unknown", buyer_nick="用户甲")
        self.order(2)
        self.log(order_no="1")
        await self.db.commit()
        for _ in range(2):
            await repair_batch(self.db, self.account)
            await self.db.commit()
        orders = list(await self.db.scalars(select(Order).order_by(Order.id)))
        self.assertEqual((orders[0].buyer_id, orders[0].chat_id), ("22", "chat"))
        self.assertFalse(orders[1].chat_id)
        self.assertEqual((row.buyer_name, row.item_title, row.unread), ("用户甲", "旧商品", 7))
        merge_item(row, "new", "")
        self.assertEqual(row.item_title, "")

    async def test_missing_catalog_requires_verified_detail(self):
        service = OrderService(self.db)
        self.assertFalse(await service.create_order_from_message("1", "shop", "pending_ship", "product", "22", "chat"))
        await self.db.rollback()
        detail = OrderDetailService("shop", "")
        data = detail._parse_order_detail_response("1", {"data": {"components": [{
            "render": "orderInfoVO", "data": {"buyerUserId": "22", "itemInfo": {
                "itemId": "product", "title": "成交商品"}}}]}})
        with patch("common.db.session.async_session_maker", self.sessions), \
             patch("common.services.order_service.publish_inbox_change", new_callable=AsyncMock) as notify, \
             patch.object(detail, "_fetch_order_detail", return_value=data):
            for buyer, expected in [("99", False), ("22", True)]:
                self.assertEqual(await detail.fetch_and_update_order_detail(
                    "1", "product", buyer, pending_status="pending_ship", chat_id="chat"), expected)
            notify.assert_awaited_once_with(10, "orders:shop")
        row = await self.db.scalar(select(Order))
        self.assertEqual((row.item_id, row.item_title, row.chat_id), ("product", "成交商品", "chat"))

    async def test_sold_order_snapshot(self):
        service = OrderService(self.db)
        data = service._parse_sold_order_item({
            "commonData": {"orderId": "123", "itemId": "abc", "itemTitle": "标题"},
            "buyerInfoVO": {"userNick": "小可", "buyerId": "22@goofish"}})
        await service._upsert_order(data, self.account)
        data["item_title"] = "已改名"
        await service._upsert_order(data, self.account)
        row = await self.db.scalar(select(Order))
        self.assertEqual((row.item_title, row.buyer_id), ("标题", "22"))

    def test_nick_and_pair(self):
        self.assertEqual(best_name("系统", "123", "[买家已付款]", "小***", "小林"), "小林")
        self.assertFalse(buyer_key("unknown"))
        ext = {"senderUserId": "22", "senderNick": "小林", "reminderTitle": "系统"}
        message = {"message": {"extension": ext}}
        raw = {"singleChatConversation": {"cid": "3@goofish", "pairFirst": 11,
               "pairSecond": "22@goofish", "extension": {"itemId": 44}}, "lastMessage": message}
        result = _parse_conversation(raw, "11@goofish")
        self.assertEqual((result["otherUserName"], result["itemId"]), ("小林", "44"))
        self.assertEqual(_parse_message(message, "11")["senderName"], "小林")
        ext["senderUserId"] = "11"
        self.assertFalse(_parse_conversation(raw, "11")["otherUserName"])

    async def test_background_fill_once(self):
        from app.services import mobile_conversation_refresh as job
        self.account.cookie = "fake"
        self.db.add(Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22"))
        self.order(1, chat_id="chat", item_snapshot={"other": 123})
        await self.db.commit()
        redis = AsyncMock()
        redis.set.side_effect = [True, True, False, False]
        with patch.object(job, "async_session_maker", self.sessions), \
             patch.object(job, "get_redis_client", return_value=redis), \
             patch.object(job, "get_user_info", return_value={"nick": "小新", "avatar": "photo"}) as profile, \
             patch.object(job, "publish_inbox_change", new_callable=AsyncMock), \
             patch.object(OrderDetailService, "fetch_item_metadata", return_value={
                 "item_id": "product", "item_title": "快照", "buyer_id": "22"}) as lookup:
            for _ in range(2):
                await job.refresh_missing(10, 1, "chat", "22", "", True, "1")
            profile.assert_awaited_once()
            lookup.assert_awaited_once()
        row = await self.db.scalar(select(Conversation))
        order = await self.db.scalar(select(Order))
        self.assertEqual((row.buyer_name, row.avatar), ("小新", "photo"))
        self.assertEqual(order.item_snapshot, {"other": 123, "title": "快照"})

    async def test_already_imported_recent_sync(self):
        from contextlib import asynccontextmanager
        from app.services import mobile_inbox_history as history
        row = Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22",
                           buyer_name="真实昵称", history_time=12, unread=0, last_time=42)
        self.db.add(row)
        await self.db.commit()
        redis = AsyncMock()
        redis.get.side_effect = ["done", "0", "done"]
        redis.set.side_effect = [True, True, True, False]
        client = SimpleNamespace(myid="11", get_conversations=AsyncMock(return_value={
            "userConvs": [{"singleChatConversation": {"cid": "chat", "pairFirst": "11", "pairSecond": "22",
                           "extension": {"itemId": "p", "itemTitle": "新商品"}}, "modifyTime": 50, "redPoint": 5}],
            "hasMore": False,
        }))

        @asynccontextmanager
        async def lock(*args, **kwargs):
            yield SimpleNamespace(is_locked=True)

        @asynccontextmanager
        async def session(*args):
            yield client

        with patch.object(history, "async_session_maker", self.sessions), \
             patch.object(history, "get_redis_client", return_value=redis), \
             patch.object(history, "distributed_lock", lock), patch.object(history, "history_client", session), \
             patch.object(history, "enrich_cached_profiles", new_callable=AsyncMock), \
             patch.object(history, "publish_inbox_change", new_callable=AsyncMock), \
             patch("common.services.mobile_inbox.lock_conversation", side_effect=self.existing_chat):
            for _ in range(2):
                await history.import_account_history(10, 1, "shop")
        client.get_conversations.assert_awaited_once_with(start_timestamp=None, limit=20)
        await self.db.refresh(row)
        self.assertEqual((row.item_id, row.item_title, row.buyer_name, row.unread), ("p", "新商品", "真实昵称", 0))

    async def existing_chat(self, db, *args, **kwargs):
        return await db.scalar(select(Conversation))

    async def test_ambiguous_links_never_saved(self):
        self.db.add(Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22"))
        self.order(1)
        self.order(2)
        self.log(order_no="1")
        self.log(order_no="1", chat_id="second")
        self.log(order_no="2", sender_user_id="33")
        await self.db.commit()
        await repair_batch(self.db, self.account)
        for order in await self.db.scalars(select(Order)):
            self.assertFalse(order.chat_id)

    async def test_conflicting_buyer_not_linked(self):
        self.db.add(Conversation(owner_id=10, account_pk=1, cid="chat", buyer_id="22"))
        self.order(1, buyer_id="33")
        self.log(order_no="1")
        result = await self.query()
        self.assertEqual(result.data, [])
        await repair_batch(self.db, self.account)
        self.assertFalse((await self.db.scalar(select(Order))).chat_id)

    async def test_order_authority_and_catalog(self):
        from datetime import datetime
        self.db.add(Item(id=1, account_pk=1, owner_id=10, item_id="product",
                         title="目录商品", created_at=datetime.now()))
        self.log()
        self.order(1, account_id="other")
        await self.db.commit()
        service = OrderService(self.db)
        with patch("common.services.order_service.publish_inbox_change", new_callable=AsyncMock):
            self.assertTrue(await service.create_order_from_message(
                "1", "shop", "pending_ship", "product", "22", "chat"))
        result = await self.query()
        self.assertEqual(result.data[0]["item_title"], "目录商品")
        self.assertEqual((await self.db.scalar(select(Order).where(Order.account_id == "other"))).status, "paid")


if __name__ == "__main__":
    unittest.main()
