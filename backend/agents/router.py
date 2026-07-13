"""
backend/agents/router.py
─────────────────────────
RouterAgent — classifies user queries and dispatches to the correct specialist.

Routing strategy (in order of precedence):
  1. Keyword/pattern heuristic (zero-latency, covers most cases)
  2. LLM-based classification (fallback for ambiguous queries)
     — Uses a fast, cheap model call (not the full specialist LLM)
"""

from __future__ import annotations

import logging
import os
import re

from dotenv import load_dotenv

load_dotenv()

logger = logging.getLogger(__name__)

# ── Keyword patterns for each specialist ──────────────────────────────────────

ATLAS_KEYWORDS = re.compile(
    r"\b("
    r"aws|gcp|azure|cloud|ec2|s3|gke|eks|aks|kubernetes|k8s|docker|container|"
    r"terraform|helm|pulumi|cdk|ci[/ -]?cd|pipeline|deploy|devops|"
    r"cost|pricing|spot|reserved instance|autoscal|load balan|cdn|cloudfront|"
    r"vpc|subnet|iam|secret|vault|cloudwatch|datadog|prometheus|grafana|"
    r"region|availability zone|disaster recover|backup|infra"
    r")\b",
    re.IGNORECASE,
)

NOVA_KEYWORDS = re.compile(
    r"\b("
    r"llm|gpt|gemini|claude|mistral|llama|openai|anthropic|groq|"
    r"prompt|fine.?tun|rag|embedding|vector|retrieval|langchain|llamaindex|"
    r"agent|agentic|autogen|crewai|hallucin|guardrail|token|context window|"
    r"generative|gen.?ai|transformer|bert|attention|diffusion|multimodal|"
    r"inference|vllm|quantiz|lora|qlora|peft|eval|benchmark|ai model|"
    r"neural|machine learning|deep learning|nlp|speech.to.text|tts|stt"
    r")\b",
    re.IGNORECASE,
)

APEX_KEYWORDS = re.compile(
    r"\b("
    r"database|db|sql|nosql|postgres|mysql|mongodb|dynamo|cassandra|redis|"
    r"shard|replc|cqrs|event.sourc|microservice|monolith|api|grpc|graphql|"
    r"kafka|rabbitmq|pubsub|message queue|cache|invalidat|"
    r"architect|design pattern|load balanc|circuit break|bulkhead|saga|"
    r"cap theorem|consistenc|availab|partition|distributed|scalab|"
    r"rate limit|throttl|pagination|idempoten|oauth|zero.trust|rbac|abac|"
    r"service mesh|tracing|slo|sli|sla|latenc|throughput"
    r")\b",
    re.IGNORECASE,
)


def _heuristic_route(query: str) -> str | None:
    """
    Fast keyword-based routing. Returns specialist name or None if ambiguous.
    Scores each pattern and returns the highest-scoring match.
    """
    scores = {
        "atlas": len(ATLAS_KEYWORDS.findall(query)),
        "nova":  len(NOVA_KEYWORDS.findall(query)),
        "apex":  len(APEX_KEYWORDS.findall(query)),
    }
    logger.debug("Router heuristic scores: %s", scores)
    max_score = max(scores.values())
    if max_score == 0:
        return None
    # If there's a clear winner (strictly highest)
    winner = max(scores, key=scores.get)
    second = sorted(scores.values(), reverse=True)[1]
    if scores[winner] > second:
        return winner
    return None  # tie → escalate to LLM


def _llm_route(query: str) -> str:
    """
    LLM-based routing fallback. Sends a minimal classification prompt.
    Returns 'atlas', 'nova', or 'apex'.
    """
    llm_provider = os.getenv("LLM_PROVIDER", "groq").lower()
    try:
        if llm_provider == "groq":
            from langchain_groq import ChatGroq  # type: ignore[import]
            # Use the fastest/smallest Groq model for classification — single word output
            llm = ChatGroq(
                model="llama-3.1-8b-instant",
                temperature=0,
                groq_api_key=os.getenv("GROQ_API_KEY"),
            )
        elif llm_provider == "openai":
            from langchain_openai import ChatOpenAI  # type: ignore[import]
            llm = ChatOpenAI(model="gpt-4o-mini", temperature=0)
        else:
            from langchain_google_genai import ChatGoogleGenerativeAI  # type: ignore[import]
            llm = ChatGoogleGenerativeAI(model="gemini-1.5-flash", temperature=0)

        classification_prompt = (
            "Classify this technical question into exactly one category.\n"
            "Categories:\n"
            "  atlas — cloud infrastructure, DevOps, deployments, CI/CD, cost, scaling\n"
            "  nova  — generative AI, LLMs, prompt engineering, RAG, fine-tuning, AI agents\n"
            "  apex  — system design, databases, microservices, APIs, caching, distributed systems\n\n"
            f"Question: {query}\n\n"
            "Respond with ONLY one word: atlas, nova, or apex."
        )
        response = llm.invoke(classification_prompt)
        result = (response.content if hasattr(response, "content") else str(response)).strip().lower()
        if result in ("atlas", "nova", "apex"):
            logger.info("Router LLM classified query as: %s", result)
            return result
        logger.warning("Router LLM returned unexpected '%s'; defaulting to apex.", result)
        return "apex"
    except Exception as exc:  # noqa: BLE001
        logger.exception("Router LLM classification failed (%s); defaulting to apex.", exc)
        return "apex"


def route(query: str) -> str:
    """
    Main routing function.

    Returns the specialist name: 'atlas' | 'nova' | 'apex'
    """
    specialist = _heuristic_route(query)
    if specialist:
        logger.info("Router heuristic → %s", specialist)
        return specialist
    logger.info("Router: ambiguous query, using LLM classification.")
    return _llm_route(query)
