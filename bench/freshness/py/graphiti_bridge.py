"""Graphiti (graphiti-core 0.32.1) behind the freshness bridge.

Each claim is a fact edge (symbol -> file) added with Graphiti's add_triplet.
After each commit the diff is added as an episode; Graphiti's LLM extracts
facts from it and invalidates contradicted edges (its bi-temporal model sets
invalid_at / expired_at). A claim is served while its edge is still valid.
Graph store: FalkorDB in Docker; LLM: Claude (or local Ollama); embeddings: local Ollama.
"""
import asyncio
import os
import sys
import uuid
from datetime import datetime, timezone

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bridge_common import EMBED_DIM, EMBED_MODEL, LLM_MODEL, OLLAMA_URL, PROVIDER, approx_tokens, run  # noqa: E402

os.environ["GRAPHITI_TELEMETRY_ENABLED"] = "false"

from graphiti_core import Graphiti  # noqa: E402
from graphiti_core.cross_encoder.openai_reranker_client import OpenAIRerankerClient  # noqa: E402
from graphiti_core.driver.falkordb_driver import FalkorDriver  # noqa: E402
from graphiti_core.edges import EntityEdge  # noqa: E402
from graphiti_core.embedder.openai import OpenAIEmbedder, OpenAIEmbedderConfig  # noqa: E402
from graphiti_core.llm_client.config import LLMConfig  # noqa: E402
from graphiti_core.llm_client.openai_generic_client import OpenAIGenericClient  # noqa: E402
from graphiti_core.nodes import EntityNode, EpisodeType  # noqa: E402

loop = asyncio.new_event_loop()
GROUP = "bench_" + uuid.uuid4().hex[:8]  # one graph per window, so windows never share facts
# The reranker is only built because Graphiti requires one; the bridge never calls search, so it is never used.
llm_cfg = LLMConfig(api_key="ollama", model=LLM_MODEL, small_model=LLM_MODEL, base_url=OLLAMA_URL + "/v1", temperature=0)
if PROVIDER == "anthropic":
    from graphiti_core.llm_client.anthropic_client import AnthropicClient  # noqa: E402

    llm_client = AnthropicClient(config=LLMConfig(api_key=os.environ["ANTHROPIC_API_KEY"], model=LLM_MODEL, small_model=LLM_MODEL))
else:
    llm_client = OpenAIGenericClient(config=llm_cfg, max_tokens=4096)
g = Graphiti(
    graph_driver=FalkorDriver(host=os.environ.get("FALKOR_HOST", "127.0.0.1"), port=int(os.environ.get("FALKOR_PORT", "6379")), database=GROUP),
    llm_client=llm_client,
    embedder=OpenAIEmbedder(OpenAIEmbedderConfig(api_key="ollama", embedding_model=EMBED_MODEL, embedding_dim=EMBED_DIM, base_url=OLLAMA_URL + "/v1")),
    cross_encoder=OpenAIRerankerClient(config=llm_cfg),
)
loop.run_until_complete(g.build_indices_and_constraints())
state = {"claims": [], "edges": []}
nodes = {}


def node(name):
    """Reuse one node per name: add_triplet then loads it by uuid instead of asking the LLM to resolve it."""
    if name not in nodes:
        nodes[name] = EntityNode(name=name, group_id=GROUP, labels=["Entity"], created_at=datetime.now(timezone.utc))
    return nodes[name]


async def store(claims):
    for c in claims:
        now = datetime.now(timezone.utc)
        src, dst = node(c["name"]), node(c["file"])
        edge = EntityEdge(
            group_id=GROUP,
            source_node_uuid=src.uuid,
            target_node_uuid=dst.uuid,
            name="CODE_FACT",
            fact=c["text"],
            created_at=now,
            valid_at=now,
            episodes=[],
        )
        try:
            r = await g.add_triplet(src, edge, dst)
            kept = r.edges[0].uuid if getattr(r, "edges", None) else edge.uuid
        except Exception as e:  # noqa: BLE001
            print(f"add_triplet failed: {e}", file=sys.stderr)
            kept = None
        state["edges"].append(kept)


async def serve(diff):
    if diff:
        await g.add_episode(
            name="commit",
            episode_body=diff,
            source_description="git diff of a commit to this repository",
            reference_time=datetime.now(timezone.utc),
            source=EpisodeType.text,
            group_id=GROUP,
        )
    live = [u for u in state["edges"] if u]
    edges = {e.uuid: e for e in await EntityEdge.get_by_uuids(g.driver, live)} if live else {}
    served, tokens = [], 0
    for i, u in enumerate(state["edges"]):
        e = edges.get(u)
        if e and e.invalid_at is None and e.expired_at is None:
            served.append(i)
            tokens += approx_tokens(e.fact)
    return {"served": served, "tokens": tokens}


def handle(msg):
    if msg["op"] == "store":
        state["claims"] = msg["claims"]
        loop.run_until_complete(store(msg["claims"]))
        return {"ok": True}
    return loop.run_until_complete(serve(msg.get("diff") or ""))


run(handle)
