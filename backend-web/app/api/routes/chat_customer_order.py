"""
在线聊天(新) - 客户订单 API 路由

功能：
1. 查询某账号下指定买家（会话对方）的近期订单列表，供聊天工作台右侧订单面板展示

与 chat_new.py 共用同一 prefix="/chat-new"，按功能拆分为独立 router 以控制单文件体积。
"""
from __future__ import annotations

from fastapi import APIRouter, BackgroundTasks, Depends
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user, get_db_session
from app.services.mobile_conversation_refresh import refresh_missing
from common.models import User, XYAccount
from common.models.mobile_inbox import MobileConversation
from common.models.auto_reply_message_log import XYAutoReplyMessageLog as Log
from common.schemas.common import ApiResponse
from common.services.conversation_info import best_name, buyer_key, clean_id, related_orders, resolve_titles, title
from common.utils.auth_scope import is_admin_user


router = APIRouter(prefix="/chat-new")


@router.get("/customer-orders/{account_id}")
@router.get("/customer-orders/{account_id}/{buyer_id}")
async def get_customer_orders(
    account_id: str,
    tasks: BackgroundTasks,
    buyer_id: str = "",
    chat_id: str | None = None,
    current_user: User = Depends(get_current_active_user),
    db: AsyncSession = Depends(get_db_session),
):
    """查询指定账号下某买家的近期订单（最多 20 条，优先当前会话与商品，其次买家历史）"""
    account_query = select(XYAccount).where(XYAccount.account_id == account_id)
    if not is_admin_user(current_user):
        account_query = account_query.where(XYAccount.owner_id == current_user.id)
    account = (await db.execute(account_query)).scalar_one_or_none()
    if not account:
        return ApiResponse(success=False, message="账号不存在或无权操作")

    cid = clean_id(chat_id)
    row = await db.scalar(select(MobileConversation).where(
        MobileConversation.owner_id == account.owner_id, MobileConversation.account_pk == account.id,
        MobileConversation.cid == cid)) if cid else None
    buyer = buyer_key(row.buyer_id if row else "") or buyer_key(buyer_id)
    if not (buyer or cid):
        return ApiResponse(success=False, message="缺少会话或买家信息")
    item = clean_id(row.item_id) if row else ""
    # Only consider order references from this account's matching conversation.
    ref = await db.scalar(select(Log.order_no).where(
        Log.owner_id == account.owner_id, Log.account_id == account_id, Log.chat_id == cid,
        Log.item_id == item if item else True,
        Log.sender_user_id.in_([buyer, buyer + "@goofish"]) if buyer else True,
    ).order_by(Log.id.desc()).limit(1)) if cid else None
    orders = (await db.execute(related_orders(account, cid, buyer, item, ref or ""))).all()
    titles = await resolve_titles(db, account, [o.item_id for o, _ in orders if not o.item_title])
    data = []
    for order, rank in orders:
        item_title = (title(order.item_title, order.item_id) or titles.get(order.item_id)
                      or (row.item_title if item and item == order.item_id else ""))
        history = rank == 0 or bool(item and order.item_id and item != order.item_id)
        data.append({
            "order_no": order.order_no,
            "item_id": order.item_id or "",
            "item_title": item_title or order.item_id or "未知商品",
            "buyer_id": buyer_key(order.buyer_id),
            "buyer_nick": best_name(order.buyer_fish_nick, order.buyer_nick),
            "match_type": "history" if history else "related",
            "quantity": order.quantity or 1,
            "amount": str(order.amount) if order.amount is not None else "",
            "status": order.status or "unknown",
            "delivery_method": order.delivery_method or "",
            "delivery_fail_reason": order.delivery_fail_reason or "",
            "card_only_delivered": bool(order.card_only_delivered),
            "placed_at": order.placed_at.isoformat() if order.placed_at else "",
        })
    if row:
        nickname = best_name(*(o["buyer_nick"] for o in data if buyer and o["buyer_id"] == buyer))
        need_profile = not best_name(row.buyer_name, nickname) or not row.avatar
        missing_title = data and data[0]["item_title"] in ("未知商品", data[0]["item_id"])
        order_no = data[0]["order_no"] if missing_title else None
        if need_profile or order_no or best_name(row.buyer_name, nickname) != row.buyer_name:
            tasks.add_task(refresh_missing, account.owner_id, account.id, cid, buyer, nickname, need_profile, order_no)
    return ApiResponse(success=True, data=data)
