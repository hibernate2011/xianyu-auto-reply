"""在仓库根目录设置 PYTHONPATH=scheduler 后运行 python -m unittest scheduler.test_listing_monitor_filters。"""
import unittest
from types import SimpleNamespace
from unittest.mock import AsyncMock, patch

from app.services.scheduler.listing_monitor_task import ListingMonitorTaskService
from common.services.listing_monitor_filters import matches_text_filters
from common.services.listing_monitor_service import ListingMonitorService


class ListingTextTests(unittest.IsolatedAsyncioTestCase):
    def test_fields_are_independent(self):
        item = {"title": "国行 C++", "detail": {"itemDO": {"desc": "256GB 全新"}}}
        self.assertTrue(matches_text_filters(item, ["C++", r"re:\d{2,4}gb", "re:未拆封|全新"], ["全新"]))
        self.assertFalse(matches_text_filters(item, ["国行", "未拆封"], []))
        self.assertFalse(matches_text_filters(item, ["re:国行.*全新"], []))
        self.assertFalse(matches_text_filters(item, ["全新"], ["c++"]))
        self.assertTrue(matches_text_filters({}, [], []))

    async def test_invalid_patterns_rejected_on_save(self):
        for rule in ("re:", "re:(", "re:[a-"):
            with self.subTest(rule=rule), self.assertRaisesRegex(ValueError, "第 2 项.*正则"):
                await ListingMonitorService(session=AsyncMock())._normalize_payload(
                    1, {"include_keywords": ["国行", rule]}, partial=True
                )

    async def asyncSetUp(self):
        self.task = SimpleNamespace(
            include_keywords=["re:全新|未拆封"], exclude_keywords=["维修"],
            free_shipping_only=True, min_seller_credit_level=None, owner_id=8,
        )
        self.service = ListingMonitorTaskService()
        self.fetch = self.service._get_item_detail = AsyncMock()
        sleep = patch("app.services.scheduler.listing_monitor_task.asyncio.sleep", new_callable=AsyncMock)
        sleep.start()
        self.addCleanup(sleep.stop)

    async def test_fetch_only_when_needed(self):
        self.fetch.side_effect = [{"itemDO": {"desc": "未拆封"}}, None, {"itemDO": {"desc": "九成新"}}]
        items = [
            {"item_id": "1", "title": "全新"},
            {"item_id": "2", "title": "维修"},
            {"item_id": "3", "raw_main": {"exContent": {"detailParams": {"itemDesc": "全新"}}}},
            {"item_id": "4", "raw_main": {"exContent": {"desc": "摘要"}}},
            {"item_id": "5"}, {"item_id": "6"},
        ]
        result = await self.service._filter_items(self.task, items, ["account"], None)
        self.assertEqual([item["item_id"] for item in result], ["1", "3", "4"])
        self.assertEqual([call.args[0] for call in self.fetch.await_args_list], ["4", "5", "6"])
        self.assertTrue(result[-1]["is_free_shipping"])
        self.assertEqual(result[-1]["detail"]["itemDO"]["desc"], "未拆封")

    async def test_credit_and_text_share_detail(self):
        self.task.min_seller_credit_level = 4
        self.fetch.return_value = {
            "itemDO": {"description": "全新"},
            "sellerDO": {"idleFishCreditTag": {"trackParams": {"sellerLevel": "4"}}},
        }
        items = [{"item_id": "1", "title": "国行"}]
        result = await self.service._filter_items(self.task, items, ["account"], "proxy")
        self.fetch.assert_awaited_once_with("1", ["account"], "proxy", cache_owner_id=8)
        self.assertEqual(result[0]["seller_credit_level"], 4)
        self.task.min_seller_credit_level = 5
        self.assertEqual(await self.service._filter_items(self.task, result, [], None), [])
