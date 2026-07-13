"""
backend/agents/detector.py
──────────────────────────
Semantic question detector — Tier 2 of the auto-answer pipeline.

Complements the fast regex detector (Tier 1) by understanding INTENT, not syntax.
Uses a lightweight LLM call on a sliding window of the last N transcript chunks
to recognise all forms of interview questions:

    DIRECT      — "What is your approach to X?"
    BEHAVIORAL  — "Tell me about a time…" / "Walk me through…"
    SITUATIONAL — "Suppose X happened…" / "Imagine your system…"
    IMPLICIT    — Scenario description with no question mark (expects a response)
    PROBING     — Digging deeper into something mentioned earlier
    OPINION     — "What's your take on…"
    CASUAL      — "I'm curious about…" / "I'd love to understand…"
"""

from __future__ import annotations

import json
import logging
import os
import re

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

# ── Detection prompt ──────────────────────────────────────────────────────────
#
# Written to be maximally sensitive to interview question patterns while avoiding
# false positives on pure statement sequences (e.g. the interviewer just
# narrating background).  The key insight is that in interviews ANYTHING that
# ends a scenario / context-setting passage and implicitly invites a response
# from the candidate counts as a question.

_DETECTION_PROMPT_TEMPLATE = """\
You are monitoring a live technical interview transcript.

Your single job: decide if the INTERVIEWER is asking the CANDIDATE something
in the recent transcript window below — explicitly OR implicitly.

Interview questions appear in many disguised forms:

  DIRECT      "What is your approach to X?" / "How did you handle Y?"
  BEHAVIORAL  "Tell me about a time…" / "Describe a situation where…"
              "Walk me through…" / "Give me an example of…"
              "Have you ever…" / "Can you share a time when…"
  SITUATIONAL "Suppose X happened…" / "Imagine your system has this problem…"
              "Let's say you're the lead architect and…"
              "What if the database suddenly…"
  IMPLICIT    Speaker describes a problem or scenario then STOPS.
              No question mark. No interrogative word. Pure context + pause.
              This is VERY common in senior tech interviews.
              Example: "So we had 15 services go down and the team was stuck."
              → Clearly asking "what would you have done?"
  PROBING     Building on a previous answer to dig deeper.
              "You mentioned Kubernetes earlier — how did that deployment go?"
  OPINION     "What's your take on…" / "What do you think about…"
              "How do you feel about microservices vs monolith here?"
  CASUAL      "I'm curious about how you structured that team"
              "Would be interesting to know your thought process on…"
              "I'd love to understand how you approached…"

Be SENSITIVE. A scenario description alone, ending with no clear resolution,
is asking "what would you do?" even if those words never appear.

However, do NOT fire if the window is just background chitchat with no
implicit or explicit ask (e.g. "Yes we use AWS" / "The company has 500 engineers").

Transcript window (last {n} chunks, chronological — oldest first):
───────────────────────────────────────────────────────────────────
{window}
───────────────────────────────────────────────────────────────────

Respond with ONLY valid JSON on a single line, nothing else:
{{"is_question": true/false, "question": "<the core question being asked, \
phrased clearly, or null if not a question>", \
"type": "<DIRECT|BEHAVIORAL|SITUATIONAL|IMPLICIT|PROBING|OPINION|CASUAL|NONE>"}}
"""


def _build_detector_llm():
    """Build a fast, cheap LLM for question detection (not the heavy specialist model)."""
    provider = os.getenv("LLM_PROVIDER", "groq").lower()
    try:
        if provider == "groq":
            from langchain_groq import ChatGroq  # type: ignore[import]
            # Use the fastest Groq model — we only need classification, not deep reasoning
            model = os.getenv("DETECTOR_MODEL", "llama-3.1-8b-instant")
            return ChatGroq(
                model=model,
                temperature=0,
                groq_api_key=os.getenv("GROQ_API_KEY"),
                max_tokens=120,   # we only need a short JSON response
            )
        if provider == "openai":
            from langchain_openai import ChatOpenAI  # type: ignore[import]
            model = os.getenv("DETECTOR_MODEL", "gpt-4o-mini")
            return ChatOpenAI(model=model, temperature=0, max_tokens=120)
        if provider == "gemini":
            from langchain_google_genai import ChatGoogleGenerativeAI  # type: ignore[import]
            model = os.getenv("DETECTOR_MODEL", "gemini-1.5-flash")
            return ChatGoogleGenerativeAI(model=model, temperature=0)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Detector LLM build failed: %s", exc)
    return None


# Module-level singleton (avoids re-instantiation on every call)
_detector_llm = None


def _get_detector_llm():
    global _detector_llm
    if _detector_llm is None:
        _detector_llm = _build_detector_llm()
    return _detector_llm


# ── JSON extraction helper ────────────────────────────────────────────────────

_JSON_RE = re.compile(r'\{.*?\}', re.DOTALL)


def _parse_detection_response(raw: str) -> dict | None:
    """
    Safely parse the LLM's JSON response.  Handles models that wrap the JSON
    in extra text or markdown code fences despite being told not to.
    """
    # Try direct parse first
    try:
        return json.loads(raw.strip())
    except json.JSONDecodeError:
        pass
    # Extract first JSON object from response
    m = _JSON_RE.search(raw)
    if m:
        try:
            return json.loads(m.group())
        except json.JSONDecodeError:
            pass
    logger.warning("Detector: could not parse JSON from response: %.120s", raw)
    return None


# ── Public API ────────────────────────────────────────────────────────────────

def semantic_detect(window: list[str]) -> dict | None:
    """
    Run LLM-based question detection on a transcript window.

    Parameters
    ----------
    window : list[str]
        The last N transcript chunks (plain strings), oldest first.

    Returns
    -------
    dict with keys ``question`` (str) and ``type`` (str), or ``None`` if
    no question was detected or the LLM call failed.

    Notes
    -----
    This is a SYNCHRONOUS function designed to be called via
    ``asyncio.run_in_executor`` so it doesn't block the event loop.
    """
    if not window:
        return None

    llm = _get_detector_llm()
    if llm is None:
        logger.warning("Detector: LLM unavailable, skipping semantic check.")
        return None

    window_text = "\n".join(f"[{i+1}] {chunk}" for i, chunk in enumerate(window))
    prompt = _DETECTION_PROMPT_TEMPLATE.format(n=len(window), window=window_text)

    try:
        response = llm.invoke(prompt)
        raw = response.content if hasattr(response, "content") else str(response)
        logger.debug("Detector raw response: %s", raw[:200])

        parsed = _parse_detection_response(raw)
        if parsed is None:
            return None

        is_q    = parsed.get("is_question", False)
        question = parsed.get("question") or ""
        q_type  = parsed.get("type", "DIRECT").upper()

        if not is_q or not question or q_type == "NONE":
            logger.debug("Detector: no question in window (type=%s)", q_type)
            return None

        logger.info(
            "Detector ✅ [%s] question found: %s",
            q_type, question[:100]
        )
        return {"question": question.strip(), "type": q_type}

    except Exception as exc:  # noqa: BLE001
        logger.exception("Detector LLM call failed: %s", exc)
        return None
