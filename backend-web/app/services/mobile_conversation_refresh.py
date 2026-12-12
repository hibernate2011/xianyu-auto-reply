"""Best-effort enrichment for an opened conversation, never on the response path."""
import asyncio

from loguru import logger
from sqlalchemy import select

from app.services.chat_new.avatar_service import get_user_info
from common.db.redis_client import get_redis_client
from common.db.session import async_session_maker
from common.models.xy_account import XYAccount
from common.models.xy_order import XYOrder
from common.services.conversation_info import best_name, buyer_key, clean_id, title
from common.services.mobile_inbox import lock_conversation, publish_inbox_change
from common.services.order_service import OrderDetailService

_slots = asyncio.Semaphore(2)


async def refresh_missing(owner_id, account_pk, cid, peer, nickname, need_profile, order_no):
    try:
        async with asyncio.timeout(30), _slots:
            async with async_session_maker() as db:
                account = await db.get(XYAccount, account_pk)
                if not account or account.owner_id != owner_id or account.status != "active":
                    return
                key, cookie = account.account_id, account.cookie

            avatar = ""
            prefix = f"mobile-info:{owner_id}:{account_pk}"
            if need_profile and cookie:
                try:
                    redis = await get_redis_client()
                    if await redis.set(f"{prefix}:profile:{cid}", "1", ex=900, nx=True):
                        async with async_session_maker() as db:
                            info = await get_user_info(key, cid, cookie, db) or {}
                        nickname = best_name(nickname, info.get("nick"))
                        avatar = info.get("avatar") or ""
                except Exception:
                    logger.warning(f"【{key}】会话资料暂不可用")
            if nickname or avatar:
                async with async_session_maker() as db, db.begin():
                    row = await lock_conversation(db, account_pk, owner_id, cid, create=False)
                    if row and buyer_key(row.buyer_id) in ("", peer):
                        row.buyer_name = best_name(row.buyer_name, nickname)
                        row.avatar = (avatar or row.avatar)[:1024]
                        changed = db.is_modified(row)
                    else:
                        changed = False
                if changed:
                    await publish_inbox_change(owner_id)
                    await publish_inbox_change(owner_id, "orders:" + key)

            # Request only the top matching order. Never overwrite status/amount/fulfillment.
            if not order_no or not cookie:
                return
            redis = await get_redis_client()
            if not await redis.set(f"{prefix}:title:{order_no}", "1", ex=1800, nx=True):
                return
            detail = await OrderDetailService(key, cookie).fetch_item_metadata(order_no)
            if not detail:
                return
            async with async_session_maker() as db, db.begin():
                order = await db.scalar(select(XYOrder).where(
                    XYOrder.owner_id == owner_id, XYOrder.account_id == key,
                    XYOrder.order_no == order_no).with_for_update())
                item = clean_id(detail.get("item_id"))
                name = title(detail.get("item_title"), item)
                if not order or not item or not name or order.item_title or clean_id(order.item_id) not in ("", item):
                    return
                if buyer_key(order.buyer_id) and buyer_key(detail.get("buyer_id")) not in ("", buyer_key(order.buyer_id)):
                    return
                order.item_id = item
                order.item_snapshot = {**(order.item_snapshot or {}), "title": name}
            await publish_inbox_change(owner_id, "orders:" + key)
    except Exception:
        logger.warning(f"【{account_pk}】会话资料补全暂不可用")
