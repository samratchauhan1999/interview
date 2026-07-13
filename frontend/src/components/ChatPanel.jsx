import { useState, useRef, useEffect } from 'react'
import { createPortal } from 'react-dom'
import AgentBadge from './AgentBadge'
import './ChatPanel.css'

const API_BASE = import.meta.env.VITE_API_BASE ?? 'http://localhost:8000'

/* ── Strip any residual markdown so responses are always clean prose ─────── */
function stripMarkdown(text) {
  return text
    // bold / italic
    .replace(/\*{1,3}([^*]+)\*{1,3}/g, '$1')
    // leading bullets / dashes
    .replace(/^[ \t]*[-*•]\s+/gm, '')
    // numbered list
    .replace(/^[ \t]*\d+\.\s+/gm, '')
    // headers
    .replace(/^#{1,6}\s+/gm, '')
    // underscores
    .replace(/_{1,2}([^_]+)_{1,2}/g, '$1')
    // collapse multiple blank lines
    .replace(/\n{3,}/g, '\n\n')
    .trim()
}

/* ── Agent definitions ───────────────────────────────────────────────────────── */
const AGENTS = {
  auto: {
    id: 'auto',
    label: 'Auto-Route',
    emoji: '🤖',
    color: '#94a3b8',
    description:
      'Aegis automatically analyses your question and routes it to the most relevant specialist. ' +
      'Use this when you\'re unsure which expert to ask.',
  },
  atlas: {
    id: 'atlas',
    label: 'Atlas',
    emoji: '🌐',
    color: '#38bdf8',
    description:
      'Cloud Infrastructure & DevOps specialist.\n\n' +
      '• AWS, GCP, Azure architecture\n' +
      '• Kubernetes, Docker, containers\n' +
      '• CI/CD pipelines, Terraform, Helm\n' +
      '• Cost optimisation, auto-scaling\n' +
      '• VPCs, IAM, CloudWatch, Datadog\n' +
      '• Disaster recovery & backup strategy',
  },
  nova: {
    id: 'nova',
    label: 'Nova',
    emoji: '✨',
    color: '#a78bfa',
    description:
      'Generative AI & LLM specialist.\n\n' +
      '• Prompt engineering & optimisation\n' +
      '• RAG pipelines, vector databases\n' +
      '• Fine-tuning, LoRA, QLoRA, PEFT\n' +
      '• LangChain, LlamaIndex, CrewAI\n' +
      '• Hallucination & guardrail strategies\n' +
      '• Inference, vLLM, quantisation',
  },
  apex: {
    id: 'apex',
    label: 'Apex',
    emoji: '🏗️',
    color: '#34d399',
    description:
      'System Design & Architecture specialist.\n\n' +
      '• Microservices vs monolith trade-offs\n' +
      '• Database sharding, CQRS, event sourcing\n' +
      '• API design, gRPC, GraphQL\n' +
      '• Kafka, RabbitMQ, message queues\n' +
      '• CAP theorem, distributed systems\n' +
      '• Rate limiting, circuit breakers, SLOs',
  },
}

/* ── All-agents info modal ────────────────────────────────────────────────── */
const AGENT_CAPABILITIES = {
  auto:  { tagline: 'Automatically picks the best specialist for your question.', skills: ['Analyses your question in real time', 'Routes to Atlas, Nova, or Apex', 'Best when you are unsure who to ask'] },
  atlas: { tagline: 'Cloud Infrastructure & DevOps', skills: ['AWS, GCP, Azure architecture', 'Kubernetes, Docker, containers', 'CI/CD pipelines, Terraform, Helm', 'Cost optimisation & auto-scaling', 'Networking, VPCs, IAM, CloudWatch'] },
  nova:  { tagline: 'Generative AI & LLM Engineering', skills: ['Prompt engineering & optimisation', 'RAG pipelines, vector databases', 'Fine-tuning — LoRA, QLoRA, PEFT', 'LangChain, LlamaIndex, CrewAI', 'Hallucination mitigation & guardrails'] },
  apex:  { tagline: 'System Design & Architecture', skills: ['Microservices vs monolith trade-offs', 'Database sharding, CQRS, event sourcing', 'API design, gRPC, GraphQL, Kafka', 'CAP theorem, distributed systems', 'Rate limiting, circuit breakers, SLOs'] },
}

function AllAgentsModal({ onClose, anchorRef }) {
  const ref = useRef(null)

  // Position the modal fixed, just below the topbar on the right side
  const getStyle = () => {
    if (anchorRef?.current) {
      const rect = anchorRef.current.getBoundingClientRect()
      return {
        top: rect.bottom + 8,
        right: window.innerWidth - rect.right,
      }
    }
    return { top: 78, right: 20 }
  }

  const style = getStyle()

  useEffect(() => {
    const handleClick = (e) => {
      if (ref.current && !ref.current.contains(e.target)) onClose()
    }
    const handleKey = (e) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('mousedown', handleClick)
    document.addEventListener('keydown', handleKey)
    return () => {
      document.removeEventListener('mousedown', handleClick)
      document.removeEventListener('keydown', handleKey)
    }
  }, [onClose])

  return createPortal(
    <div className="all-agents-modal" ref={ref} style={{ top: style.top, right: style.right }}>
      <div className="all-agents-modal__header">
        <span className="all-agents-modal__title">Meet Your AI Specialists</span>
        <button className="agent-info-modal__close" onClick={onClose}>✕</button>
      </div>
      <div className="all-agents-modal__grid">
        {Object.values(AGENTS).map(agent => {
          const caps = AGENT_CAPABILITIES[agent.id]
          return (
            <div key={agent.id} className="agent-card" style={{ '--card-color': agent.color }}>
              <div className="agent-card__head">
                <span className="agent-card__emoji">{agent.emoji}</span>
                <div>
                  <div className="agent-card__name" style={{ color: agent.color }}>{agent.label}</div>
                  <div className="agent-card__tagline">{caps.tagline}</div>
                </div>
              </div>
              {caps.skills.length > 0 && (
                <ul className="agent-card__skills">
                  {caps.skills.map((s, i) => <li key={i}>{s}</li>)}
                </ul>
              )}
            </div>
          )
        })}
      </div>
    </div>,
    document.body
  )
}

/* ── Main ChatPanel ─────────────────────────────────────────────────────────── */
export default function ChatPanel({ sessionActive, autoAnswers = [] }) {
  const [messages, setMessages]         = useState([])
  const [input, setInput]               = useState('')
  const [loading, setLoading]           = useState(false)
  const [selectedAgent, setSelectedAgent] = useState('auto')
  const [showInfo, setShowInfo]         = useState(false)
  const feedRef   = useRef(null)
  const inputRef  = useRef(null)
  const infoBtnRef = useRef(null)

  /* Auto-scroll whenever messages, auto-answers, or loading changes */
  useEffect(() => {
    if (feedRef.current) feedRef.current.scrollTop = feedRef.current.scrollHeight
  }, [messages, autoAnswers, loading])

  const handleSend = async () => {
    const query = input.trim()
    if (!query || loading) return

    const userMsg = { role: 'user', text: query, id: Date.now() }
    setMessages(prev => [...prev, userMsg])
    setInput('')
    setLoading(true)

    try {
      const body = { query }
      if (selectedAgent !== 'auto') body.force_agent = selectedAgent

      const res = await fetch(`${API_BASE}/query`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      })
      const data = await res.json()
      setMessages(prev => [...prev, {
        role: 'agent',
        text: stripMarkdown(data.response),
        agent: data.agent,
        domain: data.domain,
        id: Date.now() + 1,
      }])
    } catch (err) {
      setMessages(prev => [...prev, {
        role: 'agent',
        text: `⚠️ Request failed: ${err.message}`,
        agent: 'System',
        domain: 'error',
        id: Date.now() + 1,
      }])
    } finally {
      setLoading(false)
      inputRef.current?.focus()
    }
  }

  const handleKeyDown = (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend() }
  }

  const currentAgent = AGENTS[selectedAgent]

  return (
    <div className="chat-panel">

      {/* ── Header ────────────────────────────────────────────────────────────── */}
      <div className="chat-panel__header">
        <div className="chat-panel__title">
          Ask a Specialist
        </div>

        {/* Agent selector row */}
        <div className="agent-selector-row">
          <span className="agent-selector-row__label">Agent:</span>

          {/* Dropdown */}
          <div className="agent-dropdown-wrap">
            <select
              id="agent-select"
              className="agent-dropdown"
              value={selectedAgent}
              onChange={e => { setSelectedAgent(e.target.value); setShowInfo(false) }}
              style={{ '--agent-color': currentAgent.color }}
            >
              {Object.values(AGENTS).map(a => (
                <option key={a.id} value={a.id}>
                  {a.emoji} {a.label}
                </option>
              ))}
            </select>
          </div>

          {/* ℹ Info button — shows ALL agents via portal (escapes overflow:hidden) */}
          <div className="agent-info-wrap">
            <button
              id="btn-agent-info"
              ref={infoBtnRef}
              className="agent-info-btn"
              onClick={() => setShowInfo(v => !v)}
              title="About all specialists"
              style={{ '--agent-color': currentAgent.color }}
            >
              ℹ
            </button>

            {showInfo && (
              <AllAgentsModal
                onClose={() => setShowInfo(false)}
                anchorRef={infoBtnRef}
              />
            )}
          </div>

          {/* Active agent badge */}
          {selectedAgent !== 'auto' && (
            <AgentBadge agentName={currentAgent.label} />
          )}
        </div>
      </div>

      {/* ── Message feed ─────────────────────────────────────────────────── */}
      <div className="chat-panel__feed" ref={feedRef}>
        {messages.length === 0 && autoAnswers.length === 0 && (
          <div className="chat-panel__empty">
            <div className="chat-panel__empty-icon">💬</div>
            <div className="chat-panel__empty-text">
              {sessionActive
                ? 'Session is live. Start mic, let the meeting build context, then ask a question here.'
                : 'Start a session and enable the mic first.'}
            </div>
          </div>
        )}

        {/* ── Auto-detected answers in history ─────────────────────────── */}
        {autoAnswers.map(a => {
          const agentKey = a.agent?.toLowerCase() ?? 'apex'
          const agentDef = AGENTS[agentKey] ?? AGENTS.apex
          return (
            <div key={a.id} className="chat-msg chat-msg--agent chat-msg--auto">
              <div className="chat-msg__agent-wrap">
                <div className="chat-msg__agent-header">
                  <AgentBadge agentName={a.agent} />
                  <span className="chat-msg__domain">{a.domain}</span>
                  <span
                    className="chat-msg__auto-tag"
                    style={{ color: agentDef.color }}
                  >
                    ⚡ Auto
                  </span>
                </div>
                {/* Show the detected question */}
                <div className="chat-msg__auto-question">
                  <span className="chat-msg__auto-q-icon">💬</span>
                  {a.question}
                </div>
                <div className="chat-msg__bubble chat-msg__bubble--agent chat-msg__bubble--auto">
                  <p className="chat-msg__text">{a.response}</p>
                </div>
              </div>
            </div>
          )
        })}

        {/* ── Manual messages ──────────────────────────────────────────── */}
        {messages.map(msg => (
          <div
            key={msg.id}
            className={`chat-msg chat-msg--${msg.role}`}
          >
            {msg.role === 'user' ? (
              <div className="chat-msg__bubble chat-msg__bubble--user">
                <p className="chat-msg__text">{msg.text}</p>
              </div>
            ) : (
              <div className="chat-msg__agent-wrap">
                <div className="chat-msg__agent-header">
                  <AgentBadge agentName={msg.agent} />
                  <span className="chat-msg__domain">{msg.domain}</span>
                </div>
                <div className="chat-msg__bubble chat-msg__bubble--agent">
                  <p className="chat-msg__text">{msg.text}</p>
                </div>
              </div>
            )}
          </div>
        ))}

        {loading && (
          <div className="chat-msg chat-msg--agent">
            <div className="chat-msg__agent-wrap">
              <div className="chat-msg__agent-header">
                <AgentBadge agentName={currentAgent.id === 'auto' ? 'Routing…' : currentAgent.label} />
              </div>
              <div className="chat-msg__bubble chat-msg__bubble--agent chat-msg__bubble--thinking">
                <span className="thinking-dot" /><span className="thinking-dot" /><span className="thinking-dot" />
              </div>
            </div>
          </div>
        )}
      </div>

      {/* ── Input bar ────────────────────────────────────────────────────────── */}
      <div className="chat-panel__input-bar">
        <textarea
          id="chat-input"
          ref={inputRef}
          className="chat-panel__input"
          placeholder={sessionActive ? 'Ask a question…' : 'Start a session first…'}
          value={input}
          onChange={e => setInput(e.target.value)}
          onKeyDown={handleKeyDown}
          rows={1}
          disabled={loading}
        />
        <button
          id="btn-send-chat"
          className="chat-panel__send"
          onClick={handleSend}
          disabled={!input.trim() || loading}
          style={{ '--agent-color': currentAgent.color }}
          title="Send (Enter)"
        >
          ➤
        </button>
      </div>
    </div>
  )
}
