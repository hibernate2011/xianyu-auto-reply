"""移动端 AI 排序与推荐结果更新，使用内存数据库。"""
import unittest
from datetime import datetime
from unittest.mock import AsyncMock, patch

from sqlalchemy import create_engine
from sqlalchemy.orm import Session

from app.services.scheduler.listing_monitor_ai import decide_monitor_items
from app.services.scheduler.listing_monitor_task import ListingMonitorTaskService
from common.models.listing_monitor_item import ListingMonitorItem as Item
from common.models.listing_monitor_task import ListingMonitorTask as Task
from common.services.listing_monitor_item_query_service import _item_page_statement


class MonitorItemRankingTests(unittest.IsolatedAsyncioTestCase):
    async def test_only_valid_answers_change_scores(self):
        with patch("aiohttp.ClientSession.post") as post:
            response = post.return_value.__aenter__.return_value
            response.status = 200
            response.json = AsyncMock(return_value={"answers": {
                "a": {"type": "choice", "choice": "recommend", "confidence": 0.9},
                "b": {"type": "choice", "choice": "skip", "confidence": 0.95},
                "c": {"type": "choice", "choice": "recommend", "confidence": 2},
            }})
            scores, counts = await decide_monitor_items("test", {}, {k: {} for k in "abcd"})
        self.assertEqual(scores, {"a": 0.9, "b": None})
        self.assertEqual(counts.total(), 2)

    async def test_rank_before_pagination_and_isolate_updates(self):
        engine = create_engine("sqlite://")
        self.addCleanup(engine.dispose)
        Task.__table__.create(engine)
        Item.__table__.create(engine)
        with Session(engine) as db:
            task = Task(id=1, owner_id=7, keyword="手机")
            db.add(task)
            for pk, key, day, score in [
                (1, "a", 1, None), (2, "b", 2, 0.7), (3, "c", 2, 0.7),
                (4, "d", 4, 0.8), (5, "e", 5, None), (6, "a", 6, None),
            ]:
                db.add(Item(id=pk, owner_id=7, monitor_task_id=2 if pk == 6 else 1,
                            item_id=key, price="20", ai_score=score, publish_time=datetime(2026, 1, day)))
            db.commit()
            with patch("app.services.scheduler.listing_monitor_task.async_session_maker") as maker:
                session = maker.return_value.__aenter__.return_value
                session.execute = AsyncMock(side_effect=db.execute)
                session.commit = AsyncMock(side_effect=db.commit)
                await ListingMonitorTaskService._save_ai_scores(
                    task, {"a": "20", "d": "20", "e": "19"}, {"a": 0.95, "d": None, "e": 1.0},
                )

            def page(offset, ai_first=True):
                stmt = _item_page_statement([Item.owner_id == 7], offset, 3, ai_first=ai_first)
                return [item.id for item in db.scalars(stmt)]

            self.assertEqual(page(0), [1, 3, 2])
            self.assertEqual(page(3), [6, 5, 4])
            self.assertEqual(page(0, False), [6, 5, 4])
