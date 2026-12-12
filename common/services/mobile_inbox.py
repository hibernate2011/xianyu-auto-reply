"""Store inbox summaries, deduplicate upstream events and publish invalidations."""
from __future__ import annotations

import hashlib
import time

from loguru import logger
from sqlalchemy import func, select, update
from sqlalchemy.dialects.mysql import insert
from sqlalchemy.ext.asyncio import AsyncSession

from common.services.conversation_info import best_name, buyer_key, merge_item
from common.db.redis_client import get_redis_client
from common.db.session import async_session_maker
from common.models.mobile_inbox import MobileConversation as Conversation, MobileInboxEvent as Event
from common.models.xy_account import XYAccount


def now_ms() -> int:
    return time.time_ns() // 1_000_000


def inbox_channel(owner_id: int) -> str:
    return f"mobile-inbox:{owner_id}"


async def publish_inbox_change(owner_id: int, event: str = "changed") -> None:
    try:
        redis = await get_redis_client()
        await redis.publish(inbox_channel(owner_id), event)
    except Exception:
        logger.warning("手机收件箱实时更新发布失败，客户端将重新同步")


def message_key(message_id: str) -> str:
    return hashlib.sha256(message_id.encode()).hexdigest()


async def lock_conversation(
    db: AsyncSession, account_pk: int, owner_id: int, cid: str, *, create: bool,
) -> Conversation | None:
    if create:
        statement = insert(Conversation).values(owner_id=owner_id, account_pk=account_pk, cid=cid)
        await db.execute(statement.on_duplicate_key_update(id=Conversation.id))
    return await db.scalar(select(Conversation).where(
        Conversation.owner_id == owner_id, Conversation.account_pk == account_pk, Conversation.cid == cid,
    ).with_for_update())


async def record_inbox_message(
    account_id: str, cid: str, message_id: str, message_time: int, summary: str,
    *, item_id: str = "", item_title: str = "", buyer_id: str = "", buyer_name: str = "", incoming: bool, notify: bool,
) -> None:
    async with async_session_maker() as db, db.begin():
        account = (await db.execute(select(XYAccount.id, XYAccount.owner_id).where(
            XYAccount.account_id == account_id,
        ))).one_or_none()
        if account is None:
            return
        conversation = await lock_conversation(db, account.id, account.owner_id, cid, create=incoming)
        if conversation is None:
            return
        if incoming:
            key = message_key(message_id)
            exists = await db.scalar(select(Event.id).where(
                Event.conversation_id == conversation.id, Event.message_key == key,
            ).with_for_update())
            if exists:
                return
            # Imported unread counts already cover messages up to the import boundary.
            unread = conversation.history_time is None or message_time > conversation.history_time
            event = Event(conversation_id=conversation.id, message_key=key, message_time=message_time, unread=unread)
            db.add(event)
            await db.flush()
            conversation.latest_event_id = event.id
            if unread:
                conversation.unread += 1
                if notify and message_time >= now_ms() - 120_000:
                    conversation.push_event_id = event.id
                    if conversation.push_after is None or conversation.push_attempts:
                        conversation.push_after = now_ms() + 2_000
                    conversation.push_attempts = 0
            peer = buyer_key(buyer_id)
            if peer and buyer_key(conversation.buyer_id) in ("", peer):
                conversation.buyer_id = peer[:128]
                conversation.buyer_name = best_name(conversation.buyer_name, buyer_name)
        if message_time >= conversation.last_time:
            merge_item(conversation, item_id, item_title)
            conversation.last_time = message_time
            conversation.summary = summary[:1024]
    await publish_inbox_change(account.owner_id)


async def seed_inbox_conversation(db: AsyncSession, account_pk: int, owner_id: int, data: dict) -> None:
    conversation = await lock_conversation(db, account_pk, owner_id, data["cid"], create=True)
    message_time = int(data["lastMessageTime"] or 0)
    if message_time >= conversation.last_time:
        conversation.last_time = message_time
        conversation.summary = data["lastMessageSummary"][:1024]
        merge_item(conversation, data.get("itemId"), data.get("itemTitle"))
    elif not conversation.item_title and conversation.item_id == data.get("itemId"):
        merge_item(conversation, data.get("itemId"), data.get("itemTitle"))
    peer = buyer_key(data.get("otherUserId"))
    if peer and buyer_key(conversation.buyer_id) in ("", peer):
        conversation.buyer_id = peer[:128]
        conversation.buyer_name = best_name(conversation.buyer_name, data.get("otherUserName"))
        conversation.avatar = (data.get("otherUserAvatar") or conversation.avatar or "")[:1024]

    if conversation.history_time is None:
        boundary = int(data.get("historyTime") or message_time)
        # A live event may have arrived or been read during the import.
        known = await db.scalar(select(func.count()).select_from(Event).where(
            Event.conversation_id == conversation.id, Event.message_time <= boundary,
        ))
        conversation.history_time = boundary
        conversation.history_unread = max(0, int(data["unreadCount"] or 0) - (known or 0))
        conversation.unread += conversation.history_unread


async def read_inbox_conversation(
    db: AsyncSession, conversation: Conversation, *, event_cursor: int | None = None,
    history_cursor: int | None = None, message_ids: tuple[str, ...] = (), latest_time: int = 0,
) -> None:
    if event_cursor is not None:
        scope = Event.id <= min(event_cursor, conversation.latest_event_id)
    else:
        scope = Event.message_key.in_([message_key(value) for value in message_ids])
    result = await db.execute(update(Event).where(
        Event.conversation_id == conversation.id, Event.unread.is_(True), scope,
    ).values(unread=False))
    conversation.unread -= result.rowcount
    if conversation.history_time is not None and (
        history_cursor == conversation.history_time or (latest_time and latest_time >= conversation.history_time)
    ):
        conversation.unread -= conversation.history_unread
        conversation.history_unread = 0
