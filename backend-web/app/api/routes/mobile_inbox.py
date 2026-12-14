"""Account-scoped mobile inbox, read state, realtime updates and push devices."""
import asyncio
import re
import time
from contextlib import suppress
from typing import Annotated
from uuid import uuid4

from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException, Query, WebSocket, WebSocketDisconnect
from pydantic import BaseModel, Field
from sqlalchemy import and_, delete, func, or_, select
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from app.api.deps import get_current_active_user, get_db_session
from app.api.routes.chat_new_ws import _authenticate_ws_user
from app.core.login_session import login_session_claims
from app.services.dashboard_stats_service import DashboardStatsService
from app.services.mobile_inbox_history import import_inbox_history
from common.db.redis_client import get_redis_client
from common.models.mobile_inbox import MobileConversation as Conversation, MobilePushDevice
from common.models.user import User
from common.models.xy_account import XYAccount
from common.services.conversation_info import buyer_key, best_name, resolve_order_names
from common.services.mobile_inbox import (
    inbox_channel, lock_conversation, now_ms, publish_inbox_change, read_inbox_conversation,
)

router = APIRouter(prefix="/mobile-inbox")
ActiveUser = Annotated[User, Depends(get_current_active_user)]
Database = Annotated[AsyncSession, Depends(get_db_session)]
_ACCOUNT_JOIN = and_(XYAccount.id == Conversation.account_pk, XYAccount.owner_id == Conversation.owner_id)
_PUSH_TOKEN = re.compile(r"(?:Expo|Exponent)PushToken\[[A-Za-z0-9_-]{10,100}\]")


def serialize_conversation(row: Conversation, account_id: str, account_name: str, order_names: dict) -> dict:
    peer = buyer_key(row.buyer_id)
    return {
        "accountId": account_id,
        "accountName": account_name,
        "cid": row.cid,
        "otherUserId": peer,
        "otherUserName": best_name(row.buyer_name, order_names.get((account_id, peer))),
        "itemId": row.item_id or "",
        "otherUserAvatar": row.avatar,
        "itemTitle": row.item_title,
        "lastMessageSummary": row.summary,
        "lastMessageTime": row.last_time,
        "unreadCount": row.unread,
        "eventCursor": str(row.latest_event_id),
        "historyCursor": row.history_time,
    }


@router.get("/summary")
async def inbox_summary(current_user: ActiveUser, db: Database):
    counts = (select(Conversation.account_pk, func.sum(Conversation.unread).label("unread"))
              .where(Conversation.owner_id == current_user.id)
              .group_by(Conversation.account_pk).subquery())
    rows = (await db.execute(select(
        XYAccount.account_id, XYAccount.remark, XYAccount.display_name, XYAccount.status, counts.c.unread,
    ).outerjoin(counts, counts.c.account_pk == XYAccount.id).where(
        XYAccount.owner_id == current_user.id,
    ).order_by(XYAccount.id.desc()))).all()
    try:
        online = await DashboardStatsService(db).get_online_account_ids()
    except Exception:
        online = None
    accounts = [
        {"accountId": row.account_id, "name": row.remark or row.display_name or row.account_id,
         "unreadCount": int(row.unread or 0), "status": row.status,
         "online": row.account_id in online if online is not None else None}
        for row in rows
    ]
    return {"accounts": accounts, "unreadCount": sum(row["unreadCount"] for row in accounts)}


@router.get("/conversations")
async def list_inbox(
    current_user: ActiveUser, db: Database,
    account_id: str | None = Query(None, max_length=80), unread_only: bool = False,
    search: str = Query("", max_length=120), cursor: str | None = Query(None, max_length=42),
    limit: int = Query(40, ge=1, le=200),
):
    conditions = [Conversation.owner_id == current_user.id]
    if account_id:
        conditions.append(XYAccount.account_id == account_id)
    if unread_only:
        conditions.append(Conversation.unread > 0)
    if search.strip():
        term = search.strip()
        conditions.append(or_(*[column.contains(term, autoescape=True) for column in (
            Conversation.buyer_name, Conversation.buyer_id, Conversation.item_title, Conversation.summary,
            XYAccount.remark, XYAccount.display_name,
        )]))
    if cursor:
        try:
            timestamp, row_id = map(int, cursor.split(":"))
            if not 0 <= timestamp < 2**63 or not 0 < row_id < 2**63:
                raise ValueError
        except ValueError:
            raise HTTPException(422, "无效的会话分页位置") from None
        conditions.append(or_(Conversation.last_time < timestamp,
                              and_(Conversation.last_time == timestamp, Conversation.id < row_id)))

    rows = (await db.execute(select(Conversation, XYAccount.account_id, XYAccount.remark, XYAccount.display_name)
            .join(XYAccount, _ACCOUNT_JOIN).where(*conditions)
            .order_by(Conversation.last_time.desc(), Conversation.id.desc()).limit(limit + 1))).all()
    page = rows[:limit]
    names = await resolve_order_names(db, current_user.id, ((row, key) for row, key, _, _ in page))
    return {
        "conversations": [serialize_conversation(row, key, remark or name or key, names)
                          for row, key, remark, name in page],
        "nextCursor": f"{page[-1][0].last_time}:{page[-1][0].id}" if len(rows) > limit else None,
    }


@router.get("/conversations/{account_id}/{cid}")
async def inbox_conversation(account_id: str, cid: str, current_user: ActiveUser, db: Database):
    row = (await db.execute(select(Conversation, XYAccount.remark, XYAccount.display_name)
           .join(XYAccount, _ACCOUNT_JOIN).where(Conversation.owner_id == current_user.id,
                  XYAccount.account_id == account_id, Conversation.cid == cid))).one_or_none()
    if row is None:
        raise HTTPException(404, "该账号的会话不可用")
    conversation, remark, name = row
    names = await resolve_order_names(db, current_user.id, [(conversation, account_id)])
    return serialize_conversation(conversation, account_id, remark or name or account_id, names)


class ReadRequest(BaseModel):
    event_cursor: str | None = Field(None, pattern=r"^[0-9]{1,19}$")
    history_cursor: int | None = Field(None, ge=0, lt=2**63)
    message_ids: list[Annotated[str, Field(min_length=1, max_length=200)]] = Field(default_factory=list, max_length=100)
    latest_time: int = Field(0, ge=0, lt=2**63)


@router.post("/conversations/{account_id}/{cid}/read", status_code=204)
async def mark_read(account_id: str, cid: str, request: ReadRequest, current_user: ActiveUser, db: Database):
    owner_id = current_user.id
    account_pk = await db.scalar(select(XYAccount.id).where(
        XYAccount.account_id == account_id, XYAccount.owner_id == owner_id,
    ))
    if account_pk is None:
        raise HTTPException(404, "该账号不可用")
    conversation = await lock_conversation(db, account_pk, owner_id, cid, create=False)
    if conversation is None:
        return
    previous = conversation.unread
    await read_inbox_conversation(
        db, conversation, event_cursor=int(request.event_cursor) if request.event_cursor is not None else None,
        history_cursor=request.history_cursor, message_ids=tuple(request.message_ids), latest_time=request.latest_time,
    )
    changed = previous != conversation.unread
    await db.commit()
    if changed:
        await publish_inbox_change(owner_id)


@router.post("/sync", status_code=202)
async def sync_history(tasks: BackgroundTasks, current_user: ActiveUser, db: Database):
    owner_id = current_user.id
    accounts = (await db.execute(select(XYAccount.id, XYAccount.account_id).where(
        XYAccount.owner_id == owner_id, XYAccount.status == "active", XYAccount.cookie != "",
    ))).tuples().all()
    await db.close()
    if accounts:
        tasks.add_task(import_inbox_history, owner_id, list(accounts))
    return {"accepted": len(accounts)}


class DeviceRequest(BaseModel):
    token: str = Field(min_length=25, max_length=128)
    previous_binding: str | None = Field(None, pattern=r"^[a-f0-9]{32}$")


@router.post("/push-devices")
async def register_device(request: DeviceRequest, current_user: ActiveUser, db: Database):
    if not _PUSH_TOKEN.fullmatch(request.token):
        raise HTTPException(422, "推送设备标识格式无效")
    owner_id = current_user.id
    stamp = login_session_claims(current_user)["session_stamp"]
    binding = request.previous_binding or uuid4().hex
    values = dict(token=request.token, owner_id=owner_id, binding=binding, session_stamp=stamp, updated_ms=now_ms())
    statement = insert(MobilePushDevice).values(**values)
    await db.execute(statement.on_duplicate_key_update(**{key: value for key, value in values.items() if key != "token"}))
    await db.execute(delete(MobilePushDevice).where(
        MobilePushDevice.owner_id == owner_id, MobilePushDevice.binding == binding, MobilePushDevice.token != request.token,
    ))
    await db.commit()
    return {"binding": binding}


@router.delete("/push-devices/{binding}", status_code=204)
async def unregister_device(binding: str, current_user: ActiveUser, db: Database):
    await db.execute(delete(MobilePushDevice).where(
        MobilePushDevice.owner_id == current_user.id, MobilePushDevice.binding == binding,
    ))
    await db.commit()


@router.websocket("/ws")
async def inbox_socket(websocket: WebSocket, token: str | None = None):
    await websocket.accept()
    user = await _authenticate_ws_user(token)
    if user is None:
        await websocket.close(4401)
        return

    async def wait_for_disconnect() -> None:
        while (await websocket.receive())["type"] != "websocket.disconnect":
            pass

    disconnect = asyncio.create_task(wait_for_disconnect())
    try:
        redis = await get_redis_client()
        async with redis.pubsub(ignore_subscribe_messages=True) as subscriber:
            await subscriber.subscribe(inbox_channel(user.id))
            # Process the subscription acknowledgement before taking the first snapshot.
            await subscriber.get_message(ignore_subscribe_messages=False, timeout=2)
            await websocket.send_json({"type": "changed"})
            checked_at = time.monotonic()
            while not disconnect.done():
                message = await subscriber.get_message(timeout=1)
                if time.monotonic() - checked_at >= 20:
                    if await _authenticate_ws_user(token) is None:
                        await websocket.close(4401)
                        return
                    await websocket.send_json({"type": "ping"})
                    checked_at = time.monotonic()
                if message and message["type"] == "message":
                    event = message["data"]
                    if isinstance(event, bytes):
                        event = event.decode()
                    if event.startswith("orders:"):
                        await websocket.send_json({"type": "orders", "accountId": event[7:]})
                    else:
                        await websocket.send_json({"type": "changed"})
    except WebSocketDisconnect:
        pass
    finally:
        disconnect.cancel()
        with suppress(asyncio.CancelledError):
            await disconnect
