import { useState, useEffect, useRef } from 'react'
import './SessionControls.css'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'

/**
 * SessionControls — two-laptop mode.
 * Start / Stop session with NO audio dependency.
 * Includes a full-reset button that wipes context for a fresh conversation.
 *
 * Props:
 *   sessionActive    — boolean
 *   chunkCount       — number
 *   onSessionChange  — callback(isActive: boolean)
 *   onReset          — callback() — parent clears local transcript + answer state
 */
export default function SessionControls({ sessionActive, chunkCount, onSessionChange, onReset }) {
  const [loading,   setLoading]   = useState(false)
  const [error,     setError]     = useState(null)
  const [backendOk, setBackendOk] = useState(true)

  /* Reset confirmation overlay state */
  const [showConfirm, setShowConfirm] = useState(false)
  const [resetting,   setResetting]   = useState(false)
  const [resetDone,   setResetDone]   = useState(false)  // brief success flash

  const confirmRef = useRef(null)

  // Poll /status on mount so button state is always accurate
  useEffect(() => {
    fetch(`${API_BASE}/status`)
      .then(r => r.json())
      .then(d => { onSessionChange(d.session_active); setBackendOk(true) })
      .catch(() => setBackendOk(false))
  }, [])

  // Close confirm modal on Escape
  useEffect(() => {
    const handler = (e) => { if (e.key === 'Escape') setShowConfirm(false) }
    if (showConfirm) window.addEventListener('keydown', handler)
    return () => window.removeEventListener('keydown', handler)
  }, [showConfirm])

  /* ── Session start ──────────────────────────────────────────────────────── */
  const handleStart = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/session/start`, { method: 'POST' })
      if (res.ok) {
        onSessionChange(true)
        setBackendOk(true)
      } else {
        const d = await res.json().catch(() => ({}))
        setError(d.detail || `Server error ${res.status}`)
      }
    } catch {
      setBackendOk(false)
      setError('Cannot reach backend — is it running on port 8000?')
    } finally {
      setLoading(false)
    }
  }

  /* ── Session stop ───────────────────────────────────────────────────────── */
  const handleStop = async () => {
    setLoading(true)
    setError(null)
    try {
      const res = await fetch(`${API_BASE}/session/stop`, { method: 'POST' })
      if (res.ok) onSessionChange(false)
    } catch {
      setError('Cannot reach backend.')
    } finally {
      setLoading(false)
    }
  }

  /* ── Full reset ─────────────────────────────────────────────────────────── */
  const handleReset = async () => {
    setResetting(true)
    try {
      const res = await fetch(`${API_BASE}/session/reset`, { method: 'POST' })
      if (res.ok) {
        onSessionChange(false)   // session is now stopped
        onReset?.()              // parent clears chunks + autoAnswers
        setResetDone(true)
        setTimeout(() => setResetDone(false), 2200)
      } else {
        const d = await res.json().catch(() => ({}))
        setError(d.detail || 'Reset failed.')
      }
    } catch {
      setError('Cannot reach backend.')
    } finally {
      setResetting(false)
      setShowConfirm(false)
    }
  }

  /* ─────────────────────────────────────────────────────────── Render ─── */
  return (
    <>
      <div className="session-controls">
        {/* Backend down banner */}
        {!backendOk && (
          <div className="session-controls__error">
            ⚠ Backend offline — run: <code>uvicorn backend.server:app --reload</code>
          </div>
        )}

        {/* Error message */}
        {error && (
          <div className="session-controls__error">{error}</div>
        )}

        {/* Live status indicator */}
        <div className="status-indicator">
          <div className={`status-dot status-dot--${sessionActive ? 'live' : 'idle'}`} />
          <span className={`status-text--${sessionActive ? 'live' : 'idle'}`}>
            {sessionActive ? 'SESSION LIVE' : 'IDLE'}
          </span>
        </div>

        {/* Chunk counter */}
        {chunkCount > 0 && (
          <div className="chunk-counter" title="Transcript chunks in context">
            {chunkCount} chunks in context
          </div>
        )}

        {/* Start / Stop */}
        {!sessionActive ? (
          <button
            id="btn-start-session"
            className={`btn btn-start ${!backendOk ? 'btn--disabled' : ''}`}
            onClick={handleStart}
            disabled={loading}
            title={!backendOk ? 'Backend is not running' : ''}
          >
            {loading ? '⏳ Starting…' : '▶ Start Session'}
          </button>
        ) : (
          <button
            id="btn-stop-session"
            className="btn btn-stop"
            onClick={handleStop}
            disabled={loading}
          >
            {loading ? '⏳ Stopping…' : '⏹ End Session'}
          </button>
        )}

        {/* Reset button — always visible */}
        <button
          id="btn-reset-session"
          className={`btn btn-reset${resetDone ? ' btn-reset--done' : ''}`}
          onClick={() => setShowConfirm(true)}
          disabled={loading || resetting}
          title="Clear all transcript context and start fresh"
        >
          {resetDone ? '✓ Reset!' : '↺ Reset'}
        </button>
      </div>

      {/* ── Confirm modal ────────────────────────────────────────────────────── */}
      {showConfirm && (
        <div
          className="reset-overlay"
          role="dialog"
          aria-modal="true"
          aria-labelledby="reset-dialog-title"
          onClick={(e) => { if (e.target === e.currentTarget) setShowConfirm(false) }}
        >
          <div className="reset-dialog" ref={confirmRef}>
            {/* Icon */}
            <div className="reset-dialog__icon">↺</div>

            <h2 id="reset-dialog-title" className="reset-dialog__title">
              Reset Session?
            </h2>
            <p className="reset-dialog__body">
              This will <strong>stop the current session</strong> and permanently clear
              all transcript chunks, conversation context, and auto-detected answers.
              The AI agents will start fresh with no memory of the previous discussion.
            </p>

            <div className="reset-dialog__actions">
              <button
                className="reset-dialog__cancel"
                onClick={() => setShowConfirm(false)}
                disabled={resetting}
              >
                Cancel
              </button>
              <button
                id="btn-confirm-reset"
                className="reset-dialog__confirm"
                onClick={handleReset}
                disabled={resetting}
                autoFocus
              >
                {resetting ? '⏳ Resetting…' : '↺ Yes, Reset Everything'}
              </button>
            </div>
          </div>
        </div>
      )}
    </>
  )
}
