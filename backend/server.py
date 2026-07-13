"""
backend/server.py
──────────────────
Aegis FastAPI server.

Endpoints
─────────
GET  /status                  — health check + session state
POST /session/start           — begin audio capture + STT
POST /session/stop            — stop audio capture + STT
POST /session/inject          — manually inject a transcript chunk (for testing)
POST /query                   — route a user query to the correct specialist
WS   /ws/transcript           — push live transcript chunks to connected frontends
"""

from __future__ import annotations

import asyncio
import logging
import os
import re
import time
from collections import deque
from contextlib import asynccontextmanager
from datetime import datetime
from typing import Any, Dict, List, Set

import uvicorn
from dotenv import load_dotenv
from fastapi import FastAPI, File, HTTPException, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel

from backend.agents import Atlas, Nova, Apex, route
from backend.agents.detector import semantic_detect   # Tier 2 — LLM question detector
# NOTE: AudioCapture and stt_client are imported lazily inside _start_session()
# so the server can boot without numpy/sounddevice (audio-only dependency).
from backend.context.rolling_buffer import RollingBuffer, TranscriptChunk

load_dotenv()

# ── Logging ───────────────────────────────────────────────────────────────────
logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s — %(message)s",
)
logger = logging.getLogger("aegis.server")

# ── Global state ──────────────────────────────────────────────────────────────
buffer = RollingBuffer()
agents: Dict[str, Any] = {
    "atlas": Atlas(),
    "nova":  Nova(),
    "apex":  Apex(),
}

audio_capture = None   # AudioCapture instance (lazy-imported)
stt_client = None      # STT client instance (lazy-imported)
session_active: bool = False

# WebSocket connections pool
ws_connections: Set[WebSocket] = set()

# ── Auto-question detection state ─────────────────────────────────────────────
_last_auto_answer_time: float = 0.0
_AUTO_ANSWER_THROTTLE_SECS: float = 3.0   # min gap between auto-answers (Tier 1)
auto_detect_enabled: bool = True           # can be toggled via API

# ── Tier 2: sliding-window semantic detection state ───────────────────────────
# A deque of the last 7 raw transcript chunks feeds the LLM detector.
# The detector runs every _SEMANTIC_TRIGGER_EVERY chunks IF Tier 1 hasn't fired.
_chunk_window: deque = deque(maxlen=7)
_chunks_since_detection: int = 0          # chunks since last question was answered
_SEMANTIC_TRIGGER_EVERY: int = 3          # run LLM check every N new chunks
_last_semantic_check_time: float = 0.0    # separate throttle for Tier 2
_SEMANTIC_THROTTLE_SECS: float = 8.0      # min gap between semantic checks

# ── Question detection patterns ───────────────────────────────────────────────
#
# Strategy: 3-layer detection so we catch questions whether the STT produces
# a "?" mark, an interrogative opener, or hides the question mid-sentence.
#
# Layer 1 — explicit "?"
# Layer 2 — chunk STARTS with an interrogative word
# Layer 3 — interrogative phrase found ANYWHERE inside the chunk
#
# For Layer 3 we look for high-confidence question bigrams:
#   "how would/could/did/do/can/should/will ..."
#   "what happened / what is / what are / what was ..."
#   "why is / why are / why did / why would ..."
#   "can you / could you / would you / should we / do you / did you ..."
#   etc.
#
# When a mid-sentence question is found we extract from that point forward
# so the agent gets a focused question, not the whole noisy chunk.

_QUESTION_START = re.compile(
    r"^\s*(what|how|why|when|where|who|which|whose|whom|"
    r"can|could|should|would|will|shall|may|might|must|"
    r"is|are|was|were|do|does|did|have|has|had)\b",
    re.IGNORECASE,
)

# Mid-sentence interrogative bigrams — high precision, covers spoken language
_EMBEDDED_QUESTION = re.compile(
    r"\b("
    # how + modal/aux
    r"how\s+(?:would|could|should|did|do|can|will|have|has|are|is|was|were|might|shall|may)\b|"
    # what + common continuations
    r"what\s+(?:happened|is|are|was|were|did|would|could|should|have|has|will|do|does|'s)\b|"
    # why + aux
    r"why\s+(?:is|are|was|were|did|do|would|could|should|have|has|will|don't|doesn't|can't|won't)\b|"
    # where/when/who + aux
    r"(?:where|when|who)\s+(?:is|are|was|were|did|do|would|could|should|have|has|will)\b|"
    # modal + you/we/they/I
    r"(?:can|could|should|would|will|may|might)\s+(?:you|we|they|i|one)\b|"
    # do/did/have + you/we
    r"(?:do|did|does|have|has)\s+(?:you|we|they)\b"
    r")",
    re.IGNORECASE,
)


def _extract_question(text: str) -> str | None:
    """
    Finds a question in `text` anywhere — not just at the start.

    Returns a clean question string, or None if no question is found.

    Priority:
      1. Whole text contains '?' → extract from sentence that contains it
      2. Whole text starts with interrogative word (>= 3 words) → return trimmed text
      3. Embedded interrogative phrase found ANYWHERE inside chunk →
         extract from that word to end of chunk
         (handles mid-sentence questions common in STT output)
    """
    stripped = text.strip()
    if not stripped:
        return None

    # Layer 1: explicit question mark anywhere in the chunk
    if "?" in stripped:
        q_pos = stripped.rfind("?")
        fragment = stripped[:q_pos + 1]
        # Walk back to the nearest sentence boundary to isolate the question
        for sep in (". ", "! ", "? "):
            idx = fragment.rfind(sep)
            if idx != -1:
                fragment = fragment[idx + 2:]
                break
        return fragment.strip() or stripped

    # Layer 2: chunk starts with interrogative word (classic question structure)
    word_count = len(stripped.split())
    if word_count >= 3 and _QUESTION_START.match(stripped):
        return stripped

    # Layer 3: deep scan — find interrogative phrase anywhere inside the chunk
    match = _EMBEDDED_QUESTION.search(stripped)
    if match:
        # Extract from the matched interrogative onwards
        question_fragment = stripped[match.start():].strip()
        # Require at least 4 words to avoid single-word false positives
        if len(question_fragment.split()) >= 4:
            return question_fragment

    return None


def _is_question(text: str) -> bool:
    """Returns True if the chunk contains a detectable question anywhere."""
    return _extract_question(text) is not None




# ── App lifecycle ─────────────────────────────────────────────────────────────
@asynccontextmanager
async def lifespan(app: FastAPI):
    logger.info("🛡️  Aegis backend starting up.")
    yield
    logger.info("🛡️  Aegis backend shutting down.")
    _stop_session()


app = FastAPI(
    title="Aegis — Real-Time AI Meeting Copilot",
    description="Live transcript ingestion + multi-agent specialist routing.",
    version="1.0.0",
    lifespan=lifespan,
)

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],  # Tighten in production
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)


# ── Pydantic schemas ──────────────────────────────────────────────────────────
class QueryRequest(BaseModel):
    query: str
    force_agent: str | None = None  # 'atlas' | 'nova' | 'apex' | None (auto-route)


class InjectRequest(BaseModel):
    text: str
    is_final: bool = True
    speaker: str = ""   # empty = corpus mode; set to a name for speaker-labelled mode


class QueryResponse(BaseModel):
    agent: str
    domain: str
    response: str
    timestamp: str


class StatusResponse(BaseModel):
    session_active: bool
    audio_active: bool
    transcript_chunks: int
    connected_clients: int
    timestamp: str


# ── Helper: broadcast to all WebSocket clients ────────────────────────────────
async def _broadcast(payload: dict) -> None:
    dead: set[WebSocket] = set()
    for ws in ws_connections.copy():
        try:
            await ws.send_json(payload)
        except Exception:  # noqa: BLE001
            dead.add(ws)
    ws_connections.difference_update(dead)


# ── Auto-answer pipeline ──────────────────────────────────────────────────────

async def _answer_and_broadcast(
    question_text: str,
    enriched_query: str,
    question_type: str = "DIRECT",
) -> None:
    """
    Route the given question to the right specialist and broadcast the answer.
    Shared by both Tier 1 (regex) and Tier 2 (semantic) detection paths.
    """
    global _last_auto_answer_time

    # Global throttle — prevents two answers from landing simultaneously
    # (e.g. Tier 1 fires and Tier 2 fires on same window)
    now = time.monotonic()
    if now - _last_auto_answer_time < _AUTO_ANSWER_THROTTLE_SECS:
        logger.debug("Auto-answer throttled (%.1fs since last).", now - _last_auto_answer_time)
        return
    _last_auto_answer_time = now

    try:
        full_context = buffer.get_context()
        specialist_name = route(enriched_query)
        specialist = agents[specialist_name]
        logger.info(
            "Auto-answer [%s] → %s | question: %s",
            question_type, specialist_name, question_text[:80]
        )

        loop = asyncio.get_event_loop()
        response_text = await loop.run_in_executor(
            None, specialist.answer, enriched_query, full_context
        )

        await _broadcast({
            "type":          "auto_answer",
            "question":      question_text,   # clean question shown in UI
            "question_type": question_type,   # DIRECT|BEHAVIORAL|SITUATIONAL|etc.
            "agent":         specialist.name,
            "domain":        specialist.domain,
            "response":      response_text,
            "timestamp":     datetime.utcnow().isoformat(),
        })
        logger.info("✅ Auto-answer sent via %s [%s].", specialist.name, question_type)
    except Exception as exc:  # noqa: BLE001
        logger.exception("Auto-answer pipeline error: %s", exc)


async def _auto_answer(raw_chunk: str) -> None:
    """
    Two-tier question detection pipeline:

    Tier 1 (FAST, 0ms): Regex scan on the current chunk.
        Catches: direct questions, embedded interrogatives, explicit '?'

    Tier 2 (SMART, ~300ms): LLM semantic check on a 7-chunk sliding window.
        Catches: behavioral, situational, implicit, scenario-based, opinion,
        multi-chunk questions that spread over several sentences.
        Runs every 3 chunks ONLY when Tier 1 hasn't fired.
    """
    global _chunks_since_detection, _last_semantic_check_time

    if not auto_detect_enabled:
        return

    # Add chunk to the sliding window (Tier 2 input)
    _chunk_window.append(raw_chunk)

    # ── Tier 1: Fast regex detection ─────────────────────────────────────────
    question_text = _extract_question(raw_chunk)
    if question_text:
        # Regex found a question — enrich with last 5 chunks and answer
        _chunks_since_detection = 0

        recent = buffer.get_recent_chunks(5)
        recent_snippet = "\n".join(recent) if recent else ""
        if recent_snippet:
            enriched = (
                "[Recent conversation — last 5 exchanges]:\n"
                f"{recent_snippet}\n\n"
                f"[Question being asked]: {question_text}"
            )
        else:
            enriched = question_text

        await _answer_and_broadcast(question_text, enriched, question_type="DIRECT")
        return

    # ── Tier 2: LLM semantic detection on sliding window ─────────────────────
    _chunks_since_detection += 1

    # Only run semantic check every N chunks
    if _chunks_since_detection < _SEMANTIC_TRIGGER_EVERY:
        return

    # Separate throttle so semantic checks don't overlap or spam
    now = time.monotonic()
    if now - _last_semantic_check_time < _SEMANTIC_THROTTLE_SECS:
        logger.debug(
            "Semantic detector throttled (%.1fs since last check).",
            now - _last_semantic_check_time
        )
        return

    _last_semantic_check_time = now
    _chunks_since_detection = 0   # reset so we don't re-check same window immediately

    window_snapshot = list(_chunk_window)   # thread-safe snapshot
    logger.info("🔬 Running semantic question detector on %d-chunk window…", len(window_snapshot))

    loop = asyncio.get_event_loop()
    result = await loop.run_in_executor(None, semantic_detect, window_snapshot)

    if result is None:
        logger.debug("Semantic detector: no question in window.")
        return

    question_text = result["question"]
    question_type = result.get("type", "DIRECT")

    # Build enriched query: the full window gives the agent all the context it needs
    window_text = "\n".join(window_snapshot)
    enriched = (
        f"[Interview context — last {len(window_snapshot)} exchanges]:\n"
        f"{window_text}\n\n"
        f"[Core question being asked]: {question_text}"
    )

    await _answer_and_broadcast(question_text, enriched, question_type=question_type)





# ── STT / Audio pipeline ──────────────────────────────────────────────────────
def _on_transcript(text: str, is_final: bool, speaker: str = "Participant 1") -> None:
    """Called by the STT client on each transcript result."""
    chunk = TranscriptChunk(text=text, is_final=is_final, speaker=speaker)
    buffer.append(chunk)
    loop = _get_event_loop()
    asyncio.run_coroutine_threadsafe(
        _broadcast({
            "type": "transcript",
            "text": text,
            "is_final": is_final,
            "speaker": speaker,
            "timestamp": chunk.timestamp.isoformat(),
        }),
        loop,
    )
    # Pass every final chunk to _auto_answer — it does the deep question scan internally
    if is_final and session_active:
        asyncio.run_coroutine_threadsafe(_auto_answer(text), loop)
    logger.debug("Transcript [%s][final=%s]: %s", speaker, is_final, text[:60])


def _get_event_loop() -> asyncio.AbstractEventLoop:
    try:
        return asyncio.get_event_loop()
    except RuntimeError:
        loop = asyncio.new_event_loop()
        asyncio.set_event_loop(loop)
        return loop


def _start_session() -> None:
    """Activate a session — no audio hardware required."""
    global session_active
    if session_active:
        return
    session_active = True
    logger.info("🛡️  Session activated (manual transcript mode).")


def _start_audio_session() -> None:
    """Optionally start local mic/STT capture on top of an active session."""
    global audio_capture, stt_client
    try:
        from backend.audio.stt_client import create_stt_client  # noqa: PLC0415
        from backend.audio.capture import AudioCapture           # noqa: PLC0415
    except ImportError as exc:
        raise RuntimeError(
            "Audio dependencies not installed. "
            "Run: pip install sounddevice numpy assemblyai\n"
            f"Original error: {exc}"
        ) from exc

    if not session_active:
        _start_session()

    stt_client = create_stt_client(_on_transcript)
    stt_client.start()
    audio_capture = AudioCapture(on_chunk=stt_client.send_audio)
    audio_capture.start()
    logger.info("🎙️  Audio capture started.")


def _stop_session() -> None:
    global audio_capture, stt_client, session_active

    if not session_active:
        return

    if audio_capture:
        audio_capture.stop()
        audio_capture = None

    if stt_client:
        stt_client.stop()
        stt_client = None

    session_active = False
    logger.info("⏹️  Session stopped.")


# ── Routes ────────────────────────────────────────────────────────────────────

@app.get("/status", response_model=StatusResponse, tags=["Session"])
async def get_status():
    """Health check and session status."""
    return StatusResponse(
        session_active=session_active,
        audio_active=audio_capture is not None,
        transcript_chunks=buffer.chunk_count,
        connected_clients=len(ws_connections),
        timestamp=datetime.utcnow().isoformat(),
    )


@app.post("/session/start", tags=["Session"])
async def start_session():
    """
    Start a session — no audio hardware required.
    Works in two-laptop mode: paste transcript text via /session/inject.
    """
    if session_active:
        return {"status": "already_running", "message": "Session is already active."}
    _start_session()
    await _broadcast({"type": "session", "session_active": True, "audio_active": False})
    return {"status": "started", "message": "Session active. Paste transcript text via Inject Text."}


@app.post("/session/start-audio", tags=["Session"])
async def start_audio_session():
    """
    Optional: start local microphone + STT capture.
    Only needed if Aegis laptop IS the meeting laptop.
    Requires: sounddevice, numpy, assemblyai installed.
    """
    try:
        _start_audio_session()
        await _broadcast({"type": "session", "session_active": True, "audio_active": True})
        return {"status": "audio_started", "message": "Local audio capture and STT are running."}
    except Exception as exc:  # noqa: BLE001
        logger.exception("Failed to start audio: %s", exc)
        raise HTTPException(status_code=500, detail=str(exc)) from exc


@app.post("/session/stop", tags=["Session"])
async def stop_session():
    """Stop audio capture and STT. Transcript buffer is preserved."""
    if not session_active:
        return {"status": "not_running", "message": "No active session."}
    _stop_session()
    return {"status": "stopped", "message": "Session stopped. Transcript buffer preserved."}


@app.post("/session/reset", tags=["Session"])
async def reset_session():
    """
    Full reset for a fresh conversation:
      • Stops any active audio/STT capture
      • Clears the entire transcript rolling buffer (chunks + summary)
      • Resets the auto-answer throttle so the next question is answered immediately
      • Broadcasts a 'session_reset' event to all connected WebSocket clients
    """
    global _last_auto_answer_time

    # Stop recording if active
    if session_active:
        _stop_session()

    # Wipe transcript context
    buffer.clear()

    # Reset Tier 1 throttle so first question after reset is answered instantly
    _last_auto_answer_time = 0.0

    # Reset Tier 2 sliding window — no old conversation bleeds into new session
    _chunk_window.clear()
    _chunks_since_detection = 0
    _last_semantic_check_time = 0.0

    # Notify all connected frontends so they can clear their local state too
    await _broadcast({"type": "session_reset", "timestamp": datetime.utcnow().isoformat()})

    logger.info("🔄 Session fully reset — buffer, window, and throttles all cleared.")
    return {
        "status": "reset",
        "message": "Session reset. Buffer cleared. Ready for new conversation.",
    }



@app.post("/session/inject", tags=["Session"])
async def inject_transcript(body: InjectRequest):
    """
    Inject a transcript chunk with an optional speaker label.
    The speaker label is displayed word-by-word in the transcript panel.
    Auto-detects questions in final chunks and triggers an agent response.
    """
    chunk = TranscriptChunk(text=body.text, is_final=body.is_final, speaker=body.speaker)
    buffer.append(chunk)
    await _broadcast({
        "type": "transcript",
        "text": body.text,
        "is_final": body.is_final,
        "speaker": body.speaker,
        "timestamp": chunk.timestamp.isoformat(),
    })
    # Pass every final chunk to _auto_answer — it does the deep question scan internally
    if body.is_final and session_active:
        asyncio.create_task(_auto_answer(body.text))
    return {"status": "injected", "speaker": body.speaker, "chunk_count": buffer.chunk_count}



class AutoDetectRequest(BaseModel):
    enabled: bool


@app.post("/session/auto-detect", tags=["Session"])
async def set_auto_detect(body: AutoDetectRequest):
    """Enable or disable automatic question detection."""
    global auto_detect_enabled
    auto_detect_enabled = body.enabled
    logger.info("Auto-detect questions: %s", "ON" if body.enabled else "OFF")
    await _broadcast({"type": "auto_detect", "enabled": body.enabled})
    return {"status": "ok", "auto_detect_enabled": auto_detect_enabled}


# ── Document extraction helpers ───────────────────────────────────────────────

def _extract_pdf(content: bytes) -> str:
    """Extract text from a PDF file."""
    try:
        import io
        from pypdf import PdfReader
        reader = PdfReader(io.BytesIO(content))
        pages = []
        for page in reader.pages:
            text = page.extract_text()
            if text and text.strip():
                pages.append(text.strip())
        return "\n\n".join(pages)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"PDF extraction failed: {exc}") from exc


def _extract_docx(content: bytes) -> str:
    """Extract text from a DOCX file."""
    try:
        import io
        from docx import Document
        doc = Document(io.BytesIO(content))
        paragraphs = [p.text.strip() for p in doc.paragraphs if p.text.strip()]
        return "\n\n".join(paragraphs)
    except Exception as exc:
        raise HTTPException(status_code=422, detail=f"DOCX extraction failed: {exc}") from exc


def _semantic_chunks(text: str, max_chars: int = 600) -> list[str]:
    """
    Split text into semantic chunks at paragraph boundaries.
    Groups short paragraphs together up to max_chars so the LLM
    gets meaningful units of context, not one-line fragments.
    """
    # Split at double newlines (paragraph breaks)
    paragraphs = [p.strip() for p in text.split("\n\n") if p.strip()]
    chunks: list[str] = []
    current: list[str] = []
    current_len = 0

    for para in paragraphs:
        if current_len + len(para) > max_chars and current:
            chunks.append(" ".join(current))
            current = [para]
            current_len = len(para)
        else:
            current.append(para)
            current_len += len(para)

    if current:
        chunks.append(" ".join(current))

    return [c for c in chunks if c.strip()]


@app.post("/session/upload", tags=["Session"])
async def upload_document(file: UploadFile = File(...)):
    """
    Upload a PDF or DOCX document.
    Extracts text, splits it into semantic paragraph chunks, and injects
    each chunk into the session rolling buffer.
    All connected frontends receive the chunks via WebSocket.
    """
    if not session_active:
        raise HTTPException(
            status_code=400,
            detail="No active session. Start a session before uploading documents.",
        )

    filename = (file.filename or "").lower()
    if not (filename.endswith(".pdf") or filename.endswith(".docx")):
        raise HTTPException(
            status_code=415,
            detail="Unsupported file type. Only PDF (.pdf) and Word (.docx) files are accepted.",
        )

    content = await file.read()
    if len(content) > 20 * 1024 * 1024:  # 20 MB limit
        raise HTTPException(status_code=413, detail="File too large. Maximum size is 20 MB.")

    # Extract text
    if filename.endswith(".pdf"):
        text = _extract_pdf(content)
    else:
        text = _extract_docx(content)

    if not text.strip():
        raise HTTPException(
            status_code=422,
            detail="Could not extract any readable text from the document."
        )

    # Split into semantic chunks and inject
    chunks = _semantic_chunks(text)
    source_label = f"[doc:{file.filename}]"
    injected = 0

    for chunk_text in chunks:
        labelled = f"{source_label} {chunk_text}"
        chunk = TranscriptChunk(text=labelled, is_final=True, speaker="")
        buffer.append(chunk)
        await _broadcast({
            "type": "transcript",
            "text": labelled,
            "is_final": True,
            "speaker": "",
            "timestamp": chunk.timestamp.isoformat(),
        })
        injected += 1

    logger.info("Document uploaded: %s → %d chunks injected.", file.filename, injected)
    return {
        "status": "uploaded",
        "filename": file.filename,
        "chunks_injected": injected,
        "total_context_chunks": buffer.chunk_count,
    }


@app.post("/query", response_model=QueryResponse, tags=["Agents"])
async def query_agents(body: QueryRequest):
    """
    Route a question to a specialist agent.
    If force_agent is set (atlas/nova/apex), skip auto-routing.
    Otherwise the router picks the best specialist automatically.
    """
    if not body.query.strip():
        raise HTTPException(status_code=400, detail="Query cannot be empty.")

    context = buffer.get_context()

    # Honour force_agent override, otherwise auto-route
    if body.force_agent and body.force_agent.lower() in agents:
        specialist = agents[body.force_agent.lower()]
        logger.info("Forced agent: %s", body.force_agent)
    else:
        specialist_name = route(body.query)
        specialist = agents[specialist_name]

    loop = asyncio.get_event_loop()
    response_text = await loop.run_in_executor(
        None,
        specialist.answer,
        body.query,
        context,
    )

    return QueryResponse(
        agent=specialist.name,
        domain=specialist.domain,
        response=response_text,
        timestamp=datetime.utcnow().isoformat(),
    )


@app.websocket("/ws/transcript")
async def ws_transcript(websocket: WebSocket):
    """
    WebSocket endpoint. Pushes live transcript chunks and session events
    to connected frontend clients.
    """
    await websocket.accept()
    ws_connections.add(websocket)
    logger.info("WebSocket client connected. Total: %d", len(ws_connections))

    # Send the current buffer state on connect
    await websocket.send_json({
        "type": "init",
        "context": buffer.get_context(),
        "session_active": session_active,
    })

    try:
        while True:
            # Keep-alive: wait for any message from client
            data = await websocket.receive_text()
            if data == "ping":
                await websocket.send_text("pong")
    except WebSocketDisconnect:
        ws_connections.discard(websocket)
        logger.info("WebSocket client disconnected. Total: %d", len(ws_connections))


# ── Entry point ───────────────────────────────────────────────────────────────
if __name__ == "__main__":
    uvicorn.run(
        "backend.server:app",
        host=os.getenv("HOST", "0.0.0.0"),
        port=int(os.getenv("PORT", "8000")),
        reload=True,
        log_level="info",
    )
