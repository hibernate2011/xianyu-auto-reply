"""Import existing IM conversations with bounded concurrency."""
import asyncio
from contextlib import asynccontextmanager

from loguru import logger

from app.api.routes.chat_new import _parse_conversation
from app.services.chat_new import get_im_session_manager
from app.services.chat_new.im_client import GoofishImClient
from common.db.redis_client import distributed_lock, get_redis_client
from common.db.session import async_session_maker
from common.models.xy_account import XYAccount
from common.services.mobile_inbox import publish_inbox_change, seed_inbox_conversation

_IMPORT_SLOTS = asyncio.Semaphore(2)


@asynccontextmanager
async def history_client(owner_id: int, account_pk: int, account_id: str):
    manager = get_im_session_manager()
    existing = manager.clients.get(account_id)
    if existing and existing.is_connected:
        yield existing
        return
    async with async_session_maker() as db:
        account = await db.get(XYAccount, account_pk)
        cookie = account.cookie if account and account.owner_id == owner_id and account.status == "active" else None
    if not cookie or manager.is_stopped(account_id):
        yield None
        return
    # Historical pagination must not leave an additional permanent IM connection per account.
    client = GoofishImClient(account_id, cookie, account_row_id=account_pk)
    try:
        connected = await asyncio.wait_for(client.connect(), timeout=40)
        yield client if connected and client.is_connected else None
    finally:
        await client.disconnect()


async def import_account_history(owner_id: int, account_pk: int, account_id: str) -> None:
    redis = await get_redis_client()
    checkpoint = f"mobile-inbox-history:{owner_id}:{account_pk}"
    if await redis.get(checkpoint) == "done":
        return

    async with distributed_lock(checkpoint, expire=120, blocking=False) as lock:
        if not lock.is_locked:
            return
        saved = await redis.get(checkpoint)
        if saved == "done":
            return
        cursor = int(saved) if saved else None
        async with history_client(owner_id, account_pk, account_id) as client:
            if client is None:
                return
            for _ in range(12):
                body = await asyncio.wait_for(client.get_conversations(start_timestamp=cursor, limit=20), timeout=15)
                if not isinstance(body, dict) or "reason" in body or not isinstance(body.get("userConvs"), list):
                    return
                async with async_session_maker() as db, db.begin():
                    account = await db.get(XYAccount, account_pk)
                    if account is None or account.owner_id != owner_id:
                        return
                    for wrapper in body["userConvs"]:
                        if not isinstance(wrapper, dict):
                            continue
                        raw = wrapper.get("singleChatUserConversation", wrapper)
                        conversation = _parse_conversation(raw, client.myid)
                        if conversation and len(conversation["cid"]) <= 128:
                            latest = (raw.get("lastMessage") or {}).get("message") or {}
                            conversation["historyTime"] = latest.get("createAt") or latest.get("time")
                            await seed_inbox_conversation(db, account_pk, owner_id, conversation)
                await publish_inbox_change(owner_id)
                if body.get("hasMore") not in (True, 1, "1"):
                    await redis.set(checkpoint, "done")
                    return
                next_cursor = body.get("nextCursor")
                if not next_cursor or int(next_cursor) == cursor:
                    return
                cursor = int(next_cursor)
                await redis.set(checkpoint, cursor)
                await asyncio.sleep(0.4)


async def import_inbox_history(owner_id: int, accounts: list[tuple[int, str]]) -> None:
    async def import_one(account_pk: int, account_id: str) -> None:
        try:
            async with _IMPORT_SLOTS:
                await asyncio.wait_for(import_account_history(owner_id, account_pk, account_id), timeout=110)
        except Exception:
            logger.warning(f"【{account_id}】手机收件箱历史同步暂不可用")

    async with distributed_lock(f"mobile-inbox-history-owner:{owner_id}", expire=600, blocking=False) as lock:
        if lock.is_locked:
            await asyncio.gather(*(import_one(pk, account_id) for pk, account_id in accounts))
