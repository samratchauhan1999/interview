import { useState, useRef, useCallback } from 'react'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'
const ACCEPT   = '.pdf,.docx'
const MAX_MB   = 20

/* ── DocumentUpload
   Drag-and-drop or click-to-select PDF / DOCX.
   Backend extracts text, splits into semantic chunks, injects into buffer.
   Shows upload progress and result summary.
──────────────────────────────────────────────────────────────── */
export default function DocumentUpload({ sessionActive }) {
  const [dragging, setDragging]   = useState(false)
  const [uploads, setUploads]     = useState([])   // {name, state, chunks, error}
  const inputRef = useRef(null)

  const uploadFile = useCallback(async (file) => {
    if (!sessionActive) return
    const name = file.name
    const sizeMB = (file.size / (1024 * 1024)).toFixed(1)

    // Basic client-side checks
    const lc = name.toLowerCase()
    if (!lc.endsWith('.pdf') && !lc.endsWith('.docx')) {
      setUploads(prev => [...prev, { name, state: 'error', error: 'Only PDF and DOCX supported' }])
      return
    }
    if (file.size > MAX_MB * 1024 * 1024) {
      setUploads(prev => [...prev, { name, state: 'error', error: `File too large (max ${MAX_MB} MB)` }])
      return
    }

    setUploads(prev => [...prev, { name, state: 'uploading', sizeMB }])

    const formData = new FormData()
    formData.append('file', file)

    try {
      const res = await fetch(`${API_BASE}/session/upload`, { method: 'POST', body: formData })
      if (!res.ok) {
        const err = await res.json()
        throw new Error(err.detail || `HTTP ${res.status}`)
      }
      const data = await res.json()
      setUploads(prev => prev.map(u =>
        u.name === name && u.state === 'uploading'
          ? { ...u, state: 'done', chunks: data.chunks_injected }
          : u
      ))
    } catch (err) {
      setUploads(prev => prev.map(u =>
        u.name === name && u.state === 'uploading'
          ? { ...u, state: 'error', error: err.message }
          : u
      ))
    }
  }, [sessionActive])

  /* ── Drag and drop handlers ───────────────────────────────────── */
  const onDrop = useCallback((e) => {
    e.preventDefault()
    setDragging(false)
    if (!sessionActive) return
    Array.from(e.dataTransfer.files).forEach(uploadFile)
  }, [sessionActive, uploadFile])

  const onDragOver = (e) => { e.preventDefault(); setDragging(true) }
  const onDragLeave = () => setDragging(false)

  const onInputChange = (e) => {
    Array.from(e.target.files || []).forEach(uploadFile)
    e.target.value = ''   // reset so the same file can be re-uploaded
  }

  const clearHistory = () => setUploads(prev => prev.filter(u => u.state === 'uploading'))

  return (
    <div className="input-tab__doc">

      {/* ── Drop zone ───────────────────────────────────────────── */}
      <div
        className={`doc-dropzone ${dragging ? 'doc-dropzone--active' : ''} ${!sessionActive ? 'doc-dropzone--disabled' : ''}`}
        onDrop={onDrop}
        onDragOver={onDragOver}
        onDragLeave={onDragLeave}
        onClick={() => sessionActive && inputRef.current?.click()}
        role="button"
        tabIndex={0}
        onKeyDown={e => e.key === 'Enter' && sessionActive && inputRef.current?.click()}
        aria-label="Upload PDF or DOCX document"
      >
        <input
          ref={inputRef}
          type="file"
          accept={ACCEPT}
          multiple
          style={{ display: 'none' }}
          onChange={onInputChange}
        />
        <div className="doc-dropzone__icon">📄</div>
        <div className="doc-dropzone__main">
          {dragging
            ? 'Drop to upload'
            : sessionActive
              ? <>Click or drag a file here<br /><span className="doc-dropzone__sub">PDF or DOCX · max {MAX_MB} MB</span></>
              : 'Start a session first'
          }
        </div>
      </div>

      {/* ── Upload history ──────────────────────────────────────── */}
      {uploads.length > 0 && (
        <div className="doc-upload-list">
          <div className="doc-upload-list__header">
            <span>Uploaded documents</span>
            <button className="ghost-btn ghost-btn--xs" onClick={clearHistory}>Clear</button>
          </div>

          {uploads.map((u, i) => (
            <div key={i} className={`doc-upload-item doc-upload-item--${u.state}`}>
              <span className="doc-upload-item__icon">
                {u.state === 'uploading' ? '⏳' : u.state === 'done' ? '✅' : '⚠'}
              </span>
              <div className="doc-upload-item__info">
                <span className="doc-upload-item__name">{u.name}</span>
                {u.state === 'uploading' && (
                  <span className="doc-upload-item__sub">Extracting text…</span>
                )}
                {u.state === 'done' && (
                  <span className="doc-upload-item__sub doc-upload-item__sub--ok">
                    {u.chunks} context chunks added
                  </span>
                )}
                {u.state === 'error' && (
                  <span className="doc-upload-item__sub doc-upload-item__sub--err">{u.error}</span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
