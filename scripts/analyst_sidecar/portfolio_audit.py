"""Portfolio Audit: every held security against the products that back it.

One row per holding: what it is (asset class, group, region, measured beta and
volatility), which products list the held side today, what stands against it,
and when a product last said anything about it. A holding no product lists is
the point of the sheet, so those rows lead it.

Acquisition belongs to ReviewRunV2. This module only reads its captures: the
verified book, the Portfolio Review's per-holding source evidence
(``build_portfolio_refresh``), the central security records and the Roth
statement book. Nothing here is a signal, a size or an order.
"""
from __future__ import annotations

import json
from datetime import datetime, timedelta, timezone
from typing import Any, Optional

from held_positions import is_option_position

BLOCK = "analyst-portfolio-audit"
# Mirrors CASH_LIKE_SYMBOLS in src/utils/signalWeightedPositionSizing.js: cash holdings need no product and always read as supported.
CASH_LIKE = frozenset({"TBIL", "BIL", "SGOV", "SHV", "GBIL", "CLIP", "USFR", "TFLO", "XBIL"})
# A Trade or Trend reading older than this no longer supports a position (the Portfolio Review window).
SIGNAL_WINDOW_DAYS = 30
# The stance book owns these products' calls (Cover-SOME, Sell-SOME and retention rules live there).
STANCE_OWNED = frozenset({"real-time-alert", "real-time-alerts", "signal-strength", "signal-strength-shorts"})
RANK_PRODUCTS = {"portfolio-solutions": "Portfolio Solutions"}
STATUS_ORDER = {"none": 0, "backed": 1, "cash": 2, "not-covered": 3}
OPPOSITE = {"LONG": "SHORT", "SHORT": "LONG"}


def _obj(value: Any) -> dict[str, Any]:
    return value if isinstance(value, dict) else {}


def _day(value: Any) -> Optional[str]:
    text = str(value or "")[:10]
    try:
        datetime.strptime(text, "%Y-%m-%d")
    except ValueError:
        return None
    return text


def _number(value: Any) -> Optional[float]:
    return float(value) if isinstance(value, (int, float)) and not isinstance(value, bool) and value == value else None


def _field(piece: Any, name: str) -> Any:
    """A field of the central security record, only when the record says it is available."""
    field = _obj(_obj(piece).get(name))
    return field.get("value") if field.get("status") == "available" else None


def roster_dates(archive: Any) -> dict[str, str]:
    """Each product's newest complete list. A listing last confirmed before it has dropped off that list."""
    dates: dict[str, str] = {}
    for publication in _obj(archive).get("publications") or []:
        publication = _obj(publication)
        day = _day(publication.get("marketDate"))
        product = publication.get("productId")
        if product and day and publication.get("completeRoster") is True and day > dates.get(product, ""):
            dates[product] = day
    return dates


def _call(product: str, detail: str, date: Optional[str]) -> dict[str, Any]:
    return {"product": product, "detail": detail, "date": date}


def _book_evidence(evidence: list[dict[str, Any]], held: str, rosters: dict[str, str], labels: dict[str, str], cutoff: str):
    """Backing, opposition and closed listings from the review's source evidence for one holding."""
    backing, against, closed, signals, dates = [], [], [], [], []
    by_product: dict[str, list[dict[str, Any]]] = {}
    for item in evidence:
        item = _obj(item)
        product = item.get("product")
        for key in ("date", "lastConfirmedAt"):
            if _day(item.get(key)):
                dates.append(_call(item.get("productLabel") or labels.get(product) or RANK_PRODUCTS.get(product) or product, "", _day(item[key])))
        if product and product not in STANCE_OWNED:
            by_product.setdefault(product, []).append(item)
    signal_floor = (datetime.strptime(cutoff, "%Y-%m-%d") - timedelta(days=SIGNAL_WINDOW_DAYS)).date().isoformat()
    for product, items in by_product.items():
        label = next((item.get("productLabel") for item in items if item.get("productLabel")), None) or labels.get(product) or product

        def listing(side):
            """The product's newest list entry for one side: (state, since, confirmed)."""
            rows = [item for item in items if item.get("kind") in {"source-position", "action"} and item.get("side") == side
                    and (str(item.get("effect") or "") in {"bullish", "bearish"} or str(item.get("effect") or "").startswith("remove-"))]
            if not rows:
                return None
            newest = max(rows, key=lambda item: str(item.get("orderAt") or item.get("date") or ""))
            since, confirmed = _day(newest.get("date")), _day(newest.get("lastConfirmedAt")) or _day(newest.get("date"))
            if str(newest.get("effect")).startswith("remove-"):
                return "removed", since, confirmed
            return ("listed" if (confirmed or "") >= rosters.get(product, "") else "lapsed"), since, confirmed

        own, other = listing(held), listing(OPPOSITE[held])
        # A product lists one side at a time: of two standing listings the later one is its view.
        if own and other and own[0] == "listed" and other[0] == "listed":
            own, other = (own, None) if (own[1] or "") >= (other[1] or "") else (None, other)
        if own and own[0] == "listed":
            backing.append({**_call(label, held.title(), own[1]), "confirmed": own[2]})
        elif own and own[0] == "removed":
            closed.append(_call(label, f"Removed {held.title()}", own[1]))
        elif own:
            closed.append(_call(label, f"Last listed {held.title()}", own[2]))
        if other and other[0] == "listed":
            against.append(_call(label, OPPOSITE[held].title(), other[1]))
        since = own[1] if own and own[0] == "listed" else ""
        for item in items:
            effect, day = str(item.get("effect") or ""), _day(item.get("date"))
            if item.get("kind") == "action" and item.get("side") == held and day and day >= (since or ""):
                if effect.startswith("reduce-"):
                    against.append(_call(label, str(item.get("reading") or "Reduce"), day))
                elif effect.startswith(("sell-", "exit-", "cover-")) and day > (since or ""):
                    closed.append(_call(label, str(item.get("reading") or "Closed"), day))
            if item.get("kind") in {"trend", "trade"} and day and day >= signal_floor and item.get("direction") in {"BULLISH", "BEARISH"}:
                reading = f"{item['direction'].title()} {item['kind'].title()}"
                supports = (item["direction"] == "BULLISH") == (held == "LONG")
                (signals if supports else against).append(_call(label, reading, day))
    return backing, against, closed, signals, dates


def _ranks(evidence: list[dict[str, Any]], held: str, rank_dates: dict[str, str]):
    backing, against = [], []
    for item in evidence:
        item = _obj(item)
        product, day = item.get("product"), _day(item.get("date"))
        if item.get("kind") != "rank" or product not in RANK_PRODUCTS or not day or day < rank_dates.get(product, ""):
            continue
        rank = str(item.get("reading") or "").rsplit(" ", 1)[-1]
        # Portfolio Solutions is a long book: a ranked name held short is held against it.
        (backing if held == "LONG" else against).append(_call(RANK_PRODUCTS[product], f"#{rank}", day))
    return backing, against


def _stance_calls(calls: Any, held: str, skip_products: set[str]):
    """Standing Real-Time Alert and Signal Strength calls (and ETF Pro's, when the archive had none)."""
    backing, against, closed, dates, history = [], [], [], [], []
    for call in calls if isinstance(calls, list) else []:
        call = _obj(call)
        product, action, day = call.get("product"), str(call.get("action") or "").upper(), _day(call.get("date"))
        if not product or not day or product in skip_products:
            continue
        slot_side = "SHORT" if str(call.get("slot") or "").endswith(":short") else "LONG" if str(call.get("slot") or "").endswith(":long") else None
        side = {"LONG": "LONG", "ADD": "LONG", "SHORT": "SHORT", "SELL SOME": "LONG", "COVER SOME": "SHORT",
                "SELL": "LONG", "COVER": "SHORT"}.get(action) or slot_side
        label = action.title().replace(" Some", "-SOME")
        # The last thing any product said about the name, whichever side it spoke to.
        history.append(_call(product, label, day))
        dates.append(history[-1])
        if call.get("standing") is not True:
            continue
        if action in {"LONG", "ADD", "SHORT"}:
            (backing if side == held else against).append(_call(product, label, day))
        elif action in {"SELL SOME", "COVER SOME"} and side == held:
            backing.append(_call(product, held.title(), day))
            against.append(_call(product, label, day))
        elif action in {"SELL", "COVER", "REMOVE"} and side == held:
            closed.append(_call(product, label, day))
    return backing, against, closed, dates, history


def _latest(calls: list[dict[str, Any]]) -> Optional[dict[str, Any]]:
    dated = [call for call in calls if call.get("date")]
    return max(dated, key=lambda call: call["date"]) if dated else None


def build_roth(book: Any, published: Any) -> Optional[dict[str, Any]]:
    """The statement account against the one product it follows. Statement values, a business day or two behind."""
    book, published = _obj(book), _obj(published)
    positions = [row for row in book.get("positions") or [] if isinstance(row, dict) and _number(row.get("quantity"))]
    listed_rows = [row for row in published.get("rows") or [] if isinstance(row, dict) and row.get("ticker")]
    if not positions or not _day(book.get("asOf")):
        return None
    listed = {str(row["ticker"]).upper(): row for row in listed_rows}
    total = sum(abs(_number(row.get("marketValue")) or 0) for row in positions)
    rows = []
    for row in positions:
        symbol, side = str(row.get("symbol") or "").upper(), "LONG" if row["quantity"] > 0 else "SHORT"
        match = listed.get(symbol)
        on_list = bool(match and str(match.get("side") or "").upper() == side)
        value = _number(row.get("marketValue"))
        rows.append({"ticker": symbol, "side": side.lower(), "weightPct": abs(value) / total * 100 if value is not None and total else None,
                     "status": "cash" if symbol in CASH_LIKE else "backed" if on_list else "none" if listed_rows else "unknown",
                     "dateAdded": match.get("dateAdded") if on_list else None})
    rows.sort(key=lambda row: (STATUS_ORDER.get(row["status"], 5), -(row["weightPct"] or 0), row["ticker"]))
    held = {row["ticker"] for row in rows}
    return {"account": book.get("account") or "Roth IRA", "asOf": _day(book.get("asOf")), "product": "Go-Anywhere Portfolio",
            "publishedDate": _day(published.get("date")), "rows": rows,
            "notHeld": [{"ticker": symbol, "side": str(row.get("side") or "").lower(), "dateAdded": row.get("dateAdded")}
                        for symbol, row in listed.items() if symbol not in held]}


def _sizing(risk: dict[str, Any]) -> Optional[dict[str, Any]]:
    """Position Sizing v2.0's MIN and MAX for the security, in % of NLV, from the central security record."""
    entry = _obj(risk.get("sizing"))
    value = _obj(entry.get("value"))
    low, high = _number(value.get("minPct")), _number(value.get("maxPct"))
    if entry.get("status") != "available" or low is None or high is None:
        return None
    return {"minPct": low, "maxPct": high, "asOf": entry.get("asOf")}


def build_portfolio_audit(*, as_of: str, metrics: dict[str, Any], refresh: dict[str, Any], archive: Any = None,
                          records: Any = None, roth: Any = None, exposure: Any = None) -> dict[str, Any]:
    """The audit sheet. ``refresh`` is this capture's ``build_portfolio_refresh`` result."""
    cutoff = _day(as_of) or datetime.now(timezone.utc).date().isoformat()
    nlv = _number(_obj(metrics).get("netLiquidation"))

    close_dates: set[str] = set()

    def weight(holding, record):
        """Share of NLV at the live mark. With no live mark (market shut), a stock or fund is sized at its last
        daily close, and the sheet says so."""
        live = _number(holding.get("weightPct"))
        if live is not None:
            return live
        price = _obj(_obj(record.get("risk")).get("referencePrice"))
        quantity, close = _number(holding.get("quantity")), _number(price.get("value")) if price.get("status") == "available" else None
        if str(holding.get("secType") or "").upper() != "STK" or quantity is None or close is None or not nlv or nlv <= 0:
            return None
        if _day(price.get("asOf")):
            close_dates.add(_day(price["asOf"]))
        return abs(quantity * close) / nlv * 100
    records = records if isinstance(records, dict) else None
    labels = {row["id"]: row.get("label") for row in _obj(refresh).get("productCoverage") or [] if isinstance(row, dict) and row.get("id")}
    rosters = roster_dates(archive)
    holdings = [row for row in _obj(refresh).get("holdings") or [] if isinstance(row, dict)]
    rank_dates: dict[str, str] = {}
    for row in holdings:
        for item in row.get("evidence") or []:
            day = _day(_obj(item).get("date"))
            if _obj(item).get("kind") == "rank" and day and day > rank_dates.get(item.get("product"), ""):
                rank_dates[item["product"]] = day
    stance_read = records is not None and any(
        _obj(_obj(_obj(record).get("stance")).get("calls")).get("status") == "available" for record in records.values())
    rows = []
    # Event contracts belong to the prediction-market reviews, not this sheet.
    contracts = {str(row.get("symbol") or "").upper() for row in _obj(metrics).get("positions") or []
                 if isinstance(row, dict) and row.get("category") == "event_contract"}
    for holding in holdings:
        symbol, held = str(holding.get("ticker") or ""), holding.get("heldSide")
        # With the market shut the broker row can arrive without its venue, so the category is not set:
        # a non-stock whose symbol is a Kalshi series (KX…) is an event contract all the same.
        kalshi = symbol.upper().startswith("KX") and str(holding.get("secType") or "").upper() not in {"STK", ""}
        if symbol.upper() in contracts or holding.get("category") == "event_contract" or kalshi:
            continue
        record = _obj((records or {}).get(symbol))
        classification, risk = _obj(record.get("classification")), _obj(record.get("risk"))
        volatility = _obj(_field(record.get("activity"), "realizedVol"))
        option = (_obj(holding.get("option")).get("label") or "Option") if is_option_position(holding) else None
        row = {"ticker": symbol, "security": holding.get("security") if holding.get("security") not in (None, "—") else _field(record.get("identity"), "name"),
               "side": held.lower() if held in OPPOSITE else None, "weightPct": weight(holding, record),
               "assetClass": _field(classification, "assetClass"), "group": _field(classification, "group"), "region": _field(classification, "region"),
               "beta": _number(_field(risk, "beta")), "volPct": _number(volatility.get("rv63Pct")),
               # MIN and MAX size shares, so an option carries its own name instead of a band.
               "sizing": None if option else _sizing(risk), **({"option": option} if option else {}),
               "backing": [], "signals": [], "against": [], "closed": [], "lastCall": None, "lastUpdate": None, "lastUpdateBy": None}
        if holding.get("supported") is not True or held not in OPPOSITE:
            rows.append({**row, "status": "not-covered"})
            continue
        evidence = [item for item in holding.get("evidence") or [] if isinstance(item, dict)]
        backing, against, closed, signals, dates = _book_evidence(evidence, held, rosters, labels, cutoff)
        ranked, ranked_against = _ranks(evidence, held, rank_dates)
        archive_products = {str(item.get("productLabel") or labels.get(item.get("product")) or "") for item in evidence
                            if item.get("product") and item.get("product") not in STANCE_OWNED}
        calls = _field(record.get("stance"), "calls")
        stance_backing, stance_against, stance_closed, stance_dates, history = _stance_calls(calls, held, archive_products)
        row.update(backing=sorted(backing + ranked + stance_backing, key=lambda call: call["product"]),
                   signals=signals, against=against + ranked_against + stance_against, closed=closed + stance_closed,
                   lastUpdate=max((call["date"] for call in dates + stance_dates), default=None))
        row["lastCall"] = _latest(row["closed"]) or _latest(history)
        # Who spoke last: the last call itself when it is the newest word, else the product behind the newest date.
        newest = [call for call in dates + stance_dates if call["date"] == row["lastUpdate"] and call["product"]]
        row["lastUpdateBy"] = (row["lastCall"] if row["lastCall"] and row["lastCall"]["date"] == row["lastUpdate"]
                               else next((call for call in newest if call["detail"]), newest[0] if newest else None))
        # Cash-like holdings need no product: they are always supported, as cash (user-specified 2026-11-28).
        if symbol in CASH_LIKE and not row["backing"]:
            row["backing"] = [_call("Cash", "", None)]
        row["status"] = "backed" if row["backing"] else "none"
        rows.append(row)
    rows.sort(key=lambda row: (STATUS_ORDER[row["status"]], -(row["weightPct"] or 0), row["ticker"]))

    # The book is levered, so sizes add to more than NLV. A status's share is of the audited book's gross
    # exposure (longs plus shorts, cash and uncovered contracts apart), so the shares add to 100%: unbacked
    # and backed, each split into its long and short side. A recent agreeing Trade or Trend is not backing.
    audited = sum(row["weightPct"] or 0 for row in rows if row["status"] in {"none", "backed"})

    def total(status, side=None):
        selected = [row for row in rows if row["status"] == status and side in {None, row["side"]}]
        pct = sum(row["weightPct"] or 0 for row in selected)
        entry = {"count": len(selected), "pct": pct,
                 "sharePct": pct / audited * 100 if audited and status in {"none", "backed"} else None}
        if side is None and status in {"none", "backed"}:
            entry.update(long=total(status, "long"), short=total(status, "short"))
        return entry

    rollup: dict[str, dict[str, Any]] = {}
    for row in rows:
        if row["status"] == "not-covered":
            continue
        entry = rollup.setdefault(row["assetClass"] or "Unlabelled", {"label": row["assetClass"] or "Unlabelled", "count": 0, "longPct": 0.0, "shortPct": 0.0})
        entry["count"] += 1
        entry["longPct" if row["side"] == "long" else "shortPct"] += row["weightPct"] or 0
    notes = []
    if _obj(refresh).get("available") is not True:
        notes.append("Product evidence could not be matched to the book: every position reads as unbacked.")
    elif _obj(_obj(refresh).get("diagnostics")).get("reasons"):
        notes.append("The research archive scan was incomplete: a listing may be missing.")
    if records is None:
        notes.append("Labels, beta and volatility were unavailable, and Real-Time Alert and Signal Strength calls were not read.")
    elif not stance_read:
        notes.append("Real-Time Alert and Signal Strength calls were not read.")
    roth_sheet = build_roth(_obj(roth).get("book"), _obj(roth).get("published"))
    if roth_sheet is None:
        notes.append("The Roth IRA statement was unavailable.")
    elif not roth_sheet["publishedDate"]:
        notes.append("The Go-Anywhere list was unavailable: the Roth IRA is listed without it.")
    return {"version": 1, "asOf": as_of, "nlv": _number(metrics.get("netLiquidation")), "accounts": list(metrics.get("accountIds") or []),
            "weightsAtClose": max(close_dates, default=None),
            # Gross, long, short and net against the previous close, as the Daily Review builds them.
            "exposure": {"rows": exposure.get("rows") or [], "comparison": exposure.get("comparison") or {}} if isinstance(exposure, dict) else None,
            "headline": {"positions": len(rows), "none": total("none"), "backed": total("backed"),
                         "cash": total("cash"), "notCovered": total("not-covered"),
                         "against": sum(1 for row in rows if row["against"]),
                         "unlabelled": sum(1 for row in rows if row["status"] != "not-covered" and not row["assetClass"])},
            "rows": rows, "rollup": sorted(rollup.values(), key=lambda entry: (entry["label"] == "Unlabelled", -(entry["longPct"] + entry["shortPct"]))),
            "roth": roth_sheet, "notes": notes}


def render_portfolio_audit(sections: list[dict[str, Any]], _outcome: str = "ready") -> str:
    """A short readable summary, then the sheet as one fenced block the Analyst window draws."""
    sheet = next((section.get("sheet") for section in sections
                  if isinstance(section, dict) and section.get("id") == "portfolio-audit" and isinstance(section.get("sheet"), dict)), None)
    if not sheet:
        return "Portfolio Audit unavailable.\n"
    head = sheet["headline"]
    lines = [f"## Portfolio Audit · {str(sheet['asOf'])[:10]}", "",
             f"- {head['positions']} positions: {head['none']['count']} unsupported ({head['none']['sharePct'] or 0:.1f}% of gross exposure), "
             f"{head['backed']['count']} supported."]
    unbacked = [row["ticker"] for row in sheet["rows"] if row["status"] == "none"]
    if unbacked:
        lines.append(f"- Unsupported: {', '.join(unbacked)}.")
    opposed = [row["ticker"] for row in sheet["rows"] if row["against"]]
    if opposed:
        lines.append(f"- A product call stands against: {', '.join(opposed)}.")
    lines += [f"- {note}" for note in sheet.get("notes") or []]
    lines += ["", f"```{BLOCK}", json.dumps(sheet, ensure_ascii=False, separators=(",", ":"), allow_nan=False), "```", ""]
    return "\n".join(lines)
