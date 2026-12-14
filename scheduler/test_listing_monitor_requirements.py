"""在仓库根目录设置 PYTHONPATH=scheduler 后运行 python -m unittest scheduler.test_listing_monitor_requirements。"""
import json
import unittest
from decimal import Decimal
from unittest.mock import AsyncMock, patch

from app.services.scheduler.listing_monitor_ai import decide_monitor_items
from app.services.scheduler.listing_monitor_task import _ai_requirements
from common.models.listing_monitor_task import ListingMonitorTask
from common.services.listing_monitor_service import ListingMonitorService, _task_to_dict


class PurchaseRequirementTests(unittest.IsolatedAsyncioTestCase):
    async def test_ai_receives_description_and_task_prices_only(self):
        task = ListingMonitorTask(
            keyword="手机", include_keywords=["re:国行|港版"], exclude_keywords=["换屏"],
            purchase_requirement="国行手机，原装屏", price_min=Decimal("0"), price_max=Decimal("1999.99"),
        )
        with patch("aiohttp.ClientSession.post") as post:
            response = post.return_value.__aenter__.return_value
            response.status = 200
            response.json = AsyncMock(return_value={"answers": {}})
            await decide_monitor_items("test", _ai_requirements(task), {"1": {"title": "手机"}})

        state = json.loads(post.call_args.kwargs["json"]["state"][0])
        self.assertEqual(state["任务条件"], {
            "购买需求": "国行手机，原装屏", "最低价": "0", "最高价": "1999.99",
        })

    def test_empty_requirement_keeps_legacy_conditions(self):
        for value in (None, "", "  "):
            task = ListingMonitorTask(keyword="手机", purchase_requirement=value, include_keywords=["国行"])
            self.assertEqual(_ai_requirements(task), {
                "搜索关键词": "手机", "包含词": ["国行"], "排除词": [], "最低价": None, "最高价": None,
            })

    async def test_edit_readback_and_clear(self):
        service = ListingMonitorService(session=AsyncMock())
        task = ListingMonitorTask(keyword="手机")
        service.get = AsyncMock(return_value=task)
        await service.update(1, 2, {"purchase_requirement": "  国行手机\n原装屏  "})
        await service.update(1, 2, {"price_max": 2000})
        self.assertEqual(_task_to_dict(task)["purchase_requirement"], "国行手机\n原装屏")
        await service.update(1, 2, {"purchase_requirement": None})
        self.assertIsNone(_task_to_dict(task)["purchase_requirement"])
        with self.assertRaisesRegex(ValueError, "购买需求"):
            await service.update(1, 2, {"purchase_requirement": "字" * 2001})
