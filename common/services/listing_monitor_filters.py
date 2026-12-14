"""商品监控筛选与详情字段解析。"""
from __future__ import annotations

from decimal import Decimal, InvalidOperation
from typing import Any, Iterable

import re2


CREDIT_LABELS = {
    1: "信用较差",
    2: "信用中等",
    3: "信用良好",
    4: "信用优秀",
    5: "信用极好",
}


def normalize_keywords(values: Iterable[Any] | None) -> list[str]:
    """清理关键词列表并去重，保留用户输入顺序。"""
    result: list[str] = []
    for value in values or []:
        text = str(value).strip()
        if text and text not in result:
            result.append(text)
    return result


def listing_description(item: dict[str, Any]) -> str:
    """优先使用详情正文，搜索结果有描述时也可直接用于筛选。"""
    detail = (item.get("detail") or {}).get("itemDO") or {}
    search = (item.get("raw_main") or {}).get("exContent") or {}
    detail_params = search.get("detailParams") or {}
    for source in (detail, search, detail_params):
        if isinstance(source, dict):
            for field in ("desc", "description", "descText", "itemDesc"):
                value = source.get(field)
                if isinstance(value, str) and value.strip():
                    return value
    return ""


class ListingTextFilter:
    """每个任务编译一次包含规则。排除词仍只按标题原文匹配。"""

    def __init__(self, include: Iterable[str], exclude: Iterable[str] = ()):
        self.exclude = [word.casefold() for word in normalize_keywords(exclude)]
        self.words: list[str] = []
        self.patterns = []
        # 使用 RE2，避免用户提交的嵌套量词造成灾难性回溯。
        options = re2.Options()
        options.case_sensitive = False
        options.log_errors = False
        for index, word in enumerate(normalize_keywords(include), 1):
            if not word.startswith("re:"):
                self.words.append(word.casefold())
                continue
            pattern = word[3:].strip()
            if not pattern:
                raise ValueError(f"必须包含关键词第 {index} 项的正则表达式不能为空")
            try:
                self.patterns.append(re2.compile(pattern, options=options))
            except re2.error as exc:
                reason = exc.args[0]
                if isinstance(reason, bytes):
                    reason = reason.decode("utf-8", errors="replace")
                raise ValueError(f"必须包含关键词第 {index} 项的正则表达式无效（RE2）：{reason}") from exc

    def excludes_title(self, item: dict[str, Any]) -> bool:
        title = str(item.get("title") or "").casefold()
        return any(word in title for word in self.exclude)

    def matches_include(self, item: dict[str, Any]) -> bool:
        if not self.words and not self.patterns:
            return True
        # 分开匹配，防止正则跨越标题与描述的边界，缺失字段不参与匹配。
        fields = [text for text in (str(item.get("title") or ""), listing_description(item)) if text]
        folded = [text.casefold() for text in fields]
        return all(any(word in text for text in folded) for word in self.words) and all(
            any(pattern.search(text) for text in fields) for pattern in self.patterns
        )


def matches_text_filters(item: dict[str, Any], include: Iterable[str], exclude: Iterable[str]) -> bool:
    filters = ListingTextFilter(include, exclude)
    return not filters.excludes_title(item) and filters.matches_include(item)


def extract_free_shipping(detail: dict[str, Any] | None) -> bool | None:
    """从商品详情解析包邮状态；无法判断时返回 ``None``。"""
    detail = detail or {}
    item = detail.get("itemDO") or {}
    attribute_map = item.get("attributeMap") or {}
    for key in ("freeShipping", "free_shipping"):
        if key in attribute_map:
            return str(attribute_map[key]).strip().lower() in {"1", "true", "yes"}

    if "transportFee" not in item:
        return None
    try:
        return Decimal(str(item.get("transportFee"))) == 0
    except (InvalidOperation, TypeError, ValueError):
        return None


def extract_seller_credit(detail: dict[str, Any] | None) -> tuple[int | None, str | None]:
    """从商品详情解析闲鱼卖家信用等级，兼容等级数字和信用文本。"""
    seller = (detail or {}).get("sellerDO") or {}
    tag = seller.get("idleFishCreditTag") or {}
    track = tag.get("trackParams") or {}
    raw_level = track.get("sellerLevel")
    try:
        level = int(raw_level)
        if 1 <= level <= 5:
            return level, CREDIT_LABELS[level]
    except (TypeError, ValueError):
        pass

    level_name = str((seller.get("zhimaLevelInfo") or {}).get("levelName") or "").strip()
    normalized = level_name.replace("卖家", "")
    for level, label in CREDIT_LABELS.items():
        if normalized == label or normalized.endswith(label.replace("信用", "")):
            return level, label
    return None, level_name or None


def enrich_from_detail(item: dict[str, Any], detail: dict[str, Any] | None) -> dict[str, Any]:
    """把筛选与入库所需的详情字段补充到解析后的搜索商品。"""
    item = dict(item)
    item["detail"] = detail or None
    detail_free_shipping = extract_free_shipping(detail)
    # 搜索请求已使用官网 filterFreePostage 时，item 中会预先标记为 True；
    # 详情偶尔不返回运费字段，此时不能把官网筛选结果覆盖成未知。
    if detail_free_shipping is not None:
        item["is_free_shipping"] = detail_free_shipping
    credit_level, credit_label = extract_seller_credit(detail)
    item["seller_credit_level"] = credit_level
    item["seller_credit_label"] = credit_label
    seller = (detail or {}).get("sellerDO") or {}
    if not item.get("seller_user_id") and seller.get("sellerId") is not None:
        item["seller_user_id"] = str(seller["sellerId"])
    if not item.get("seller_nick") and seller.get("nick") is not None:
        item["seller_nick"] = str(seller["nick"])
    return item


__all__ = [
    "CREDIT_LABELS",
    "ListingTextFilter",
    "listing_description",
    "enrich_from_detail",
    "extract_free_shipping",
    "extract_seller_credit",
    "matches_text_filters",
    "normalize_keywords",
]
