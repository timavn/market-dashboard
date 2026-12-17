import asyncio
import math
import sys
import tempfile
import unittest
from datetime import datetime
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent))

import option_volatility
from option_volatility import (
    last_close, log_returns, public, read_history, reading_now, realized_volatility, term_realized, trading_window, volatility_reading,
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
        for memory in (option_volatility._cache, option_volatility._tried, option_volatility._loading):
            memory.clear()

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

    def at(self, day, hour, minute=0):
        return patch.object(option_volatility, "_now", return_value=datetime(2026, 12, day, hour, minute, tzinfo=option_volatility.NEW_YORK))

    def test_history_is_asked_for_once_a_session_and_survives_a_restart(self):
        manager, calls = self.manager()
        read = lambda: asyncio.run(read_history(manager, object(), "TLT"))
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "history.json"
            with patch.object(option_volatility, "_cache_path", path):
                with self.at(15, 10):
                    read()
                    self.assertEqual(sorted(calls), [("1 Y", "1 day", "ADJUSTED_LAST", True), ("1 Y", "1 day", "OPTION_IMPLIED_VOLATILITY", True)])
                option_volatility._cache.clear()
                option_volatility.use_cache_file(path)
                # The evening of that session, the live point supplies it.
                with self.at(15, 20):
                    self.assertIsNotNone(read())
                self.assertEqual(len(calls), 2)
                # The next morning it is a completed session the copy lacks.
                with self.at(16, 8):
                    read()
                self.assertEqual(len(calls), 4)

    def test_todays_point_is_live_and_never_kept(self):
        days = [f"2026-11-{day:02d}" for day in range(1, 31)] + [f"2026-12-{day:02d}" for day in range(1, 16)]
        closes = swinging(len(days), 0.01)

        class Broker:
            async def reqHistoricalDataAsync(self, _contract, _end, _duration, _bar, what, _rth, formatDate=1):
                return [SimpleNamespace(date=day, close=close if what == "ADJUSTED_LAST" else 0.2) for day, close in zip(days, closes)]

        with self.at(15, 10):
            history = asyncio.run(read_history(SimpleNamespace(ib=Broker()), object(), "TLT"))
            self.assertEqual((history["prices"][-1][0], last_close(history)), ("2026-12-14", closes[-2]))
            live = reading_now(history, 101.0, 0.3)
            self.assertEqual((live["asOf"], live["impliedVol"]), ("2026-12-15", 0.3))
            self.assertEqual(reading_now(history, 101.0, None)["asOf"], "2026-12-14")
            self.assertEqual(history["prices"][-1][0], "2026-12-14")
        self.assertIsNone(reading_now(None, 101.0, 0.3))

    def test_failed_history_is_no_reading_and_is_asked_again_later(self):
        manager, calls = self.manager(fail=True)
        for minute, asked in ((0, 2), (10, 2), (40, 4)):
            with self.at(15, 10, minute):
                self.assertIsNone(asyncio.run(read_history(manager, object(), "TLT")))
            self.assertEqual(len(calls), asked)

    def test_a_slow_history_never_holds_the_review_but_is_kept_when_it_comes(self):
        manager, _calls = self.manager()
        answer = manager.ib.reqHistoricalDataAsync

        async def slow(*args, **kwargs):
            await asyncio.sleep(0.05)
            return await answer(*args, **kwargs)

        async def run():
            first = await read_history(manager, object(), "TLT")
            await asyncio.sleep(0.1)
            return first, await read_history(manager, object(), "TLT")

        manager.ib.reqHistoricalDataAsync = slow
        with patch.object(option_volatility, "READER_WAIT_SEC", 0.01):
            first, second = asyncio.run(run())
        self.assertIsNone(first)
        self.assertIsNotNone(second)


if __name__ == "__main__":
    unittest.main()
