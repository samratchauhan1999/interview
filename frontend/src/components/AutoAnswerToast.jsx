/**
 * AutoAnswerToast.jsx
 * ────────────────────
 * Floating glassmorphism toast stack for auto-detected question answers.
 *
 * Features
 * ─────────
 * • Auto-dismisses after 30 s with a live JS-driven progress bar
 * • HOLD button pauses the countdown indefinitely
 * • RELEASE resumes from wherever the timer was paused
 * • ✕ always available to dismiss immediately
 * • Stacks up to 3 toasts; oldest appear on top
 *
 * Props
 * ─────
 *   answers   : Array<{ id, question, agent, domain, response, timestamp }>
 *   onDismiss : (id) => void
 */

import { useState, useEffect, useRef, useCallback } from 'react'
import './AutoAnswerToast.css'

/* ── Agent colour + emoji map ────────────────────────────────────────────── */
const AGENT_COLORS = {
  atlas: '#38bdf8',
  nova:  '#a78bfa',
  apex:  '#34d399',
}
const AGENT_EMOJIS = {
  atlas: '🌐',
  nova:  '✨',
  apex:  '🏗️',
}

const AUTO_DISMISS_MS = 30_000  // 30 seconds default
const TICK_MS         = 80      // progress bar update interval

/* ── Question type display config ────────────────────────────────────────── */
const QUESTION_TYPE_CONFIG = {
  DIRECT:      { label: '💬 Direct',      color: null },          // uses agent color
  BEHAVIORAL:  { label: '🧠 Behavioral',  color: '#a78bfa' },    // violet
  SITUATIONAL: { label: '🎥 Scenario',   color: '#f59e0b' },    // amber
  IMPLICIT:    { label: '👁 Implicit',   color: '#94a3b8' },    // slate
  PROBING:     { label: '🔍 Probing',    color: '#38bdf8' },    // sky
  OPINION:     { label: '💡 Opinion',    color: '#34d399' },    // teal
  CASUAL:      { label: '💭 Casual',     color: '#64748b' },    // muted
  NONE:        { label: null,           color: null },
}

/* ═══════════════════════════════════════════════════════════════════════════
   ToastCard — single answer card with hold/release timer
   ═══════════════════════════════════════════════════════════════════════════ */
function ToastCard({ answer, onDismiss }) {
  const [exiting,     setExiting]     = useState(false)
  const [held,        setHeld]        = useState(false)
  const [remainingMs, setRemainingMs] = useState(AUTO_DISMISS_MS)

  /* Refs that survive re-renders without triggering them */
  const dismissTimerRef = useRef(null)
  const tickTimerRef    = useRef(null)
  const startedAtRef    = useRef(null)   // when the current countdown segment began
  const remainingRef    = useRef(AUTO_DISMISS_MS)

  const agentKey  = answer.agent?.toLowerCase() ?? 'apex'
  const color     = AGENT_COLORS[agentKey] ?? '#94a3b8'
  const emoji     = AGENT_EMOJIS[agentKey] ?? '🤖'

  const qType     = (answer.question_type ?? 'DIRECT').toUpperCase()
  const typeConf  = QUESTION_TYPE_CONFIG[qType] ?? QUESTION_TYPE_CONFIG.DIRECT
  const typeColor = typeConf.color ?? color
  const typeLabel = typeConf.label

  /* ── Trigger the exit animation then call onDismiss ─────────────────────── */
  const triggerDismiss = useCallback(() => {
    clearTimeout(dismissTimerRef.current)
    clearInterval(tickTimerRef.current)
    setExiting(true)
    setTimeout(() => onDismiss(answer.id), 400)
  }, [answer.id, onDismiss])

  /* ── Start a countdown from `ms` milliseconds ───────────────────────────── */
  const startCountdown = useCallback((ms) => {
    clearTimeout(dismissTimerRef.current)
    clearInterval(tickTimerRef.current)

    remainingRef.current = ms
    startedAtRef.current = Date.now()

    /* Tick — update progress bar */
    tickTimerRef.current = setInterval(() => {
      const elapsed  = Date.now() - startedAtRef.current
      const left     = Math.max(0, ms - elapsed)
      remainingRef.current = left
      setRemainingMs(left)
    }, TICK_MS)

    /* Auto-dismiss when time runs out */
    dismissTimerRef.current = setTimeout(() => {
      clearInterval(tickTimerRef.current)
      triggerDismiss()
    }, ms)
  }, [triggerDismiss])

  /* ── Start countdown on mount ────────────────────────────────────────────── */
  useEffect(() => {
    startCountdown(AUTO_DISMISS_MS)
    return () => {
      clearTimeout(dismissTimerRef.current)
      clearInterval(tickTimerRef.current)
    }
  }, [])   // intentionally no deps — runs once on mount

  /* ── Hold: freeze the timer exactly where it is ─────────────────────────── */
  const handleHold = () => {
    clearTimeout(dismissTimerRef.current)
    clearInterval(tickTimerRef.current)
    /* Snapshot remaining time so release can resume from here */
    const elapsed = Date.now() - startedAtRef.current
    const left    = Math.max(0, remainingRef.current - elapsed)
    remainingRef.current = left
    setRemainingMs(left)
    setHeld(true)
  }

  /* ── Release: resume countdown from remaining time ──────────────────────── */
  const handleRelease = () => {
    setHeld(false)
    startCountdown(remainingRef.current)
  }

  /* ── Dismiss: immediate ─────────────────────────────────────────────────── */
  const handleDismiss = () => triggerDismiss()

  /* Fraction 0→1 remaining for the progress bar */
  const fraction = remainingMs / AUTO_DISMISS_MS
  /* Remaining seconds label */
  const secLeft  = Math.ceil(remainingMs / 1000)

  /* ─────────────────────────────────────────────────────────── Render ─── */
  return (
    <div
      className={[
        'aat-card',
        exiting ? 'aat-card--exiting' : '',
        held    ? 'aat-card--held'    : '',
      ].filter(Boolean).join(' ')}
      style={{ '--aat-color': color, position: 'relative' }}
    >
      {/* ── Header row ──────────────────────────────────────────────────── */}
      <div className="aat-card__header">
        <span className="aat-card__auto-badge">⚡ Auto</span>
        <span className="aat-card__agent-name">{emoji} {answer.agent}</span>

        {/* Question type badge — shows BEHAVIORAL / SCENARIO / IMPLICIT etc. */}
        {typeLabel && (
          <span
            className="aat-card__type-badge"
            style={{ '--type-color': typeColor }}
            title={`Question type: ${qType}`}
          >
            {typeLabel}
          </span>
        )}

        <span className="aat-card__domain">{answer.domain}</span>

        {/* Countdown or HELD label */}
        <span className={`aat-card__timer${held ? ' aat-card__timer--held' : ''}`}>
          {held ? '⏸ Held' : `${secLeft}s`}
        </span>

        {/* Hold / Release toggle */}
        <button
          className={`aat-card__hold-btn${held ? ' aat-card__hold-btn--held' : ''}`}
          onClick={held ? handleRelease : handleHold}
          title={held ? 'Resume auto-dismiss' : 'Hold — pause auto-dismiss'}
          aria-label={held ? 'Release hold' : 'Hold answer'}
        >
          {held ? '▶ Release' : '⏸ Hold'}
        </button>

        {/* Dismiss */}
        <button
          className="aat-card__dismiss"
          onClick={handleDismiss}
          title="Dismiss"
          aria-label="Dismiss"
        >
          ✕
        </button>
      </div>

      {/* ── Detected question ─────────────────────────────────────────────── */}
      <p className="aat-card__question">
        <span className="aat-card__question-icon">💬</span>
        {answer.question}
      </p>

      {/* ── Answer ────────────────────────────────────────────────────────── */}
      <p className="aat-card__answer">{answer.response}</p>

      {/* ── JS-driven progress bar ────────────────────────────────────────── */}
      <div className="aat-card__progress">
        <div
          className={`aat-card__progress-bar${held ? ' aat-card__progress-bar--paused' : ''}`}
          style={{ width: `${fraction * 100}%` }}
        />
      </div>
    </div>
  )
}

/* ═══════════════════════════════════════════════════════════════════════════
   AutoAnswerToast — stack of up to 3 toast cards
   ═══════════════════════════════════════════════════════════════════════════ */
const MAX_VISIBLE = 3

export default function AutoAnswerToast({ answers, onDismiss }) {
  const visible = answers.slice(-MAX_VISIBLE)
  if (visible.length === 0) return null

  return (
    <div className="aat-stack" role="region" aria-label="Auto-detected answers">
      {visible.map(a => (
        <ToastCard key={a.id} answer={a} onDismiss={onDismiss} />
      ))}
    </div>
  )
}
