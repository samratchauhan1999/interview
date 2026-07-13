import './AgentBadge.css'

const AGENT_ICONS = {
  atlas: '🌐',
  nova:  '✨',
  apex:  '🏗️',
}

/**
 * AgentBadge
 * Displays which specialist agent produced a response.
 *
 * Props:
 *   agent   — 'atlas' | 'nova' | 'apex'
 *   domain  — optional short domain description
 */
export default function AgentBadge({ agent, domain }) {
  const key = agent?.toLowerCase() ?? 'apex'
  const icon = AGENT_ICONS[key] ?? '🤖'

  return (
    <span className={`agent-badge agent-badge--${key}`} title={domain}>
      <span className="agent-badge__dot" />
      {icon} {agent}
    </span>
  )
}
