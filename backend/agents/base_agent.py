"""
backend/agents/base_agent.py
─────────────────────────────
Abstract base class for all Aegis specialist agents.
"""

from __future__ import annotations

import logging
import os
from abc import ABC, abstractmethod

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

LLM_PROVIDER: str = os.getenv("LLM_PROVIDER", "groq").lower()

# ── Shared Aegis behavioural rules injected into every specialist ─────────────
AEGIS_CORE_RULES = """
CRITICAL OUTPUT RULES — READ CAREFULLY:

You are a silent AI copilot helping a user who is LISTENING to a live meeting
and needs to reply out loud. Your response will be READ and SPOKEN by a
non-expert in real time.

TONE AND FORMAT:
- Write in clear, natural, spoken English — as if a trusted senior colleague
  is whispering a prepared answer the user can say in the next 30 seconds.
- NO bullet points. NO numbered lists. NO asterisks. NO dashes as list markers.
  NO markdown of any kind. Plain sentences only.
- Keep it to 3–5 sentences maximum. Short paragraphs are fine if needed.
- Use simple vocabulary. Avoid jargon unless the meeting clearly used it.
- If you must compare options, write: "Option A does X, whereas Option B does Y."
- Do NOT start with "Great question" or "Certainly" or any filler phrase.
- Do NOT use symbols like *, **, •, >, #, or _.

GROUNDING:
- Base answers only on the meeting transcript and established technical facts.
- If context is thin, say: "Based on what was discussed, ..." and give the
  most practical, safe answer.
- Do NOT invent numbers, decisions, or product names not mentioned in the meeting.
- Do NOT say you are an AI. Respond as a knowledgeable colleague.
"""


def _clean_markdown(text: str) -> str:
    """Strip any accidental markdown characters from the response."""
    import re
    # Remove bold/italic markers
    text = re.sub(r'\*{1,3}(.*?)\*{1,3}', r'\1', text)
    # Remove leading bullet/dash markers on lines
    text = re.sub(r'^\s*[\*\-•]\s+', '', text, flags=re.MULTILINE)
    # Remove numbered list markers (1. 2. etc.)
    text = re.sub(r'^\s*\d+\.\s+', '', text, flags=re.MULTILINE)
    # Remove markdown headers
    text = re.sub(r'^#{1,6}\s+', '', text, flags=re.MULTILINE)
    # Collapse multiple blank lines
    text = re.sub(r'\n{3,}', '\n\n', text)
    return text.strip()


def _build_llm():
    """Build the shared LLM instance for agents."""
    if LLM_PROVIDER == "groq":
        from langchain_groq import ChatGroq  # type: ignore[import]
        model = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")
        logger.info("Agents: using Groq LLM (%s)", model)
        return ChatGroq(model=model, temperature=0.2, groq_api_key=os.getenv("GROQ_API_KEY"))
    if LLM_PROVIDER == "openai":
        from langchain_openai import ChatOpenAI  # type: ignore[import]
        model = os.getenv("OPENAI_MODEL", "gpt-4o")
        logger.info("Agents: using OpenAI LLM (%s)", model)
        return ChatOpenAI(model=model, temperature=0.2)
    if LLM_PROVIDER == "gemini":
        from langchain_google_genai import ChatGoogleGenerativeAI  # type: ignore[import]
        model = os.getenv("GEMINI_MODEL", "gemini-1.5-pro")
        logger.info("Agents: using Gemini LLM (%s)", model)
        return ChatGoogleGenerativeAI(model=model, temperature=0.2)
    raise ValueError(f"Unknown LLM_PROVIDER='{LLM_PROVIDER}'. Choose: groq | openai | gemini")


class SpecialistAgent(ABC):
    """
    Abstract base for Atlas, Nova, and Apex.

    Subclasses must implement:
        name: str property
        domain: str property
        system_prompt: str property
    """

    _shared_llm = None  # Class-level shared LLM to avoid re-instantiation

    @property
    @abstractmethod
    def name(self) -> str:
        """Human-readable specialist name (e.g. 'Atlas')."""

    @property
    @abstractmethod
    def domain(self) -> str:
        """One-line domain description for logging."""

    @property
    @abstractmethod
    def system_prompt(self) -> str:
        """Domain-specific system prompt."""

    def answer(self, query: str, context: str) -> str:
        """
        Answer the user's query using the meeting context.

        Parameters
        ----------
        query   : The user's typed question.
        context : The full rolling buffer context string.

        Returns
        -------
        Clean, spoken-prose response with no markdown.
        """
        llm = self._get_llm()
        full_prompt = (
            f"{self.system_prompt}\n\n"
            f"{AEGIS_CORE_RULES}\n\n"
            f"--- MEETING CONTEXT ---\n{context}\n"
            f"--- END OF CONTEXT ---\n\n"
            f"USER QUERY: {query}"
        )
        logger.info("%s handling query: %s", self.name, query[:80])
        try:
            response = llm.invoke(full_prompt)
            raw = response.content if hasattr(response, "content") else str(response)
            return _clean_markdown(raw)
        except Exception as exc:  # noqa: BLE001
            logger.exception("%s error: %s", self.name, exc)
            return f"Sorry, there was a technical issue getting a response: {exc}"

    @classmethod
    def _get_llm(cls):
        if cls._shared_llm is None:
            cls._shared_llm = _build_llm()
        return cls._shared_llm
