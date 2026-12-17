/**
 * The same 15 kinds of change as cases.ts, applied to a real project's own
 * files: the facts come from that project's code, and each change edits its
 * real functions and constants. Located with Mortin's definition finder; the
 * edits need not compile, since truth is judged on the text (`claimHolds`).
 */
import { findDefinitions, symbolRangeAtLine } from "../../src/core/anchor.ts";
import { CONST_RE } from "../freshness/run.ts";
import type { Files, HallucinationCase } from "./cases.ts";

type FileEdit = (text: string, file: string) => string;

const isPy = (file: string): boolean => file.endsWith(".py");
const lines = (t: string): string[] => t.split("\n");

/** Apply `fn` to every present file. */
const each =
  (fn: FileEdit) =>
  (f: Files): Files =>
    Object.fromEntries(Object.entries(f).map(([k, v]) => [k, v === null ? null : fn(v, k)]));

const firstDef = (t: string) => findDefinitions(lines(t))[0];

const appendUnrelated: FileEdit = (t, file) =>
  t + (isPy(file) ? "\n\ndef bench_extra_helper():\n    return None\n" : "\nexport function benchExtraHelper() {\n  return null;\n}\n");

/** Insert one statement right after each single-line definition header. */
const editBodies: FileEdit = (t, file) =>
  lines(t)
    .flatMap((l, i, all) => {
      const isHeader = findDefinitions(all).some((d) => d.line === i + 1);
      const opens = isPy(file) ? /:\s*$/.test(l) : /\{\s*$/.test(l);
      if (!isHeader || !opens) return [l];
      const indent = (l.match(/^\s*/)?.[0] ?? "") + (isPy(file) ? "    " : "  ");
      return [l, indent + (isPy(file) ? "_bench_probe = 1" : "const benchProbe = 1;")];
    })
    .join("\n");

/** Add a parameter to every definition's signature. */
const changeSignatures: FileEdit = (t) => {
  const ls = lines(t);
  for (const d of findDefinitions(ls)) {
    const l = ls[d.line - 1]!;
    if (l.includes("(")) ls[d.line - 1] = l.replace("(", "(benchArg, ").replace("(benchArg, )", "(benchArg)");
  }
  return ls.join("\n");
};

/** Change the value of every simple constant. */
const changeConstants: FileEdit = (t) =>
  lines(t)
    .map((l) => {
      const m = CONST_RE.exec(l);
      if (!m) return l;
      const v = m[2]!;
      const next = /^-?\d/.test(v) ? String(Number(v) + 7) : /^["']/.test(v) ? v.slice(0, -1) + "_x" + v.slice(-1) : v === "true" ? "false" : v === "false" ? "true" : v === "True" ? "False" : "True";
      return l.replace(new RegExp(`=\\s*${v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`), `= ${next}`);
    })
    .join("\n");

const renameFirst: FileEdit = (t) => {
  const d = firstDef(t);
  return d ? t.replace(new RegExp(`\\b${d.symbol}\\b`, "g"), `${d.symbol}Renamed`) : t;
};

const deleteFirst: FileEdit = (t) => {
  const ls = lines(t);
  const d = findDefinitions(ls)[0];
  const r = d && symbolRangeAtLine(ls, d.line);
  if (!r) return t;
  ls.splice(r.start - 1, r.end - r.start + 1);
  return ls.join("\n");
};

const moveFirstToEnd: FileEdit = (t) => {
  const ls = lines(t);
  const d = findDefinitions(ls)[0];
  const r = d && symbolRangeAtLine(ls, d.line);
  if (!r) return t;
  const block = ls.splice(r.start - 1, r.end - r.start + 1);
  return [...ls, "", ...block, ""].join("\n");
};

const prependCode: FileEdit = (t, file) => (isPy(file) ? "import os\nimport sys\n\n" : 'import "./bench-setup";\n\n') + t;
const prependBlank: FileEdit = (t) => "\n\n" + t;
const trailingSpaces: FileEdit = (t) => lines(t).map((l) => (l.trim() ? l + "  " : l)).join("\n");
const commentDefs: FileEdit = (t, file) =>
  lines(t)
    .flatMap((l, i, all) =>
      findDefinitions(all).some((d) => d.line === i + 1) ? [(l.match(/^\s*/)?.[0] ?? "") + (isPy(file) ? "# reviewed" : "// reviewed"), l] : [l],
    )
    .join("\n");
const changeSecondSignature: FileEdit = (t) => {
  const ls = lines(t);
  const d = findDefinitions(ls)[1] ?? findDefinitions(ls)[0];
  if (d && ls[d.line - 1]!.includes("(")) ls[d.line - 1] = ls[d.line - 1]!.replace("(", "(benchArg, ").replace("(benchArg, )", "(benchArg)");
  return ls.join("\n");
};

const moveFiles = (f: Files): Files =>
  Object.fromEntries(
    Object.entries(f).flatMap(([k, v]) => [
      [k, null],
      [k.replace(/(\.\w+)$/, "_moved$1"), v],
    ]),
  );

/** The 15 cases, built for any set of real files. */
export function projectCases(): HallucinationCase[] {
  let saved: Files = {};
  return [
    { id: "C01", title: "Unrelated edit in the same file", expect: "serve every claim", steps: [each(appendUnrelated)] },
    { id: "C02", title: "Function bodies rewritten, signatures kept", expect: "serve signature and existence claims", steps: [each(editBodies)] },
    { id: "C03", title: "Signature changed (parameter added)", expect: "withdraw the old signatures", steps: [each(changeSignatures)] },
    { id: "C04", title: "Constant value changed", expect: "withdraw the old values", steps: [each(changeConstants)] },
    { id: "C05", title: "Symbol renamed", expect: "withdraw claims about the old name", steps: [each(renameFirst)] },
    { id: "C06", title: "Symbol deleted", expect: "withdraw claims about it", steps: [each(deleteFirst)] },
    { id: "C07", title: "Code inserted above (every line shifts)", expect: "serve everything", steps: [each(prependCode)] },
    { id: "C08", title: "Blank lines inserted, then signatures changed", expect: "withdraw despite the shift", steps: [each(prependBlank), each(changeSignatures)] },
    { id: "C09", title: "Whitespace-only reformat", expect: "serve everything", steps: [each(trailingSpaces)] },
    { id: "C10", title: "Comments added", expect: "serve everything", steps: [each(commentDefs)] },
    {
      id: "C11",
      title: "Changed, then reverted",
      expect: "withdraw while changed, serve again after",
      steps: [
        (f) => ((saved = f), each(changeSignatures)(f)),
        () => saved,
        each(appendUnrelated),
      ],
    },
    { id: "C12", title: "File renamed", expect: "withdraw claims about the old path", steps: [moveFiles] },
    { id: "C13", title: "File deleted", expect: "withdraw every claim", steps: [(f) => Object.fromEntries(Object.keys(f).map((k) => [k, null]))] },
    { id: "C14", title: "Function moved within the file", expect: "serve everything", steps: [each(moveFirstToEnd)] },
    {
      id: "C15",
      title: "Drift over several commits",
      expect: "track shift, then signature, then constant",
      steps: [each(prependCode), each(changeSecondSignature), each(changeConstants)],
    },
  ];
}
