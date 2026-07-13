import { useState, useCallback } from 'react'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'

/* ── TextInput
   User types or pastes text. On submit, the text is split at double-newlines
   (paragraph boundaries) and each paragraph is injected as a separate corpus
   chunk, giving the LLM clean semantic units to work with.
──────────────────────────────────────────────────────────────── */
export default function TextInput({ sessionActive }) {
  const [text, setText]       = useState('')
  const [status, setStatus]   = useState(null)   // null | 'sending' | 'done' | 'error'
  const [lastCount, setLastCount] = useState(0)

  const wordCount = text.trim() ? text.trim().split(/\s+/).length : 0

  /* Split pasted text into semantic chunks at paragraph boundaries */
  const toChunks = (raw) => {
    const paragraphs = raw.split(/\n{2,}/).map(p => p.trim()).filter(Boolean)
    if (paragraphs.length <= 1) return [raw.trim()].filter(Boolean)
    return paragraphs
  }

  const handleSubmit = useCallback(async () => {
    const trimmed = text.trim()
    if (!trimmed || !sessionActive) return

    setStatus('sending')
    const chunks = toChunks(trimmed)

    try {
      for (const chunk of chunks) {
        await fetch(`${API_BASE}/session/inject`, {
          method:  'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ text: chunk, is_final: true, speaker: '' }),
        })
      }
      setLastCount(chunks.length)
      setStatus('done')
      setText('')
      setTimeout(() => setStatus(null), 3000)
    } catch (err) {
      console.error('[TextInput] inject failed:', err)
      setStatus('error')
      setTimeout(() => setStatus(null), 4000)
    }
  }, [text, sessionActive])

  const handleKeyDown = (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') handleSubmit()
  }

  return (
    <div className="input-tab__text">
      <textarea
        id="text-context-input"
        className="text-input__area"
        placeholder={
          sessionActive
            ? 'Type or paste text here — meeting notes, agenda, background docs, anything relevant…\n\nCtrl+Enter to add to context'
            : 'Start a session first, then paste context here.'
        }
        value={text}
        onChange={e => setText(e.target.value)}
        onKeyDown={handleKeyDown}
        disabled={!sessionActive}
        rows={6}
      />

      <div className="text-input__footer">
        <span className="text-input__wordcount">{wordCount > 0 ? `${wordCount} words` : ''}</span>

        <div className="text-input__actions">
          {text.trim() && (
            <button className="ghost-btn" onClick={() => setText('')}>
              Clear
            </button>
          )}
          <button
            id="btn-add-text-context"
            className={`primary-btn ${status === 'sending' ? 'primary-btn--loading' : 'primary-btn--blue'}`}
            onClick={handleSubmit}
            disabled={!sessionActive || !text.trim() || status === 'sending'}
          >
            {status === 'sending' ? '⏳ Adding…' : '➕ Add to Context'}
          </button>
        </div>
      </div>

      {status === 'done' && (
        <div className="input-tab__status input-tab__status--ok">
          ✅ {lastCount} chunk{lastCount !== 1 ? 's' : ''} added to session context
        </div>
      )}
      {status === 'error' && (
        <div className="input-tab__status input-tab__status--err">
          ⚠ Failed to add context. Is the backend running?
        </div>
      )}

      <div className="text-input__hint">
        Tip: Separate sections with a blank line — each paragraph becomes its own context chunk.
      </div>
    </div>
  )
}
