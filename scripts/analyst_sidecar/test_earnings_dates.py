"""Earnings dates pass through as Yahoo gives them, and an unstated estimate flag is never read as confirmed."""

import unittest

from earnings_dates import earnings_row, read_earnings_dates, requested_symbols


class EarningsDatesTests(unittest.IsolatedAsyncioTestCase):
    def test_symbols_are_deduplicated_and_a_malformed_one_rejects_the_request(self):
        self.assertEqual(requested_symbols("aapl, BRK-B,AAPL"), ["AAPL", "BRK-B"])
        for value in ("", None, "AAPL,$$$", ",".join(f"S{index}" for index in range(51))):
            self.assertIsNone(requested_symbols(value))

    def test_a_row_keeps_the_provider_dates_and_flag(self):
        self.assertEqual(earnings_row({"symbol": "JPM", "quoteType": "EQUITY", "earningsTimestampStart": 1799933400,
                                       "earningsTimestampEnd": 1799933400, "isEarningsDateEstimate": False}),
                         {"symbol": "JPM", "quoteType": "EQUITY", "start": "2027-01-14T13:30:00Z", "end": "2027-01-14T13:30:00Z", "estimated": False})
        self.assertEqual(earnings_row({"symbol": "SPY", "quoteType": "ETF"}),
                         {"symbol": "SPY", "quoteType": "ETF", "start": None, "end": None, "estimated": None})
        self.assertIsNone(earnings_row({"quoteType": "EQUITY"}))

    async def test_one_request_covers_every_symbol_and_strangers_are_dropped(self):
        calls = []

        def fetch(symbols):
            calls.append(symbols)
            return [{"symbol": "AAPL", "quoteType": "EQUITY"}, {"symbol": "OTHER", "quoteType": "EQUITY"}]

        result = await read_earnings_dates(["AAPL", "SPY"], fetch=fetch)
        self.assertEqual(calls, [["AAPL", "SPY"]])
        self.assertEqual([row["symbol"] for row in result["rows"]], ["AAPL"])
        self.assertTrue(result["checkedAt"].endswith("Z"))

    async def test_a_failed_read_raises_instead_of_answering_empty(self):
        def fetch(_symbols):
            raise RuntimeError("provider down")

        with self.assertRaises(RuntimeError):
            await read_earnings_dates(["AAPL"], fetch=fetch)


if __name__ == "__main__":
    unittest.main()
