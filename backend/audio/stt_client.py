"""
backend/audio/stt_client.py
────────────────────────────
Real-time Speech-to-Text client.
Supports AssemblyAI (default) and Deepgram via STT_PROVIDER env var.

Emits transcript text to a caller-supplied callback as chunks arrive.
"""

from __future__ import annotations

import asyncio
import logging
import os
import threading
from typing import Callable

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

STT_PROVIDER = os.getenv("STT_PROVIDER", "assemblyai").lower()


# ── AssemblyAI Real-Time Client ───────────────────────────────────────────────

class AssemblyAISTTClient:
    """
    Streams PCM audio to AssemblyAI's real-time transcription endpoint
    and calls `on_transcript(text: str, is_final: bool)` for each result.
    """

    def __init__(self, on_transcript: Callable[[str, bool], None]) -> None:
        self._on_transcript = on_transcript
        self._api_key = os.getenv("ASSEMBLYAI_API_KEY", "")
        self._transcriber = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        """Initialise the AssemblyAI real-time transcriber."""
        try:
            import assemblyai as aai  # type: ignore[import]
        except ImportError as exc:
            raise RuntimeError("assemblyai package not installed. Run: pip install assemblyai") from exc

        if not self._api_key:
            raise ValueError("ASSEMBLYAI_API_KEY is not set in your .env file.")

        aai.settings.api_key = self._api_key

        def _on_open(session_opened: aai.RealtimeSessionOpened) -> None:
            logger.info("AssemblyAI session opened: %s", session_opened.session_id)

        def _on_data(transcript: aai.RealtimeTranscript) -> None:
            if not transcript.text:
                return
            is_final = isinstance(transcript, aai.RealtimeFinalTranscript)
            self._on_transcript(transcript.text, is_final)

        def _on_error(error: aai.RealtimeError) -> None:
            logger.error("AssemblyAI STT error: %s", error)

        def _on_close() -> None:
            logger.info("AssemblyAI session closed.")

        self._transcriber = aai.RealtimeTranscriber(
            sample_rate=16_000,
            on_open=_on_open,
            on_data=_on_data,
            on_error=_on_error,
            on_close=_on_close,
        )
        self._transcriber.connect()
        logger.info("AssemblyAI STT client connected.")

    def send_audio(self, chunk: bytes) -> None:
        """Push a raw PCM chunk to the transcriber."""
        if self._transcriber:
            self._transcriber.stream(chunk)

    def stop(self) -> None:
        if self._transcriber:
            self._transcriber.close()
            self._transcriber = None
        logger.info("AssemblyAI STT client stopped.")


# ── Deepgram Real-Time Client ─────────────────────────────────────────────────

class DeepgramSTTClient:
    """
    Streams PCM audio to Deepgram's live transcription endpoint
    and calls `on_transcript(text: str, is_final: bool)` for each result.
    """

    def __init__(self, on_transcript: Callable[[str, bool], None]) -> None:
        self._on_transcript = on_transcript
        self._api_key = os.getenv("DEEPGRAM_API_KEY", "")
        self._connection = None
        self._loop: asyncio.AbstractEventLoop | None = None
        self._thread: threading.Thread | None = None

    def start(self) -> None:
        try:
            from deepgram import DeepgramClient, LiveOptions, LiveTranscriptionEvents  # type: ignore[import]
        except ImportError as exc:
            raise RuntimeError("deepgram-sdk not installed. Run: pip install deepgram-sdk") from exc

        if not self._api_key:
            raise ValueError("DEEPGRAM_API_KEY is not set in your .env file.")

        dg = DeepgramClient(self._api_key)
        self._connection = dg.listen.live.v("1")

        def _on_message(_, result, **__) -> None:
            sentence = result.channel.alternatives[0].transcript
            if not sentence:
                return
            is_final = result.is_final
            self._on_transcript(sentence, is_final)

        self._connection.on(LiveTranscriptionEvents.Transcript, _on_message)
        options = LiveOptions(model="nova-2", language="en", smart_format=True)
        self._connection.start(options)
        logger.info("Deepgram STT client connected.")

    def send_audio(self, chunk: bytes) -> None:
        if self._connection:
            self._connection.send(chunk)

    def stop(self) -> None:
        if self._connection:
            self._connection.finish()
            self._connection = None
        logger.info("Deepgram STT client stopped.")


# ── Factory ───────────────────────────────────────────────────────────────────

def create_stt_client(on_transcript: Callable[[str, bool], None]):
    """
    Factory: return the correct STT client based on STT_PROVIDER env var.
    """
    if STT_PROVIDER == "deepgram":
        logger.info("Using Deepgram STT client.")
        return DeepgramSTTClient(on_transcript)
    logger.info("Using AssemblyAI STT client (default).")
    return AssemblyAISTTClient(on_transcript)
