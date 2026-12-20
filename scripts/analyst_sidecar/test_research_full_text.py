import tempfile
import unittest
from pathlib import Path

from index import MAX_EXCERPT_CHARS, DeterministicTestEmbedder, NormalizedDocument, ResearchIndex, chunk_text
from portfolio_brief import quad_outlook
from portfolio_review import build_macro_topics, extract_market_fields


class ChunkSizeTests(unittest.TestCase):
    def test_a_long_paragraph_is_split_at_the_chunk_size_and_loses_nothing(self):
        # 1,501 to 2,400 characters used to stay one chunk, past the excerpt a reader is given.
        paragraph = " ".join(f"Sentence {number} says growth is slowing while inflation holds." for number in range(32))
        self.assertTrue(1_500 < len(paragraph) < 2_400)
        chunks = chunk_text(paragraph + " FINAL_SIGNAL the Trade is Bearish.")
        self.assertGreater(len(chunks), 1)
        self.assertTrue(all(len(chunk) <= MAX_EXCERPT_CHARS for chunk in chunks))
        self.assertIn("FINAL_SIGNAL the Trade is Bearish.", chunks[-1])
        for number in range(32):
            self.assertTrue(any(f"Sentence {number} says" in chunk for chunk in chunks), number)
        # Sentences of one paragraph are not turned into paragraphs of their own.
        self.assertNotIn("\n\n", chunks[0])
        # The next chunk still opens with the tail of the one before (finding_source_reports relies on it).
        self.assertTrue(any(chunks[0].endswith(chunks[1][:size]) for size in range(20, 161)))

    def test_one_unbroken_table_row_is_cut_to_size(self):
        row = " | ".join(f"TICK{number} 101.25 104.75 Bullish" for number in range(180)) + " | LAST_CELL 9.99"
        self.assertGreater(len(row), 4_900)
        chunks = chunk_text(row)
        self.assertTrue(all(len(chunk) <= MAX_EXCERPT_CHARS for chunk in chunks))
        self.assertIn("LAST_CELL 9.99", chunks[-1])
        self.assertIn("TICK0 101.25", chunks[0])

    def test_short_paragraphs_and_structured_payloads_are_chunked_as_before(self):
        self.assertEqual(chunk_text("One short paragraph.\n\nAnother one."), ["One short paragraph.\n\nAnother one."])
        payload = "{" + ",".join(f'"row{number}":{{"long":{number},"short":{number}}}' for number in range(200)) + "}"
        self.assertGreater(len(payload), 2_400)
        self.assertEqual(chunk_text(payload), [payload])


class FullTextReaderTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.index = ResearchIndex(Path(self.temp.name) / "research.sqlite3", embedder=DeterministicTestEmbedder())

    def stored(self, identity, product, text):
        """A chunk as the index held it before chunks were bounded: longer than the excerpt."""
        self.index.upsert_documents([NormalizedDocument.from_payload({
            "documentId": identity, "product": product, "publicationDate": "2026-12-18",
            "sourceUri": f"gmail://message/{identity}", "text": "Placeholder."})])
        with self.index.connect() as connection:
            connection.execute("UPDATE chunks SET excerpt = ? WHERE document_id = ?", (text, identity))

    def test_scanning_readers_carry_the_whole_chunk_beside_the_bounded_excerpt(self):
        long_text = "Context sentence. " * 110 + "We expect a shift from #Quad 2 to #Quad 3 next quarter."
        self.stored("long", "the-call", long_text)
        self.stored("short", "early-look", "A short note.")
        self.stored("payload", "cftc-positioning", "{" + '"contract":"gold",' * 200 + '"end":1}')
        for rows in (self.index.document_excerpts("long", limit=None, grant_pages=False),
                     [row for row in self.index.excerpts_for_publication_date("2026-12-18") if row["citation"]["documentId"] == "long"]):
            [row] = rows
            self.assertEqual(len(row["excerpt"]), MAX_EXCERPT_CHARS)
            self.assertNotIn("#Quad 3", row["excerpt"])
            self.assertEqual(row["text"], long_text.strip())
            # The citation a saved report points at is unchanged.
            self.assertEqual(row["citation"]["excerpt"], row["excerpt"])
        self.assertNotIn("text", self.index.document_excerpts("short")[0])
        self.assertNotIn("text", self.index.document_excerpts("payload")[0])

    def test_scanners_find_a_statement_past_the_cut(self):
        tail = "We expect a shift from #Quad 2 to #Quad 3 next quarter."
        clipped = {"excerpt": "Context sentence. " * 80, "text": "Context sentence. " * 110 + "\n\n" + tail, "citation": {"id": "c1"}}
        documents = {"products": [{"product": "the-call", "publicationDate": "2026-12-18", "excerpts": [clipped]}]}
        self.assertEqual((quad_outlook(documents) or {}).get("to"), 3)
        without = {"products": [{**documents["products"][0], "excerpts": [{**clipped, "text": None}]}]}
        self.assertNotEqual((quad_outlook(without) or {}).get("to"), 3)
        topics = build_macro_topics(documents)
        self.assertIn("'topic': 'growth_inflation_quad', 'status': 'available'", str(topics))
        # The matched sources repeat the bounded excerpt only, so a saved review does not hold the text twice.
        self.assertNotIn(tail, str(topics))
        fields = extract_market_fields([{"excerpt": "x", "text": "x", "citation": {"id": "c1"}}])
        self.assertTrue(all(value == {"available": False, "reasonCode": "NOT_STATED"} for value in fields.values()))


if __name__ == "__main__":
    unittest.main()
