import asyncio
import sys
import unittest
from datetime import date, datetime, timezone
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import option_chain
from option_chain import (
    is_monthly, nearest_strikes, option_quote, pick_chain, pick_terms, read_option_board, underlying_price,
)

TODAY = date(2026, 12, 10)


def picked(listed):
    return [(term["id"], term["expiry"], term["daysToExpiry"]) for term in pick_terms(listed, TODAY)]


class ExpiryTests(unittest.TestCase):
    def test_three_expiries_three_weeks_three_months_and_a_monthly_between(self):
        listed = ["20261211", "20261218", "20261231", "20270108", "20270115", "20270129", "20270219", "20270319", "20270416"]
        # The weekly three weeks out; the monthly nearest three months; between them the monthly nearest the midpoint.
        self.assertEqual(picked(listed), [("short", "2026-12-31", 21), ("mid", "2027-02-19", 71), ("long", "2027-03-19", 99)])
        terms = pick_terms(listed, TODAY)
        self.assertEqual([term["monthly"] for term in terms], [False, True, True])
        self.assertEqual([term["targetDays"] for term in terms], [21, 60, 91])
        self.assertTrue(is_monthly(date(2027, 1, 15)))
        self.assertFalse(is_monthly(date(2027, 1, 8)))

    def test_a_monthly_only_chain_leaves_the_middle_empty_rather_than_repeat_an_expiry(self):
        # Eight days is not three weeks: the short line moves out to the next monthly.
        self.assertEqual(picked(["20261218", "20270115", "20270319"]),
                         [("short", "2027-01-15", 36), ("mid", None, None), ("long", "2027-03-19", 99)])
        self.assertEqual(picked(["20261218", "20270115", "20270219"]),
                         [("short", "2027-01-15", 36), ("mid", None, None), ("long", "2027-02-19", 71)])

    def test_nothing_in_reach_is_empty_not_stretched(self):
        self.assertEqual(picked(["20261214", "20271217"]), [("short", None, None), ("mid", None, None), ("long", None, None)])
        self.assertEqual(picked(["20261201", "bad"]), [("short", None, None), ("mid", None, None), ("long", None, None)])
        # Only weeklies between: the nearest one to the midpoint stands in.
        self.assertEqual(picked(["20261231", "20270122", "20270319"])[1], ("mid", "2027-01-22", 43))


class StrikeAndChainTests(unittest.TestCase):
    def test_strikes_come_nearest_first_with_the_lower_one_on_a_tie(self):
        self.assertEqual(nearest_strikes([80, 81, 81.5, 82, 90], 81.45, 3), [81.5, 81, 82])
        self.assertEqual(nearest_strikes([80, 82], 81, 2), [80, 82])

    def test_chain_prefers_the_symbols_own_smart_listing(self):
        chain = lambda exchange, cls, mult="100": SimpleNamespace(
            exchange=exchange, tradingClass=cls, multiplier=mult, expirations={"20270115"}, strikes={81.0})
        chains = [chain("AMEX", "TLT"), chain("SMART", "TLT"), chain("SMART", "2TLT", "10")]
        self.assertEqual(pick_chain(chains, "TLT").exchange, "SMART")
        self.assertEqual(pick_chain([chain("AMEX", "TLT")], "TLT").exchange, "AMEX")
        self.assertIsNone(pick_chain([chain("SMART", "TLT", "10")], "TLT"))


class QuoteTests(unittest.TestCase):
    def test_underlying_price_prefers_last_then_mid_then_close(self):
        self.assertEqual(underlying_price({"last": 81.45, "bid": 81.4, "ask": 81.5, "close": 81})["basis"], "last")
        mid = underlying_price({"last": None, "bid": 91.5, "ask": 91.51, "close": 91})
        self.assertEqual((round(mid["value"], 3), mid["basis"]), (91.505, "mid"))
        self.assertEqual(underlying_price({"close": 8.62})["basis"], "close")
        self.assertIsNone(underlying_price({})["value"])
        # An after-hours quote dollars wide has no usable middle: the latest daily close stands in, then IBKR's prior close.
        wide = {"bid": 29.0, "ask": 35.59, "close": 30.1}
        self.assertEqual([(price["value"], price["basis"]) for price in (underlying_price(wide, 30.19), underlying_price(wide))],
                         [(30.19, "close"), (30.1, "close")])

    def test_option_quote_keeps_missing_sides_empty_and_reads_model_volatility(self):
        contract = SimpleNamespace(right="C", strike=81.0, lastTradeDateOrContractMonth="20270115", conId=7, localSymbol="TLT C")
        ticker = SimpleNamespace(bid=float("nan"), ask=-1.0, last=1.4, marketDataType=1,
                                 modelGreeks=SimpleNamespace(impliedVol=0.1095, delta=0.55), bidGreeks=None, askGreeks=None,
                                 time=datetime(2026, 12, 10, 18, 54, tzinfo=timezone.utc))
        quote = option_quote(ticker, contract)
        self.assertIsNone(quote["bid"])
        self.assertIsNone(quote["ask"])
        self.assertEqual((quote["impliedVol"], quote["impliedVolSource"], quote["delta"], quote["dataType"]),
                         (0.1095, "model", 0.55, "live"))

    def test_option_quote_averages_bid_and_ask_volatility_without_a_model_value(self):
        contract = SimpleNamespace(right="P", strike=8.0, lastTradeDateOrContractMonth="20270115", conId=8, localSymbol="BSOL P")
        ticker = SimpleNamespace(bid=0.65, ask=0.75, last=None, marketDataType=3, modelGreeks=None, time=None,
                                 bidGreeks=SimpleNamespace(impliedVol=0.7), askGreeks=SimpleNamespace(impliedVol=0.9))
        quote = option_quote(ticker, contract)
        self.assertEqual((round(quote["impliedVol"], 3), quote["impliedVolSource"], quote["dataType"]), (0.8, "bid-ask", "delayed"))


class FakeManager:
    """The broker boundary read_symbol uses, with a chain whose nearest strike belongs to a weekly only."""

    def __init__(self, *, listed_strikes=(81.0,), chains=None):
        self.listed = set(listed_strikes)
        self.qualified = []
        chain = SimpleNamespace(exchange="SMART", tradingClass="TLT", multiplier="100",
                                expirations={"20261218", "20261231", "20270115", "20270219", "20270319"},
                                strikes={80.0, 81.0, 81.5, 82.0})
        outer = self

        class Broker:
            async def reqSecDefOptParamsAsync(self, *_args):
                return [chain] if chains is None else chains

            async def reqHistoricalDataAsync(self, _contract, _end, _duration, _bar, what, _rth, formatDate=1):
                closes = [100 * (1.01 if index % 2 else 1.0) for index in range(120)]
                values = closes if what == "ADJUSTED_LAST" else [0.12] * 120
                return [SimpleNamespace(date=f"D{index:04d}", close=value) for index, value in enumerate(values)]

        self.ib = Broker()
        self.released = 0
        self._outer = outer

    async def _identify_contract(self, contract, _label):
        if contract.symbol == "NOPE":
            return None, "Could not qualify NOPE"
        contract.conId = 15547841
        return contract, None

    async def _capture_broker_snapshot(self, _cid, _contract, _timeout):
        return {"last": 81.45, "bid": None, "ask": None, "close": 81.07, "dataType": "live", "timestamp": "2026-12-10T18:53:00+00:00"}

    async def _qualify_contract(self, contract, _label):
        self.qualified.append((contract.lastTradeDateOrContractMonth, contract.strike, contract.right))
        if contract.strike not in self.listed:
            return None, "Could not qualify"
        contract.conId = int(contract.strike * 10) + (1 if contract.right == "C" else 2)
        return contract, None

    async def _broker_snapshot_turn(self):
        return None

    def _open_broker_snapshot(self, contract):
        call = contract.right == "C"
        ticker = SimpleNamespace(bid=1.38 if call else 0.89, ask=1.4 if call else 0.91, last=None, marketDataType=1, time=None,
                                 modelGreeks=SimpleNamespace(impliedVol=0.1095, delta=0.55 if call else -0.45),
                                 bidGreeks=None, askGreeks=None)
        return ticker, 1, None

    def _release_broker_snapshot(self, *_args):
        self.released += 1


class BoardTests(unittest.TestCase):
    def setUp(self):
        for name in ("_cache", "_tried", "_loading"):
            option_chain.read_history.__globals__[name].clear()

    def test_board_reads_three_expiries_and_skips_a_strike_an_expiry_does_not_list(self):
        manager = FakeManager()
        board = asyncio.run(read_option_board(manager, ["tlt"], today=TODAY))
        row = board["rows"][0]
        self.assertEqual((row["symbol"], row["status"], row["reason"]), ("TLT", "ready", None))
        self.assertEqual([(term["id"], term["status"], term["expiry"], term["daysToExpiry"], term["monthly"], term["strike"])
                          for term in row["terms"]],
                         [("short", "ready", "2026-12-31", 21, False, 81.0), ("mid", "ready", "2027-02-19", 71, True, 81.0),
                          ("long", "ready", "2027-03-19", 99, True, 81.0)])
        short = row["terms"][0]
        self.assertEqual((short["call"]["bid"], short["call"]["ask"], short["put"]["ask"]), (1.38, 1.4, 0.91))
        self.assertEqual(row["underlying"]["value"], 81.45)
        self.assertEqual(board["termIds"], ["short", "mid", "long"])
        # The underlying's 30-day reading, and each expiry's realized volatility over the trading days it has left.
        self.assertEqual((row["volatility"]["windowDays"], row["volatility"]["observations"], row["volatility"]["impliedVol"]), (21, 99, 0.12))
        self.assertNotIn("returns", row["volatility"])
        self.assertEqual([term["realizedDays"] for term in row["terms"]], [14, 49, 68])
        self.assertTrue(all(term["realizedVol"] > 0 for term in row["terms"]))
        # 81.5 is nearest but not listed: tried first for each expiry, then 81 for both rights.
        self.assertEqual([step[1:] for step in manager.qualified if step[0] == "20270219"], [(81.5, "C"), (81.0, "C"), (81.0, "P")])
        # Nine for the pairs, and one 80 put asked about as the three-week lower strike.
        self.assertEqual(len(manager.qualified), 10)
        self.assertEqual(manager.released, 6)
        # The day's contracts are remembered: a second read asks only for quotes.
        asyncio.run(read_option_board(manager, ["TLT"], today=TODAY))
        self.assertEqual((len(manager.qualified), manager.released), (10, 12))

    def wing_manager(self, **changes):
        chain = SimpleNamespace(exchange="SMART", tradingClass="TLT", multiplier="100", expirations={"20261231", "20270219", "20270319"},
                                strikes={74.0, 76.0, 79.0, 80.0, 81.0, 83.0, 84.0, 86.0, 88.0})
        return FakeManager(chains=[chain], listed_strikes=changes.pop("listed", chain.strikes))

    def test_the_outer_strikes_sit_about_one_implied_move_from_the_price(self):
        row = asyncio.run(read_option_board(self.wing_manager(), ["TLT"], today=TODAY))["rows"][0]
        # 81.45 at 10.95% moves 2.14 in 21 days, 3.93 in 71 and 4.64 in 99.
        self.assertEqual([(round(term["wings"]["impliedMove"], 2), term["wings"]["lowerPut"]["strike"], term["wings"]["upperCall"]["strike"])
                          for term in row["terms"]], [(2.14, 79.0, 84.0), (3.93, 79.0, 86.0), (4.64, 76.0, 86.0)])
        short = row["terms"][0]["wings"]
        self.assertEqual((short["lowerPut"]["right"], short["upperCall"]["right"], short["reason"]), ("P", "C", None))

    def test_an_outer_strike_the_expiry_does_not_list_is_passed_over_and_none_in_reach_is_empty(self):
        row = asyncio.run(read_option_board(self.wing_manager(listed={81.0, 80.0, 86.0}), ["TLT"], today=TODAY))["rows"][0]
        short = row["terms"][0]
        self.assertEqual((short["wings"]["lowerPut"]["strike"], short["wings"]["upperCall"]), (80.0, None))
        self.assertEqual(short["wings"]["reason"], "No listed strike about one implied move away")
        self.assertEqual((row["status"], short["status"]), ("ready", "ready"))
        self.assertEqual(option_chain.wing_strikes([80, 81, 81.5, 82], 81.45, 0.2, 81.5, "P"), [])

    def test_the_outer_strikes_never_cost_the_pair_at_the_price(self):
        with patch.object(option_chain, "WINGS_BUDGET_SEC", 0.0):
            late = asyncio.run(read_option_board(self.wing_manager(), ["TLT"], today=TODAY))["rows"][0]
        self.assertEqual((late["status"], late["terms"][0]["call"]["ask"], late["terms"][0]["wings"]["lowerPut"]), ("ready", 1.4, None))
        self.assertEqual(late["terms"][0]["wings"]["reason"], "Out of time for the outer strikes")
        manager = self.wing_manager()
        original = manager._qualify_contract

        async def hang(contract, label):
            if contract.strike != 81.0:
                await asyncio.sleep(5)
            return await original(contract, label)

        manager._qualify_contract = hang
        with patch.object(option_chain, "WINGS_BUDGET_SEC", 0.2):
            slow = asyncio.run(read_option_board(manager, ["TLT"], today=TODAY))["rows"][0]
        self.assertEqual((slow["status"], slow["terms"][0]["wings"]["reason"]), ("ready", "Out of time for the outer strikes"))

    def test_an_expiry_with_no_listed_strike_is_unavailable_beside_the_quoted_ones(self):
        manager = FakeManager()
        original = manager._qualify_contract

        async def qualify(contract, label):
            if contract.lastTradeDateOrContractMonth == "20270219":
                return None, "Could not qualify"
            return await original(contract, label)

        manager._qualify_contract = qualify
        row = asyncio.run(read_option_board(manager, ["TLT"], today=TODAY))["rows"][0]
        self.assertEqual((row["status"], [term["status"] for term in row["terms"]]), ("partial", ["ready", "unavailable", "ready"]))
        self.assertEqual(row["terms"][1]["reason"], "No listed strike near the price for this expiry")
        self.assertIsNone(row["terms"][1]["call"])

    def test_a_shut_market_shows_the_last_session_closing_quote(self):
        manager = FakeManager()
        manager._open_broker_snapshot = lambda contract: (SimpleNamespace(bid=-1.0, ask=-1.0, last=None, marketDataType=1, time=None,
            modelGreeks=SimpleNamespace(impliedVol=0.11, delta=0.5), bidGreeks=None, askGreeks=None), 1, None)
        asked, released = [], []

        class Closing:
            def cancelMktData(self, contract):
                released.append(contract)

            def reqMktData(self, contract, ticks, snapshot, regulatory):
                asked.append((contract.right, snapshot))
                bid, ask = (0.96, 0.98) if contract.right == "C" else (float("nan"), -1.0)
                return SimpleNamespace(bid=bid, ask=ask, last=None, marketDataType=2, time=None, modelGreeks=SimpleNamespace(impliedVol=0.12, delta=0.5), bidGreeks=None, askGreeks=None)

        with patch.object(option_chain, "options_session", return_value=False), patch.object(option_chain, "CLOSING_QUOTE_TIMEOUT_SEC", 0.01):
            short = asyncio.run(read_option_board(manager, ["TLT"], today=TODAY, closing_session=Closing()))["rows"][0]["terms"][0]
            without = asyncio.run(read_option_board(manager, ["TLT"], today=TODAY))["rows"][0]["terms"][0]
        self.assertEqual((asked.count(("C", True)), len(released)), (3, 6))
        self.assertEqual((short["call"]["bid"], short["call"]["ask"], short["call"]["dataType"], short["call"]["asOf"], short["call"]["impliedVol"]),
                         (0.96, 0.98, "closing", None, 0.12))
        # A side IBKR never quoted stays empty, as does every side without the closing connection.
        self.assertEqual((short["put"]["bid"], short["put"]["ask"], short["status"]), (None, None, "partial"))
        self.assertIsNone(without["call"]["ask"])

    def test_options_hours(self):
        at = lambda hour, minute, day=10: datetime(2026, 12, day, hour, minute, tzinfo=timezone.utc)
        self.assertEqual([option_chain.options_session(moment) for moment in (at(14, 29), at(14, 30), at(21, 14), at(21, 15), at(16, 0, 12))],
                         [False, True, True, False, False])

    def test_unknown_symbol_and_missing_chain_report_their_reason_without_failing_the_board(self):
        board = asyncio.run(read_option_board(FakeManager(), ["NOPE"], today=TODAY))
        self.assertEqual((board["rows"][0]["status"], board["rows"][0]["reason"]), ("unavailable", "Could not qualify NOPE"))
        board = asyncio.run(read_option_board(FakeManager(chains=[]), ["TLT"], today=TODAY))
        self.assertEqual((board["rows"][0]["status"], board["rows"][0]["reason"]), ("no-options", "No IBKR option chain"))
        self.assertEqual(board["rows"][0]["terms"], [])

    def test_board_caps_the_symbol_list(self):
        self.assertEqual(option_chain.MAX_SYMBOLS, 80)
        board = asyncio.run(read_option_board(FakeManager(), [f"S{index}" for index in range(90)], today=TODAY))
        self.assertEqual(len(board["rows"]), 80)


if __name__ == "__main__":
    unittest.main()
