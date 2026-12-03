"""
通知模块数据库结构自检。

功能：
1. 幂等补齐通知类型字段与软删除字段
2. 迁移失败时明确阻止服务带病启动
3. 停用已失去所属账号的通知绑定并保留历史记录
4. 幂等补齐上新监控邮件的触发操作字典
"""
from __future__ import annotations

from loguru import logger
from sqlalchemy import select, text, update
from sqlalchemy.ext.asyncio import AsyncConnection
from sqlalchemy.exc import DBAPIError
from sqlalchemy.schema import CreateTable

from common.db.query_conditions import not_deleted
from common.models.listing_monitor_item import ListingMonitorRecommendation
from common.models.message_notification import MessageNotification
from common.models.xy_account import XYAccount
from common.services.email_log_service import EMAIL_OPERATION_MONITOR_AI_NOTIFICATION, EMAIL_OPERATION_MONITOR_NOTIFICATION
from common.services.monitor_openrouter_config import monitor_openrouter_keys
from common.services.notification_types import MONITOR_AI_NOTIFICATION_TYPE, NOTIFICATION_TYPE_DICTIONARY


NOTIFICATION_COLUMNS = (
    (
        "xy_notification_channels",
        "is_deleted",
        "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否删除：0-正常，1-已删除'",
    ),
    (
        "xy_message_notifications",
        "notify_types",
        "VARCHAR(64) NOT NULL DEFAULT 'chat,delivery,account,monitor' COMMENT '订阅的通知类型，逗号分隔'",
    ),
    (
        "xy_message_notifications",
        "is_deleted",
        "TINYINT(1) NOT NULL DEFAULT 0 COMMENT '是否删除：0-正常，1-已删除'",
    ),
)

NOTIFICATION_INDEXES = (
    (
        "xy_message_notifications",
        "idx_msg_notify_owner_account_channel_deleted",
        "(`owner_id`, `account_pk`, `channel_id`, `is_deleted`, `enabled`, `id`)",
    ),
)


async def ensure_notification_schema(conn: AsyncConnection) -> None:
    """幂等补齐通知模块字段和邮件字典，并停用孤立的通知绑定。

    Args:
        conn: 数据库初始化入口提供的异步连接。
    Returns:
        无返回值。
    """
    missing_tables = {
        table_name
        for table_name, _, _ in NOTIFICATION_COLUMNS
        if not await conn.scalar(
            text(
                "SELECT COUNT(*) FROM information_schema.TABLES "
                "WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = :table_name"
            ),
            {"table_name": table_name},
        )
    }
    if missing_tables:
        raise RuntimeError(f"通知模块关键表缺失：{', '.join(sorted(missing_tables))}")

    for table_name, column_name, definition in NOTIFICATION_COLUMNS:
        exists = await conn.scalar(
            text(
                "SELECT COUNT(*) FROM information_schema.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = :table_name AND COLUMN_NAME = :column_name"
            ),
            {"table_name": table_name, "column_name": column_name},
        )
        if not exists:
            # 表名、字段名和定义均为本模块固定常量，不接收业务输入。
            try:
                await conn.execute(text(f"ALTER TABLE `{table_name}` ADD COLUMN `{column_name}` {definition}"))
            except DBAPIError as error:
                # 其他服务可能在检查后完成相同DDL；只容忍明确的“字段已存在”，随后复核。
                if not error.orig.args or error.orig.args[0] != 1060:
                    raise
            logger.info("通知模块字段已补齐：{}.{}", table_name, column_name)

        verified = await conn.scalar(
            text(
                "SELECT COUNT(*) FROM information_schema.COLUMNS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = :table_name AND COLUMN_NAME = :column_name"
            ),
            {"table_name": table_name, "column_name": column_name},
        )
        if not verified:
            raise RuntimeError(f"通知模块关键字段缺失：{table_name}.{column_name}")

    for table_name, index_name, columns in NOTIFICATION_INDEXES:
        exists = await conn.scalar(
            text(
                "SELECT COUNT(*) FROM information_schema.STATISTICS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = :table_name AND INDEX_NAME = :index_name"
            ),
            {"table_name": table_name, "index_name": index_name},
        )
        if not exists:
            try:
                await conn.execute(text(f"ALTER TABLE `{table_name}` ADD INDEX `{index_name}` {columns}"))
            except DBAPIError as error:
                if not error.orig.args or error.orig.args[0] != 1061:
                    raise
            logger.info("通知模块索引已补齐：{}.{}", table_name, index_name)

        verified = await conn.scalar(
            text(
                "SELECT COUNT(*) FROM information_schema.STATISTICS "
                "WHERE TABLE_SCHEMA = DATABASE() "
                "AND TABLE_NAME = :table_name AND INDEX_NAME = :index_name"
            ),
            {"table_name": table_name, "index_name": index_name},
        )
        if not verified:
            raise RuntimeError(f"通知模块关键索引缺失：{table_name}.{index_name}")

    await ensure_monitor_notification_schema(conn)
    await _disable_orphaned_notification_bindings(conn)
    logger.info("通知模块数据库自检完成")


async def _disable_orphaned_notification_bindings(conn: AsyncConnection) -> None:
    # 账号标识可以在删除后复用，只有主键和归属一致才代表原账号仍然存在。
    account_exists = select(XYAccount.id).where(
        XYAccount.id == MessageNotification.account_pk,
        XYAccount.owner_id == MessageNotification.owner_id,
    ).exists()
    result = await conn.execute(
        update(MessageNotification)
        .where(not_deleted(MessageNotification), ~account_exists)
        .values(enabled=False, is_deleted=True)
    )
    if result.rowcount > 0:
        logger.info("已停用 {} 条失去所属账号的消息通知绑定", result.rowcount)


async def ensure_monitor_notification_schema(conn: AsyncConnection) -> None:
    """补齐商品监控的专用凭据、推荐记录和通知字典。"""
    await conn.execute(CreateTable(monitor_openrouter_keys, if_not_exists=True))
    await conn.execute(CreateTable(ListingMonitorRecommendation.__table__, if_not_exists=True))
    await ensure_monitor_email_operation(conn)
    await conn.execute(
        text(
            "INSERT INTO xy_data_dictionaries "
            "(dict_type, dict_value, dict_label, sort_order, enabled) "
            "VALUES (:dict_type, :dict_value, :dict_label, 50, 1) "
            "ON DUPLICATE KEY UPDATE id = id"
        ),
        {
            "dict_type": NOTIFICATION_TYPE_DICTIONARY,
            "dict_value": MONITOR_AI_NOTIFICATION_TYPE,
            "dict_label": "AI 商品购买推荐",
        },
    )


async def ensure_monitor_email_operation(conn: AsyncConnection) -> None:
    """补齐商品监控邮件字典项，重复执行时保留已有配置。

    Args:
        conn: 启动自检使用的异步数据库连接。
    Returns:
        无返回值；数据库写入失败时抛出异常。
    """
    await conn.execute(
        text(
            "INSERT INTO xy_data_dictionaries "
            "(dict_type, dict_value, dict_label, sort_order, enabled) "
            "VALUES (:dict_type, :dict_value, :dict_label, :sort_order, 1) "
            "ON DUPLICATE KEY UPDATE id = id"
        ),
        [
            {
                "dict_type": "email_trigger_operation",
                "dict_value": value,
                "dict_label": label,
                "sort_order": position,
            }
            for value, label, position in (
                (EMAIL_OPERATION_MONITOR_NOTIFICATION, "上新监控邮件", 70),
                (EMAIL_OPERATION_MONITOR_AI_NOTIFICATION, "AI 商品购买推荐邮件", 80),
            )
        ],
    )
    logger.info("商品监控邮件字典自检完成")


__all__ = ["ensure_monitor_notification_schema", "ensure_notification_schema"]
