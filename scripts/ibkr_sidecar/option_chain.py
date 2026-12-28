"""Read-only option quotes for the Analyst's Options Review.

For each underlying: its own price, its implied against realized volatility (option_volatility.py), and three listed expiries (about three
weeks, about three months, and one in between); for each expiry the strike
nearest the price and one snapshot each of that call and put (bid, ask,
implied volatility, delta), then a put below and a call above, each about one implied move
away, for the skew and a put spread. When the exchange is shut a snapshot carries no bid or
ask, so the last session's closing pair is read over a second connection set to
frozen market data and marked ``closing``. Nothing here places, changes or
previews an order; every broker message is a contract lookup or a snapshot.
"""

from __future__ import annotations

import asyncio
import copy
import math
from datetime import date, datetime, time, timezone
from typing import Any, Dict, Iterable, List, Optional
from zoneinfo import ZoneInfo

from ib_insync import Option, Stock

from option_volatility import (
    last_close, public as public_volatility, read_history, read_live_implied, reading_now, term_realized,
)

CHAIN_TIMEOUT_SEC = 10.0
OPTION_QUOTE_TIMEOUT_SEC = 6.0
UNDERLYING_QUOTE_TIMEOUT_SEC = 4.0
# The option's computed volatility usually follows its bid and ask by a moment.
GREEKS_GRACE_SEC = 1.5
# Many thin options have no bid: once their volatility is in, the missing side is not worth waiting long for.
ONE_SIDED_GRACE_SEC = 2.0
# Apart from the dashboard's own quote slots. Messages still leave at the stream's shared pace.
OPTION_QUOTE_CONCURRENCY = 30
POLL_SEC = 0.1
# Far expiries list wider strike steps than the weeklies that fill the chain's strike list.
STRIKE_ATTEMPTS = 12
CLOSING_QUOTE_TIMEOUT_SEC = 8.0
CLOSING_QUOTE_CONCURRENCY = 40
MAX_SYMBOLS = 80
# Wider than this share of the price, a bid and ask say nothing about where between them the price is.
MAX_MID_SPREAD = 0.02
SYMBOL_CONCURRENCY = 10
# The lower put and higher call come after the pair at the price, and never cost it: no board spends longer than this on them.
WINGS_BUDGET_SEC = 60.0
WING_ATTEMPTS = 6
# A listed strike stands in for one implied move only within this share of it.
WING_REACH = (0.5, 1.5)


def _finite(value: Any) -> Optional[float]:
    try:
        number = float(value)
    except (TypeError, ValueError):
        return None
    return number if math.isfinite(number) else None


def _positive(value: Any) -> Optional[float]:
    number = _finite(value)
    return number if number is not None and number > 0 else None


def expiry_date(value: str) -> Optional[date]:
    text = str(value or "")
    if len(text) != 8 or not text.isdigit():
        return None
    try:
        return date(int(text[:4]), int(text[4:6]), int(text[6:]))
    except ValueError:
        return None


def is_monthly(day: date) -> bool:
    """The standard monthly expiry: the third Friday."""
    return day.weekday() == 4 and 15 <= day.day <= 21


# Hedgeye's Trade runs three weeks or less and its Trend three months or more; the middle sits between them.
SHORT_TERM = {"id": "short", "targetDays": 21, "minDays": 14, "maxDays": 45}
LONG_TERM = {"id": "long", "targetDays": 91, "minDays": 60, "maxDays": 135}
TERM_IDS = ("short", "mid", "long")


def _dated(expirations: Iterable[str], today: date) -> List[tuple]:
    return sorted(
        (expiry, (day - today).days, is_monthly(day))
        for expiry in set(expirations or [])
        for day in [expiry_date(expiry)]
        if day is not None and (day - today).days > 0
    )


def _nearest(rows: List[tuple], target: float, *, prefer_monthly: bool) -> Optional[tuple]:
    if prefer_monthly:
        rows = [row for row in rows if row[2]] or rows
    return min(rows, key=lambda row: (abs(row[1] - target), row[1])) if rows else None


def pick_terms(expirations: Iterable[str], today: date) -> List[Dict[str, Any]]:
    """Three different listed expiries: nearest three weeks, nearest three months, and one between them.

    A term with no listed expiry in its reach has expiry None; nothing is stretched to fill it.
    """
    dated = _dated(expirations, today)
    reach = lambda term: [row for row in dated if term["minDays"] <= row[1] <= term["maxDays"]]
    # Weeklies are fine three weeks out; further out the monthly is the series that trades.
    short = _nearest(reach(SHORT_TERM), SHORT_TERM["targetDays"], prefer_monthly=False)
    long = _nearest([row for row in reach(LONG_TERM) if not short or row[1] > short[1]],
                    LONG_TERM["targetDays"], prefer_monthly=True)
    mid = None
    if short and long:
        between = [row for row in dated if short[1] < row[1] < long[1]]
        mid = _nearest(between, (short[1] + long[1]) / 2, prefer_monthly=True)
    mid_target = round((short[1] + long[1]) / 2) if short and long else 56
    out = []
    for term_id, target, row in (("short", SHORT_TERM["targetDays"], short), ("mid", mid_target, mid),
                                 ("long", LONG_TERM["targetDays"], long)):
        day = expiry_date(row[0]) if row else None
        out.append({"id": term_id, "targetDays": target, "expiryCode": row[0] if row else None,
                    "expiry": day.isoformat() if day else None, "daysToExpiry": row[1] if row else None,
                    "monthly": row[2] if row else None})
    return out


def nearest_strikes(strikes: Iterable[Any], price: float, count: int = STRIKE_ATTEMPTS) -> List[float]:
    """Listed strikes nearest the price, the lower one first on a tie."""
    listed = sorted({number for number in (_positive(value) for value in strikes or []) if number is not None})
    return sorted(listed, key=lambda strike: (abs(strike - price), strike))[:count]


def implied_move(price: float, implied_vol: Any, days: Any) -> Optional[float]:
    """One standard deviation by expiry, as the option at the price is priced: price x IV x sqrt(days / 365)."""
    volatility, left = _positive(implied_vol), _positive(days)
    return None if volatility is None or left is None else price * volatility * math.sqrt(left / 365)


def wing_strikes(strikes: Iterable[Any], price: float, move: float, center: float, right: str) -> List[float]:
    """Listed strikes about one implied move out: under the center strike for a put, over it for a call."""
    side = -1 if right == "P" else 1
    near, far = (reach * move for reach in WING_REACH)
    usable = [strike for strike in nearest_strikes(strikes, price + side * move, count=10_000)
              if near <= side * (strike - price) <= far and side * (strike - center) > 0]
    return usable[:WING_ATTEMPTS]


def pick_chain(chains: Iterable[Any], symbol: str) -> Optional[Any]:
    """The underlying's own standard chain: 100 shares a contract, routed SMART when listed that way."""
    usable = [
        chain for chain in chains or []
        if str(getattr(chain, "multiplier", "")) == "100"
        and getattr(chain, "expirations", None) and getattr(chain, "strikes", None)
    ]
    own = [chain for chain in usable if getattr(chain, "tradingClass", None) == symbol] or usable
    smart = [chain for chain in own if getattr(chain, "exchange", None) == "SMART"]
    # Every exchange lists the same standard series; the fullest listing stands in when SMART is absent.
    ranked = smart or sorted(own, key=lambda chain: -len(chain.expirations))
    return ranked[0] if ranked else None


def underlying_price(raw: Dict[str, Any], last_close: Any = None) -> Dict[str, Any]:
    """Last trade, else the midpoint of a tight bid and ask, else the latest daily close (marked as such).

    After hours a thin ETF is quoted dollars wide, and the middle of that is no price.
    """
    bid, ask, last, close = (_positive(raw.get(key)) for key in ("bid", "ask", "last", "close"))
    if last is not None:
        value, basis = last, "last"
    elif bid is not None and ask is not None and 0 <= ask - bid <= MAX_MID_SPREAD * (bid + ask) / 2:
        value, basis = (bid + ask) / 2, "mid"
    elif _positive(last_close) is not None or close is not None:
        value, basis = _positive(last_close) or close, "close"
    else:
        value, basis = None, None
    return {"value": value, "basis": basis, "bid": bid, "ask": ask,
            "asOf": raw.get("timestamp") or raw.get("fetched_at"), "dataType": raw.get("dataType")}


def _greeks_iv(greeks: Any) -> Optional[float]:
    return _positive(getattr(greeks, "impliedVol", None)) if greeks is not None else None


def option_quote(ticker: Any, contract: Any) -> Dict[str, Any]:
    """Bid, ask and implied volatility as IBKR sent them. A side with no quote is None, never zero."""
    bid = _positive(getattr(ticker, "bid", None))
    ask = _positive(getattr(ticker, "ask", None))
    model = getattr(ticker, "modelGreeks", None)
    iv = _greeks_iv(model)
    iv_source = "model" if iv is not None else None
    if iv is None:
        sides = [value for value in (_greeks_iv(getattr(ticker, "bidGreeks", None)),
                                     _greeks_iv(getattr(ticker, "askGreeks", None))) if value is not None]
        if len(sides) == 2:
            iv, iv_source = sum(sides) / 2, "bid-ask"
    stamp = getattr(ticker, "time", None)
    data_type = {1: "live", 2: "frozen", 3: "delayed", 4: "delayed_frozen"}.get(
        getattr(ticker, "marketDataType", None), "unknown")
    return {
        "right": getattr(contract, "right", None),
        "strike": _positive(getattr(contract, "strike", None)),
        "expiry": getattr(contract, "lastTradeDateOrContractMonth", None),
        "conId": getattr(contract, "conId", None) or None,
        "localSymbol": getattr(contract, "localSymbol", None) or None,
        "bid": bid,
        "ask": ask,
        "last": _positive(getattr(ticker, "last", None)),
        "impliedVol": iv,
        "impliedVolSource": iv_source,
        "delta": _finite(getattr(model, "delta", None)) if model is not None else None,
        "dataType": data_type,
        "asOf": stamp.isoformat() if isinstance(stamp, datetime) else None,
    }


def options_session(now: Optional[datetime] = None) -> bool:
    """Whether US options trade at this hour. A holiday reads open, which only costs the snapshot's wait."""
    local = (now or datetime.now(timezone.utc)).astimezone(ZoneInfo("America/New_York"))
    return local.weekday() < 5 and time(9, 30) <= local.time() < time(16, 15)


async def _closing_quote(session: Any, contract: Any, gate: asyncio.Semaphore) -> Dict[str, Any]:
    """The last session's closing bid, ask and volatility, read while the exchange is shut.

    ``session`` is a connection of its own set to frozen market data: that setting covers a whole connection, so it is
    never made on the one that carries the dashboard's live quotes. Many options close without a bid; that side is None.
    """
    async with gate:
        ticker = session.reqMktData(contract, "", True, False)
        try:
            loop = asyncio.get_running_loop()
            deadline = loop.time() + CLOSING_QUOTE_TIMEOUT_SEC
            quoted_at = None
            while loop.time() < deadline:
                quote = option_quote(ticker, contract)
                if quote["bid"] is not None and quote["ask"] is not None:
                    quoted_at = quoted_at or loop.time()
                    if quote["impliedVol"] is not None or loop.time() - quoted_at >= GREEKS_GRACE_SEC:
                        break
                await asyncio.sleep(POLL_SEC)
            # A frozen quote carries no time of its own, so none is claimed.
            return {**option_quote(ticker, contract), "dataType": "closing", "asOf": None}
        finally:
            # A snapshot holds its market data line until it is ended.
            session.cancelMktData(contract)


async def _option_snapshot(manager: Any, contract: Any, timeout_sec: float, gate: asyncio.Semaphore) -> Dict[str, Any]:
    """One broker snapshot of an option, held open briefly for its computed volatility."""
    async with gate:
        await manager._broker_snapshot_turn()
        ticker, req_id, ended = manager._open_broker_snapshot(contract)
        try:
            loop = asyncio.get_running_loop()
            deadline = loop.time() + timeout_sec
            quoted_at = computed_at = None
            trading = options_session()
            quote = option_quote(ticker, contract)
            while loop.time() < deadline:
                quote = option_quote(ticker, contract)
                if quote["impliedVol"] is not None:
                    computed_at = computed_at or loop.time()
                if quote["bid"] is not None and quote["ask"] is not None:
                    if quote["impliedVol"] is not None:
                        break
                    quoted_at = quoted_at or loop.time()
                    if loop.time() - quoted_at >= GREEKS_GRACE_SEC:
                        break
                elif not trading and quote["impliedVol"] is not None:
                    # Shut: the computed volatility is all that will come.
                    break
                elif computed_at is not None and loop.time() - computed_at >= ONE_SIDED_GRACE_SEC:
                    break
                elif ended is not None and ended.done():
                    # IBKR has sent all it has for this snapshot.
                    break
                await asyncio.sleep(POLL_SEC)
            return quote
        finally:
            manager._release_broker_snapshot(contract, req_id, ended)


def _empty_term(term: Dict[str, Any], reason: Optional[str]) -> Dict[str, Any]:
    return {"id": term["id"], "targetDays": term.get("targetDays"), "expiry": term.get("expiry"),
            "daysToExpiry": term.get("daysToExpiry"), "monthly": term.get("monthly"),
            "strike": None, "call": None, "put": None, "wings": None,
            "status": "no-options" if term.get("expiry") is None else "unavailable", "reason": reason}


def _remembered(manager: Any, today: date) -> Dict[Any, Any]:
    """The day's contract answers: which strikes an expiry lists, and each name's chain, do not change within it."""
    day, memory = manager.__dict__.get("_option_contracts") or (None, None)
    if day != today:
        memory = {}
        manager.__dict__["_option_contracts"] = (today, memory)
    return memory


async def _listed_leg(manager: Any, symbol: str, chain: Any, expiry: str, strike: float, right: str,
                      memory: Dict[Any, Any]) -> Optional[Any]:
    """One listed option, or None when this expiry does not list the strike."""
    key = (symbol, expiry, strike, right)
    if key not in memory:
        option = Option(symbol, expiry, strike, right, "SMART", tradingClass=chain.tradingClass, currency="USD")
        qualified, error = await manager._qualify_contract(option, f"{symbol} {expiry} {strike:g} {right}")
        if qualified is None:
            # Only IBKR's own "no such contract" is remembered, never a timeout.
            if str(error or "").startswith("Could not qualify"):
                memory[key] = None
            return None
        memory[key] = qualified
    # A copy, so two reads at once never share one broker request.
    return None if memory[key] is None else copy.copy(memory[key])


async def _listed_pair(manager: Any, symbol: str, chain: Any, expiry: str, strike: float, memory: Dict[Any, Any]) -> Optional[List[Any]]:
    """The call and the put at one strike, or None when this expiry does not list both."""
    legs = []
    for right in ("C", "P"):
        leg = await _listed_leg(manager, symbol, chain, expiry, strike, right, memory)
        if leg is None:
            return None
        legs.append(leg)
    return legs


async def _quote(manager: Any, contract: Any, closing_session: Any, gate: asyncio.Semaphore) -> Dict[str, Any]:
    if closing_session is not None:
        return await _closing_quote(closing_session, contract, gate)
    return await _option_snapshot(manager, contract, OPTION_QUOTE_TIMEOUT_SEC, gate)


async def read_wings(manager: Any, symbol: str, chain: Any, term: Dict[str, Any], price: float, pair: Dict[str, Any],
                     closing_session: Any, gate: asyncio.Semaphore, memory: Dict[Any, Any], until: float) -> Dict[str, Any]:
    """The put one implied move below the price and the call one above. A side with no such strike or no quote is None."""
    volatility = next((leg["impliedVol"] for leg in (pair["call"], pair["put"]) if leg["impliedVol"] is not None), None)
    move = implied_move(price, volatility, term.get("daysToExpiry"))
    out: Dict[str, Any] = {"impliedMove": move, "lowerPut": None, "upperCall": None, "reason": None}
    if move is None:
        return {**out, "reason": "No implied volatility at the price"}

    async def one(right: str) -> Optional[Dict[str, Any]]:
        for strike in wing_strikes(chain.strikes, price, move, pair["strike"], right):
            leg = await _listed_leg(manager, symbol, chain, term["expiryCode"], strike, right, memory)
            if leg is not None:
                return await _quote(manager, leg, closing_session, gate)
        return None

    left = until - asyncio.get_running_loop().time()
    if left <= 0:
        return {**out, "reason": "Out of time for the outer strikes"}
    try:
        out["lowerPut"], out["upperCall"] = await asyncio.wait_for(asyncio.gather(one("P"), one("C")), timeout=left)
    except asyncio.TimeoutError:
        return {**out, "reason": "Out of time for the outer strikes"}
    except Exception as exc:  # the outer strikes never cost the pair at the price
        return {**out, "reason": type(exc).__name__}
    if out["lowerPut"] is None or out["upperCall"] is None:
        out["reason"] = "No listed strike about one implied move away"
    return out


async def read_term(manager: Any, symbol: str, chain: Any, term: Dict[str, Any], price: float,
                    closing_session: Any, gate: asyncio.Semaphore, memory: Dict[Any, Any], wings_until: float) -> Dict[str, Any]:
    """The call and the put of one expiry at the listed strike nearest the price, with the two outer strikes."""
    expiry = term.get("expiryCode")
    if expiry is None:
        return _empty_term(term, "No listed expiry in reach")
    # The chain lists every strike of every expiry; the nearest one may belong to another expiry only.
    for strike in nearest_strikes(chain.strikes, price):
        legs = await _listed_pair(manager, symbol, chain, expiry, strike, memory)
        if legs is None:
            continue
        call, put = await asyncio.gather(*(_quote(manager, leg, closing_session, gate) for leg in legs))
        wings = await read_wings(manager, symbol, chain, term, price, {"strike": strike, "call": call, "put": put},
                                 closing_session, gate, memory, wings_until)
        quoted = all(leg["bid"] is not None and leg["ask"] is not None for leg in (call, put))
        return {**_empty_term(term, None), "strike": strike, "call": call, "put": put, "wings": wings,
                "status": "ready" if quoted else "partial",
                "reason": None if quoted else "IBKR sent no two-sided quote"}
    return _empty_term(term, "No listed strike near the price for this expiry")


def _blank_row(symbol: str, reason: Optional[str] = None) -> Dict[str, Any]:
    return {"symbol": symbol, "status": "unavailable", "reason": reason, "underlying": None, "volatility": None, "terms": []}


async def read_symbol(manager: Any, symbol: str, *, today: date, closing_session: Any,
                      gate: asyncio.Semaphore, wings_until: float) -> Dict[str, Any]:
    out = _blank_row(symbol)
    stock, error = await manager._identify_contract(Stock(symbol, "SMART", "USD"), symbol)
    if stock is None:
        out["reason"] = error or "No IBKR contract"
        return out
    raw, history, implied = await asyncio.gather(
        manager._capture_broker_snapshot(int(stock.conId), stock, UNDERLYING_QUOTE_TIMEOUT_SEC),
        read_history(manager, stock, symbol), read_live_implied(manager, stock))
    price = underlying_price(raw, last_close(history))
    volatility = reading_now(history, price["value"] if price["basis"] in ("last", "mid") else None, implied)
    out["underlying"] = {**price, "conId": int(stock.conId)}
    out["volatility"] = public_volatility(volatility)
    if price["value"] is None:
        out["reason"] = "No IBKR price for the underlying"
        return out
    memory = _remembered(manager, today)
    if symbol not in memory:
        try:
            memory[symbol] = pick_chain(await asyncio.wait_for(
                manager.ib.reqSecDefOptParamsAsync(stock.symbol, "", stock.secType, stock.conId),
                timeout=CHAIN_TIMEOUT_SEC), symbol)
        except asyncio.TimeoutError:
            out["reason"] = "IBKR option chain timed out"
            return out
    chain = memory[symbol]
    if chain is None:
        out["status"], out["reason"] = "no-options", "No IBKR option chain"
        return out
    terms = pick_terms(chain.expirations, today)
    if not any(term["expiry"] for term in terms):
        out["status"], out["reason"] = "no-options", "No listed expiry in reach"
        return out

    async def one(term: Dict[str, Any]) -> Dict[str, Any]:
        try:
            return await read_term(manager, symbol, chain, term, price["value"], closing_session, gate, memory, wings_until)
        except Exception as exc:  # one expiry never costs the others
            return _empty_term(term, type(exc).__name__)

    out["terms"] = [{**term, **term_realized(volatility, term["daysToExpiry"])}
                    for term in await asyncio.gather(*(one(term) for term in terms))]
    listed = [term for term in out["terms"] if term["expiry"]]
    quoted = [term for term in listed if term["status"] == "ready"]
    # Ready means every listed expiry is quoted both ways; an expiry the exchange does not list is not a fault.
    out["status"] = "ready" if len(quoted) == len(listed) else "partial" if quoted else "unavailable"
    out["reason"] = None if out["status"] == "ready" else "IBKR sent no two-sided quote"
    return out


async def read_option_board(
    manager: Any,
    symbols: Iterable[str],
    *,
    today: Optional[date] = None,
    closing_session: Any = None,
) -> Dict[str, Any]:
    today = today or datetime.now(timezone.utc).astimezone().date()
    wanted = list(dict.fromkeys(str(symbol).strip().upper() for symbol in symbols if str(symbol).strip()))[:MAX_SYMBOLS]
    names = asyncio.Semaphore(SYMBOL_CONCURRENCY)
    quotes = asyncio.Semaphore(OPTION_QUOTE_CONCURRENCY if closing_session is None else CLOSING_QUOTE_CONCURRENCY)
    wings_until = asyncio.get_running_loop().time() + WINGS_BUDGET_SEC

    async def one(symbol: str) -> Dict[str, Any]:
        async with names:
            try:
                return await read_symbol(manager, symbol, today=today, closing_session=closing_session, gate=quotes,
                                         wings_until=wings_until)
            except Exception as exc:  # one underlying never costs the others
                return _blank_row(symbol, type(exc).__name__)

    rows = await asyncio.gather(*(one(symbol) for symbol in wanted))
    return {"ok": True, "asOf": datetime.now(timezone.utc).isoformat(), "termIds": list(TERM_IDS), "rows": rows}
