"""Each stock's next earnings date, as Yahoo's quote feed gives it.

Yahoo says whether a date is the company's own or an estimate. This file passes
both on exactly as read; the dashboard's security record
(src/services/securityUniverse/pieces/earnings.cjs) decides what may be shown.
"""

from __future__ import annotations

import asyncio
import re
from datetime import datetime, timezone
from typing import Any, Callable, Optional

QUOTE_URL = "https://query1.finance.yahoo.com/v7/finance/quote"
QUOTE_FIELDS = "quoteType,earningsTimestampStart,earningsTimestampEnd,isEarningsDateEstimate"
MAX_SYMBOLS = 50
TIMEOUT_SECONDS = 12.0
SYMBOL = re.compile(r"^[A-Z0-9][A-Z0-9.^=-]{0,15}$")


def requested_symbols(value: Any) -> Optional[list[str]]:
    """Comma-separated tickers; None when any is malformed or there are too many."""
    symbols = list(dict.fromkeys(part.strip().upper() for part in str(value or "").split(",") if part.strip()))
    if not symbols or len(symbols) > MAX_SYMBOLS or not all(SYMBOL.match(symbol) for symbol in symbols):
        return None
    return symbols


def _instant(value: Any) -> Optional[str]:
    if isinstance(value, bool) or not isinstance(value, (int, float)) or value <= 0:
        return None
    return datetime.fromtimestamp(value, timezone.utc).isoformat().replace("+00:00", "Z")


def earnings_row(quote: Any) -> Optional[dict[str, Any]]:
    if not isinstance(quote, dict) or not quote.get("symbol"):
        return None
    estimate = quote.get("isEarningsDateEstimate")
    return {"symbol": str(quote["symbol"]).upper(), "quoteType": str(quote.get("quoteType") or "").upper() or None,
            "start": _instant(quote.get("earningsTimestampStart")), "end": _instant(quote.get("earningsTimestampEnd")),
            # None when Yahoo does not say: never read as confirmed.
            "estimated": estimate if isinstance(estimate, bool) else None}


def _fetch_quotes(symbols: list[str]) -> list[dict[str, Any]]:
    # The Yahoo client OpenBB already reads company profiles and prices through.
    from yfinance.data import YfData

    payload = YfData().get_raw_json(QUOTE_URL, params={"symbols": ",".join(symbols), "fields": QUOTE_FIELDS})
    return payload["quoteResponse"]["result"]


async def read_earnings_dates(symbols: list[str], *, fetch: Callable[[list[str]], list[dict[str, Any]]] = _fetch_quotes) -> dict[str, Any]:
    """One Yahoo request for every ticker. Raises when Yahoo does not answer."""
    quotes = await asyncio.wait_for(asyncio.to_thread(fetch, symbols), timeout=TIMEOUT_SECONDS)
    rows = [row for row in (earnings_row(quote) for quote in quotes) if row and row["symbol"] in symbols]
    return {"ok": True, "source": "Yahoo Finance", "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"), "rows": rows}
