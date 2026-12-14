"""Shared, account-scoped mobile conversation and order metadata."""
import re

from sqlalchemy import and_, case, func, or_, select, tuple_

from common.models.auto_reply_message_log import XYAutoReplyMessageLog as Log
from common.models.xy_catalog_item import XYCatalogItem as Item
from common.models.mobile_inbox import MobileConversation as Conversation
from common.models.xy_order import XYOrder as Order
from common.utils.xianyu_official_accounts import SYSTEM_NOTIFICATION_USER_IDS, is_xianyu_system_notification_user


_NOTICE = re.compile(r"(?:[你您]有(?:一|\d+)条新消息|买家已拍下[，,]?\s*(?:待付款|等待付款)|等待[你您]发货)[！!。]?")
_INVALID_NICK_SET = {
    "交易消息", "系统消息", "卡片消息",
    "我完成了评价", "对方完成了评价", "快给ta一个评价吧～",
    "卖家已发货", "买家已付款", "买家已确认收货",
    "超时未付款，系统关闭了订单",
}


def clean_id(value) -> str:
    key = str(value or "").strip().removesuffix("@goofish")
    return "" if key.lower() in {"0", "unknown", "null", "none", "undefined", "未知商品"} else key


def buyer_key(value) -> str:
    key = clean_id(value)
    return key if key and not is_xianyu_system_notification_user(key) else ""


def valid_name(value) -> bool:
    name = str(value or "").strip()
    return bool(clean_id(name) and not clean_id(name).isdigit()
                and name not in {"系统", "未知用户", "买家", "闲鱼用户"}
                and not _NOTICE.fullmatch(name) and name not in _INVALID_NICK_SET
                and not (name.startswith("[") and name.endswith("]")))


def best_name(*values) -> str:
    names = (str(v).strip() for v in values if valid_name(v))
    return max(names, key=lambda name: "*" not in name, default="")[:255]


async def resolve_order_names(db, owner_id, conversations):
    """Look up missing or masked names for one inbox page in a single query."""
    pairs = set()
    for row, account_id in conversations:
        peer = buyer_key(row.buyer_id)
        name = best_name(row.buyer_name)
        if peer and (not name or "*" in name):
            pairs.update(((account_id, peer), (account_id, peer + "@goofish")))
    if not pairs:
        return {}

    recent = select(
        Order.account_id, Order.buyer_id, Order.buyer_fish_nick, Order.buyer_nick,
        func.row_number().over(
            partition_by=(Order.account_id, Order.buyer_id),
            order_by=(func.coalesce(Order.placed_at, Order.created_at).desc(), Order.id.desc()),
        ).label("position"),
    ).where(
        Order.owner_id == owner_id, tuple_(Order.account_id, Order.buyer_id).in_(pairs),
        or_(Order.buyer_fish_nick != "", Order.buyer_nick != ""),
    ).subquery()
    names = {}
    for account_id, buyer, fish_nick, nick, _ in await db.execute(
        select(recent).where(recent.c.position <= 20).order_by(recent.c.position)
    ):
        key = (account_id, buyer_key(buyer))
        names[key] = best_name(names.get(key), fish_nick, nick)
    return names


def title(value, item_id="") -> str:
    text = str(value or "").strip()
    return text[:512] if text and text not in {str(item_id), "未知商品", "unknown", "暂无商品信息"} else ""


def merge_item(row, item_id, item_title):
    key = clean_id(item_id)
    if key and len(key) <= 64 and key != row.item_id:
        row.item_id = key
        row.item_title = ""
    if key == (row.item_id or ""):
        row.item_title = title(item_title, key) or row.item_title or ""


async def resolve_titles(db, account, item_ids):
    """One catalog query and one latest-log query for a whole page."""
    keys = {key for key in item_ids if key}
    if not keys:
        return {}
    rows = await db.execute(select(Item.item_id, Item.title).where(
        Item.owner_id == account.owner_id, Item.account_pk == account.id, Item.item_id.in_(keys)))
    titles = {key: title(name, key) for key, name in rows if title(name, key)}
    missing = keys - titles.keys()
    if missing:
        latest = select(func.max(Log.id)).where(
            Log.owner_id == account.owner_id, Log.account_id == account.account_id,
            Log.item_id.in_(missing), Log.item_title.is_not(None), Log.item_title != "",
            Log.item_title != Log.item_id, Log.item_title != "未知商品",
        ).group_by(Log.item_id)
        rows = await db.execute(select(Log.item_id, Log.item_title).where(Log.id.in_(latest)))
        titles.update({key: title(name, key) for key, name in rows})
    return titles


def related_orders(account, cid, buyer, item_id, order_no=""):
    # Rank before LIMIT so an older exact match survives a frequent buyer's history.
    same_chat = Order.chat_id.in_([cid, cid + "@goofish"]) if cid else False
    same_buyer = Order.buyer_id.in_([buyer, buyer + "@goofish"]) if buyer else False
    same_item = Order.item_id == item_id if item_id else False
    compatible = or_(same_buyer, Order.buyer_id.is_(None),
                     Order.buyer_id.in_(["", "unknown", "0", "null", "undefined",
                                         *SYSTEM_NOTIFICATION_USER_IDS])) if buyer else True
    explicit = and_(Order.order_no == order_no, bool(cid and order_no), compatible,
                    or_(same_chat, Order.chat_id.is_(None), Order.chat_id.in_(["", "unknown", "0"])),
                    or_(same_item, not item_id, Order.item_id.is_(None), Order.item_id == ""))
    rank = case(
        (explicit, 5),
        (and_(same_chat, same_item, same_buyer), 4),
        (and_(same_chat, same_item), 3),
        (and_(same_buyer, same_item), 2),
        (same_chat, 1), else_=0,
    ).label("match_rank")
    return select(Order, rank).where(
        Order.owner_id == account.owner_id, Order.account_id == account.account_id,
        or_(explicit, same_buyer, and_(same_chat, compatible)),
    ).order_by(rank.desc(), func.coalesce(Order.placed_at, Order.created_at).desc(), Order.id.desc()).limit(20)


async def repair_batch(db, account, before=0, limit=50):
    """Walk local records in small batches. Never infer a delivery chat from buyer alone."""
    scope = (Order.owner_id == account.owner_id, Order.account_id == account.account_id)
    log_scope = (Log.owner_id == account.owner_id, Log.account_id == account.account_id)
    # Lock by primary key to avoid a range lock over the whole inbox on MySQL.
    ids = list(await db.scalars(select(Conversation.id).where(
        Conversation.owner_id == account.owner_id, Conversation.account_pk == account.id,
        Conversation.id < before if before else True,
    ).order_by(Conversation.id.desc()).limit(limit)))
    rows = list(await db.scalars(select(Conversation).where(
        Conversation.id.in_(ids), Conversation.owner_id == account.owner_id,
        Conversation.account_pk == account.id,
    ).order_by(Conversation.id.desc()).with_for_update()))
    if not rows:
        return 0
    chats = {row.cid: row for row in rows}
    latest = select(func.max(Log.id)).where(*log_scope, Log.chat_id.in_(chats.keys()),
                                            Log.item_id != "").group_by(Log.chat_id)
    for log in await db.scalars(select(Log).where(Log.id.in_(latest))):
        row = chats.get(log.chat_id)
        if not row:
            continue
        if not row.item_id and (not row.item_title or row.item_title == log.item_title):
            merge_item(row, log.item_id, log.item_title)
        if buyer_key(row.buyer_id) and buyer_key(row.buyer_id) == buyer_key(log.sender_user_id):
            name = best_name(row.buyer_name, log.sender_user_name)
            if name != row.buyer_name:
                row.buyer_name = name

    # Bound order reads even when a buyer has thousands of purchases.
    peers = {buyer_key(r.buyer_id) for r in rows} - {""}
    by_chat = select(func.max(Order.id)).where(*scope, Order.chat_id.in_(chats.keys())).group_by(Order.chat_id)
    by_peer = select(func.max(Order.id)).where(*scope, Order.buyer_id.in_(peers)).group_by(Order.buyer_id)
    refs = select(Log.order_no).where(*log_scope, Log.chat_id.in_(chats.keys()), Log.order_no != "")
    order_ids = list(await db.scalars(select(Order.id).where(
        *scope, or_(Order.id.in_(by_chat), Order.id.in_(by_peer), Order.order_no.in_(refs))
    ).order_by(Order.id.desc()).limit(limit * 3)))
    orders = list(await db.scalars(select(Order).where(
        *scope, Order.id.in_(order_ids)).order_by(Order.id.desc()).with_for_update()))
    links = await db.execute(select(
        Log.order_no, func.min(Log.chat_id), func.min(Log.sender_user_id), func.min(Log.item_id),
    ).where(
        *log_scope, Log.order_no.in_([o.order_no for o in orders]), Log.chat_id != "",
    ).group_by(Log.order_no).having(
        func.count(func.distinct(Log.chat_id)) == 1,
        func.count(func.distinct(Log.sender_user_id)) == 1,
        func.count(func.distinct(Log.item_id)) <= 1,
    ))
    verified = {number: (cid, buyer_key(sender), clean_id(item)) for number, cid, sender, item in links}
    titles = await resolve_titles(db, account, [r.item_id for r in rows if not r.item_title]
                                  + [o.item_id for o in orders if not o.item_title])
    names = {}
    for order in orders:
        peer = buyer_key(order.buyer_id)
        cid = clean_id(order.chat_id)
        if not cid and order.order_no in verified:
            candidate, sender, item = verified[order.order_no]
            target = chats.get(candidate)
            if (target and sender and sender == buyer_key(target.buyer_id)
                    and sender != clean_id(account.unb) and peer in ("", sender)
                    and (not item or clean_id(order.item_id) in ("", item))):
                cid = candidate
        row = chats.get(cid)
        if row and (not peer or not buyer_key(row.buyer_id) or peer == buyer_key(row.buyer_id)):
            if not clean_id(order.chat_id) and len(cid) <= 64:
                order.chat_id = cid
            if not peer and buyer_key(row.buyer_id) and len(row.buyer_id) <= 64:
                peer = order.buyer_id = buyer_key(row.buyer_id)
            if peer and not buyer_key(row.buyer_id):
                row.buyer_id = peer
            if row.item_id and row.item_id == order.item_id:
                row.item_title = row.item_title or order.item_title or titles.get(row.item_id, "")
        if peer:
            names[peer] = best_name(names.get(peer), order.buyer_fish_nick, order.buyer_nick)
    for row in rows:
        name = best_name(row.buyer_name, names.get(buyer_key(row.buyer_id)))
        if name != row.buyer_name:
            row.buyer_name = name
        if not row.item_title and titles.get(row.item_id):
            row.item_title = titles[row.item_id]
    return rows[-1].id if len(rows) == limit else 0
