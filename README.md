Command to run 

# backend
kill $(lsof -ti:8000) 2>/dev/null; cd "/Users/samratchauhan/Learning/Tapan's Agents" && source .venv/bin/activate && uvicorn backend.server:app --host 0.0.0.0 --port 8000 --reload

# frontend
kill $(lsof -ti:5173) 2>/dev/null; cd "/Users/samratchauhan/Learning/Tapan's Agents/frontend" && npm run dev


# 🛡️ Aegis — Real-Time AI Meeting Copilot

Aegis is a silent AI copilot that listens to your meeting in real-time, maintains a rolling context of the transcript, and routes your typed questions to the correct domain specialist — instantly.

| Specialist | Domain | Colour |
|---|---|---|
| 🌐 **Atlas** | Cloud Infrastructure, DevOps, Scaling | Sky Blue |
| ✨ **Nova** | Generative AI, LLMs, Prompt Engineering, RAG | Violet |
| 🏗️ **Apex** | System Design, Databases, Microservices | Emerald |

---

## Architecture

```
[macOS System Audio] ──► [BlackHole Virtual Device]
                                    │
                        [Python Backend — FastAPI]
                        ├── AssemblyAI STT (real-time)
                        ├── Rolling Buffer (LangChain)
                        └── Router → Atlas / Nova / Apex
                                    │
                        [React Frontend — Vite]
                        ├── Live Transcript Panel
                        └── Chat Interface
```

---

## Prerequisites

- Python 3.11+
- Node.js 18+
- [BlackHole 2ch](https://existential.audio/blackhole/) (macOS virtual audio device)
- API keys:
  - **Groq Cloud** (free): [console.groq.com](https://console.groq.com) ← recommended LLM
  - **AssemblyAI** (STT): [assemblyai.com](https://assemblyai.com)
  - OpenAI / Gemini (optional fallbacks)

### Install BlackHole (macOS — one-time setup)

1. Download from [existential.audio/blackhole](https://existential.audio/blackhole/)
2. Install the `.pkg` file
3. Open **Audio MIDI Setup** → Create a **Multi-Output Device** combining your speakers + BlackHole 2ch
4. Set your meeting app (Google Meet, Teams, Zoom) to output to that multi-output device

> This lets Aegis capture the meeting audio without muting your speakers.

---

## Setup

### 1. Clone & configure

```bash
cd "Tapan's Agents"
cp .env.example .env
# Edit .env and fill in your API keys
```

### 2. Backend

```bash
# Create virtual environment
python3 -m venv .venv
source .venv/bin/activate

# Install dependencies
pip install -r requirements.txt

# Run the server
uvicorn backend.server:app --reload --host 0.0.0.0 --port 8000
```

### 3. Frontend

```bash
cd frontend
npm install
npm run dev
# Opens at http://localhost:5173
```

---

## Usage

1. Open **http://localhost:5173** in your browser
2. Click **▶ Start Session** — the pulsing green dot indicates live capture
3. Join your meeting — Aegis will show the live transcript in the left panel
4. Type your question in the right panel and press **Enter**
5. Aegis routes it to the correct specialist and responds in seconds

### Testing without a microphone

Use the **📝 Inject Text** button in the top bar to paste transcript text manually. This simulates a `[LIVE TRANSCRIPT UPDATE]` without audio hardware.

---

## API Reference

| Method | Endpoint | Description |
|---|---|---|
| GET | `/status` | Health check + session info |
| POST | `/session/start` | Start audio capture + STT |
| POST | `/session/stop` | Stop session |
| POST | `/session/inject` | Manually inject transcript text |
| POST | `/query` | Route a question to a specialist |
| WS | `/ws/transcript` | Live transcript WebSocket stream |

### Query example

```bash
curl -X POST http://localhost:8000/query \
  -H "Content-Type: application/json" \
  -d '{"query": "Should we shard our database now?"}'
```

Response:
```json
{
  "agent": "Apex",
  "domain": "System Design & Architecture",
  "response": "• Shard only when a single node cannot handle the write throughput…",
  "timestamp": "2026-06-06T12:00:00.000000"
}
```

---

## Running Tests

```bash
# From project root, with venv activated
pytest backend/tests/ -v
```

---

## Environment Variables

| Variable | Default | Description |
|---|---|---|
| `STT_PROVIDER` | `assemblyai` | `assemblyai` or `deepgram` |
| `ASSEMBLYAI_API_KEY` | — | Required for AssemblyAI |
| `LLM_PROVIDER` | `groq` | `groq` (recommended) \| `openai` \| `gemini` |
| `GROQ_API_KEY` | — | Required — get free key at [console.groq.com](https://console.groq.com) |
| `GROQ_MODEL` | `llama-3.3-70b-versatile` | Groq model for specialist agents |
| `OPENAI_API_KEY` | — | Only needed if `LLM_PROVIDER=openai` |
| `GEMINI_API_KEY` | — | Only needed if `LLM_PROVIDER=gemini` |
| `AUDIO_DEVICE_NAME` | `BlackHole 2ch` | Name of the virtual audio device |
| `BUFFER_MAX_TOKENS` | `3000` | Max verbatim tokens before summarisation |
| `HOST` | `0.0.0.0` | Server bind host |
| `PORT` | `8000` | Server port |

---

## Project Structure

```
Tapan's Agents/
├── backend/
│   ├── audio/
│   │   ├── capture.py          # sounddevice audio stream
│   │   └── stt_client.py       # AssemblyAI / Deepgram STT
│   ├── context/
│   │   └── rolling_buffer.py   # LangChain rolling buffer
│   ├── agents/
│   │   ├── base_agent.py       # Abstract specialist
│   │   ├── atlas.py            # Cloud specialist
│   │   ├── nova.py             # GenAI specialist
│   │   ├── apex.py             # Architecture specialist
│   │   └── router.py           # Keyword + LLM router
│   ├── tests/
│   │   ├── test_router.py
│   │   └── test_rolling_buffer.py
│   └── server.py               # FastAPI server
├── frontend/
│   └── src/
│       ├── components/
│       │   ├── AgentBadge.jsx
│       │   ├── ChatPanel.jsx
│       │   ├── SessionControls.jsx
│       │   └── TranscriptPanel.jsx
│       ├── App.jsx
│       └── index.css
├── .env.example
├── requirements.txt
└── README.md
```
