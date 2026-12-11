"""多账号经营总览的本地统计和卖家罗盘数据。"""
from __future__ import annotations

import asyncio
from hashlib import sha256

from sqlalchemy import and_, func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.services.dashboard_stats_cache_service import DashboardStatsCacheService
from app.services.data_analysis_service import fetch_seller_summary
from common.db.account_query_conditions import catalog_account_link
from common.db.session import async_session_maker
from common.models.xy_account import XYAccount
from common.models.xy_catalog_item import XYCatalogItem
from common.models.xy_order import XYOrder
from common.utils.date_filters import date_range_conditions
from common.utils.time_utils import get_beijing_now_naive


_ORDER_ACCOUNT_LINK = and_(
    XYAccount.account_id == XYOrder.account_id,
    XYAccount.owner_id == XYOrder.owner_id,
)
_PAID_ORDER_STATUSES = (
    "pending_ship", "pending", "paid", "processed", "shipped", "completed",
    "待发货", "已处理", "已发货", "已完成",
)
_seller_slots = asyncio.Semaphore(6)
_SELLER_FIELDS = (
    "vstPv", "vstUv", "showPv", "showUv", "ipv", "ipvUv",
    "payOrdCnt", "payAmt", "rfdOrdCnt", "rfdAmt",
)


class BusinessOverviewCache(DashboardStatsCacheService):
    """经营总览单独限制容量，避免自定义日期和筛选组合占用仪表盘缓存。"""

    _snapshot_locks = {}
    _snapshots = {}
    _max_snapshots = 512


def scoped_accounts(statement, owner_id: int | None):
    if owner_id is not None:
        statement = statement.where(XYAccount.owner_id == owner_id)
    return statement


async def get_cached_local_overview(owner_id: int | None, *, refresh: bool = False) -> list[dict]:
    async def load() -> dict:
        async with async_session_maker() as session:
            return {"accounts": await get_local_overview(session, owner_id)}

    snapshot = await BusinessOverviewCache.get_snapshot(
        f"accounts:{owner_id}", load, ttl_seconds=15, refresh=refresh,
    )
    return snapshot["accounts"]


async def get_local_overview(db: AsyncSession, owner_id: int | None) -> list[dict]:
    accounts = (await db.execute(scoped_accounts(select(
        XYAccount.id, XYAccount.account_id, XYAccount.display_name, XYAccount.remark,
    ), owner_id).order_by(XYAccount.id))).all()
    if not accounts:
        return []

    item_query = (
        select(XYAccount.id, func.count(func.distinct(XYCatalogItem.item_id)))
        .select_from(XYCatalogItem).join(XYAccount, catalog_account_link())
        .group_by(XYAccount.id)
    )
    item_counts = dict((await db.execute(scoped_accounts(item_query, owner_id))).tuples().all())
    order_query = (
        select(XYAccount.id, XYOrder.status, func.count())
        .select_from(XYOrder).join(XYAccount, _ORDER_ACCOUNT_LINK)
        .group_by(XYAccount.id, XYOrder.status)
    )
    statuses: dict[int, dict[str, int]] = {}
    for account_pk, status, count in (await db.execute(scoped_accounts(order_query, owner_id))).all():
        statuses.setdefault(account_pk, {})[status] = count

    return [{
        "id": account.id,
        "account_id": account.account_id,
        "name": account.remark or account.display_name or account.account_id,
        "item_count": item_counts.get(account.id, 0),
        "order_statuses": statuses.get(account.id, {}),
    } for account in accounts]


async def get_cached_product_ranking(
    owner_id: int | None, account_ids: list[int] | None, start_date: str, end_date: str,
    *, refresh: bool = False,
) -> list[dict]:
    if account_ids == []:
        date_range_conditions(XYOrder.placed_at, start_date, end_date)
        return []
    normalized_ids = sorted(set(account_ids)) if account_ids is not None else None

    async def load() -> dict:
        async with async_session_maker() as session:
            return {"products": await get_product_ranking(session, owner_id, normalized_ids, start_date, end_date)}

    snapshot = await BusinessOverviewCache.get_snapshot(
        f"products:{owner_id}:{start_date}:{end_date}:{normalized_ids}", load,
        ttl_seconds=45, refresh=refresh,
    )
    return snapshot["products"]


async def get_product_ranking(
    db: AsyncSession, owner_id: int | None, account_ids: list[int] | None,
    start_date: str, end_date: str,
) -> list[dict]:
    date_conditions = date_range_conditions(XYOrder.placed_at, start_date, end_date)
    if account_ids == []:
        return []
    count = func.count().label("order_count")
    statement = (
        select(XYAccount.id.label("account_pk"), XYOrder.item_id, count)
        .select_from(XYOrder).join(XYAccount, _ORDER_ACCOUNT_LINK)
        .where(
            *date_conditions, XYOrder.status.in_(_PAID_ORDER_STATUSES),
            XYOrder.item_id.is_not(None), XYOrder.item_id != "",
        )
        .group_by(XYAccount.id, XYOrder.item_id)
        .order_by(count.desc(), XYAccount.id, XYOrder.item_id)
        .limit(10)
    )
    statement = scoped_accounts(statement, owner_id)
    if account_ids is not None:
        statement = statement.where(XYAccount.id.in_(account_ids))

    ranked = statement.subquery()
    item_title = (
        select(XYCatalogItem.title).where(
            XYCatalogItem.account_pk == ranked.c.account_pk,
            XYCatalogItem.owner_id == XYAccount.owner_id,
            XYCatalogItem.item_id == ranked.c.item_id,
            XYCatalogItem.title.is_not(None), XYCatalogItem.title != "",
        ).order_by(XYCatalogItem.id.desc()).limit(1).correlate(ranked, XYAccount).scalar_subquery()
    )
    result = await db.execute(
        select(ranked, item_title.label("title")).join(XYAccount, XYAccount.id == ranked.c.account_pk)
        .order_by(ranked.c.order_count.desc(), ranked.c.account_pk, ranked.c.item_id)
    )
    return [dict(row) for row in result.mappings()]


class SellerSummaryUnavailable(Exception):
    pass


async def get_account_seller_summary(
    account_pk: int, cookie: str, date_type: str, date_range: str, *, refresh: bool = False,
) -> dict:
    if not cookie:
        return {"account_pk": account_pk, "summary": None}

    async def load() -> dict:
        async with _seller_slots:
            result = await fetch_seller_summary(cookie, date_type, date_range)
        payload = result.get("data")
        body = payload.get("data") if isinstance(payload, dict) else None
        summary = body.get("graphBannerBenchData") if isinstance(body, dict) else None
        if not result.get("success") or not isinstance(summary, dict):
            raise SellerSummaryUnavailable
        banner = summary.get("bannerDataList")
        graph = summary.get("graphDataList")
        return {
            "bannerDataList": [
                {"name": row["name"], "data": row.get("data")}
                for row in banner if isinstance(row, dict) and row.get("name") in _SELLER_FIELDS
            ] if isinstance(banner, list) else [],
            "graphDataList": [
                {field: row[field] for field in ("ds", *_SELLER_FIELDS) if field in row}
                for row in graph if isinstance(row, dict)
            ] if isinstance(graph, list) else [],
        }

    cookie_hash = sha256(cookie.encode()).hexdigest()
    cache_key = f"business-overview:seller:{account_pk}:{date_type}:{date_range}:{cookie_hash}"
    try:
        async with asyncio.timeout(25):
            summary = await BusinessOverviewCache.get_snapshot(
                cache_key, load, snapshot_day=get_beijing_now_naive().date(),
                ttl_seconds=180, refresh=refresh,
            )
    except (SellerSummaryUnavailable, TimeoutError):
        summary = None
    return {"account_pk": account_pk, "summary": summary}
