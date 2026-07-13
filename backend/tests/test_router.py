"""
backend/tests/test_router.py
─────────────────────────────
Unit tests for the RouterAgent keyword heuristics.
Tests only the fast heuristic path (no LLM calls required).
"""

import pytest
from backend.agents.router import _heuristic_route


class TestHeuristicRouter:
    """Verify keyword routing covers common real-world queries."""

    # ── Atlas ─────────────────────────────────────────────────────────────────
    def test_routes_kubernetes_to_atlas(self):
        assert _heuristic_route("What Kubernetes cluster size should we use for this?") == "atlas"

    def test_routes_cost_to_atlas(self):
        assert _heuristic_route("How do we optimise AWS cost with reserved instances?") == "atlas"

    def test_routes_cicd_to_atlas(self):
        assert _heuristic_route("Our CI/CD pipeline is broken on GitHub Actions.") == "atlas"

    def test_routes_terraform_to_atlas(self):
        assert _heuristic_route("Should we use Terraform or Pulumi for this infra?") == "atlas"

    # ── Nova ──────────────────────────────────────────────────────────────────
    def test_routes_llm_to_nova(self):
        assert _heuristic_route("Which LLM has the largest context window right now?") == "nova"

    def test_routes_rag_to_nova(self):
        assert _heuristic_route("What chunking strategy should we use for our RAG pipeline?") == "nova"

    def test_routes_finetuning_to_nova(self):
        assert _heuristic_route("Is QLoRA fine-tuning good enough for our use case?") == "nova"

    def test_routes_prompt_to_nova(self):
        assert _heuristic_route("How do we write a better system prompt to avoid hallucination?") == "nova"

    # ── Apex ──────────────────────────────────────────────────────────────────
    def test_routes_database_to_apex(self):
        assert _heuristic_route("Should we shard our PostgreSQL database now or later?") == "apex"

    def test_routes_microservices_to_apex(self):
        assert _heuristic_route("How should we decompose this monolith into microservices?") == "apex"

    def test_routes_kafka_to_apex(self):
        assert _heuristic_route("We are considering Kafka for our message queue.") == "apex"

    def test_routes_caching_to_apex(self):
        assert _heuristic_route("What Redis caching strategy should we use here?") == "apex"

    # ── Ambiguous ─────────────────────────────────────────────────────────────
    def test_returns_none_for_empty_query(self):
        assert _heuristic_route("") is None

    def test_returns_none_for_generic_query(self):
        # No strong domain keywords — should escalate to LLM
        result = _heuristic_route("What do you think about this?")
        assert result is None
