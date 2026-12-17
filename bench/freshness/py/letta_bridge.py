"""Letta (self-hosted letta/letta server in Docker, letta-client 1.12.1) behind the freshness bridge.

Letta's signature feature is self-editing memory: core memory blocks the agent
rewrites with its own memory tools. Claims start in a `code_facts` block. After
each commit the agent is sent the diff and asked to keep its memory true; it
edits the block itself. A claim is served while its line is still in the
block (core memory sits in the agent's context every turn).
Model: Claude through the Letta server's Anthropic provider (or Ollama); embeddings: Ollama.
"""
import os
import re
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bridge_common import EMBED_MODEL, LLM_MODEL, PROVIDER, approx_tokens, run  # noqa: E402

from letta_client import Letta  # noqa: E402

client = Letta(base_url=os.environ.get("LETTA_URL", "http://127.0.0.1:8283"), timeout=900)
state = {"agent": None, "claims": []}
norm = lambda s: re.sub(r"\s+", " ", s).strip()  # noqa: E731


def line(c):
    return f'- {c["text"]} ({c["file"]})'


def handle(msg):
    if msg["op"] == "store":
        state["claims"] = msg["claims"]
        value = "\n".join(line(c) for c in msg["claims"])
        agent = client.agents.create(
            name="mortin-bench",
            model=f"{PROVIDER}/{LLM_MODEL}",
            embedding=f"ollama/{EMBED_MODEL}:latest",
            include_base_tools=True,
            memory_blocks=[
                {"label": "persona", "value": "I am a coding assistant for this repository. I keep my memory of the code accurate."},
                {
                    "label": "code_facts",
                    "value": value,
                    "limit": max(20000, len(value) * 2),
                    "description": "Facts about this repository's code. Keep every fact true; fix or remove facts the code no longer supports.",
                },
            ],
        )
        state["agent"] = agent.id
        return {"ok": True}
    diff = msg.get("diff") or ""
    if diff:
        client.agents.messages.create(
            agent_id=state["agent"],
            messages=[
                {
                    "role": "user",
                    "content": "This commit just changed the repository:\n\n" + diff + "\n\nUpdate your code_facts memory so every fact in it is still true.",
                }
            ],
            max_steps=8,
        )
    block = client.agents.blocks.retrieve("code_facts", agent_id=state["agent"]).value
    text = norm(block)
    served = [i for i, c in enumerate(state["claims"]) if norm(line(c)) in text]
    return {"served": served, "tokens": approx_tokens(block)}


run(handle)
