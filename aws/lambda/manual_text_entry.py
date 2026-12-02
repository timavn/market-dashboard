"""Manual Text Entry: product facts in text pasted or uploaded by hand.

Two layouts are read, exactly as printed: the positions export (a CSV of ticker,
name, side, the products listing it, entry date and Trend Range) and the Top
Daily Movers list (ticker, name, products, and a side only when the page prints
one). Nothing is inferred: a side that is not printed stays null, and what a row
means for a product's list is decided by the reader, never here.
"""

from __future__ import annotations

import csv
import io
import json
import re
from typing import Any, Dict, List, Optional

PRODUCT_ID = "manual-text-entry"
TICKER = re.compile(r"^[A-Z][A-Z0-9.-]{0,9}$")
PRODUCT_KEYS = {
    "investing ideas": "investing-ideas",
    "signal strength": "signal-strength",
    "etf pro": "etf-pro",
    "portfolio solutions": "portfolio-solutions",
    "go anywhere": "go-anywhere",
}
SIDES = {"long": "LONG", "short": "SHORT"}
HOLDINGS_HEADER = ["ticker", "name", "position", "product", "entry date", "trend range low", "trend range high"]
MOVERS_TITLE = re.compile(r"^\s*top daily movers\s*$", re.IGNORECASE | re.MULTILINE)
PRICE_LINE = re.compile(r"^(?:(Long|Short)\s+)?\$[\d,]+(?:\.\d+)?\s+[+\-−]\d+(?:\.\d+)?%$", re.IGNORECASE)
MAX_TEXT_BYTES = 1_000_000


def _products(value: Any) -> List[str]:
    return [PRODUCT_KEYS[name.strip().lower()] for name in str(value or "").split(",") if name.strip().lower() in PRODUCT_KEYS]


def _price(value: Any) -> Optional[str]:
    """A printed price as a decimal string, so the stored number is the printed one."""
    text = re.sub(r"[$,\s]", "", str(value or ""))
    return text if re.fullmatch(r"\d+(?:\.\d+)?", text) and float(text) > 0 else None


def parse_positions_csv(text: str) -> Optional[Dict[str, Any]]:
    lines = [line for line in str(text or "").replace("\r", "").split("\n") if line.strip()]
    table = list(csv.reader(io.StringIO("\n".join(lines))))
    if not table or [cell.strip().lower() for cell in table[0][: len(HOLDINGS_HEADER)]] != HOLDINGS_HEADER:
        return None
    rows = []
    for cells in table[1:]:
        cells = [cell.strip() for cell in cells] + [""] * 7
        ticker, name, position, product, entry_date, low, high = cells[:7]
        ticker, side, products = ticker.upper(), SIDES.get(position.lower()), _products(product)
        if not TICKER.match(ticker) or not side or not products:
            continue
        low, high = _price(low), _price(high)
        ranged = low is not None and high is not None and float(low) < float(high)
        rows.append({"ticker": ticker, "name": name or None, "kind": "positions", "side": side, "products": products,
                     "entryDate": entry_date if re.fullmatch(r"\d{4}-\d{2}-\d{2}", entry_date) else None,
                     "trendLow": low if ranged else None, "trendHigh": high if ranged else None})
    return {"kind": "positions", "rows": rows} if rows else None


def parse_movers(text: str) -> Optional[Dict[str, Any]]:
    body = str(text or "").replace("\r", "")
    if not MOVERS_TITLE.search(body):
        return None
    lines = [line.strip() for line in body.split("\n") if line.strip()]
    rows, index = [], 0
    while index < len(lines):
        if not TICKER.match(lines[index]):
            index += 1
            continue
        end = next((at for at in range(index + 1, len(lines)) if PRICE_LINE.match(lines[at])), -1)
        # A mover never spans more than a name and a handful of products before its price.
        between = lines[index + 1:end] if end > 0 else []
        if end < 0 or not 2 <= end - index <= 8 or any(TICKER.match(line) and line.lower() not in PRODUCT_KEYS for line in between):
            index += 1
            continue
        products = [key for line in lines[index + 2:end] for key in _products(line)]
        if products:
            printed = PRICE_LINE.match(lines[end]).group(1)
            rows.append({"ticker": lines[index], "name": lines[index + 1], "kind": "movers",
                         "side": SIDES.get(str(printed or "").lower()), "products": products})
        index = end + 1
    return {"kind": "movers", "rows": rows} if rows else None


def parse_manual_text(text: str) -> Optional[Dict[str, Any]]:
    return parse_positions_csv(text) or parse_movers(text)


def extract_manual_text_entry(path: str) -> Dict[str, Any]:
    """The registered parser: the stored text object, read as one of the two layouts."""
    with open(path, "rb") as handle:
        raw = handle.read(MAX_TEXT_BYTES + 1)
    if len(raw) > MAX_TEXT_BYTES:
        raise ValueError("manual-text-entry text exceeds the 1 MB maximum")
    parsed = parse_manual_text(raw.decode("utf-8-sig"))
    if not parsed:
        raise ValueError("manual-text-entry text is neither a positions export nor a Top Daily Movers list")
    return parsed


def ticker_references(data: Any):
    """One reference per printed row: the row itself, never a ticker-shaped word inside a company name."""
    for index, row in enumerate(data.get("rows") or [] if isinstance(data, dict) else []):
        if isinstance(row, dict) and TICKER.match(str(row.get("ticker") or "")):
            side = row.get("side")
            yield (row["ticker"], f"data.rows[{index}]", json.dumps(row, sort_keys=True, default=str)[:700],
                   {"LONG": "positive", "SHORT": "negative"}.get(side), None)
