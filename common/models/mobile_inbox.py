"""Durable mobile inbox and Android push registrations."""
from sqlalchemy import BigInteger, Boolean, ForeignKey, Index, String, UniqueConstraint
from sqlalchemy.orm import Mapped, mapped_column

from common.db.base_class import Base


class MobileConversation(Base):
    __tablename__ = "xy_mobile_conversations"
    __table_args__ = (
        UniqueConstraint("owner_id", "account_pk", "cid", name="uq_mobile_conversation"),
        Index("ix_mobile_inbox_order", "owner_id", "last_time", "id"),
        Index("ix_mobile_push_due", "push_after"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    owner_id: Mapped[int] = mapped_column(BigInteger, nullable=False)
    account_pk: Mapped[int] = mapped_column(ForeignKey("xy_accounts.id", ondelete="CASCADE"))
    cid: Mapped[str] = mapped_column(String(128))
    buyer_id: Mapped[str] = mapped_column(String(128), default="")
    buyer_name: Mapped[str] = mapped_column(String(255), default="")
    avatar: Mapped[str] = mapped_column(String(1024), default="")
    item_id: Mapped[str | None] = mapped_column(String(64))
    item_title: Mapped[str] = mapped_column(String(512), default="")
    summary: Mapped[str] = mapped_column(String(1024), default="")
    last_time: Mapped[int] = mapped_column(BigInteger, default=0)
    unread: Mapped[int] = mapped_column(default=0)
    latest_event_id: Mapped[int] = mapped_column(BigInteger, default=0)
    history_time: Mapped[int | None] = mapped_column(BigInteger)
    history_unread: Mapped[int] = mapped_column(default=0)
    push_event_id: Mapped[int | None] = mapped_column(BigInteger)
    push_after: Mapped[int | None] = mapped_column(BigInteger)
    push_attempts: Mapped[int] = mapped_column(default=0)


class MobileInboxEvent(Base):
    __tablename__ = "xy_mobile_inbox_events"
    __table_args__ = (
        UniqueConstraint("conversation_id", "message_key", name="uq_mobile_inbox_message"),
        Index("ix_mobile_inbox_unread", "conversation_id", "unread", "id"),
    )

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    conversation_id: Mapped[int] = mapped_column(ForeignKey("xy_mobile_conversations.id", ondelete="CASCADE"))
    message_key: Mapped[str] = mapped_column(String(64))
    message_time: Mapped[int] = mapped_column(BigInteger)
    unread: Mapped[bool] = mapped_column(Boolean)


class MobilePushDevice(Base):
    __tablename__ = "xy_mobile_push_devices"
    __table_args__ = (Index("ix_mobile_push_owner", "owner_id"),)

    # A token belongs to only one login on a given server.
    token: Mapped[str] = mapped_column(String(128, collation="utf8mb4_bin"), primary_key=True)
    owner_id: Mapped[int] = mapped_column(ForeignKey("xy_users.id", ondelete="CASCADE"))
    binding: Mapped[str] = mapped_column(String(32))
    session_stamp: Mapped[str] = mapped_column(String(64))
    updated_ms: Mapped[int] = mapped_column(BigInteger)
