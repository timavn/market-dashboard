"""Implied against realized volatility for the Options Review, from IBKR's own daily history.

Implied is IBKR's 30-day implied-volatility index for the underlying; realized is the annualised standard
deviation of the underlying's daily log returns. The premium is implied / realized - 1: negative when options
are priced below how much the underlying has actually been moving. Read-only: two history requests a symbol.

IBKR slows history down after about sixty requests, so a symbol's completed sessions are read once a day, kept on disk
and topped up in the background after the close; today's point is the live price and IBKR's live 30-day index.
"""

from __future__ import annotations

import asyncio
import copy
import json
import math
import os
from datetime import datetime, time, timedelta, timezone
from pathlib import Path
from typing import Any, Dict, Iterable, List, Optional, Sequence, Tuple
from zoneinfo import ZoneInfo

from ib_insync import Stock

TRADING_DAYS = 252
CALENDAR_DAYS = 365
# Thirty calendar days of trading.
STANDARD_WINDOW = 21
MIN_WINDOW = 10
WEEK, MONTH, QUARTER = 5, 21, 63
# A z-score over fewer readings than this says little.
MIN_HISTORY = 60
HISTORY_TIMEOUT_SEC = 30.0
LIVE_IMPLIED_TIMEOUT_SEC = 3.0
# A review waits this long for a history it lacks; the request itself runs on and is kept for the next one.
READER_WAIT_SEC = 8.0
# A symbol IBKR has no history for is not asked about again in this time.
RETRY_SEC = 1800.0
NEW_YORK = ZoneInfo("America/New_York")
OPEN = time(9, 30)
# By now the session's own daily bars are complete.
SETTLED = time(16, 30)
# Two requests each: under IBKR's sixty in ten minutes, with room for everything else.
WARM_PAUSE_SEC = 25.0
WARM_IDLE_SEC = 300.0

# symbol -> {"fetchedAt": epoch seconds, "prices": [[day, close]], "implied": [[day, close]]}, completed sessions only.
_cache: Dict[str, Dict[str, Any]] = {}
_cache_path: Optional[Path] = None
_loading: Dict[str, "asyncio.Task[None]"] = {}
_tried: Dict[str, datetime] = {}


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
        day, value = row if isinstance(row, (tuple, list)) else (getattr(row, "date", ""), getattr(row, "close", None))
        close = _positive(value)
        if close is not None:
            out.append((str(day)[:10], close))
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
            "zScore": z_score, "observations": len(values), "returns": returns}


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


def use_cache_file(path: Any) -> None:
    """Keep the histories in this file, so a restart costs no history requests."""
    global _cache_path
    _cache_path = Path(path)
    try:
        saved = json.loads(_cache_path.read_text())
        _cache.update({symbol: entry for symbol, entry in saved.items() if isinstance(entry.get("fetchedAt"), (int, float))})
    except (OSError, ValueError, AttributeError):
        return


def _save() -> None:
    if _cache_path is None:
        return
    try:
        _cache_path.parent.mkdir(parents=True, exist_ok=True)
        partial = _cache_path.with_suffix(".tmp")
        partial.write_text(json.dumps(_cache, separators=(",", ":")))
        os.replace(partial, _cache_path)
    except OSError:
        return


def _settles(now: datetime) -> Tuple[datetime, datetime]:
    """The last two times a session's daily bars became complete."""
    found, day = [], now.date()
    while len(found) < 2:
        moment = datetime.combine(day, SETTLED, NEW_YORK)
        if day.weekday() < 5 and moment <= now:
            found.append(moment)
        day -= timedelta(days=1)
    return found[0], found[1]


def _now() -> datetime:
    return datetime.now(timezone.utc).astimezone(NEW_YORK)


def _current(entry: Optional[Dict[str, Any]], now: datetime) -> bool:
    """Every completed session is in it; on the evening of a session, all but that one, which the live point supplies."""
    latest, prior = _settles(now)
    fetched = (entry or {}).get("fetchedAt") or 0
    return fetched >= latest.timestamp() or (now.date() == latest.date() and fetched >= prior.timestamp())


async def _load_history(manager: Any, contract: Any, symbol: str) -> None:
    now = _now()
    _tried[symbol] = now
    # Asked for, so the background top-up tries it again if this fails.
    entry = _cache.setdefault(symbol, {"fetchedAt": 0})
    prices, implied = await asyncio.gather(
        _history(manager, contract, "ADJUSTED_LAST"), _history(manager, contract, "OPTION_IMPLIED_VOLATILITY"))
    # A session under way is not a completed one.
    unfinished = now.date().isoformat() if now.time() < SETTLED else None
    completed = lambda rows: [[day, close] for day, close in _bars(rows) if day != unfinished]
    if _bars(prices) and _bars(implied):
        entry.update({"fetchedAt": now.timestamp(), "prices": completed(prices), "implied": completed(implied)})
        _save()


def _untried(symbol: str, now: datetime) -> bool:
    return symbol not in _tried or (now - _tried[symbol]).total_seconds() >= RETRY_SEC


async def read_history(manager: Any, contract: Any, symbol: str) -> Optional[Dict[str, Any]]:
    """The symbol's completed sessions, from the day's copy when there is one."""
    now = _now()
    if not _current(_cache.get(symbol), now):
        task = _loading.get(symbol)
        if task is None and _untried(symbol, now):
            task = _loading[symbol] = asyncio.create_task(_load_history(manager, contract, symbol))
            task.add_done_callback(lambda done: (_loading.pop(symbol, None), done.cancelled() or done.exception()))
        try:
            if task is not None:
                await asyncio.wait_for(asyncio.shield(task), timeout=READER_WAIT_SEC)
        except Exception:  # no history never costs the option quotes
            return None
        if not _current(_cache.get(symbol), now):
            return None
    entry = _cache.get(symbol) or {}
    return entry if entry.get("prices") else None


async def read_live_implied(manager: Any, contract: Any) -> Optional[float]:
    """IBKR's 30-day implied-volatility index now: the value its daily history prints for today."""
    now = _now()
    if now.weekday() >= 5 or now.time() < OPEN:
        return None
    # A request of its own: the same contract object would share, and then end, another reader's subscription.
    own = copy.copy(contract)
    try:
        await manager._broker_snapshot_turn()
        ticker = manager.ib.reqMktData(own, "106", False, False)
    except Exception:
        return None
    try:
        loop = asyncio.get_running_loop()
        deadline = loop.time() + LIVE_IMPLIED_TIMEOUT_SEC
        while loop.time() < deadline and _positive(getattr(ticker, "impliedVolatility", None)) is None:
            await asyncio.sleep(0.1)
        return _positive(getattr(ticker, "impliedVolatility", None))
    finally:
        manager.ib.cancelMktData(own)


def last_close(history: Optional[Dict[str, Any]]) -> Optional[float]:
    return history["prices"][-1][1] if history else None


def reading_now(history: Optional[Dict[str, Any]], price: Any, implied: Any) -> Optional[Dict[str, Any]]:
    """The reading over the completed sessions plus today's live point, or over the completed sessions alone."""
    if not history:
        return None
    prices, implied_bars = history["prices"], history["implied"]
    today = _now().date().isoformat()
    if _positive(price) is not None and _positive(implied) is not None and prices[-1][0] < today:
        prices, implied_bars = [*prices, [today, price]], [*implied_bars, [today, implied]]
    return volatility_reading(prices, implied_bars)


async def keep_histories_current(manager: Any) -> None:
    """After each close, read the new session for every symbol the review has asked for, slowly enough never to be noticed."""
    while True:
        due = [symbol for symbol, entry in list(_cache.items())
               if (entry.get("fetchedAt") or 0) < _settles(_now())[0].timestamp()
               and (symbol not in _loading and _untried(symbol, _now()))]
        for symbol in due if getattr(manager, "connected", False) else []:
            try:
                contract, _error = await manager._identify_contract(Stock(symbol, "SMART", "USD"), symbol)
                if contract is not None:
                    await _load_history(manager, contract, symbol)
            except Exception:  # the next round tries it again
                pass
            await asyncio.sleep(WARM_PAUSE_SEC)
        await asyncio.sleep(WARM_IDLE_SEC)


def public(reading: Optional[Dict[str, Any]]) -> Optional[Dict[str, Any]]:
    return None if reading is None else {key: value for key, value in reading.items() if key != "returns"}
