"""Serena (serena-agent 2.1.0) behind the freshness bridge.

Serena keeps no code facts to go stale: an agent asks its language server for
the symbol each time. So at every step, for each claimed symbol, this runs
Serena's own find_symbol tool (include_body=True) on the live tree, and the
bench counts a claim as served when that output still states it. The cost is
the tool output an agent would read, reported as context tokens.
Serena's markdown memories (write_memory) are plain notes, the `notes` arm.
"""
import json
import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from bridge_common import approx_tokens, run  # noqa: E402

home = sys.argv[1]
os.makedirs(home, exist_ok=True)

from serena.agent import SerenaAgent  # noqa: E402
from serena.config.serena_config import ProjectConfig, SerenaConfig  # noqa: E402
from serena.tools import FindSymbolTool  # noqa: E402
from solidlsp.ls_config import LanguageServerId  # noqa: E402

LANGS = {".py": "python", ".ts": "typescript", ".tsx": "typescript", ".js": "typescript", ".jsx": "typescript", ".mjs": "typescript", ".go": "go", ".rs": "rust"}
state = {"agent": None, "claims": []}


def handle(msg):
    if msg["op"] == "store":
        state["claims"] = msg["claims"]
        cfg = SerenaConfig(gui_log_window=False, web_dashboard=False, web_dashboard_open_on_launch=False)
        # Serena auto-enables only the main language and asks about the rest; a user answers yes
        # for every language they work in, so enable one server per language the claims cover.
        exts = {os.path.splitext(c["file"])[1] for c in msg["claims"]}
        langs = sorted({LANGS[e] for e in exts if e in LANGS})
        if langs:
            ProjectConfig.autogenerate(msg["root"], cfg, languages=[LanguageServerId(l) for l in langs], save_to_disk=True)
        state["agent"] = SerenaAgent(project=msg["root"], serena_config=cfg)
        return {"ok": True}
    tool = state["agent"].get_tool(FindSymbolTool)
    texts, tokens = {}, 0
    for file, name in sorted({(c["file"], c["name"]) for c in state["claims"]}):
        out = tool.apply_ex(name_path_pattern=name, relative_path=file, include_body=True)
        if out.startswith("Error"):
            raise RuntimeError(out[:300])
        tokens += approx_tokens(out)
        try:
            bodies = "\n".join(s.get("body", "") for s in json.loads(out))
        except (ValueError, AttributeError, TypeError):
            bodies = ""
        texts[file] = texts.get(file, "") + "\n" + bodies
    return {"texts": texts, "tokens": tokens}


run(handle)
