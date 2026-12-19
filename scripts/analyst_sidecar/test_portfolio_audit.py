"""Portfolio Audit: the status rules, and one run through the real persisted coordinator."""
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import AsyncMock

from test_portfolio_review_coordinator import analyst_app, verified_empty_portfolio, POSITION_COLUMNS
from analyst_review_sources import review_sources
from portfolio_audit import BLOCK, build_portfolio_audit, build_roth, render_portfolio_audit, roster_dates
from review_runs_v2 import ReviewCoordinatorV2, ReviewRunV2Store, public_review_run

AS_OF = "2026-11-27T18:05:00Z"
DAY = "2026-11-27"


def holding(ticker, side, weight, evidence=(), **changes):
    return {"ticker": ticker, "security": f"{ticker} Inc", "heldSide": side, "weightPct": weight, "supported": True,
            "secType": "STK", "evidence": list(evidence), **changes}


def listed(product, label, side, since, confirmed, kind="source-position"):
    return {"kind": kind, "product": product, "productLabel": label, "side": side, "effect": "bullish" if side == "LONG" else "bearish",
            "date": since, "orderAt": since, "lastConfirmedAt": confirmed, "reading": f"Source {side.title()} position"}


def removed(product, label, side, day):
    return {"kind": "action", "product": product, "productLabel": label, "side": side, "effect": f"remove-{side.lower()}",
            "date": day, "orderAt": day, "lastConfirmedAt": day, "reading": f"Removed source {side.title()}"}


def signal(product, label, kind, direction, day):
    return {"kind": kind, "product": product, "productLabel": label, "direction": direction, "date": day, "lastConfirmedAt": day}


def rank(value, day):
    return {"kind": "rank", "product": "portfolio-solutions", "reading": f"Published rank {value}", "date": day}


def record(*calls, asset_class="Equity", group="Technology", region="US", beta=1.2, vol=30.0):
    field = lambda value: {"status": "available", "value": value}
    return {"identity": {"name": field("Name")},
            "classification": {"assetClass": field(asset_class), "group": field(group), "region": field(region)} if asset_class else
            {"assetClass": {"status": "unavailable", "value": None}},
            "risk": {"beta": field(beta), "sizing": {"status": "available", "asOf": "2026-11-27", "value": {"minPct": 2.5, "maxPct": 4.5}}}, "activity": {"realizedVol": field({"rv63Pct": vol})},
            "stance": {"calls": field(list(calls))}}


def call(product, action, day, standing=True, slot="real-time-alert"):
    return {"product": product, "action": action, "date": day, "standing": standing, "slot": slot}


ARCHIVE = {"publications": [{"productId": "etf-pro", "marketDate": "2026-11-22", "completeRoster": True},
                            {"productId": "etf-pro", "marketDate": "2026-11-27", "completeRoster": False},
                            {"productId": "investing-ideas", "marketDate": "2026-11-16", "completeRoster": True}]}
METRICS = {"netLiquidation": 100_000, "accountIds": ["U1"]}


def audit(holdings, records=None, archive=ARCHIVE, roth=None, **refresh):
    return build_portfolio_audit(as_of=AS_OF, metrics=METRICS, archive=archive, records=records, roth=roth, exposure=refresh.pop("exposure", None),
                                 refresh={"available": True, "holdings": holdings, "productCoverage": [], "diagnostics": {"reasons": []}, **refresh})


def by_ticker(sheet):
    return {row["ticker"]: row for row in sheet["rows"]}


class PortfolioAuditRuleTests(unittest.TestCase):
    def test_a_listing_on_the_newest_complete_list_backs_the_held_side(self):
        row = by_ticker(audit([holding("ILS", "LONG", 10.0, [listed("etf-pro", "ETF Pro", "LONG", "2026-10-22", "2026-11-22"), rank(4, DAY)])]))["ILS"]
        self.assertEqual(row["status"], "backed")
        self.assertEqual([(item["product"], item["detail"], item["date"]) for item in row["backing"]],
                         [("ETF Pro", "Long", "2026-10-22"), ("Portfolio Solutions", "#4", DAY)])
        self.assertEqual(row["lastUpdate"], DAY)

    def test_a_shut_market_sizes_a_stock_at_its_last_close_and_says_so(self):
        closed = record(call("Real-Time Alert", "COVER", "2026-11-09"))
        closed["risk"]["referencePrice"] = {"status": "available", "value": 150.0, "asOf": DAY}
        sheet = audit([holding("CHTR", "SHORT", None, quantity=-20), holding("OPT", "LONG", None, quantity=2, secType="OPT")],
                      records={"CHTR": closed, "OPT": closed})
        nlv = sheet["nlv"]
        self.assertAlmostEqual(by_ticker(sheet)["CHTR"]["weightPct"], 3000 / nlv * 100)
        self.assertAlmostEqual(sheet["headline"]["none"]["pct"], 3000 / nlv * 100)
        self.assertAlmostEqual(sheet["headline"]["none"]["sharePct"], 100.0)
        self.assertIsNone(by_ticker(sheet)["OPT"]["weightPct"])
        self.assertEqual(sheet["weightsAtClose"], DAY)
        # The last word names its product.
        self.assertEqual(by_ticker(sheet)["CHTR"]["lastUpdateBy"], {"product": "Real-Time Alert", "detail": "Cover", "date": "2026-11-09"})
        self.assertIsNone(audit([holding("ILS", "LONG", 10.0)])["weightsAtClose"])

    def test_each_row_carries_its_sizing_band_and_the_sheet_the_exposure_it_was_given(self):
        sheet = audit([holding("CHTR", "SHORT", 2.7), holding("NEW", "LONG", 1.0)], records={"CHTR": record()},
                      exposure={"rows": [{"key": "netExposure", "label": "Net", "pct": -53.0, "previousPct": -50.0, "deltaBps": -300.0}],
                                "comparison": {"status": "available", "baselineSessionDate": "2026-11-25"}, "concentrations": []})
        self.assertEqual(by_ticker(sheet)["CHTR"]["sizing"], {"minPct": 2.5, "maxPct": 4.5, "asOf": "2026-11-27"})
        self.assertIsNone(by_ticker(sheet)["NEW"].get("sizing"))
        self.assertEqual((sheet["exposure"]["rows"][0]["label"], sheet["exposure"]["comparison"]["baselineSessionDate"]), ("Net", "2026-11-25"))
        self.assertNotIn("concentrations", sheet["exposure"])
        self.assertIsNone(audit([holding("NEW", "LONG", 1.0)])["exposure"])

    def test_status_shares_are_of_gross_exposure_and_add_to_one_hundred(self):
        # A levered book: sizes add to 160% of NLV, the shares still add to 100%.
        head = audit([holding("AAA", "LONG", 120.0, [listed("etf-pro", "ETF Pro", "LONG", "2026-10-22", "2026-11-22")]),
                      holding("BBB", "SHORT", 40.0)])["headline"]
        self.assertEqual((head["backed"]["pct"], head["backed"]["sharePct"], head["none"]["sharePct"]), (120.0, 75.0, 25.0))
        self.assertIsNone(head["cash"]["sharePct"])
        # Each status splits into its long and short side; the four shares add to 100%.
        self.assertEqual((head["backed"]["long"], head["backed"]["short"]["count"]), ({"count": 1, "pct": 120.0, "sharePct": 75.0}, 0))
        self.assertEqual(head["none"]["short"], {"count": 1, "pct": 40.0, "sharePct": 25.0})
        self.assertNotIn("signal", head)

    def test_a_listing_that_dropped_off_the_newest_list_no_longer_backs(self):
        row = by_ticker(audit([holding("OLD", "SHORT", 2.0, [listed("etf-pro", "ETF Pro", "SHORT", "2026-08-01", "2026-11-08")])]))["OLD"]
        self.assertEqual((row["status"], row["backing"]), ("none", []))
        self.assertEqual(row["lastCall"], {"product": "ETF Pro", "detail": "Last listed Short", "date": "2026-11-08"})

    def test_an_add_published_after_the_newest_list_backs(self):
        row = by_ticker(audit([holding("EWQ", "SHORT", 2.7, [listed("etf-pro", "ETF Pro", "SHORT", DAY, DAY, kind="action")])]))["EWQ"]
        self.assertEqual(row["status"], "backed")

    def test_a_removal_and_a_cover_leave_the_position_unbacked_and_lead_the_sheet(self):
        sheet = audit(
            [holding("AAA", "LONG", 5.0, [listed("etf-pro", "ETF Pro", "LONG", "2026-11-04", "2026-11-22")]),
             holding("GONE", "LONG", 1.0, [removed("etf-pro", "ETF Pro", "LONG", "2026-11-13")]),
             holding("CHTR", "SHORT", 2.7)],
            records={"AAA": record(), "GONE": record(), "CHTR": record(call("Real-Time Alert", "COVER", "2026-11-09"),
                                                                     call("Real-Time Alert", "SHORT", "2026-10-30", standing=False))})
        self.assertEqual([row["ticker"] for row in sheet["rows"]], ["CHTR", "GONE", "AAA"])
        rows = by_ticker(sheet)
        self.assertEqual(rows["CHTR"]["lastCall"], {"product": "Real-Time Alert", "detail": "Cover", "date": "2026-11-09"})
        self.assertEqual(rows["GONE"]["closed"], [{"product": "ETF Pro", "detail": "Removed Long", "date": "2026-11-13"}])
        self.assertEqual((sheet["headline"]["none"]["count"], sheet["headline"]["none"]["pct"]), (2, 3.7))
        self.assertEqual(sheet["headline"]["backed"]["count"], 1)

    def test_a_product_that_lists_the_other_side_stands_against_the_position(self):
        # Two standing listings: the later one is the product's view (a short since 2026 beats a long from 2025).
        row = by_ticker(audit([holding("PALL", "LONG", 2.5, [listed("etf-pro", "ETF Pro", "LONG", "2025-10-02", "2026-11-22"),
                                                              listed("etf-pro", "ETF Pro", "SHORT", "2026-09-21", "2026-11-22")])]))["PALL"]
        self.assertEqual((row["status"], row["against"]), ("none", [{"product": "ETF Pro", "detail": "Short", "date": "2026-09-21"}]))

    def test_alert_and_signal_strength_calls_come_from_the_stance_book(self):
        records = {"RVLV": record(call("Real-Time Alert", "SHORT", "2026-11-24")),
                   "COST": record(call("Signal Strength", "LONG", "2026-10-08", slot="signal-strength:long"),
                                  call("Real-Time Alert", "SELL SOME", "2026-10-29", standing=False)),
                   "XLV": record(call("Real-Time Alert", "SELL", "2026-11-23")),
                   "FXC": record(call("Real-Time Alert", "LONG", "2026-11-26"))}
        rows = by_ticker(audit([holding("RVLV", "SHORT", 2.0), holding("COST", "LONG", 2.3),
                                holding("XLV", "LONG", 2.4, [listed("etf-pro", "ETF Pro", "LONG", "2025-10-14", "2026-11-22")]),
                                holding("FXC", "SHORT", 2.7)], records=records))
        self.assertEqual(rows["RVLV"]["backing"], [{"product": "Real-Time Alert", "detail": "Short", "date": "2026-11-24"}])
        self.assertEqual((rows["COST"]["status"], rows["COST"]["backing"][0]["product"]), ("backed", "Signal Strength"))
        # A full alert sell ends that product's view; ETF Pro still lists the long.
        self.assertEqual((rows["XLV"]["status"], rows["XLV"]["closed"]), ("backed", [{"product": "Real-Time Alert", "detail": "Sell", "date": "2026-11-23"}]))
        self.assertEqual((rows["FXC"]["status"], rows["FXC"]["against"][0]["detail"]), ("none", "Long"))

    def test_a_trade_or_trend_alone_never_backs_a_position(self):
        rows = by_ticker(audit([
            holding("NEW", "SHORT", 1.0, [signal("the-call", "The Call", "trend", "BEARISH", "2026-11-20")]),
            holding("AGED", "SHORT", 1.0, [signal("the-call", "The Call", "trend", "BEARISH", "2026-09-17")]),
            holding("MGM", "SHORT", 1.8, [signal("the-call", "The Call", "trade", "BULLISH", "2026-11-05")])]))
        self.assertEqual((rows["NEW"]["status"], rows["NEW"]["signals"][0]["detail"]), ("none", "Bearish Trend"))
        self.assertEqual(rows["AGED"]["status"], "none")
        self.assertEqual((rows["MGM"]["status"], rows["MGM"]["against"][0]["detail"]), ("none", "Bullish Trade"))

    def test_cash_is_always_supported_and_uncovered_instruments_are_set_apart(self):
        sheet = audit([holding("TBIL", "LONG", 18.2), holding("SPY 261218C", "LONG", 0.2, supported=False, secType="OPT")])
        self.assertEqual([row["status"] for row in sheet["rows"]], ["backed", "not-covered"])
        self.assertEqual(sheet["rows"][0]["backing"], [{"product": "Cash", "detail": "", "date": None}])
        self.assertEqual(sheet["headline"]["backed"]["long"]["count"], 1)
        # An event contract is a prediction-market holding and is left off the sheet altogether.
        held = audit([holding("TBIL", "LONG", 18.2), holding("KXCPIYOY", "LONG", 0.2, supported=False, secType="OPT"),
                      holding("KXBTC", "LONG", 0.1, supported=False, category="event_contract")])
        self.assertEqual([row["ticker"] for row in held["rows"]], ["TBIL"])
        self.assertEqual(sheet["headline"]["none"]["count"], 0)

    def test_an_option_is_named_on_the_side_it_bets_on_without_share_limits(self):
        puts = {"supported": False, "secType": "OPT", "category": "other"}
        sheet = audit([holding("QQQ", "SHORT", 1.5), holding("QQQ", "SHORT", 5.6, option={"label": "Long puts", "side": "SHORT", "contracts": 4}, **puts),
                       holding("NVDA", "SHORT", 0.5, option={"label": "Long put", "side": "SHORT", "contracts": 1}, **puts)],
                      records={"QQQ": record(), "NVDA": record()})
        stock, *options = sheet["rows"]
        self.assertEqual((stock["status"], stock["side"], stock["sizing"]["maxPct"], "option" in stock), ("none", "short", 4.5, False))
        self.assertEqual([(row["ticker"], row["side"], row["status"], row["option"], row["sizing"]) for row in options], [
            ("QQQ", "short", "not-covered", "Long puts", None), ("NVDA", "short", "not-covered", "Long put", None)])

    def test_labels_roll_up_by_asset_class_with_unlabelled_named(self):
        sheet = audit([holding("AAA", "LONG", 5.0), holding("BBB", "SHORT", 3.0), holding("NEW", "SHORT", 2.0)],
                      records={"AAA": record(asset_class="Fixed income", group="Rates"), "BBB": record(), "NEW": record(asset_class=None)})
        self.assertEqual([(row["label"], row["count"], row["longPct"], row["shortPct"]) for row in sheet["rollup"]],
                         [("Fixed income", 1, 5.0, 0.0), ("Equity", 1, 0.0, 3.0), ("Unlabelled", 1, 0.0, 2.0)])
        self.assertEqual(sheet["headline"]["unlabelled"], 1)
        self.assertEqual((by_ticker(sheet)["AAA"]["beta"], by_ticker(sheet)["AAA"]["volPct"]), (1.2, 30.0))

    def test_missing_inputs_are_named_not_guessed(self):
        sheet = audit([holding("AAA", "LONG", 5.0)])
        self.assertIn("Labels, beta and volatility were unavailable", " ".join(sheet["notes"]))
        self.assertIn("The Roth IRA statement was unavailable.", sheet["notes"])
        self.assertIsNone(by_ticker(sheet)["AAA"]["assetClass"])

    def test_roster_dates_ignore_action_emails(self):
        self.assertEqual(roster_dates(ARCHIVE), {"etf-pro": "2026-11-22", "investing-ideas": "2026-11-16"})

    def test_the_roth_is_matched_to_the_one_list_it_follows(self):
        roth = build_roth(
            {"account": "Roth IRA", "asOf": "2026-11-26", "positions": [
                {"symbol": "CLOX", "quantity": 200, "marketValue": 5000.0}, {"symbol": "TBIL", "quantity": 100, "marketValue": 3000.0},
                {"symbol": "GII", "quantity": 10, "marketValue": 2000.0}]},
            {"date": "2026-11-23", "rows": [{"ticker": "CLOX", "side": "Long", "dateAdded": "2026-10-02"},
                                             {"ticker": "UUP", "side": "Long", "dateAdded": "2026-10-30"}]})
        self.assertEqual([(row["ticker"], row["status"], row["weightPct"]) for row in roth["rows"]],
                         [("GII", "none", 20.0), ("CLOX", "backed", 50.0), ("TBIL", "cash", 30.0)])
        self.assertEqual([row["ticker"] for row in roth["notHeld"]], ["UUP"])
        self.assertIsNone(build_roth({"asOf": "2026-11-26", "positions": []}, None))

    def test_the_report_names_the_unbacked_positions_and_carries_the_block(self):
        sheet = audit([holding("CHTR", "SHORT", 2.7)], records={"CHTR": record()})
        report = render_portfolio_audit([{"id": "portfolio-audit", "sheet": sheet}])
        self.assertIn("Unsupported: CHTR.", report)
        self.assertEqual(json.loads(report.split(f"```{BLOCK}\n", 1)[1].split("\n```", 1)[0])["rows"][0]["ticker"], "CHTR")


COLUMNS = [*POSITION_COLUMNS, *(name for name in ("secType", "securityName") if name not in POSITION_COLUMNS)]


def portfolio():
    value = verified_empty_portfolio()
    value["asOf"] = AS_OF
    rows = [{"account": "U1", "symbol": "AAA", "contract": "AAA", "conId": 1, "category": "other", "secType": "STK",
             "quantity": 150, "valuationPrice": 55.0, "marketValue": 8250.0, "markState": "live", "currency": "USD"},
            {"account": "U1", "symbol": "BBB", "contract": "BBB", "conId": 2, "category": "other", "secType": "STK",
             "quantity": -100, "valuationPrice": 18.0, "marketValue": -1800.0, "markState": "live", "currency": "USD"}]
    value["data"]["positionTable"] = {"columns": COLUMNS, "rows": [[row.get(key) for key in COLUMNS] for row in rows], "rowCount": 2}
    value["data"]["accounts"] = ["U1"]
    value["data"]["accountSummaries"] = [{"account": "U1", "summary": {"NetLiquidation": {"value": 100_000}, "TotalCashValue": 93_550.0}}]
    return value


def sources(**changes):
    values = dict(
        portfolio_context=AsyncMock(return_value=portfolio()),
        project_portfolio_context=analyst_app.project_portfolio_context,
        market_date=lambda: DAY,
        security_intelligence_symbols=AsyncMock(return_value={"schemaVersion": 2, "marketDate": DAY, "generatedAt": AS_OF, "bySymbol": {}}),
        refresh_research=AsyncMock(return_value={"schemaVersion": 1, "scope": "available-source-archive", "scanComplete": True,
                                                 "asOf": AS_OF, "bySymbol": {}, "publications": []}),
        research_coverage=lambda: {},
        security_records=AsyncMock(return_value={"asOf": AS_OF, "rows": {
            "AAA": record(call("Real-Time Alert", "LONG", "2026-11-20")), "BBB": record(call("Real-Time Alert", "COVER", "2026-11-09"))}}),
        roth_book=AsyncMock(return_value={"asOf": "2026-11-26", "book": {"account": "Roth IRA", "asOf": "2026-11-26",
            "positions": [{"symbol": "CLOX", "quantity": 200, "marketValue": 5000.0}]},
            "published": {"date": "2026-11-23", "rows": [{"ticker": "CLOX", "side": "Long", "dateAdded": "2026-10-02"}]}}),
    )
    values.update(changes)
    return analyst_app.PortfolioAuditSources(**values)


class PortfolioAuditCaptureTests(unittest.IsolatedAsyncioTestCase):
    async def asyncSetUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="portfolio-audit-capture-")
        self.store = ReviewRunV2Store(Path(self.temp.name) / "reviews.sqlite3")
        self.addCleanup(self.temp.cleanup)

    async def run_review(self, review_sources_value):
        async def handler(context):
            return await analyst_app._portfolio_audit_v2_handler(context, sources=review_sources_value)

        coordinator = ReviewCoordinatorV2(self.store, {"portfolio-audit": handler})
        self.requests = getattr(self, "requests", 0) + 1
        chat = f"audit-chat-{self.requests}"
        run = await coordinator.start(review_kind="portfolio-audit", conversation_id=chat, session_id=chat,
                                      request_id=f"audit-request-{self.requests}")
        await coordinator.tasks[run["runId"]]
        return self.store.get(run["runId"])

    @staticmethod
    def sheet(run):
        return next(section for section in run["sections"] if section["id"] == "portfolio-audit")["sheet"]

    async def test_a_full_capture_audits_the_verified_book(self):
        run = await self.run_review(sources())
        self.assertEqual((run["state"], run["outcome"]), ("succeeded", "ready"), run.get("errorMessage"))
        sheet = self.sheet(run)
        self.assertEqual([(row["ticker"], row["status"]) for row in sheet["rows"]], [("BBB", "none"), ("AAA", "backed")])
        self.assertAlmostEqual(by_ticker(sheet)["AAA"]["weightPct"], 8.25)
        self.assertEqual(sheet["nlv"], 100_000)
        self.assertEqual(sheet["roth"]["rows"][0]["status"], "backed")
        report = public_review_run(run)["reportMarkdown"]
        self.assertEqual(json.loads(report.split(f"```{BLOCK}\n", 1)[1].split("\n```", 1)[0])["headline"]["none"]["count"], 1)

    async def test_sources_rows_follow_the_captured_checkpoints(self):
        run = await self.run_review(sources(roth_book=AsyncMock(side_effect=RuntimeError("down"))))
        items = {item["id"]: item["status"] for item in review_sources(run, self.store)["items"]}
        self.assertEqual({key: items[key] for key in ("portfolio", "portfolioRefreshResearch", "heldResearchEvents", "securityRecords", "rothBook")},
                         {"portfolio": "ready", "portfolioRefreshResearch": "ready", "heldResearchEvents": "ready",
                          "securityRecords": "ready", "rothBook": "unavailable"})
        self.assertEqual(run["outcome"], "partial")
        self.assertIn("The Roth IRA statement was unavailable.", self.sheet(run)["notes"])

    async def test_no_product_research_fails_the_run_instead_of_calling_everything_unbacked(self):
        run = await self.run_review(sources(security_intelligence_symbols=AsyncMock(side_effect=RuntimeError("down")),
                                            refresh_research=AsyncMock(side_effect=RuntimeError("down"))))
        self.assertEqual((run["state"], run["errorCode"]), ("failed", "PORTFOLIO_RESEARCH_UNAVAILABLE"))

    async def test_unverified_holdings_fail_the_run(self):
        stale = portfolio()
        stale["liveVerified"] = False
        run = await self.run_review(sources(portfolio_context=AsyncMock(return_value=stale)))
        self.assertEqual((run["state"], run["errorCode"]), ("failed", "LIVE_PORTFOLIO_UNAVAILABLE"))


if __name__ == "__main__":
    unittest.main()
