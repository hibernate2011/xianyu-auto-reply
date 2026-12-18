import json
from unittest import IsolatedAsyncioTestCase
from unittest.mock import AsyncMock, patch

from app.services.xianyu.message_handler import MessageHandler, SHIPPING_FEE_NOTICE
from app.services.xianyu.notification_manager import NotificationManager
from common.utils.notification_cooldown import NotificationCooldown


class ShippingFeeTests(IsolatedAsyncioTestCase):
    def setUp(self):
        with patch.object(MessageHandler, "_load_message_expire_time", return_value=300):
            self.handler = MessageHandler("seller")
        self.handler._record_mobile_inbox = AsyncMock()
        self.chat = AsyncMock()
        self.handler.set_chat_message_handler(self.chat)
        self.notify = AsyncMock()
        self.handler.set_shipping_fee_handler(self.notify)

    async def test_system_messages_and_cards(self):
        meta = {"reminderContent": SHIPPING_FEE_NOTICE, "extJson": '{"msgArg1":"MsgTips"}'}
        card = {"dxCard": {"item": {"main": {"exContent": {"title": SHIPPING_FEE_NOTICE}}}}}
        messages = [
            {"1": {"2": "42@goofish", "10": meta}},
            {"1": "update", "2": "42@goofish", "4": meta},
            {"1": {"2": "42@goofish", "6": {"3": {"5": json.dumps(card)}}}},
        ]
        for message in messages:
            self.notify.reset_mock()
            self.assertTrue(await self.handler._process_single_message(message, None))
            self.notify.assert_awaited_once_with(SHIPPING_FEE_NOTICE, "shipping_fee", "42")
        self.chat.assert_not_awaited()

    async def test_plain_text_sender(self):
        payload = json.dumps({"contentType": 1, "text": {"text": SHIPPING_FEE_NOTICE}})
        meta = {"reminderContent": SHIPPING_FEE_NOTICE, "senderUserId": "buyer"}
        message = {"1": {"2": "42", "10": meta, "6": {"3": {"5": payload}}}}
        await self.handler._process_single_message(message, None)
        self.notify.assert_not_awaited()
        self.chat.assert_awaited_once()
        meta["senderUserId"] = "2222880673631@goofish"
        await self.handler._process_single_message(message, None)
        self.notify.assert_awaited_once()
        self.chat.assert_awaited_once()

    @patch("app.services.xianyu.notification_manager.dispatch_notification", return_value=True)
    @patch("app.services.xianyu.notification_manager.db_manager")
    async def test_account_template_and_cooldown(self, db, dispatch):
        db.get_cookie_details.return_value = {"remark": "店铺"}
        db.get_account_notifications.return_value = [{
            "channel_type": "webhook",
            "channel_config": json.dumps({"account_template": "{{account_remark}} {{chat_id}} {{detail}}"}),
        }]
        manager = NotificationManager("seller")
        manager._cooldown = NotificationCooldown()
        for cid in ("42", "42", "43"):
            await manager.send_token_refresh_notification(SHIPPING_FEE_NOTICE, "shipping_fee", cid)
        db.get_account_notifications.assert_called_with("seller", notify_type="account")
        self.assertEqual(dispatch.await_count, 2)
        self.assertEqual(dispatch.await_args.kwargs["title"], "【店铺】📦 快递费待支付")
        self.assertEqual(dispatch.await_args.args[2], f"店铺 43 {SHIPPING_FEE_NOTICE}")
