"""Deliver coalesced inbox notifications through Expo and Android FCM."""
import asyncio
import hashlib
from dataclasses import dataclass

import httpx
from loguru import logger
from sqlalchemy import delete, select, update

from app.core.login_session import login_session_claims
from app.core.config import get_settings
from common.db.session import async_session_maker
from common.models.mobile_inbox import MobileConversation, MobileInboxEvent, MobilePushDevice
from common.models.user import User, UserStatus
from common.models.xy_account import XYAccount
from common.services.mobile_inbox import now_ms

PUSH_URL = "https://exp.host/--/api/v2/push/send"


@dataclass(frozen=True)
class PushJob:
    conversation_id: int
    event_id: int
    attempt: int
    owner_id: int
    account_id: str
    account_name: str
    cid: str


async def claim_push() -> tuple[bool, PushJob | None]:
    async with async_session_maker() as db, db.begin():
        conversation = await db.scalar(select(MobileConversation).where(
            MobileConversation.push_after <= now_ms(),
        ).order_by(MobileConversation.push_after).limit(1).with_for_update(skip_locked=True))
        if conversation is None:
            return False, None

        event = await db.get(MobileInboxEvent, conversation.push_event_id) if conversation.push_event_id else None
        account = await db.get(XYAccount, conversation.account_pk)
        if (event is None or not event.unread or event.message_time < now_ms() - 120_000
                or conversation.push_attempts >= 3 or account is None or account.owner_id != conversation.owner_id):
            conversation.push_event_id = None
            conversation.push_after = None
            return True, None

        conversation.push_attempts += 1
        conversation.push_after = now_ms() + 30_000
        return True, PushJob(
            conversation.id, event.id, conversation.push_attempts, conversation.owner_id,
            account.account_id, account.remark or account.display_name or account.account_id, conversation.cid,
        )


async def send_to_device(client: httpx.AsyncClient, job: PushJob, token: str, binding: str) -> str:
    tag = hashlib.sha256(f"{binding}/{job.account_id}/{job.cid}".encode()).hexdigest()[:32]
    try:
        response = await client.post(PUSH_URL, json={
            "to": token,
            "title": f"{job.account_name[:50]}有新消息",
            "body": "打开闲鱼管家查看买家消息",
            "channelId": "buyer-messages",
            "priority": "high",
            "ttl": 3600,
            "collapseId": tag,
            "tag": tag,
            "data": {"type": "inbox_chat", "accountId": job.account_id, "cid": job.cid, "binding": binding},
        })
        if response.status_code == 429 or response.status_code >= 500:
            return "retry"
        response.raise_for_status()
        ticket = response.json()["data"]
        if ticket.get("status") == "ok":
            return "sent"
        error = ticket.get("details", {}).get("error")
        if error == "DeviceNotRegistered":
            return "unregistered"
        if error == "MessageRateExceeded":
            return "retry"
        logger.warning("安卓消息推送被推送服务拒绝，错误类型：{}", error or "未知")
    except httpx.HTTPStatusError as exc:
        logger.warning("安卓消息推送请求失败，HTTP 状态：{}", exc.response.status_code)
    except (httpx.RequestError, KeyError, ValueError, TypeError):
        return "retry"
    return "failed"


async def deliver_push(client: httpx.AsyncClient, job: PushJob) -> None:
    async with async_session_maker() as db:
        user = await db.get(User, job.owner_id)
        devices = []
        if user is not None and user.status == UserStatus.ACTIVE:
            # Password changes revoke old push bindings along with login credentials.
            stamp = login_session_claims(user)["session_stamp"]
            devices = (await db.execute(select(MobilePushDevice.token, MobilePushDevice.binding).where(
                MobilePushDevice.owner_id == job.owner_id, MobilePushDevice.session_stamp == stamp,
            ))).all()

    results = await asyncio.gather(*(send_to_device(client, job, token, binding) for token, binding in devices))
    retry = "retry" in results and job.attempt < 3
    async with async_session_maker() as db, db.begin():
        for (token, binding), result in zip(devices, results):
            if result == "unregistered":
                await db.execute(delete(MobilePushDevice).where(
                    MobilePushDevice.token == token, MobilePushDevice.binding == binding,
                ))
        # A newer event may have replaced this job while the HTTP request was running.
        await db.execute(update(MobileConversation).where(
            MobileConversation.id == job.conversation_id, MobileConversation.push_event_id == job.event_id,
            MobileConversation.push_attempts == job.attempt,
        ).values(push_event_id=job.event_id if retry else None, push_after=now_ms() + 15_000 if retry else None))


async def run_mobile_push() -> None:
    access_token = get_settings().mobile_expo_access_token.strip()
    headers = {"Authorization": f"Bearer {access_token}"} if access_token else {}
    async with httpx.AsyncClient(timeout=8, headers=headers) as client:
        while True:
            try:
                found, job = await claim_push()
                if job is not None:
                    await deliver_push(client, job)
                if not found:
                    await asyncio.sleep(1.5)
            except Exception:
                logger.exception("安卓收件箱推送任务执行失败")
                await asyncio.sleep(5)
