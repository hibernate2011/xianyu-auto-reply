"""商品监控日志测试，使用模拟搜索、模型和通知服务。"""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services.scheduler import listing_monitor_task as monitor
from common.models.listing_monitor_task import ListingMonitorTask


class MonitorLogTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.service = monitor.ListingMonitorTaskService()
        self.task = ListingMonitorTask(
            id=1, owner_id=2, keyword="手机", purchase_requirement="购买需求正文",
            collect_pages=2, price_max=3000, exclude_keywords=["维修"],
        )
        self.channels = [
            SimpleNamespace(id=i, owner_id=2, config_payload={
                "notify_types": ["monitor_ai"], "monitor_ai_confidence_threshold": threshold,
            })
            for i, threshold in enumerate([60, 90], 1)
        ]

    def test_new_item_counts_exclude_ai_only_channels(self):
        channels = [*self.channels, SimpleNamespace(config_payload={"notify_types": ["monitor"]})]
        summary = monitor._new_item_notice_summary(channels, 3, 2)
        self.assertIn("1 个渠道，成功 2 次，失败 1 次", summary)
        self.assertIn("未发送", monitor._new_item_notice_summary(self.channels, 3, 0))

    async def test_partial_collection_keeps_filter_and_write_counts(self):
        service = self.service
        account = SimpleNamespace(account_id="test", cookie="mock", owner_id=2)
        service._resolve_and_load_accounts = AsyncMock(return_value=[account])
        service._get_account_usage_rank = AsyncMock(return_value={})
        service._load_remote_risk_config = AsyncMock(return_value={})
        service._write_log = AsyncMock()
        service._update_last_run = AsyncMock()
        service._upsert_items = AsyncMock(return_value=(0, 1, []))
        service._load_notification_channels = AsyncMock(return_value=[])
        items = [{"title": "维修"}, {"title": "手机", "item_id": "1"}, {"title": "手机", "item_id": "1"}]
        with (
            patch.object(monitor, "XianyuSearchClient") as client,
            patch.object(monitor, "parse_search_item", side_effect=lambda entry: entry),
            patch.object(monitor, "account_cooldown_manager") as cooldown,
            patch("asyncio.sleep", new_callable=AsyncMock),
        ):
            cooldown.filter_available.return_value = ["test"]
            cooldown.is_risk_control_error.return_value = False
            client.return_value.search = AsyncMock(side_effect=[
                {"success": True, "items": items, "has_next_page": True},
                {"success": False, "error": "timeout"},
            ])
            await service._process_task(self.task)
        log = service._write_log.await_args.kwargs
        self.assertEqual(log["status"], "partial")
        for text in ("第2页采集失败", "采集 1/2 页", "标题命中排除词 1 条", "去重 1 条", "更新 1 件", "无可用通知渠道"):
            self.assertIn(text, log["message"])

    async def test_ai_counts_thresholds_and_delivery(self):
        items = [{"item_id": str(i), "price": "10", "detail": {"itemDO": {"desc": "手机"}}} for i in range(7)]
        answers = {
            str(i): {"type": "choice", "choice": choice, "confidence": score}
            for i, (choice, score) in enumerate([
                ("recommend", .8), ("recommend", .6), ("wanted", .9),
                ("skip", .9), ("contact_first", .9), ("recommend", 2),
            ])
        }
        self.service._send_ai_recommendations = AsyncMock(return_value=True)
        with (
            patch.object(monitor, "async_session_maker") as sessions,
            patch.object(monitor, "get_monitor_openrouter_key", return_value="private-key"),
            patch("aiohttp.ClientSession.post") as post,
        ):
            sessions.return_value.__aenter__.return_value.execute.return_value = [(1, "6", "10"), (2, "6", "10")]
            response = post.return_value.__aenter__.return_value
            response.status = 200
            response.json = AsyncMock(return_value={"answers": answers})
            message = await self.service._notify_ai_items(self.task, items, [], None, self.channels)
            skipped = await self.service._notify_ai_items(self.task, items[-1:], [], None, self.channels)
            post.assert_called_once()
        self.assertIn("已跳过", skipped)
        for text in ("购买需求", "最高价 3000", "有效判断 5/6", "推荐 2 件", "求购 1 件", "不可直拍 1 件",
                     "其他不推荐 1 件", "无有效结果 1 件", "60% 至 90%", "未通过 1 件", "AI 通知成功 1 条"):
            self.assertIn(text, message)
        self.assertNotIn("private-key", message)
        self.assertNotIn(self.task.purchase_requirement, message)
        self.service._send_ai_recommendations.assert_awaited_once()
