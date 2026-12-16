"""The account value must come from the current Gateway session, never an earlier one."""
import asyncio
import sys
import unittest
from pathlib import Path
from types import SimpleNamespace

sys.path.insert(0, str(Path(__file__).resolve().parent))

from ib_insync import IB

from account_summary import fresh_account_summary
from gateway_connection_governor import GatewayConnectionGovernor
from stream_manager import StreamManager


class FakeGatewayClient:
    """Answers summary requests through the real ib_insync wrapper."""

    def __init__(self, ib, value=100.0):
        self.ib = ib
        self.value = value
        self.answers = True
        self.sends_nlv = True
        self.ready = True
        self.open = set()
        self.most_open = 0
        self.requests = 0

    def isReady(self):
        return self.ready

    def isConnected(self):
        return self.ready

    def connectionStats(self):
        return SimpleNamespace(numBytesSent=0, numMsgSent=0, numBytesRecv=0, numMsgRecv=0, duration=0)

    host, port = "127.0.0.1", 4001

    def disconnect(self):
        self.ready = False

    def getReqId(self):
        self.requests += 1
        return self.requests

    def reqAccountSummary(self, request_id, _group, _tags):
        self.open.add(request_id)
        self.most_open = max(self.most_open, len(self.open))
        if self.answers:
            asyncio.get_event_loop().call_soon(self._answer, request_id)

    def _answer(self, request_id):
        wrapper = self.ib.wrapper
        if self.sends_nlv:
            wrapper.accountSummary(request_id, "U1", "NetLiquidation", str(self.value), "USD")
        wrapper.accountSummary(request_id, "U1", "BuyingPower", "5", "USD")
        wrapper.accountSummary(request_id, "U2", "NetLiquidation", "7", "USD")
        wrapper.accountSummaryEnd(request_id)

    def cancelAccountSummary(self, request_id):
        self.open.discard(request_id)


def fake_ib(value=100.0):
    ib = IB()
    ib.client = FakeGatewayClient(ib, value)
    return ib


def manager_for(ib):
    manager = StreamManager.__new__(StreamManager)
    manager.ib = ib
    manager.connected = True
    manager._connection_generation = 1
    manager._account_summary = {}
    manager._portfolio_account = "U1"
    for name in ("_live_last_ticks", "_tickers", "_quote_cache", "_pending_notify"):
        setattr(manager, name, {})
    manager._broadcast_status = lambda *_args: None
    return manager


class FreshAccountSummaryTests(unittest.IsolatedAsyncioTestCase):
    async def test_every_read_asks_again_and_closes_its_request(self):
        ib = fake_ib(100.0)
        first = await fresh_account_summary(ib, "U1")
        ib.client.value = 250.0
        second = await fresh_account_summary(ib, "U1")
        nlv = lambda rows: [float(row.value) for row in rows if row.tag == "NetLiquidation"]
        self.assertEqual((nlv(first), nlv(second)), ([100.0], [250.0]))
        self.assertTrue(all(row.account == "U1" for row in second))
        self.assertEqual(ib.client.open, set())

    async def test_overlapping_reads_use_one_gateway_request_at_a_time(self):
        ib = fake_ib()
        await asyncio.gather(*(fresh_account_summary(ib, "U1") for _ in range(5)))
        self.assertEqual((ib.client.requests, ib.client.most_open), (5, 1))

    async def test_no_answer_or_no_nlv_raises_and_leaves_nothing_open(self):
        ib = fake_ib()
        ib.client.answers = False
        with self.assertRaises(asyncio.TimeoutError):
            await fresh_account_summary(ib, "U1", timeout=0.01)
        self.assertEqual((ib.client.open, ib.wrapper._futures), (set(), {}))
        ib.client.answers, ib.client.sends_nlv = True, False
        with self.assertRaises(RuntimeError):
            await fresh_account_summary(ib, "U1")


class DisconnectTests(unittest.IsolatedAsyncioTestCase):
    async def test_our_own_disconnect_clears_what_the_old_session_stored(self):
        ib = fake_ib()
        await fresh_account_summary(ib, "U1")
        ib.wrapper.positions["U1"][1] = object()
        pending = ib.wrapper.startReq(99)
        GatewayConnectionGovernor._disconnect(ib)
        self.assertEqual(ib.wrapper.acctSummary, {})
        self.assertEqual(sum(len(rows) for rows in ib.wrapper.positions.values()), 0)
        with self.assertRaises(ConnectionError):
            await pending

    async def test_a_reconnect_never_restamps_the_previous_value(self):
        ib = fake_ib(100.0)
        manager = manager_for(ib)
        await manager._refresh_account_summary("U1")
        self.assertEqual(manager.get_account_summary_cache("U1")["summary"]["NetLiquidation"], 100.0)

        ib.client.ready = False
        offline = manager.get_account_summary_cache("U1")
        self.assertEqual((offline["ok"], offline["summary"]), (False, {}))
        manager._on_disconnected()

        ib.client.ready = manager.connected = True
        self.assertFalse(manager.get_account_summary_cache("U1")["ok"])
        ib.client.value = 90.0
        await manager._refresh_account_summary("U1")
        self.assertEqual(manager.get_account_summary_cache("U1")["summary"]["NetLiquidation"], 90.0)

    async def test_a_failed_refresh_keeps_the_earlier_time_on_the_earlier_value(self):
        ib = fake_ib(100.0)
        manager = manager_for(ib)
        await manager._refresh_account_summary("U1")
        stamped = manager.get_account_summary_cache("U1")["fetched_at"]
        ib.client.sends_nlv = False
        with self.assertRaises(RuntimeError):
            await manager._refresh_account_summary("U1")
        self.assertEqual(manager.get_account_summary_cache("U1")["fetched_at"], stamped)


if __name__ == "__main__":
    unittest.main()
