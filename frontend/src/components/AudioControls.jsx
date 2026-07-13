import { useState, useEffect, useRef, useCallback } from 'react'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'

function formatDuration(secs) {
  const h = Math.floor(secs / 3600)
  const m = Math.floor((secs % 3600) / 60)
  const s = secs % 60
  return h > 0
    ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`
    : `${m}:${String(s).padStart(2, '0')}`
}

/* ── AudioControls
   Mic capture with robust auto-restart for 1-hour+ sessions.
   Injects each finalised speech segment as a corpus chunk to the backend.
   No display logic — corpus blocks are rendered by ContextPanel.
─────────────────────────────────────────────────────────────── */
export default function AudioControls({ sessionActive, interimText, onInterimChange }) {
  const [supported, setSupported]     = useState(true)
  const [listening, setListening]     = useState(false)
  const [sessionSecs, setSessionSecs] = useState(0)

  const recognitionRef = useRef(null)
  const streamRef      = useRef(null)
  const restartRef     = useRef(false)
  const errorCountRef  = useRef(0)
  const timerRef       = useRef(null)

  useEffect(() => {
    if (!(window.SpeechRecognition || window.webkitSpeechRecognition)) {
      setSupported(false)
    }
  }, [])

  const startTimer = () => {
    setSessionSecs(0)
    timerRef.current = setInterval(() => setSessionSecs(s => s + 1), 1000)
  }
  const stopTimer = () => { clearInterval(timerRef.current); timerRef.current = null }

  const injectChunk = useCallback(async (text) => {
    if (!text.trim()) return
    try {
      await fetch(`${API_BASE}/session/inject`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text: text.trim(), is_final: true, speaker: '' }),
      })
    } catch (err) { console.warn('[AudioControls] inject failed:', err) }
  }, [])

  const startRecognition = useCallback(() => {
    if (!restartRef.current) return
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition
    const recognition = new SR()
    recognition.lang           = 'en-US'
    recognition.continuous     = true
    recognition.interimResults = true
    recognitionRef.current = recognition

    recognition.onstart = () => { errorCountRef.current = 0; setListening(true) }

    recognition.onresult = (event) => {
      let interim = ''
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const r = event.results[i]
        if (r.isFinal) {
          injectChunk(r[0].transcript)
          onInterimChange?.('')
        } else {
          interim += r[0].transcript
        }
      }
      if (interim) onInterimChange?.(interim)
    }

    recognition.onerror = (e) => {
      if (e.error !== 'no-speech') { console.warn('[AudioControls]', e.error); errorCountRef.current++ }
    }

    recognition.onend = () => {
      onInterimChange?.('')
      if (!restartRef.current) { setListening(false); return }
      setTimeout(startRecognition, Math.min(3000, errorCountRef.current * 200))
    }

    try { recognition.start() } catch { setTimeout(startRecognition, 800) }
  }, [injectChunk, onInterimChange])

  // Restart on tab focus
  useEffect(() => {
    const handle = () => {
      if (document.visibilityState === 'visible' && restartRef.current) {
        recognitionRef.current?.stop()
      }
    }
    document.addEventListener('visibilitychange', handle)
    return () => document.removeEventListener('visibilitychange', handle)
  }, [])

  const startListening = useCallback(async () => {
    if (!sessionActive || !supported) return
    if (!streamRef.current) {
      try { streamRef.current = await navigator.mediaDevices.getUserMedia({ audio: true }) }
      catch { alert('Microphone access denied.'); return }
    }
    restartRef.current = true
    errorCountRef.current = 0
    startTimer()
    startRecognition()
  }, [sessionActive, supported, startRecognition])

  const stopListening = useCallback(() => {
    restartRef.current = false
    recognitionRef.current?.stop()
    streamRef.current?.getTracks().forEach(t => t.stop())
    streamRef.current = null
    stopTimer()
    setListening(false)
    onInterimChange?.('')
  }, [onInterimChange])

  useEffect(() => { if (!sessionActive && listening) stopListening() }, [sessionActive, listening, stopListening])

  useEffect(() => () => {
    restartRef.current = false
    recognitionRef.current?.stop()
    streamRef.current?.getTracks().forEach(t => t.stop())
    stopTimer()
  }, [])

  if (!supported) {
    return (
      <div className="input-tab__compat-warning">
        ⚠ <strong>Chrome</strong> or <strong>Edge</strong> required for speech recognition.
      </div>
    )
  }

  return (
    <div className="input-tab__audio">
      <div className="input-tab__row">
        {!listening ? (
          <button
            id="btn-start-mic"
            className="primary-btn primary-btn--green"
            onClick={startListening}
            disabled={!sessionActive}
            title={!sessionActive ? 'Start a session first' : ''}
          >
            🎙️ Start Mic
          </button>
        ) : (
          <button id="btn-stop-mic" className="primary-btn primary-btn--red" onClick={stopListening}>
            ⏹ Stop Mic
          </button>
        )}
        {listening && (
          <span className="rec-badge">
            ● REC {formatDuration(sessionSecs)}
          </span>
        )}
      </div>
      {listening && (
        <div className="input-tab__audio-hint">
          Speaking naturally — each pause creates a new context chunk
        </div>
      )}
      {interimText && (
        <div className="input-tab__interim">
          <span className="input-tab__interim-label">Hearing:</span>
          <span className="input-tab__interim-text">{interimText}<span className="typing-cursor" /></span>
        </div>
      )}
    </div>
  )
}
