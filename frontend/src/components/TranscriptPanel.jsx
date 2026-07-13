import ContextPanel from './ContextPanel'

/**
 * TranscriptPanel — delegates to ContextPanel which provides
 * all three context input modes (Audio / Text / Document).
 */
export default function TranscriptPanel({ chunks, sessionActive, onClear }) {
  return (
    <ContextPanel
      chunks={chunks}
      sessionActive={sessionActive}
      onClear={onClear}
    />
  )
}
