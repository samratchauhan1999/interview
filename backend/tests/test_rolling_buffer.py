"""
backend/tests/test_rolling_buffer.py
──────────────────────────────────────
Unit tests for the RollingBuffer context manager.
Uses a monkeypatched LLM to avoid real API calls.
"""

import pytest
from unittest.mock import MagicMock, patch
from backend.context.rolling_buffer import RollingBuffer, TranscriptChunk, BUFFER_MAX_TOKENS


@pytest.fixture
def buffer():
    return RollingBuffer()


def make_chunk(text: str, is_final: bool = True) -> TranscriptChunk:
    return TranscriptChunk(text=text, is_final=is_final)


class TestRollingBufferBasics:
    def test_starts_empty(self, buffer):
        assert buffer.chunk_count == 0

    def test_append_increases_chunk_count(self, buffer):
        buffer.append(make_chunk("Hello world."))
        assert buffer.chunk_count == 1

    def test_get_context_contains_text(self, buffer):
        buffer.append(make_chunk("The team agreed to use Kafka."))
        ctx = buffer.get_context()
        assert "Kafka" in ctx

    def test_clear_resets_buffer(self, buffer):
        buffer.append(make_chunk("Some text."))
        buffer.clear()
        assert buffer.chunk_count == 0
        assert buffer._summary == ""
        assert buffer._approx_token_count == 0

    def test_context_has_header(self, buffer):
        buffer.append(make_chunk("Test chunk."))
        ctx = buffer.get_context()
        assert "TRANSCRIPT" in ctx.upper()


class TestRollingBufferSummarisation:
    def test_summarises_when_over_limit(self, buffer):
        """
        When the buffer exceeds BUFFER_MAX_TOKENS, it should call the LLM
        to summarise older chunks and reduce the verbatim section.
        """
        mock_llm = MagicMock()
        mock_response = MagicMock()
        mock_response.content = "Summary of earlier meeting content."
        mock_llm.invoke.return_value = mock_response

        buffer._llm = mock_llm

        # Each chunk ≈ 25 tokens (100 chars). Fill past the limit.
        long_text = "A" * 100  # ~25 tokens per chunk
        n_chunks = (BUFFER_MAX_TOKENS // 25) + 10

        for i in range(n_chunks):
            buffer.append(make_chunk(f"[{i}] {long_text}"))

        # After overflow, the LLM should have been called at least once
        assert mock_llm.invoke.called, "LLM should have been invoked for summarisation"
        # The summary should be stored
        assert buffer._summary != ""

    def test_context_includes_summary_when_set(self, buffer):
        buffer._summary = "Earlier: team decided on PostgreSQL."
        buffer.append(make_chunk("Recent chunk."))
        ctx = buffer.get_context()
        assert "EARLIER MEETING SUMMARY" in ctx
        assert "PostgreSQL" in ctx
        assert "Recent chunk" in ctx

    def test_summarisation_fallback_on_llm_error(self, buffer):
        """If LLM fails during summarisation, buffer should not crash."""
        mock_llm = MagicMock()
        mock_llm.invoke.side_effect = Exception("LLM API error")
        buffer._llm = mock_llm

        long_text = "B" * 100
        n_chunks = (BUFFER_MAX_TOKENS // 25) + 10

        # Should not raise
        for i in range(n_chunks):
            buffer.append(make_chunk(f"[{i}] {long_text}"))

        # Fallback summary should be set
        assert buffer._summary != ""


class TestTokenEstimation:
    def test_estimate_tokens_non_zero(self):
        est = RollingBuffer._estimate_tokens("Hello world")
        assert est >= 1

    def test_estimate_tokens_proportional(self):
        short = RollingBuffer._estimate_tokens("Hi")
        long = RollingBuffer._estimate_tokens("A" * 400)
        assert long > short
