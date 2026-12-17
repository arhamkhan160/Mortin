"""mem0 (mem0ai 2.2.1) behind the freshness bridge.

Claims are stored verbatim (infer=False). After each commit the diff goes to
mem0's own update path (add with infer=True): its LLM extracts facts and
decides ADD / UPDATE / DELETE against similar memories. A claim is served
while its memory still exists with the original text and search by the
claim's symbol name returns it. LLM: Claude via mem0's Anthropic provider (or local Ollama); embeddings: local Ollama.
"""
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bridge_common import EMBED_DIM, EMBED_MODEL, LLM_MODEL, OLLAMA_URL, PROVIDER, approx_tokens, run  # noqa: E402

home = sys.argv[1]
os.makedirs(home, exist_ok=True)
os.environ["MEM0_DIR"] = os.path.join(home, ".mem0")
os.environ["MEM0_TELEMETRY"] = "False"

from mem0 import Memory  # noqa: E402

m = Memory.from_config(
    {
        "llm": (
            # Current Claude models reject non-default sampling, so mem0 must not send temperature or top_p.
            {"provider": "anthropic", "config": {"model": LLM_MODEL, "temperature": None, "top_p": None, "max_tokens": 4000}}
            if PROVIDER == "anthropic"
            else {"provider": "ollama", "config": {"model": LLM_MODEL, "ollama_base_url": OLLAMA_URL, "temperature": 0, "max_tokens": 2000}}
        ),
        "embedder": {"provider": "ollama", "config": {"model": EMBED_MODEL, "ollama_base_url": OLLAMA_URL, "embedding_dims": EMBED_DIM}},
        "vector_store": {
            "provider": "qdrant",
            "config": {"path": os.path.join(home, "qdrant"), "on_disk": True, "embedding_model_dims": EMBED_DIM, "collection_name": "bench"},
        },
        "history_db_path": os.path.join(home, "history.db"),
    }
)
USER = "bench"
state = {"claims": [], "ids": []}


def diff_chunks(diff, size=4000, most=6):
    """One chunk per file section, capped, so a 3B model sees a readable piece."""
    parts, cur = [], ""
    for block in ("\n" + diff).split("\ndiff --git ")[1:]:
        block = "diff --git " + block
        if cur and len(cur) + len(block) > size:
            parts.append(cur)
            cur = ""
        cur += block[:size] + "\n"
    if cur:
        parts.append(cur)
    return parts[:most]


def handle(msg):
    if msg["op"] == "store":
        state["claims"] = msg["claims"]
        state["ids"] = []
        for c in msg["claims"]:
            r = m.add(f'{c["text"]} ({c["file"]})', user_id=USER, infer=False, metadata={"file": c["file"]})
            res = r.get("results", []) if isinstance(r, dict) else r
            state["ids"].append(res[0]["id"] if res else None)
        return {"ok": True}
    for chunk in diff_chunks(msg.get("diff") or ""):
        m.add([{"role": "user", "content": "I just committed this code change:\n" + chunk}], user_id=USER)
    found = {}
    for name in {c["name"] for c in state["claims"]}:
        r = m.search(name, top_k=50, filters={"user_id": USER})
        for hit in r.get("results", []) if isinstance(r, dict) else r:
            found[hit["id"]] = hit["memory"]
    served, delivered = [], 0
    for i, (c, mid) in enumerate(zip(state["claims"], state["ids"])):
        text = f'{c["text"]} ({c["file"]})'
        if mid and found.get(mid) == text:
            served.append(i)
            delivered += approx_tokens(text)
    return {"served": served, "tokens": delivered}


run(handle)
