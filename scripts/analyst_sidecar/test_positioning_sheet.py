"""The Positioning view's read: the Portfolio Audit's capture with no review behind it."""
import unittest
from unittest.mock import AsyncMock, patch

import app as analyst_app
from test_portfolio_audit import AS_OF, call, record, sources


def ranged(stance, **research):
    value = record(stance)
    value["research"] = {"riskRange": research}
    return value


class PositioningSheetTests(unittest.IsolatedAsyncioTestCase):
    async def test_the_sheet_is_the_audit_without_a_run(self):
        with patch.object(analyst_app.review_run_v2_store, "commit_dependency") as commit:
            sheet = await analyst_app.read_positioning_sheet(sources())
        commit.assert_not_called()
        rows = {row["ticker"]: row for row in sheet["rows"]}
        self.assertEqual((rows["AAA"]["status"], rows["AAA"]["backing"][0]["product"]), ("backed", "Real-Time Alert"))
        self.assertEqual(rows["BBB"]["status"], "none")
        # Injected records carry no research piece: coverage is unknown, never "no range".
        self.assertEqual((sheet["rangesRead"], rows["AAA"]["riskRange"]), (False, None))

    async def test_each_holding_carries_only_its_own_risk_range(self):
        rows = {"AAA": ranged(call("Real-Time Alert", "LONG", "2026-11-20"), status="available", match="direct", asOf="2026-11-27",
                               cadence="weekly", value={"lrr": 50, "hrr": 60}),
                "BBB": ranged(call("Real-Time Alert", "COVER", "2026-11-09"), status="available", match="proxy", asOf="2026-11-27",
                               value={"lrr": 15, "hrr": 20})}
        reader = AsyncMock(return_value={"asOf": AS_OF, "rows": rows})
        with patch.object(analyst_app, "_read_security_records", reader):
            sheet = await analyst_app.read_positioning_sheet(sources(security_records=reader))
        self.assertIn("research", reader.await_args.args[1])
        held = {row["ticker"]: row["riskRange"] for row in sheet["rows"]}
        self.assertTrue(sheet["rangesRead"])
        self.assertEqual(held["AAA"], {"low": 50, "high": 60, "asOf": "2026-11-27", "cadence": "weekly"})
        self.assertIsNone(held["BBB"], "a proxy's range is another instrument's")

    async def test_an_unverified_book_is_refused(self):
        broken = AsyncMock(return_value={"liveVerified": False, "freshness": "stale"})
        with self.assertRaises(analyst_app.ReviewRunError) as raised:
            await analyst_app.read_positioning_sheet(sources(portfolio_context=broken))
        self.assertEqual(raised.exception.code, "LIVE_PORTFOLIO_UNAVAILABLE")


if __name__ == "__main__":
    unittest.main()
