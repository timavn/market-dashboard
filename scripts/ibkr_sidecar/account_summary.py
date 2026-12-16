"""One fresh account-summary read from IB Gateway.

ib_insync's accountSummaryAsync asks the Gateway only while its stored copy is
empty and afterwards returns that copy, however old it is. An account value
that outlived a reconnect was therefore served for hours as a current one. Each
read here is its own request: ask, wait for the Gateway's end marker, cancel.
"""

from __future__ import annotations

import asyncio
from typing import Any, List

ACCOUNT_SUMMARY_TIMEOUT_SEC = 10.0
ACCOUNT_SUMMARY_TAGS = (
    "AccruedCash",
    "AvailableFunds",
    "BuyingPower",
    "EquityWithLoanValue",
    "ExcessLiquidity",
    "InitMarginReq",
    "MaintMarginReq",
    "NetLiquidation",
    "SMA",
    "SettledCash",
    "TotalCashValue",
)
_LOCK_ATTRIBUTE = "_fresh_account_summary_lock"


async def fresh_account_summary(
    ib: Any,
    account: str,
    timeout: float = ACCOUNT_SUMMARY_TIMEOUT_SEC,
) -> List[Any]:
    """Return this account's rows as the Gateway reports them now.

    Raises when the Gateway does not finish the answer in time or sends no
    NetLiquidation, so a caller never mistakes an earlier value for this one.
    """
    lock = getattr(ib, _LOCK_ATTRIBUTE, None)
    if lock is None:
        lock = asyncio.Lock()
        setattr(ib, _LOCK_ATTRIBUTE, lock)
    # The Gateway allows two open summary requests per client, and the rows of
    # overlapping requests cannot be told apart, so they run one at a time.
    async with lock:
        wrapper, client = ib.wrapper, ib.client
        wrapper.acctSummary.clear()
        request_id = client.getReqId()
        finished = wrapper.startReq(request_id)
        try:
            client.reqAccountSummary(request_id, "All", ",".join(ACCOUNT_SUMMARY_TAGS))
            await asyncio.wait_for(finished, timeout=timeout)
            rows = [row for row in wrapper.acctSummary.values() if row.account == account]
        finally:
            wrapper._futures.pop(request_id, None)
            wrapper._results.pop(request_id, None)
            try:
                client.cancelAccountSummary(request_id)
            except Exception:
                pass  # The socket closed; its request ended with it.
    if not any(row.tag == "NetLiquidation" for row in rows):
        raise RuntimeError("The IB account summary did not return NetLiquidation.")
    return rows
