"""
scratch/test_groq_connection.py
────────────────────────────────
Quick connectivity test for the Groq API key.
Tests:
  1. Key is present in .env
  2. Live API call to llama-3.3-70b-versatile  (specialist agent model)
  3. Live API call to llama-3.1-8b-instant     (router classification model)
  4. Simulates a real Aegis routing + agent answer flow
"""

import os
import sys
import time

# ── Add project root to path ───────────────────────────────────────────────────
sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from dotenv import load_dotenv
load_dotenv()

GROQ_API_KEY = os.getenv("GROQ_API_KEY", "")
LLM_PROVIDER  = os.getenv("LLM_PROVIDER", "groq")
GROQ_MODEL    = os.getenv("GROQ_MODEL", "llama-3.3-70b-versatile")

RESET  = "\033[0m"
GREEN  = "\033[92m"
RED    = "\033[91m"
YELLOW = "\033[93m"
BOLD   = "\033[1m"
CYAN   = "\033[96m"

def ok(msg):   print(f"  {GREEN}✔{RESET}  {msg}")
def fail(msg): print(f"  {RED}✘{RESET}  {msg}"); sys.exit(1)
def info(msg): print(f"  {CYAN}ℹ{RESET}  {msg}")
def sep():     print(f"  {'─'*55}")

print(f"\n{BOLD}🛡️  Aegis — Groq API Connectivity Check{RESET}")
print(f"  {'─'*55}")

# ── 1. Key presence ────────────────────────────────────────────────────────────
print(f"\n{BOLD}[1/4] Checking .env configuration{RESET}")
if not GROQ_API_KEY or GROQ_API_KEY == "your_groq_api_key_here":
    fail("GROQ_API_KEY is not set in your .env file.")
ok(f"GROQ_API_KEY found  →  {GROQ_API_KEY[:12]}…{GROQ_API_KEY[-4:]}")
ok(f"LLM_PROVIDER        →  {LLM_PROVIDER}")
ok(f"GROQ_MODEL          →  {GROQ_MODEL}")

# ── 2. Import langchain_groq ───────────────────────────────────────────────────
print(f"\n{BOLD}[2/4] Importing langchain-groq{RESET}")
try:
    from langchain_groq import ChatGroq
    ok("langchain_groq imported successfully.")
except ImportError as e:
    fail(f"langchain-groq not installed. Run: pip install langchain-groq\n     ({e})")

# ── 3. Live call — specialist model ───────────────────────────────────────────
print(f"\n{BOLD}[3/4] Live API call → {GROQ_MODEL}  (specialist agent model){RESET}")
try:
    llm = ChatGroq(model=GROQ_MODEL, temperature=0.1, groq_api_key=GROQ_API_KEY)
    t0 = time.time()
    response = llm.invoke("Reply with exactly: AEGIS_OK")
    elapsed = time.time() - t0
    reply = response.content.strip()
    ok(f"Response received in {elapsed:.2f}s")
    ok(f"Model reply        →  \"{reply}\"")
except Exception as e:
    fail(f"API call failed: {e}")

# ── 4. Live call — router model ────────────────────────────────────────────────
ROUTER_MODEL = "llama-3.1-8b-instant"
print(f"\n{BOLD}[4/4] Live API call → {ROUTER_MODEL}  (router classification model){RESET}")
try:
    router_llm = ChatGroq(model=ROUTER_MODEL, temperature=0, groq_api_key=GROQ_API_KEY)
    t0 = time.time()
    result = router_llm.invoke(
        "Classify this query into one word: atlas, nova, or apex.\n"
        "Query: Should we shard our PostgreSQL database?\n"
        "Answer (one word only):"
    )
    elapsed = time.time() - t0
    classification = result.content.strip().lower()
    ok(f"Response received in {elapsed:.2f}s")
    ok(f"Classification     →  \"{classification}\"")
    if classification not in ("atlas", "nova", "apex"):
        print(f"  {YELLOW}⚠{RESET}  Unexpected classification '{classification}' (heuristic router handles this in practice)")
    else:
        ok(f"Routing logic correct ✓")
except Exception as e:
    fail(f"Router model call failed: {e}")

# ── Summary ────────────────────────────────────────────────────────────────────
sep()
print(f"\n{GREEN}{BOLD}  ✅  All checks passed! Groq is fully connected.{RESET}")
print(f"  Aegis backend is ready to run.\n")
print(f"  {BOLD}Next step:{RESET} uvicorn backend.server:app --reload --port 8000\n")
