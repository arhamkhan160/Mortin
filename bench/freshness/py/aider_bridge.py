"""Aider's repo map (aider-chat 0.86.2) behind the freshness bridge.

Aider keeps no stored facts: each turn it sends the model a repo map, built
with tree-sitter from the live files and ranked to fit a token budget. So at
every step this builds Aider's own RepoMap over all source files with Aider's
defaults (map_tokens=1024, x8 when no files are in the chat), and the bench
counts a claim as served when the map's section for that file still states it.
"""
import os
import subprocess
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bridge_common import approx_tokens, run  # noqa: E402

home = sys.argv[1]
os.makedirs(home, exist_ok=True)
os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")  # no fetch from GitHub

from aider.io import InputOutput  # noqa: E402
from aider.models import Model  # noqa: E402
from aider.repomap import RepoMap  # noqa: E402

SOURCE = (".ts", ".tsx", ".js", ".jsx", ".mjs", ".py", ".go", ".rs")
model = Model("gpt-4o")  # only used to count tokens; nothing is sent anywhere
io = InputOutput(yes=True, pretty=False, fancy_input=False)


def sections(text):
    """Split a repo map into {relative path: lines shown for it}."""
    out, cur = {}, None
    for line in text.splitlines():
        if line and not line.startswith(("│", "⋮", " ", "\t")) and line.endswith(":"):
            cur = line[:-1].replace("\\", "/").strip()
            out[cur] = ""
        elif cur is not None:
            out[cur] += line + "\n"
    return out


BEST = os.environ.get("MORTIN_BENCH_AIDER_BEST") == "1"
state = {"claims": []}


def handle(msg):
    if msg["op"] == "store":
        state["claims"] = msg["claims"]
        return {"ok": True}
    root = msg["root"]
    files = subprocess.run(["git", "-C", root, "ls-files"], capture_output=True, text=True, check=True).stdout.split()
    abs_files = [os.path.join(root, f) for f in files if f.endswith(SOURCE)]
    if BEST:
        # Best case for Aider: the chat names the symbols and files in question, which is what its ranking keys on.
        rm = RepoMap(root=root, main_model=model, io=io, map_tokens=8192, map_mul_no_files=1)
        text = rm.get_repo_map(
            chat_files=[],
            other_files=abs_files,
            mentioned_fnames={c["file"] for c in state["claims"]},
            mentioned_idents={c["name"] for c in state["claims"]},
            force_refresh=True,
        ) or ""
    else:
        rm = RepoMap(root=root, main_model=model, io=io, map_tokens=1024, map_mul_no_files=8)
        text = rm.get_repo_map(chat_files=[], other_files=abs_files, force_refresh=True) or ""
    return {"texts": sections(text), "tokens": approx_tokens(text)}


run(handle)
