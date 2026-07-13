"""
backend/audio/capture.py
────────────────────────
Captures real-time audio from a named input device (e.g. BlackHole 2ch)
and streams raw PCM chunks to a callback for downstream STT processing.
"""

from __future__ import annotations

import logging
import os
import queue
import threading
from typing import Callable

import numpy as np
import sounddevice as sd
from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

# ── Constants ────────────────────────────────────────────────────────────────
SAMPLE_RATE: int = 16_000       # Hz — 16kHz is standard for STT
CHANNELS: int = 1               # Mono
DTYPE: str = "int16"            # PCM 16-bit
CHUNK_DURATION_MS: int = 100    # Send a chunk every 100 ms
FRAMES_PER_CHUNK: int = int(SAMPLE_RATE * CHUNK_DURATION_MS / 1000)


class AudioCapture:
    """
    Captures system audio from a virtual device and delivers raw PCM
    chunks to a caller-supplied callback.

    Usage
    -----
    >>> cap = AudioCapture(on_chunk=my_callback)
    >>> cap.start()
    >>> ...
    >>> cap.stop()
    """

    def __init__(self, on_chunk: Callable[[bytes], None]) -> None:
        self._on_chunk = on_chunk
        self._device_name: str = os.getenv("AUDIO_DEVICE_NAME", "BlackHole 2ch")
        self._stream: sd.InputStream | None = None
        self._running = threading.Event()
        self._audio_queue: queue.Queue[bytes] = queue.Queue()
        self._dispatch_thread: threading.Thread | None = None

    # ── Public API ───────────────────────────────────────────────────────────

    def start(self) -> None:
        """Begin audio capture. Non-blocking — uses a background thread."""
        device_index = self._resolve_device()
        logger.info("AudioCapture: starting on device '%s' (index %s)", self._device_name, device_index)

        self._running.set()

        self._stream = sd.InputStream(
            samplerate=SAMPLE_RATE,
            channels=CHANNELS,
            dtype=DTYPE,
            device=device_index,
            blocksize=FRAMES_PER_CHUNK,
            callback=self._sounddevice_callback,
        )
        self._stream.start()

        self._dispatch_thread = threading.Thread(target=self._dispatch_loop, daemon=True)
        self._dispatch_thread.start()

        logger.info("AudioCapture: capturing at %d Hz, chunk=%d ms", SAMPLE_RATE, CHUNK_DURATION_MS)

    def stop(self) -> None:
        """Stop audio capture gracefully."""
        logger.info("AudioCapture: stopping.")
        self._running.clear()
        if self._stream:
            self._stream.stop()
            self._stream.close()
            self._stream = None
        if self._dispatch_thread:
            self._dispatch_thread.join(timeout=2)

    @property
    def is_running(self) -> bool:
        return self._running.is_set()

    # ── Internal ─────────────────────────────────────────────────────────────

    def _sounddevice_callback(
        self,
        indata: np.ndarray,
        frames: int,
        time,        # noqa: ANN001
        status: sd.CallbackFlags,
    ) -> None:
        """Called by sounddevice on each audio block (runs in audio thread)."""
        if status:
            logger.warning("AudioCapture callback status: %s", status)
        if self._running.is_set():
            self._audio_queue.put(indata.tobytes())

    def _dispatch_loop(self) -> None:
        """Drains the audio queue and calls the user's callback (runs in dispatch thread)."""
        while self._running.is_set():
            try:
                chunk = self._audio_queue.get(timeout=0.2)
                self._on_chunk(chunk)
            except queue.Empty:
                continue
            except Exception as exc:  # noqa: BLE001
                logger.exception("AudioCapture dispatch error: %s", exc)

    def _resolve_device(self) -> int | None:
        """Find the device index by name, or return None to use system default."""
        devices = sd.query_devices()
        for idx, dev in enumerate(devices):
            if self._device_name.lower() in dev["name"].lower():
                return idx
        logger.warning(
            "AudioCapture: device '%s' not found. Available devices:\n%s",
            self._device_name,
            sd.query_devices(),
        )
        logger.warning("AudioCapture: falling back to system default input device.")
        return None
