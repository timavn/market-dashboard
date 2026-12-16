import json
import unittest

from analyst_review_sources import review_sources
from options_review import BLOCK, render_options_review
from review_runs_v2 import REVIEW_CONVERSATION_IDS, REVIEW_KINDS, REVIEW_TITLES, render_review

AT = "2026-12-10T18:55:00Z"


def board(**changes):
    data = {
        "version": 1, "asOf": AT, "marketDate": "2026-12-10", "optionsAsOf": "2026-12-10T18:54:30Z",
        "sections": [{"id": "fixed-income", "label": "Fixed Income"}, {"id": "crypto", "label": "Crypto"}],
        "rows": [
            {"symbol": "TLT", "section": "fixed-income", "inverse": True,
             "option": {"status": "ready", "expiry": "2027-01-15", "strike": 81,
                        "call": {"bid": 1.38, "ask": 1.4}, "put": {"bid": 0.89, "ask": 0.91}}},
            {"symbol": "BSOL", "section": "crypto", "inverse": False,
             "option": {"status": "no-options", "reason": "No IBKR option chain", "call": None, "put": None}},
        ],
        "example": {"symbol": "TLT", "right": "call", "expiry": "2027-01-15", "strike": 81,
                    "shares": {"count": 100, "dollars": 8145}, "options": {"contracts": 58, "breakEven": 82.4}},
        "sources": {"riskRanges": "2026-12-10T12:23:00.000Z", "cryptoQuant": "2026-12-10", "hedgai": None,
                    "optionChains": "2026-12-10T18:54:30Z"},
        "sourceStatus": {"riskRanges": "ready", "cryptoQuant": "ready", "hedgai": "ready", "securityIntelligence": "ready",
                         "quotes": "ready", "optionChains": "ready"},
    }
    data.update(changes)
    return data


class OptionsReviewRenderTests(unittest.TestCase):
    def test_kind_is_registered_like_the_other_reviews(self):
        self.assertIn("options-review", REVIEW_KINDS)
        self.assertEqual(REVIEW_TITLES["options-review"], "Options Review")
        self.assertEqual(REVIEW_CONVERSATION_IDS["options-review"], "review:options-review")

    def test_report_is_a_short_summary_and_the_board_as_one_block(self):
        sections = [{"id": "options-board", "board": board()}]
        report = render_options_review(sections)
        self.assertTrue(report.startswith("## Options Review · 2026-12-10\n\n- 2 underlyings; IBKR quoted every listed expiry both ways for 1."))
        self.assertIn("- An expiry without a two-sided IBKR quote: BSOL.", report)
        self.assertIn("- TLT 2027-01-15 81 call: $8,145 buys 100 shares or 58 contracts; break-even 82.4.", report)
        block = report.split(f"```{BLOCK}\n", 1)[1].split("\n```", 1)[0]
        self.assertEqual(json.loads(block), board())
        self.assertEqual(render_review("options-review", sections, "ready", []), report)

    def test_missing_board_says_so_without_a_block(self):
        self.assertEqual(render_options_review([]), "Options Review unavailable.\n")
        self.assertNotIn(BLOCK, render_options_review([{"id": "options-board", "board": {"rows": None}}]))

    def test_board_without_an_example_keeps_its_summary(self):
        report = render_options_review([{"id": "options-board", "board": board(example=None)}])
        self.assertNotIn("buys", report)
        self.assertIn(f"```{BLOCK}", report)


class OptionsReviewSourcesTests(unittest.TestCase):
    class Store:
        def __init__(self, evidence):
            self.evidence = evidence

        def read_evidence(self, _run_id, dependency):
            return self.evidence.get(dependency)

    def project(self, dependencies, evidence, state="succeeded"):
        record = {"runId": "run-1", "conversationId": "c-1", "reviewKind": "options-review",
                  "state": state, "updatedAt": AT, "dependencies": dependencies}
        result = review_sources(record, self.Store(evidence), research_products=[], prediction_universe=[])
        return {item["id"]: item for item in result["items"]}

    def test_each_board_input_is_its_own_source_row(self):
        items = self.project({"optionsBoard": {"status": "ready", "updatedAt": AT}}, {"optionsBoard": board()})
        self.assertEqual(list(items), ["risk-ranges", "crypto-quant", "hedgai-signals", "tradeResearch", "marketPrices", "optionChains"])
        self.assertEqual({item["label"] for item in items.values()} >= {"Benchmark prices", "IBKR option chains"}, True)
        self.assertTrue(all(item["status"] == "ready" for item in items.values()))
        self.assertEqual(items["risk-ranges"]["publishedAt"], "2026-12-10T12:23:00.000Z")
        self.assertEqual(items["optionChains"]["publishedAt"], "2026-12-10T18:54:30Z")

    def test_a_current_board_lists_etf_pro_and_positions_without_benchmark_prices(self):
        data = board(version=3)
        data["sourceStatus"].pop("quotes")
        data["sourceStatus"].update(etfPro="ready", optionPositions="ready")
        data["sources"]["etfPro"] = "2026-12-06"
        items = self.project({"optionsBoard": {"status": "ready", "updatedAt": AT}}, {"optionsBoard": data})
        self.assertEqual(list(items), ["risk-ranges", "etf-pro", "crypto-quant", "hedgai-signals", "tradeResearch",
                                       "optionChains", "optionPositions"])
        self.assertTrue(all(item["status"] == "ready" for item in items.values()))

    def test_a_failed_chain_read_shows_unavailable_beside_the_research(self):
        data = board()
        data["sourceStatus"]["optionChains"] = "failed"
        items = self.project({"optionsBoard": {"status": "partial", "updatedAt": AT}}, {"optionsBoard": data})
        self.assertEqual(items["optionChains"]["status"], "unavailable")
        self.assertEqual(items["risk-ranges"]["status"], "ready")

    def test_running_review_shows_board_inputs_checking(self):
        items = self.project({}, {}, state="running")
        self.assertEqual(len(items), 7)
        self.assertTrue(all(item["status"] == "checking" for item in items.values()))


if __name__ == "__main__":
    unittest.main()
