"""Implied against realized volatility for the Options Review, from IBKR's own daily history.

Implied is IBKR's 30-day implied-volatility index for the underlying; realized is the annualised standard
deviation of the underlying's daily log returns. The premium is implied / realized - 1: negative when options
are priced below how much the underlying has actually been moving. Read-only: two history requests a symbol.
"""

from __future__ import annotations

import asyncio
import math
import time
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple

TRADING_DAYS = 252
CALENDAR_DAYS = 365
# Thirty calendar days of trading.
STANDARD_WINDOW = 21
MIN_WINDOW = 10
WEEK, MONTH, QUARTER = 5, 21, 63
# A z-score over fewer readings than this says little.
MIN_HISTORY = 60
HISTORY_TIMEOUT_SEC = 30.0
CACHE_SEC = 900.0

_cache: Dict[str, Tuple[float, Dict[str, Any]]] = {}


def _positive(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) and number > 0 else None


def log_returns(closes: Sequence[float]) -> List[float]:
    return [math.log(closes[index] / closes[index - 1]) for index in range(1, len(closes))]


def realized_volatility(returns: Sequence[float], window: int, end: Optional[int] = None) -> Optional[float]:
    """Annualised sample standard deviation of the `window` daily returns ending at `end` (exclusive)."""
    end = len(returns) if end is None else end
    if window < 2 or end < window:
        return None
    sample = returns[end - window:end]
    mean = sum(sample) / window
    variance = sum((value - mean) ** 2 for value in sample) / (window - 1)
    return math.sqrt(variance * TRADING_DAYS) if variance > 0 else None


def trading_window(calendar_days: Any) -> Optional[int]:
    """The trading days in a span of calendar days, never fewer than a usable sample."""
    days = _positive(calendar_days)
    return None if days is None else max(MIN_WINDOW, round(days * TRADING_DAYS / CALENDAR_DAYS))


def _bars(rows: Iterable[Any]) -> List[Tuple[str, float]]:
    out = []
    for row in rows or []:
        close = _positive(getattr(row, "close", None))
        if close is not None:
            out.append((str(getattr(row, "date", ""))[:10], close))
    return out


def volatility_reading(price_bars: Iterable[Any], implied_bars: Iterable[Any]) -> Optional[Dict[str, Any]]:
    """Today's 30-day premium, where it stood a week, a month and three months ago, and its z-score over the history read."""
    prices = _bars(price_bars)
    implied = dict(_bars(implied_bars))
    if len(prices) <= STANDARD_WINDOW:
        return None
    returns = log_returns([close for _date, close in prices])
    series = []
    for index in range(STANDARD_WINDOW, len(returns) + 1):
        day = prices[index][0]
        realized = realized_volatility(returns, STANDARD_WINDOW, index)
        if realized is not None and day in implied:
            series.append((day, implied[day], realized, (implied[day] / realized - 1) * 100))
    if not series:
        return None
    day, iv, realized, premium = series[-1]
    values = [row[3] for row in series]
    z_score = None
    if len(values) >= MIN_HISTORY:
        mean = sum(values) / len(values)
        spread = math.sqrt(sum((value - mean) ** 2 for value in values) / (len(values) - 1))
        z_score = (premium - mean) / spread if spread > 0 else None
    ago = lambda back: values[-1 - back] if len(values) > back else None
    return {"asOf": day, "impliedVol": iv, "realizedVol": realized, "windowDays": STANDARD_WINDOW,
            "premiumPct": premium, "weekAgoPct": ago(WEEK), "monthAgoPct": ago(MONTH), "quarterAgoPct": ago(QUARTER),
            "zScore": z_score, "observations": len(values), "lastClose": prices[-1][1], "returns": returns}


def term_realized(reading: Optional[Dict[str, Any]], calendar_days: Any) -> Dict[str, Any]:
    """Realized volatility over as many trading days as an expiry has left, to set beside that expiry's own IV."""
    window = trading_window(calendar_days)
    if not reading or window is None:
        return {"realizedVol": None, "realizedDays": window}
    return {"realizedVol": realized_volatility(reading["returns"], window), "realizedDays": window}


async def _history(manager: Any, contract: Any, what: str) -> List[Any]:
    return await asyncio.wait_for(
        manager.ib.reqHistoricalDataAsync(contract, "", "1 Y", "1 day", what, True, formatDate=1),
        timeout=HISTORY_TIMEOUT_SEC)


async def read_volatility(manager: Any, contract: Any, symbol: str) -> Optional[Dict[str, Any]]:
    """One symbol's reading, kept a quarter hour: daily history moves only in its last bar."""
    cached = _cache.get(symbol)
    if cached and time.monotonic() - cached[0] < CACHE_SEC:
        return cached[1]
    try:
        prices, implied = await asyncio.gather(
            _history(manager, contract, "ADJUSTED_LAST"), _history(manager, contract, "OPTION_IMPLIED_VOLATILITY"))
    except Exception:  # no history never costs the option quotes
        return None
    reading = volatility_reading(prices, implied)
    if reading is not None:
        _cache[symbol] = (time.monotonic(), reading)
    return reading


def public(reading: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    return None if reading is None else {key: value for key, value in reading.items() if key != "returns"}
