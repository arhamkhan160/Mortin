"""JSON-lines loop shared by the tool bridges (see bench/freshness/bridge.ts).

stdout carries only protocol lines; anything the tools print goes to stderr,
which the Node side writes to a log file in the window's scratch folder.
"""
import json
import os
import sys
import traceback

OLLAMA_URL = os.environ.get("OLLAMA_URL", "http://127.0.0.1:11434")
# "anthropic" (default) needs ANTHROPIC_API_KEY; "ollama" runs the local model.
PROVIDER = os.environ.get("MORTIN_BENCH_LLM_PROVIDER", "anthropic")
LLM_MODEL = os.environ.get("MORTIN_BENCH_LLM") or ("claude-haiku-5-5" if PROVIDER == "anthropic" else "qwen2.5:3b")
EMBED_MODEL = os.environ.get("MORTIN_BENCH_EMBED", "nomic-embed-text")
EMBED_DIM = 768


def run(handler):
    """handler(msg) -> dict. Reads requests until stdin closes."""
    proto = sys.stdout
    sys.stdout = sys.stderr  # keep library prints off the protocol channel
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        msg = json.loads(line)
        try:
            out = handler(msg)
        except Exception as e:  # report, keep serving
            traceback.print_exc()
            out = {"error": f"{type(e).__name__}: {e}"[:500]}
        proto.write(json.dumps(out) + "\n")
        proto.flush()


def approx_tokens(text):
    return (len(text) + 3) // 4
