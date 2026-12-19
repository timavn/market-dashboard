"""Options are never shares: the sides, names and rows every Portfolio Review and Audit reads."""
import unittest

from held_positions import held_option, held_securities, is_event_contract
from portfolio_brief import OPTION_RULES, build_portfolio_brief, rule_holdings
from portfolio_refresh import build_portfolio_refresh
from portfolio_review import reconcile_positions

AS_OF = "2026-12-18T15:00:00Z"


def stock(symbol, quantity, value):
    return {"account": "U1", "symbol": symbol, "contract": symbol, "conId": f"{symbol}-stk", "category": "other", "secType": "STK",
            "quantity": quantity, "marketValue": value, "markState": "live", "valuationPrice": 100}


def option(symbol, quantity, right, value, category="other"):
    """As captured when IBKR lists the option without its exchange: the category reads "other"."""
    return {"account": "U1", "symbol": symbol, "contract": f"{symbol}  270319{right}00120000", "conId": f"{symbol}-{right}", "category": category,
            "secType": "OPT", "right": right, "quantity": quantity, "marketValue": value, "markState": "live", "valuationPrice": 5}


def book(*positions):
    return {"available": True, "observedAt": AS_OF, "netLiquidation": 100_000, "positionCount": len(positions), "positions": list(positions)}


def research(**signals):
    return {"coverage": {"state": "complete"}, "marketDate": "2026-12-18", "bySymbol": {symbol: {"decision": {
        "trade": {"status": "available", "value": trade, "sourceId": "risk-ranges"},
        "trend": {"status": "available", "value": trend, "sourceId": "risk-ranges"}}} for symbol, (trade, trend) in signals.items()}}


class HeldPositionTests(unittest.TestCase):
    def test_side_comes_from_what_the_option_is(self):
        for quantity, right, side, label in ((1, "P", "SHORT", "Long put"), (-2, "C", "SHORT", "Short calls"),
                                             (3, "C", "LONG", "Long calls"), (-1, "P", "LONG", "Short put")):
            self.assertEqual(held_option([option("NVDA", quantity, right, 0)]), {"side": side, "contracts": abs(quantity), "label": label})
        # Without a right, the contract name IBKR prints still says which it is.
        self.assertEqual(held_option([{**option("NVDA", 1, "P", 0), "right": None}])["side"], "SHORT")
        self.assertIsNone(held_option([{**option("NVDA", 1, "P", 0), "right": None, "contract": "NVDA"}])["side"])
        self.assertIsNone(held_option([option("TLT", 1, "C", 0), option("TLT", 1, "P", 0)])["side"])

    def test_stock_decides_the_side_and_kalshi_contracts_are_not_options(self):
        self.assertEqual(held_securities([stock("QQQ", -5, -3000), option("QQQ", 2, "C", 900)])["QQQ"]["side"], "SHORT")
        unlisted = option("KXCPIYOY", 1735.1, "C", 200)
        self.assertTrue(is_event_contract(unlisted))
        self.assertEqual(held_securities([unlisted]), {})


class ReviewOptionTests(unittest.TestCase):
    def test_a_long_put_agrees_with_a_bearish_trend(self):
        metrics, bearish = book(option("NVDA", 1, "P", 500)), research(NVDA=("BEARISH", "BEARISH"))
        result = reconcile_positions(metrics, bearish)
        self.assertEqual(result["conflicts"], [])
        self.assertEqual([(row["heldSide"], row["status"]) for row in result["holdings"]], [("SHORT", "aligned")])
        self.assertTrue(result["complete"])
        [row] = rule_holdings(metrics, bearish, {"NVDA": {"atr14": {"value": 5}}})
        self.assertEqual((row["heldSide"], row["instrument"], row["option"]["label"]), ("SHORT", "option", "Long put"))
        self.assertEqual((row["trend"], row["sizingInputs"], row["quantity"]), ("BEARISH", {}, None))
        self.assertAlmostEqual(row["weightPct"], 0.5)

    def test_a_long_put_against_bullish_readings_is_named_and_never_capped_at_min(self):
        trend = reconcile_positions(book(option("NVDA", 1, "P", 500)), research(NVDA=("BEARISH", "BULLISH")))["conflicts"][0]
        self.assertEqual(trend["conflict"], "BULLISH Trend opposes held long put (short exposure)")
        self.assertNotIn("cap at MIN", trend["processResponse"])
        trade = reconcile_positions(book(option("NVDA", 1, "P", 500)), research(NVDA=("BULLISH", "BULLISH")))["conflicts"][0]
        self.assertEqual(trade["processResponse"], "EXIT — close the options")

    def test_short_stock_beside_puts_is_one_short_holding_with_the_puts_named(self):
        metrics = book(stock("QQQ", -5.4454, -3000), option("QQQ", 3, "P", 9000, category="listed_option"))
        bearish = research(QQQ=("BEARISH", "BEARISH"))
        result = reconcile_positions(metrics, bearish)
        self.assertEqual([(row["holding"], row["heldSide"]) for row in result["holdings"]], [("QQQ", "SHORT")])
        self.assertEqual((result["conflicts"], result["complete"]), ([], True))
        [row] = rule_holdings(metrics, bearish, {"QQQ": {"atr14": {"value": 5}}})
        # The stock alone carries the size and its limits; three contracts never become shares.
        self.assertEqual((row["heldSide"], row["quantity"], row.get("instrument")), ("SHORT", -5.4454, None))
        self.assertAlmostEqual(row["weightPct"], 3.0)
        self.assertEqual(row["sizingInputs"], {"atr14": {"value": 5}})
        self.assertEqual((row["option"]["label"], row["option"]["contracts"], row["option"]["weightPct"]), ("Long puts", 3, 9.0))

    def test_options_pointing_both_ways_take_no_side_and_raise_no_conflict(self):
        metrics = book(option("TLT", 1, "C", 300), option("TLT", 1, "P", 200))
        result = reconcile_positions(metrics, research(TLT=("BEARISH", "BEARISH")))
        self.assertEqual((result["conflicts"], result["holdings"][0]["heldSide"], result["complete"]), ([], None, True))
        self.assertIsNone(rule_holdings(metrics, research(TLT=("BEARISH", "BEARISH")))[0]["heldSide"])

    def test_a_report_saved_before_these_rules_keeps_its_rows(self):
        metrics = book(stock("QQQ", -5, -3000), option("QQQ", 3, "P", 9000))
        run = {"runId": "saved", "state": "succeeded", "sections": [{"id": "exposure-risk"}], "createdAt": AS_OF}
        sides = lambda value: [(row["holding"], row["heldSide"], "option" in row) for row in build_portfolio_brief(value, metrics, {})["holdings"]]
        self.assertEqual(sides(run), [("QQQ", "SHORT", False), ("QQQ", "LONG", False)])
        self.assertEqual(sides({**run, "sections": [{"id": "exposure-risk", **OPTION_RULES}]}), [("QQQ", "SHORT", True)])
        self.assertEqual(sides({**run, "state": "running", "sections": []}), [("QQQ", "SHORT", True)])

    def test_the_refresh_rows_behind_the_audit_name_each_option_on_its_own_side(self):
        metrics = book(stock("QQQ", -5, -3000), option("QQQ", 3, "P", 9000), option("NVDA", 1, "P", 500), option("TLT", 2, "C", 400))
        rows = build_portfolio_refresh(metrics, {}, {}, {}, as_of=AS_OF)["holdings"]
        self.assertEqual([(row["ticker"], row["heldSide"], (row.get("option") or {}).get("label"), row["supported"]) for row in rows], [
            ("QQQ", "SHORT", None, True), ("QQQ", "SHORT", "Long puts", False), ("NVDA", "SHORT", "Long put", False), ("TLT", "LONG", "Long calls", False)])
        self.assertTrue(all(row["currentHoldingVerified"] for row in rows))


if __name__ == "__main__":
    unittest.main()
