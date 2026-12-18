import copy
from datetime import datetime, timezone
import unittest

from inbox_holdings import current_holding_weights, session_close_marks


NOW = datetime(2026, 9, 15, 17, 0, tzinfo=timezone.utc)
OBSERVED = "2026-09-15T16:59:50Z"


def portfolio():
    return {"liveVerified": True, "freshness": "live", "provider": "ibkr", "asOf": OBSERVED, "data": {
        "accounts": ["U1"],
        "accountSummaries": [{"account": "U1", "observedAt": OBSERVED,
            "summary": {"NetLiquidation": {"value": "100000", "currency": "USD"}}}],
        "positions": [{"account": "U1", "symbol": "WING", "quantity": -10,
            "instrumentCategory": "other", "marketValue": -2500, "currency": "USD",
            "currentValuesLiveVerified": True, "valuationBasis": "live_ibkr",
            "portfolioWeightVerified": True,
            "valuationSource": "ibkr_broker_snapshot", "quoteObservedAt": "2026-09-15T16:59:45Z"}],
    }}


class InboxHoldingsTests(unittest.TestCase):
    def test_short_and_long_weights_are_absolute_and_keep_oldest_provider_observation(self):
        source = portfolio()
        row = current_holding_weights(source, NOW)[0]
        self.assertEqual(row["heldSide"], "SHORT")
        self.assertEqual(row["currentHolding"], {
            "weightPct": 2.5, "source": "ibkr", "basis": "absolute_market_value_over_net_liquidation",
            "asOf": "2026-09-15T16:59:45Z", "currency": "USD",
        })
        source["data"]["positions"][0].update(quantity=10, marketValue=2500)
        self.assertEqual(current_holding_weights(source, NOW)[0]["currentHolding"]["weightPct"], 2.5)

    def test_all_accounts_contribute_nlv_and_same_holding_values(self):
        source = portfolio()
        source["data"]["accounts"].append("U2")
        source["data"]["accountSummaries"].append({"account": "U2", "observedAt": OBSERVED,
            "summary": {"NetLiquidation": {"value": 100000, "currency": "USD"}}})
        second = {**source["data"]["positions"][0], "account": "U2", "quantity": -6, "marketValue": -1500}
        source["data"]["positions"].append(second)
        row = current_holding_weights(source, NOW)[0]
        self.assertEqual(row["quantity"], -16)
        self.assertEqual(row["currentHolding"]["weightPct"], 2)
        source["data"]["accountSummaries"].pop()
        self.assertEqual(current_holding_weights(source, NOW), [])

    def test_native_account_summary_scalar_keeps_explicit_broker_currency(self):
        source = portfolio()
        source["data"]["accountSummaries"][0]["summary"] = {"NetLiquidation": 100000, "currency": "USD"}
        self.assertEqual(current_holding_weights(source, NOW)[0]["currentHolding"]["weightPct"], 2.5)

    def test_offline_stale_cache_seed_mock_and_unverified_source_omit_weights(self):
        for change in [{"liveVerified": False}, {"status": "offline"}, {"freshness": "cache-only"},
                       {"stale": True}, {"from_cache": True}, {"seeded": True}, {"mock": True},
                       {"provider": "mock"}, {"asOf": "2026-09-15T16:58:59Z"}]:
            with self.subTest(change=change):
                self.assertEqual(current_holding_weights({**portfolio(), **change}, NOW), [])

    def test_missing_mark_or_currency_mismatch_never_falls_back_to_cost_or_saved_weight(self):
        for change in [{"currentValuesLiveVerified": False}, {"portfolioWeightVerified": False}, {"marketValue": None}, {"currency": "EUR"},
                       {"stale": True}, {"fromCache": True}, {"seeded": True}, {"mock": True},
                       {"valuationBasis": "cost_basis"},
                       {"quoteObservedAt": "2026-09-15T16:58:59Z"}, {"quoteObservedAt": None}]:
            with self.subTest(change=change):
                source = portfolio()
                source["data"]["positions"][0].update(change, costBasis=2500, weightPct=2.5)
                self.assertIsNone(current_holding_weights(source, NOW)[0]["currentHolding"])

    def test_an_option_is_never_weighed_as_its_stock_nor_withholds_the_stock_weight(self):
        # IBKR lists a held option without its exchange, so its category can read "other".
        for change in [{"instrumentCategory": "listed_option"}, {"secType": "OPT"}]:
            with self.subTest(change=change):
                source = portfolio()
                stock = source["data"]["positions"][0]
                option = {**stock, "quantity": -1, "marketValue": None, **change}
                source["data"]["positions"].append(option)
                rows = current_holding_weights(source, NOW)
                self.assertEqual([(row["quantity"], row["currentHolding"]["weightPct"]) for row in rows], [(-10, 2.5)])
                source["data"]["positions"] = [option]
                self.assertEqual(current_holding_weights(source, NOW), [])

    def test_summary_requires_value_currency_freshness_and_complete_account_coverage(self):
        for change in [{"observedAt": None}, {"observedAt": "2026-09-15T16:58:59Z"}, {"from_cache": True},
                       {"summary": {"NetLiquidation": {"value": 100000}}},
                       {"summary": {"NetLiquidation": {"value": 100000, "currency": "BASE"}}},
                       {"summary": {"NetLiquidation": {"value": 0, "currency": "USD"}}}]:
            with self.subTest(change=change):
                source = copy.deepcopy(portfolio())
                source["data"]["accountSummaries"][0].update(change)
                self.assertEqual(current_holding_weights(source, NOW), [])


# Saturday 2026-10-31 10:47 ET: the book is frozen at Friday's close.
WEEKEND = datetime(2026, 10, 31, 14, 47, tzinfo=timezone.utc)
WEEKEND_OBSERVED = "2026-10-31T14:46:50Z"


def unquoted_weekend_book():
    """UNH held long, its live quote timed out; NLV is the broker's own."""
    source = portfolio()
    source["asOf"] = WEEKEND_OBSERVED
    source["data"]["accountSummaries"][0]["observedAt"] = WEEKEND_OBSERVED
    source["data"]["positions"] = [{"account": "U1", "symbol": "UNH", "conId": 13272, "quantity": 12,
        "instrumentCategory": "other", "marketValue": None, "currency": "USD",
        "currentValuesLiveVerified": False, "valuationBasis": "unavailable", "portfolioWeightVerified": False,
        "valuationSource": None, "quoteObservedAt": None}]
    return source


def reference_marks(**change):
    mark = {"account": "U1", "conId": 13272, "symbol": "UNH", "position": 12.0, "referenceClose": 406.97,
            "referenceCloseSource": "ibkr_historical_daily_close", "referenceCloseSessionDate": "2026-10-30",
            **change.pop("mark", {})}
    return {"ok": True, "connected": True, "source": "ibkr_portfolio_reference_marks", "account": "U1",
            "observed_at": WEEKEND_OBSERVED, "marks": [mark], **change}


class SessionCloseWeightTests(unittest.TestCase):
    def test_unquoted_position_is_weighted_at_the_official_close_while_the_book_is_frozen(self):
        closes = session_close_marks(reference_marks(), ["U1"], WEEKEND)
        row = current_holding_weights(unquoted_weekend_book(), WEEKEND, closes)[0]
        self.assertAlmostEqual(row["currentHolding"]["weightPct"], 12 * 406.97 / 100000 * 100)
        self.assertEqual(row["currentHolding"]["closeSession"], "2026-10-30")
        self.assertEqual(row["currentHolding"]["asOf"], "2026-10-31T14:46:50Z")
        self.assertIsNone(current_holding_weights(unquoted_weekend_book(), WEEKEND)[0]["currentHolding"])

    def test_a_close_is_never_used_while_the_session_can_trade(self):
        # Monday 10:00 ET (open) and 05:00 ET (pre-market): holdings and prices can move.
        for now in [datetime(2026, 11, 2, 15, 0, tzinfo=timezone.utc), datetime(2026, 11, 2, 10, 0, tzinfo=timezone.utc)]:
            with self.subTest(now=now):
                self.assertEqual(session_close_marks(reference_marks(observed_at=now.isoformat()), ["U1"], now), {})

    def test_the_last_official_close_still_values_an_unquoted_position_overnight(self):
        for now, session, expected in [
            (datetime(2026, 12, 16, 3, 42, tzinfo=timezone.utc), "2026-12-15", 1),  # Tuesday 22:42 ET
            (datetime(2026, 12, 16, 8, 0, tzinfo=timezone.utc), "2026-12-15", 1),  # Wednesday 03:00 ET
            (datetime(2026, 12, 16, 10, 0, tzinfo=timezone.utc), "2026-12-15", 0),  # Wednesday 05:00 ET
        ]:
            with self.subTest(now=now):
                marks = reference_marks(observed_at=now.isoformat(), mark={"referenceCloseSessionDate": session})
                self.assertEqual(len(session_close_marks(marks, ["U1"], now)), expected)

    def test_close_from_another_session_source_quantity_or_account_is_refused(self):
        for change in [{"mark": {"referenceCloseSessionDate": "2026-10-29"}}, {"mark": {"referenceCloseSource": "cache"}},
                       {"mark": {"referenceClose": 0}}, {"account": "U2"}, {"connected": False},
                       {"source": "mock"}, {"observed_at": "2026-10-31T14:40:00Z"}]:
            with self.subTest(change=change):
                self.assertEqual(session_close_marks(reference_marks(**change), ["U1"], WEEKEND), {})
        closes = session_close_marks(reference_marks(mark={"position": 10.0}), ["U1"], WEEKEND)
        self.assertIsNone(current_holding_weights(unquoted_weekend_book(), WEEKEND, closes)[0]["currentHolding"])


class InboxHoldingsReaderTests(unittest.IsolatedAsyncioTestCase):
    async def test_reader_preserves_only_verified_native_valuation_and_account_summary_inputs(self):
        from market import IbkrReader

        for change, expected in [({}, 2.5), ({"quote": {"last": None, "bid": 249, "ask": 251}}, None),
                                 ({"quote": {"mock": True}}, None), ({"summary": {"from_cache": True}}, None),
                                 ({"positions": {"seeded": True}}, None)]:
            with self.subTest(change=change):
                observed = datetime.now(timezone.utc).isoformat()

                async def request(path, **_kwargs):
                    if path == "/status":
                        return {"connected": True, "status": "connected", "accounts": ["U1"]}
                    if path == "/portfolio/live-positions":
                        return {"ok": True, "source": "ibkr_live_session", "accounts": ["U1"], "positions_observed_at": observed,
                            "positions": [{"account": "U1", "symbol": "WING", "conId": 123, "secType": "STK",
                                "exchange": "SMART", "currency": "USD", "position": -10, "avgCost": 200}], **change.get("positions", {})}
                    if path == "/quotes":
                        return {"quotes": [{"symbol": "WING", "conId": 123, "last": 250, "currency": "USD",
                            "dataType": "live", "priceState": "market_mark", "entitlementStatus": "tick_by_tick",
                            "timestamp": observed, **change.get("quote", {})}]}
                    if path.startswith("/portfolio/live-account-summary"):
                        return {"ok": True, "source": "ibkr_live_session", "observed_at": observed,
                            "summary": {"NetLiquidation": 100000, "currency": "USD"}, **change.get("summary", {})}
                    if path.startswith("/portfolio/pnl"):
                        return {"ok": True, "source": "ibkr_live_session", "observed_at": observed, "pnl": {}}
                    raise AssertionError(path)

                source = await IbkrReader(request=request).portfolio_context()
                rows = current_holding_weights(source)
                value = rows[0].get("currentHolding") if rows else None
                self.assertEqual(value["weightPct"] if value else None, expected)


if __name__ == "__main__":
    unittest.main()
