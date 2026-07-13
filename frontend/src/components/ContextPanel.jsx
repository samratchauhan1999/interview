import { useState } from 'react'
import AudioControls   from './AudioControls'
import TextInput       from './TextInput'
import DocumentUpload  from './DocumentUpload'
import './ContextPanel.css'

const DISPLAY_LIMIT = 200

function formatTime(isoStr) {
  try {
    return new Date(isoStr).toLocaleTimeString([], {
      hour: '2-digit', minute: '2-digit', second: '2-digit',
    })
  } catch { return '--:--:--' }
}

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

const TABS = [
  { id: 'audio',    icon: '🎙️', label: 'Audio'    },
  { id: 'text',     icon: '✏️',  label: 'Text'     },
  { id: 'document', icon: '📄', label: 'Document'  },
]

/* ═══════════════════════════════════════════════════════════════════════════
   ContextPanel — Three-mode context input + shared corpus display

   Three input modes:
     🎙️ Audio    — live mic capture via Web Speech API
     ✏️  Text     — paste or type context manually
     📄  Document — upload PDF or DOCX (backend extracts text)

   All three modes inject corpus chunks into the same rolling buffer.
   The corpus display at the bottom is shared and always visible.
   ═══════════════════════════════════════════════════════════════════════════ */
export default function ContextPanel({ sessionActive, chunks, onClear }) {
  const [activeTab, setActiveTab]   = useState('audio')
  const [interimText, setInterimText] = useState('')

  const totalChunks   = chunks.length
  const displayChunks = chunks.slice(-DISPLAY_LIMIT)
  const hiddenCount   = totalChunks - displayChunks.length
  const totalWords    = chunks.reduce((n, c) => n + c.text.split(/\s+/).length, 0)
  const indexOffset   = hiddenCount

  return (
    <div className="ctx-panel">

      {/* ── Header ──────────────────────────────────────────────────────────── */}
      <div className="ctx-panel__header">
        <div className="ctx-panel__title-row">
          <div className="ctx-panel__title">
            <div className="ctx-panel__title-dot" />
            Context Input
          </div>
          {totalChunks > 0 && (
            <div className="ctx-panel__stats">
              <span>{totalChunks} chunks</span>
              <span>{totalWords.toLocaleString()} words</span>
              <button className="ghost-btn ghost-btn--xs" onClick={onClear}>Clear</button>
            </div>
          )}
        </div>

        {/* ── Tab bar ─────────────────────────────────────────────────────── */}
        <div className="ctx-panel__tabs" role="tablist">
          {TABS.map(tab => (
            <button
              key={tab.id}
              id={`tab-${tab.id}`}
              role="tab"
              aria-selected={activeTab === tab.id}
              className={`ctx-tab ${activeTab === tab.id ? 'ctx-tab--active' : ''}`}
              onClick={() => setActiveTab(tab.id)}
            >
              <span className="ctx-tab__icon">{tab.icon}</span>
              <span className="ctx-tab__label">{tab.label}</span>
            </button>
          ))}
        </div>
      </div>

      {/* ── Input area — switches by tab ──────────────────────────────────── */}
      <div className="ctx-panel__input-area">
        {!sessionActive && (
          <div className="ctx-panel__session-warning">
            ⚠ <strong>Start a session</strong> before adding context
          </div>
        )}
        {activeTab === 'audio' && (
          <AudioControls
            sessionActive={sessionActive}
            interimText={interimText}
            onInterimChange={setInterimText}
          />
        )}
        {activeTab === 'text' && (
          <TextInput sessionActive={sessionActive} />
        )}
        {activeTab === 'document' && (
          <DocumentUpload sessionActive={sessionActive} />
        )}
      </div>

      {/* ── Corpus feed — always visible ──────────────────────────────────── */}
      <div className="ctx-panel__feed">
        {hiddenCount > 0 && (
          <div className="hidden-chunks-notice">
            ↑ {hiddenCount} earlier chunks stored in context
          </div>
        )}

        {displayChunks.length === 0 && !interimText ? (
          <div className="ctx-panel__empty">
            <div className="ctx-panel__empty-icon">🗂️</div>
            <div className="ctx-panel__empty-text">
              {sessionActive
                ? 'No context yet.\nUse any of the three input modes\nto build meeting context.'
                : 'Start a session to begin\nadding context.'}
            </div>
          </div>
        ) : (
          <>
            {displayChunks.map((chunk, idx) => {
              const isLast    = idx === displayChunks.length - 1 && !interimText
              const corpusIdx = indexOffset + idx + 1
              // Detect document chunks by the [doc:…] prefix
              const isDoc     = chunk.text.startsWith('[doc:')
              const docMatch  = isDoc ? chunk.text.match(/^\[doc:([^\]]+)\]\s*(.*)$/s) : null
              const docName   = docMatch?.[1]
              const bodyText  = docMatch ? docMatch[2] : chunk.text

              return (
                <div key={`${chunk.timestamp}-${idx}`} className={`corpus-block ${isDoc ? 'corpus-block--doc' : ''}`}>
                  <div className="corpus-block__meta">
                    <span className="corpus-idx">#{corpusIdx}</span>
                    {isDoc && <span className="corpus-source-badge">📄 {docName}</span>}
                    <span className="corpus-time">{formatTime(chunk.timestamp)}</span>
                  </div>
                  <p className="corpus-text">
                    <AnimatedText text={bodyText} animate={isLast} />
                  </p>
                </div>
              )
            })}

            {/* Live interim from mic */}
            {interimText && (
              <div className="corpus-block corpus-block--interim">
                <div className="corpus-block__meta">
                  <span className="corpus-idx corpus-idx--forming">#{totalChunks + 1}</span>
                  <span className="corpus-time">forming…</span>
                </div>
                <p className="corpus-text corpus-text--interim">
                  {interimText}<span className="typing-cursor" />
                </p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  )
}
