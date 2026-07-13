import { useState, useEffect, useRef, useCallback } from 'react'
import './App.css'
import SessionControls from './components/SessionControls'
import TranscriptPanel from './components/TranscriptPanel'
import ChatPanel from './components/ChatPanel'
import AutoAnswerToast from './components/AutoAnswerToast'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'
const WS_URL   = import.meta.env.VITE_WS_URL   ?? 'ws://localhost:8000/ws/transcript'

export default function App() {
  const [sessionActive, setSessionActive] = useState(false)
  const [chunks, setChunks] = useState([])
  const [autoAnswers, setAutoAnswers] = useState([])        // auto-detected answers
  const [autoDetectOn, setAutoDetectOn] = useState(true)   // UI toggle state
  const wsRef  = useRef(null)
  const pingRef = useRef(null)

  // ── WebSocket connection ────────────────────────────────────────────────────
  const connectWS = useCallback(() => {
    if (wsRef.current?.readyState === WebSocket.OPEN) return

    const ws = new WebSocket(WS_URL)
    wsRef.current = ws

    ws.onopen = () => {
      console.log('[Aegis] WebSocket connected.')
      pingRef.current = setInterval(() => {
        if (ws.readyState === WebSocket.OPEN) ws.send('ping')
      }, 20_000)
    }

    ws.onmessage = (evt) => {
      try {
        const msg = JSON.parse(evt.data)
        if (msg.type === 'init') {
          setSessionActive(msg.session_active)
        } else if (msg.type === 'session') {
          setSessionActive(msg.session_active)
        } else if (msg.type === 'transcript') {
          setChunks(prev => [...prev, {
            text:      msg.text,
            is_final:  msg.is_final,
            timestamp: msg.timestamp,
          }])
        } else if (msg.type === 'auto_answer') {
          setAutoAnswers(prev => [...prev, {
            id:            `${msg.timestamp}-${Math.random()}`,
            question:      msg.question,
            question_type: msg.question_type ?? 'DIRECT',
            agent:         msg.agent,
            domain:        msg.domain,
            response:      msg.response,
            timestamp:     msg.timestamp,
          }])
        } else if (msg.type === 'auto_detect') {
          setAutoDetectOn(msg.enabled)
        } else if (msg.type === 'session_reset') {
          // Backend broadcast a full reset — clear all local state
          setChunks([])
          setAutoAnswers([])
          setSessionActive(false)
        }
      } catch {
        // pong frame — ignore
      }
    }

    ws.onclose = () => {
      console.log('[Aegis] WebSocket disconnected. Reconnecting in 3s…')
      clearInterval(pingRef.current)
      setTimeout(connectWS, 3000)
    }

    ws.onerror = () => console.warn('[Aegis] WebSocket error.')
  }, [])

  useEffect(() => {
    connectWS()
    // Poll initial session state
    fetch(`${API_BASE}/status`)
      .then(r => r.json())
      .then(d => setSessionActive(d.session_active))
      .catch(() => {})

    return () => {
      clearInterval(pingRef.current)
      wsRef.current?.close()
    }
  }, [connectWS])

  /* Toggle auto-detect on the backend */
  const toggleAutoDetect = useCallback(async () => {
    const next = !autoDetectOn
    setAutoDetectOn(next)
    try {
      await fetch(`${API_BASE}/session/auto-detect`, {
        method:  'POST',
        headers: { 'Content-Type': 'application/json' },
        body:    JSON.stringify({ enabled: next }),
      })
    } catch (err) {
      console.warn('[Aegis] auto-detect toggle failed:', err)
    }
  }, [autoDetectOn])

  /* Dismiss a single auto-answer toast */
  const dismissAutoAnswer = useCallback((id) => {
    setAutoAnswers(prev => prev.filter(a => a.id !== id))
  }, [])

  /* Full local reset — called by SessionControls after a successful /session/reset */
  const handleReset = useCallback(() => {
    setChunks([])
    setAutoAnswers([])
    setSessionActive(false)
  }, [])

  return (
    <div className="app">
      {/* ── Top Bar ─────────────────────────────────────────────────────────── */}
      <header className="app__topbar">
        <div className="app__brand">
          <div className="app__brand-logo">🛡️</div>
          <div className="app__brand-text">
            <div className="app__brand-name">AEGIS</div>
            <div className="app__brand-sub">AI Meeting Copilot</div>
          </div>
        </div>

        <SessionControls
          sessionActive={sessionActive}
          chunkCount={chunks.length}
          onSessionChange={setSessionActive}
          onReset={handleReset}
        />

        {/* Network access hint + auto-detect toggle */}
        <div className="app__topbar-right">
          {/* Auto-detect toggle */}
          <button
            id="btn-auto-detect"
            className={`auto-detect-toggle${autoDetectOn ? ' auto-detect-toggle--on' : ''}`}
            onClick={toggleAutoDetect}
            title={autoDetectOn ? 'Auto question detection is ON — click to disable' : 'Auto question detection is OFF — click to enable'}
          >
            <span className="auto-detect-toggle__dot" />
            {autoDetectOn ? '🔔 Auto-detect ON' : '🔕 Auto-detect OFF'}
          </button>

          <div className="network-hint" title="Share this URL with other devices on your network">
            🌐 <span className="network-hint__text">localhost:5173</span>
          </div>
        </div>
      </header>

      {/* ── Main 2-column layout ─────────────────────────────────────────────── */}
      <main className="app__content">
        {/* Left — Meeting Transcript + Paste Input */}
        <div className="app__panel app__panel--left glass-panel">
          <TranscriptPanel
            chunks={chunks}
            sessionActive={sessionActive}
            onClear={() => setChunks([])}
          />
        </div>

        {/* Right — Chat Interface */}
        <div className="app__panel glass-panel">
          <ChatPanel
            sessionActive={sessionActive}
            autoAnswers={autoAnswers}
          />
        </div>
      </main>

      {/* ── Floating Auto-Answer Toast stack ─────────────────────────────────── */}
      <AutoAnswerToast
        answers={autoAnswers}
        onDismiss={dismissAutoAnswer}
      />
    </div>
  )
}
