"""Options Review report: the board the API built, as one block the Analyst window draws.

The board (src/services/optionsReviewBoard.cjs) is complete in code: Hedgeye's dated Risk Range, Tick, Trade and
Trend for each watchlist ETF's benchmark beside IBKR's call and put quotes at three expiries (about three weeks,
about three months, and one between). This file
adds no reading of its own; it writes a short readable summary and passes the board through.
"""

from __future__ import annotations

import json
from typing import Any

BLOCK = "analyst-options-review"


def _board(sections: list[dict[str, Any]]) -> dict[str, Any] | None:
    return next((section.get("board") for section in sections
                 if isinstance(section, dict) and section.get("id") == "options-board"
                 and isinstance(section.get("board"), dict)), None)


def _money(value: Any) -> str:
    return f"${value:,.0f}" if isinstance(value, (int, float)) else "N/A"


def render_options_review(sections: list[dict[str, Any]], _outcome: str = "ready") -> str:
    board = _board(sections)
    if not board or not isinstance(board.get("rows"), list):
        return "Options Review unavailable.\n"
    rows = [row for row in board["rows"] if isinstance(row, dict)]
    quoted = [row["symbol"] for row in rows if (row.get("option") or {}).get("status") == "ready"]
    unquoted = [row["symbol"] for row in rows if row["symbol"] not in quoted]
    lines = [f"## Options Review · {str(board.get('asOf') or '')[:10]}", "",
             f"- {len(rows)} underlyings; IBKR quoted every listed expiry both ways for {len(quoted)}."]
    if unquoted:
        lines.append(f"- An expiry without a two-sided IBKR quote: {', '.join(unquoted)}.")
    example = board.get("example")
    if isinstance(example, dict):
        option = example.get("options") or {}
        lines.append(
            f"- {example.get('symbol')} {example.get('expiry')} {example.get('strike'):g} {example.get('right')}: "
            f"{_money((example.get('shares') or {}).get('dollars'))} buys {(example.get('shares') or {}).get('count')} shares "
            f"or {option.get('contracts')} contracts; break-even {option.get('breakEven')}.")
    lines += ["", f"```{BLOCK}", json.dumps(board, ensure_ascii=False, separators=(",", ":"), allow_nan=False), "```", ""]
    return "\n".join(lines)
