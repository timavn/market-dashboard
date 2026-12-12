import asyncio
import math
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))

import option_volatility
from option_volatility import (
    log_returns, public, read_volatility, realized_volatility, term_realized, trading_window, volatility_reading,
)


def bars(values, start=0):
    return [SimpleNamespace(date=f"D{start + index:04d}", close=value) for index, value in enumerate(values)]


def swinging(count, step):
    """Closes that alternate up and down by a fixed log step: realized volatility is known exactly."""
    closes, price = [], 100.0
    for index in range(count):
        closes.append(price)
        price *= math.exp(step if index % 2 == 0 else -step)
    return closes


class RealizedTests(unittest.TestCase):
    def test_realized_is_the_annualised_sample_deviation_of_daily_log_returns(self):
        returns = log_returns(swinging(23, 0.01))
        self.assertEqual(len(returns), 22)
        # 21 returns of +/-1%: eleven up, ten down.
        sample = returns[-21:]
        mean = sum(sample) / 21
        expected = math.sqrt(sum((value - mean) ** 2 for value in sample) / 20 * 252)
        self.assertAlmostEqual(realized_volatility(returns, 21), expected)
        self.assertIsNone(realized_volatility(returns, 30))
        self.assertIsNone(realized_volatility([0.0] * 30, 21))

    def test_an_expiry_is_matched_to_the_trading_days_it_has_left(self):
        self.assertEqual([trading_window(21), trading_window(71), trading_window(99), trading_window(8), trading_window(None)],
                         [14, 49, 68, 10, None])


class ReadingTests(unittest.TestCase):
    def setUp(self):
        self.closes = swinging(120, 0.01)
        self.rv = realized_volatility(log_returns(self.closes), 21)

    def test_premium_is_implied_over_realized_less_one_with_its_week_month_and_z_score(self):
        implied = [self.rv] * 120
        implied[-1] = self.rv * 0.8      # today: 20% under realized
        implied[-6] = self.rv * 1.1      # five sessions ago
        implied[-22] = self.rv * 1.25    # twenty-one sessions ago
        reading = volatility_reading(bars(self.closes), bars(implied))
        self.assertEqual((reading["asOf"], reading["windowDays"], reading["observations"]), ("D0119", 21, 99))
        self.assertAlmostEqual(reading["impliedVol"], self.rv * 0.8)
        self.assertAlmostEqual(reading["premiumPct"], -20, places=1)
        self.assertAlmostEqual(reading["weekAgoPct"], 10, places=1)
        self.assertAlmostEqual(reading["monthAgoPct"], 25, places=1)
        self.assertLess(reading["zScore"], -3)
        self.assertNotIn("returns", public(reading))
        self.assertIsNone(public(None))

    def test_short_history_gives_no_z_score_and_missing_history_gives_no_reading(self):
        closes = swinging(40, 0.01)
        reading = volatility_reading(bars(closes), bars([0.2] * 40))
        self.assertEqual(reading["observations"], 19)
        self.assertIsNone(reading["zScore"])
        self.assertIsNone(reading["monthAgoPct"])
        self.assertIsNone(volatility_reading(bars(closes[:15]), bars([0.2] * 15)))
        self.assertIsNone(volatility_reading(bars(closes), []))
        # Implied bars are matched by date, never by position.
        self.assertIsNone(volatility_reading(bars(closes), bars([0.2] * 40, start=500)))

    def test_term_realized_uses_the_expirys_own_window(self):
        reading = volatility_reading(bars(self.closes), bars([0.2] * 120))
        term = term_realized(reading, 99)
        self.assertEqual(term["realizedDays"], 68)
        self.assertAlmostEqual(term["realizedVol"], realized_volatility(reading["returns"], 68))
        self.assertEqual(term_realized(None, 21), {"realizedVol": None, "realizedDays": 14})
        self.assertEqual(term_realized(reading, None), {"realizedVol": None, "realizedDays": None})


class ReadTests(unittest.TestCase):
    def setUp(self):
        option_volatility._cache.clear()

    def manager(self, fail=False):
        calls = []
        closes = swinging(120, 0.01)

        class Broker:
            async def reqHistoricalDataAsync(self, _contract, _end, duration, bar, what, rth, formatDate=1):
                calls.append((duration, bar, what, rth))
                if fail:
                    raise RuntimeError("no history")
                return bars(closes) if what == "ADJUSTED_LAST" else bars([0.2] * 120)

        return SimpleNamespace(ib=Broker()), calls

    def test_two_daily_history_requests_a_symbol_then_the_cache_answers(self):
        manager, calls = self.manager()
        first = asyncio.run(read_volatility(manager, object(), "TLT"))
        again = asyncio.run(read_volatility(manager, object(), "TLT"))
        self.assertIs(first, again)
        self.assertEqual(sorted(calls), [("1 Y", "1 day", "ADJUSTED_LAST", True), ("1 Y", "1 day", "OPTION_IMPLIED_VOLATILITY", True)])

    def test_failed_history_is_no_reading_and_is_not_cached(self):
        manager, calls = self.manager(fail=True)
        self.assertIsNone(asyncio.run(read_volatility(manager, object(), "TLT")))
        self.assertIsNone(asyncio.run(read_volatility(manager, object(), "TLT")))
        self.assertEqual(len(calls), 4)


if __name__ == "__main__":
    unittest.main()
