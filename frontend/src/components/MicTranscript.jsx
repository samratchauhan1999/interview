import { useState, useEffect, useRef, useCallback } from 'react'
import './MicTranscript.css'

const API_BASE   = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'
const DISPLAY_LIMIT = 200   // only render last N chunks in DOM (prevents memory leak)
const SCROLL_THRESHOLD = 80 // px from bottom before we consider "scrolled up"

function formatTime(isoStr) {
  try {
    return new Date(isoStr).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
  } catch { return '--:--:--' }
}

function formatDuration(secs) {
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

/* ── Word-by-word reveal animation ──────────────────────────────────────── */
function AnimatedText({ text, animate }) {
  const words = text.split(/\s+/).filter(Boolean)
  return (
    <>
      {words.map((w, i) => (
        <span
          key={i}
          className={`word${animate ? ' word--reveal' : ''}`}
          style={{ animationDelay: animate ? `${i * 42}ms` : '0ms' }}
        >
          {w}{' '}
        </span>
      ))}
    </>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   MicTranscript — Corpus-based semantic chunking

   Philosophy
   ──────────
   Instead of labelling WHO spoke, we capture WHAT was said as sequential
   semantic units (corpora). Each natural pause detected by the browser's
   VAD produces one corpus chunk. The LLM receives the full conversation
   flow as an ordered sequence of speech segments — ideal for understanding
   context, decisions, and narrative without speaker-identity noise.

   Scalability (1-hour+ calls)
   ───────────────────────────
   • One getUserMedia() call — mic stream stays alive for the full session
   • Web Speech API auto-restarts on every onend (Chrome stops after ~1 min)
   • Exponential backoff on consecutive errors (0 → 200 → 400 → max 3s)
   • Page Visibility API restarts recognition when tab comes back into focus
   • Only last DISPLAY_LIMIT chunks are rendered in the DOM
   • All chunks are sent to the backend regardless of display limit
   ═══════════════════════════════════════════════════════════════════════════ */
export default function MicTranscript({ sessionActive, externalChunks, onClear }) {
  const [supported, setSupported]     = useState(true)
  const [listening, setListening]     = useState(false)
  const [interimText, setInterimText] = useState('')
  const [sessionSecs, setSessionSecs] = useState(0)
  const [isScrolledUp, setIsScrolledUp] = useState(false)  // user scrolled away from live

  const recognitionRef = useRef(null)
  const streamRef      = useRef(null)
  const restartRef     = useRef(false)
  const errorCountRef  = useRef(0)
  const timerRef       = useRef(null)
  const feedRef        = useRef(null)

  /* ── Browser support ─────────────────────────────────────────────────── */
  useEffect(() => {
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      setSupported(false)
    }
  }, [])

  /* ── Auto-scroll to bottom only when NOT scrolled up ───────────────── */
  const scrollToBottom = useCallback(() => {
    if (!feedRef.current) return
    feedRef.current.scrollTo({ top: feedRef.current.scrollHeight, behavior: 'smooth' })
    setIsScrolledUp(false)
  }, [])

  useEffect(() => {
    if (!isScrolledUp && feedRef.current) {
      feedRef.current.scrollTop = feedRef.current.scrollHeight
    }
  }, [externalChunks, isScrolledUp])

  /* ── Scroll position watcher ──────────────────────────────────── */
  useEffect(() => {
    const el = feedRef.current
    if (!el) return
    const handleScroll = () => {
      const distFromBottom = el.scrollHeight - el.scrollTop - el.clientHeight
      setIsScrolledUp(distFromBottom > SCROLL_THRESHOLD)
    }
    el.addEventListener('scroll', handleScroll, { passive: true })
    return () => el.removeEventListener('scroll', handleScroll)
  }, [])

  /* ── Session timer ───────────────────────────────────────────────────── */
  const startTimer = () => {
    setSessionSecs(0)
    timerRef.current = setInterval(() => setSessionSecs(s => s + 1), 1000)
  }
  const stopTimer  = () => { clearInterval(timerRef.current); timerRef.current = null }

  /* ── Inject one corpus chunk to backend ──────────────────────────────── */
  const injectChunk = useCallback(async (text) => {
    if (!text.trim()) return
    try {
      await fetch(`${API_BASE}/session/inject`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        // speaker is intentionally empty — corpus mode
        body: JSON.stringify({ text: text.trim(), is_final: true, speaker: '' }),
      })
    } catch (err) {
      console.warn('[MicTranscript] inject failed:', err)
    }
  }, [])

  /* ── Build and start one SpeechRecognition instance ─────────────────── */
  const startRecognition = useCallback(() => {
    if (!restartRef.current) return

    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    const recognition = new SR()
    recognition.lang            = 'en-US'
    recognition.continuous      = true
    recognition.interimResults  = true
    recognition.maxAlternatives = 1
    recognitionRef.current = recognition

    recognition.onstart = () => {
      errorCountRef.current = 0
      setListening(true)
    }

    recognition.onresult = (event) => {
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i]
        if (result.isFinal) {
          // Each isFinal = one natural speech pause = one corpus chunk
          injectChunk(result[0].transcript)
          setInterimText('')
        } else {
          interim += result[0].transcript
        }
      }
      if (interim) setInterimText(interim)
    }

    recognition.onerror = (e) => {
      if (e.error === 'no-speech') return   // normal — browser detects silence
      console.warn('[MicTranscript] error:', e.error)
      errorCountRef.current++
    }

    recognition.onend = () => {
      setInterimText('')
      if (!restartRef.current) { setListening(false); return }
      // Auto-restart with exponential backoff
      const delay = Math.min(3000, errorCountRef.current * 200)
      setTimeout(startRecognition, delay)
    }

    try { recognition.start() }
    catch { setTimeout(startRecognition, 800) }
  }, [injectChunk])

  /* ── Page Visibility — restart if tab regains focus ─────────────────── */
  useEffect(() => {
    const handle = () => {
      if (document.visibilityState === 'visible' && restartRef.current) {
        recognitionRef.current?.stop()   // triggers onend → restart
      }
    }
    document.addEventListener('visibilitychange', handle)
    return () => document.removeEventListener('visibilitychange', handle)
  }, [])

  /* ── Public: start mic ───────────────────────────────────────────────── */
  const startListening = useCallback(async () => {
    if (!sessionActive || !supported) return
    if (!streamRef.current) {
      try {
        streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true })
      } catch {
        alert('Microphone access denied.\nPlease allow mic access in your browser settings.')
        return
      }
    }
    restartRef.current = true
    errorCountRef.current = 0
    startTimer()
    startRecognition()
  }, [sessionActive, supported, startRecognition])

  /* ── Public: stop mic ────────────────────────────────────────────────── */
  const stopListening = useCallback(() => {
    restartRef.current = false
    recognitionRef.current?.stop()
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    stopTimer()
    setListening(false)
    setInterimText('')
  }, [])

  /* ── Stop when session ends ──────────────────────────────────────────── */
  useEffect(() => {
    if (!sessionActive && listening) stopListening()
  }, [sessionActive, listening, stopListening])

  /* ── Cleanup on unmount ──────────────────────────────────────────────── */
  useEffect(() => () => {
    restartRef.current = false
    recognitionRef.current?.stop()
    streamRef.current?.getTracks().forEach(t => t.stop())
    stopTimer()
  }, [])

  /* ── Derived display values ──────────────────────────────────────────── */
  const totalChunks   = externalChunks.length
  const displayChunks = externalChunks.slice(-DISPLAY_LIMIT)
  const hiddenCount   = totalChunks - displayChunks.length
  const totalWords    = externalChunks.reduce((n, c) => n + c.text.split(/\s+/).length, 0)
  // global index offset so corpus numbers are always accurate even when virtualised
  const indexOffset   = hiddenCount

  /* ═══════════════════════════════ Render ════════════════════════════════ */
  return (
    <div className="mic-panel">

      {/* ── Header ────────────────────────────────────────────────────── */}
      <div className="mic-panel__header">
        <div className="mic-panel__title-row">
          <div className="mic-panel__title">
            <div className="mic-panel__title-dot" />
            Live Transcript
            {listening && (
              <span className="rec-dot">● {formatDuration(sessionSecs)}</span>
            )}
          </div>

          {totalChunks > 0 && (
            <div className="mic-panel__stats">
              <span title="Total corpus chunks">{totalChunks} chunks</span>
              <span title="Total words in context">{totalWords.toLocaleString()} words</span>
              <button className="mic-panel__clear" onClick={onClear}>Clear</button>
            </div>
          )}
        </div>

        {!supported && (
          <div className="mic-panel__compat-warning">
            ⚠ <strong>Chrome</strong> or <strong>Edge</strong> required for speech recognition.
            Firefox / Safari are not supported.
          </div>
        )}

        {supported && (
          <div className="mic-controls">
            {!listening ? (
              <button
                id="btn-start-mic"
                className="mic-btn mic-btn--start"
                onClick={startListening}
                disabled={!sessionActive}
                title={!sessionActive ? 'Start a session first' : 'Start microphone'}
              >
                <span className="mic-btn__icon">🎙️</span> Start Mic
              </button>
            ) : (
              <button
                id="btn-stop-mic"
                className="mic-btn mic-btn--stop"
                onClick={stopListening}
              >
                <span className="mic-btn__icon">⏹</span> Stop Mic
              </button>
            )}

            {listening && (
              <div className="corpus-mode-badge">
                📄 Corpus mode — capturing semantic chunks
              </div>
            )}
          </div>
        )}
      </div>

      {/* ── Scrollable history feed ───────────────────────────────────── */}
      <div className="mic-panel__feed" ref={feedRef}>

        {hiddenCount > 0 && (
          <div className="hidden-chunks-notice">
            ↑ {hiddenCount} earlier chunks in session context (not shown)
          </div>
        )}

        {displayChunks.length === 0 ? (
          <div className="mic-panel__empty">
            <div className="mic-panel__empty-icon">🎙️</div>
            <div className="mic-panel__empty-text">
              {!sessionActive
                ? 'Start a session first,\nthen click "Start Mic".'
                : 'Click "Start Mic" and speak.\n\nEach natural pause creates\na new context chunk for the LLM.'}
            </div>
          </div>
        ) : (
          <>
            {/* Finalised corpus chunks only — interim lives outside the scroll area */}
            {displayChunks.map((chunk, idx) => {
              const corpusIdx = indexOffset + idx + 1
              const isLast    = idx === displayChunks.length - 1
              return (
                <div key={`${chunk.timestamp}-${idx}`} className="corpus-block">
                  <div className="corpus-block__meta">
                    <span className="corpus-idx">#{corpusIdx}</span>
                    <span className="corpus-time">{formatTime(chunk.timestamp)}</span>
                  </div>
                  <p className="corpus-text">
                    <AnimatedText text={chunk.text} animate={isLast && !isScrolledUp} />
                  </p>
                </div>
              )
            })}
          </>
        )}
      </div>

      {/* ── "Jump to live" button — appears when user has scrolled up ──── */}
      {isScrolledUp && listening && (
        <button
          className="live-jump-btn"
          onClick={scrollToBottom}
          title="Scroll to latest transcript"
        >
          ↓ Jump to Live
        </button>
      )}

      {/* ── Sticky live caption bar — ALWAYS visible, never scrolls away ── */}
      {listening && (
        <div className={`live-caption-bar${interimText ? ' live-caption-bar--active' : ' live-caption-bar--waiting'}`}>
          <div className="live-caption-bar__label">
            <span className="live-caption-bar__dot" />
            Now speaking
          </div>
          <p className="live-caption-bar__text">
            {interimText
              ? <>{interimText}<span className="typing-cursor" /></>
              : <span className="live-caption-bar__idle">Listening for speech…</span>
            }
          </p>
        </div>
      )}

      {!sessionActive && (
        <div className="mic-panel__not-started">
          ⚠ Click <strong>▶ Start Session</strong> first, then enable the mic
        </div>
      )}
    </div>
  )
}

