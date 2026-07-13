"""
backend/context/rolling_buffer.py
──────────────────────────────────
Rolling transcript buffer with automatic summarisation.

Strategy
--------
• The last ~BUFFER_MAX_TOKENS tokens of the transcript are kept verbatim.
• When the verbatim section exceeds that limit, older content is compressed
  into a summary using the LLM (LangChain ConversationSummaryBufferMemory).
• Callers access the full context (summary + verbatim) via get_context().
"""

from __future__ import annotations

import logging
import os
import threading
from dataclasses import dataclass, field
from datetime import datetime
from typing import List

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

# ── Buffer sizing ─────────────────────────────────────────────────────────────
# Default 6000 tokens ≈ ~24 000 chars ≈ 40–50 min of average meeting speech
# before the LLM summarisation kicks in. Raise via BUFFER_MAX_TOKENS env var.
BUFFER_MAX_TOKENS: int = int(os.getenv("BUFFER_MAX_TOKENS", "6000"))
LLM_PROVIDER: str = os.getenv("LLM_PROVIDER", "groq").lower()


@dataclass
class TranscriptChunk:
    text: str
    is_final: bool
    speaker: str = ""          # empty = corpus mode (no speaker label)
    timestamp: datetime = field(default_factory=datetime.utcnow)

    def __str__(self) -> str:
        ts = self.timestamp.strftime("%H:%M:%S")
        if self.speaker:
            return f"[{ts}] {self.speaker}: {self.text}"
        return f"[{ts}] {self.text}"


def _build_llm():
    """Instantiate the LangChain LLM based on LLM_PROVIDER env var."""
    if LLM_PROVIDER == "groq":
        from langchain_groq import ChatGroq  # type: ignore[import]
        model = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
        logger.info("RollingBuffer: using Groq LLM (%s)", model)
        return ChatGroq(model=model, temperature=0, groq_api_key=os.getenv("GROQ_API_KEY"))
    if LLM_PROVIDER == "openai":
        from langchain_openai import ChatOpenAI  # type: ignore[import]
        model = os.getenv("OPENAI_MODEL", "gpt-4o")
        logger.info("RollingBuffer: using OpenAI LLM (%s)", model)
        return ChatOpenAI(model=model, temperature=0)
    if LLM_PROVIDER == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI  # type: ignore[import]
        model = os.getenv("GEMINI_MODEL", "gemini-1.5-pro")
        logger.info("RollingBuffer: using Gemini LLM (%s)", model)
        return ChatGoogleGenerativeAI(model=model, temperature=0)
    raise ValueError(f"Unknown LLM_PROVIDER='{LLM_PROVIDER}'. Choose: groq | openai | gemini")


class RollingBuffer:
    """
    Thread-safe rolling transcript buffer.

    Public interface
    ----------------
    append(chunk)       → add a new transcript chunk
    get_context() → str → returns summary + verbatim transcript for agent use
    clear()             → reset all state
    """

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._chunks: List[TranscriptChunk] = []
        self._summary: str = ""          # compressed older content
        self._approx_token_count: int = 0
        self._llm = None                 # lazy-initialised to avoid import cost at startup
    # ── Public API ────────────────────────────────────────────────────────────

    def append(self, chunk: TranscriptChunk) -> None:
        """Add a new transcript chunk; triggers summarisation if over limit."""
        with self._lock:
            self._chunks.append(chunk)
            self._approx_token_count += self._estimate_tokens(chunk.text)
            if self._approx_token_count > BUFFER_MAX_TOKENS:
                self._summarise_old_chunks()

    def get_recent_chunks(self, n: int) -> list:
        """
        Return the last `n` finalised transcript chunks as plain strings.
        Used to build a short conversation window around a detected question
        so the agent understands what was being discussed before the question.
        """
        with self._lock:
            return [str(c) for c in self._chunks[-n:]]


    def get_context(self) -> str:
        """
        Return the full context string for agent consumption:
            [Older context summary]
            ---
            [Recent verbatim transcript]
        """
        with self._lock:
            verbatim = "\n".join(str(c) for c in self._chunks)
            if self._summary:
                return (
                    "=== EARLIER MEETING SUMMARY ===\n"
                    f"{self._summary}\n\n"
                    "=== RECENT TRANSCRIPT (verbatim) ===\n"
                    f"{verbatim}"
                )
            return f"=== MEETING TRANSCRIPT ===\n{verbatim}"

    def clear(self) -> None:
        with self._lock:
            self._chunks = []
            self._summary = ""
            self._approx_token_count = 0
        logger.info("RollingBuffer: cleared.")

    @property
    def chunk_count(self) -> int:
        with self._lock:
            return len(self._chunks)


    # ── Internal ──────────────────────────────────────────────────────────────

    def _summarise_old_chunks(self) -> None:
        """
        Summarise the oldest half of the verbatim chunks using the LLM,
        then replace them with the summary. Called while _lock is held.
        """
        if not self._chunks:
            return

        # Keep the most recent 2/3 verbatim so recent context stays rich;
        # summarise only the oldest 1/3.
        split = max(1, len(self._chunks) // 3)
        to_summarise = self._chunks[:split]
        self._chunks = self._chunks[split:]

        text_to_summarise = "\n".join(str(c) for c in to_summarise)

        try:
            llm = self._get_llm()
            prompt = (
                "You are summarising a meeting transcript for a real-time AI copilot. "
                "Preserve all technical details, decisions, names, numbers, and action items. "
                "Be concise but comprehensive.\n\n"
                f"Previous summary (if any): {self._summary or 'None'}\n\n"
                f"New content to incorporate:\n{text_to_summarise}"
            )
            response = llm.invoke(prompt)
            self._summary = response.content if hasattr(response, "content") else str(response)
            logger.info("RollingBuffer: summarised %d chunks.", split)
        except Exception as exc:  # noqa: BLE001
            logger.exception("RollingBuffer: summarisation failed (%s). Keeping verbatim.", exc)
            # Fallback: just keep a raw excerpt as the "summary"
            self._summary = f"[Earlier content — {len(to_summarise)} entries]:\n{text_to_summarise[:1500]}…"

        # Recalculate token count from remaining verbatim chunks
        self._approx_token_count = sum(
            self._estimate_tokens(c.text) for c in self._chunks
        )

    def _get_llm(self):
        """Lazy-initialise the LLM to avoid cold-start cost."""
        if self._llm is None:
            self._llm = _build_llm()
        return self._llm

    @staticmethod
    def _estimate_tokens(text: str) -> int:
        """Rough token estimate: ~4 characters per token (GPT-style)."""
        return max(1, len(text) // 4)
