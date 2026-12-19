"""What the book really holds in each security; the Python side of src/services/analyst/heldPositions.cjs.

An option is not shares of its underlying: one long put is a bearish position, never "Long 1 share". Stock
decides the held side; options decide it only where no stock is held, and options pointing both ways take none.
"""
import math
import re

OPTION_TYPES = {"OPT", "FOP"}
OCC_RIGHT = re.compile(r"\d{6}([CP])\d{8}$")


def _quantity(position):
    value = position.get("quantity")
    return value if isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) else 0


def _symbol(position):
    return str(position.get("symbol") or "").strip().upper()


def is_event_contract(position):
    """With the market shut IBKR can list a Kalshi contract without its venue; its KX series still names it."""
    category = position.get("instrumentCategory") or position.get("category")
    return category == "event_contract" or (
        str(position.get("secType") or "").upper() in OPTION_TYPES and _symbol(position).startswith("KX"))


def is_option_position(position):
    """A listed option, whose quantity is contracts and never shares of its underlying.

    IBKR can list a held option without its exchange, which leaves the category
    "other"; its security type still says option.
    """
    category = position.get("instrumentCategory") or position.get("category")
    return category == "listed_option" or (
        category != "event_contract" and str(position.get("secType") or "").upper() in OPTION_TYPES)


def _option_type(position):
    right = str(position.get("right") or position.get("contractRight") or "").strip().upper()
    if right in {"P", "PUT", "C", "CALL"}:
        return "put" if right.startswith("P") else "call"
    name = OCC_RIGHT.search(str(position.get("contract") or position.get("localSymbol") or "").upper())
    return {"P": "put", "C": "call"}[name[1]] if name else None


def held_option(positions):
    """The options held on one underlying. ``side`` is None when the legs point both ways or a type is unknown."""
    legs = []
    for position in positions:
        quantity, kind = _quantity(position), _option_type(position)
        if quantity:
            legs.append((quantity, kind, None if kind is None else "LONG" if (quantity > 0) == (kind == "call") else "SHORT"))
    if not legs:
        return None
    sides = {side for _, _, side in legs}
    labels = dict.fromkeys(f"{'Long' if quantity > 0 else 'Short'} {kind or 'option'}{'' if abs(quantity) == 1 else 's'}"
                           for quantity, kind, _ in legs)
    return {"side": legs[0][2] if len(sides) == 1 else None, "contracts": sum(abs(quantity) for quantity, _, _ in legs),
            "label": ", ".join(labels)}


def held_securities(positions):
    """symbol -> {"shares": [...], "options": [...], "option": ..., "side": ...}; event contracts are left out."""
    book = {}
    for position in positions or []:
        symbol = _symbol(position)
        if not symbol or not _quantity(position) or is_event_contract(position):
            continue
        held = book.setdefault(symbol, {"shares": [], "options": []})
        held["options" if is_option_position(position) else "shares"].append(position)
    for held in book.values():
        held["option"] = held_option(held["options"])
        net = sum(_quantity(position) for position in held["shares"])
        held["side"] = ("LONG" if net > 0 else "SHORT") if net else (held["option"] or {}).get("side")
    return book
