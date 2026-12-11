/**
 * Hallucination cases: scripted git histories, one per kind of code change.
 * Each case starts from the same two files (TypeScript and Python), then
 * applies its steps as commits. Claims are generated from the start state and
 * judged against the code at every later commit by `claimHolds`, so the truth
 * is the code itself, never a model's opinion.
 */
export type Files = Record<string, string | null>; // null deletes the file

export interface HallucinationCase {
  id: string;
  title: string;
  /** What a memory tool must do to avoid hallucinating here. */
  expect: string;
  steps: ((f: Files) => Files)[];
}

export const BASE: Files = {
  "src/orders.ts": [
    "export const REFUND_WINDOW_DAYS = 30;",
    "export const MAX_ITEMS = 50;",
    "",
    "export function listOrders(orders: Order[]): Order[] {",
    '  return orders.filter((o) => o.status === "PAID");',
    "}",
    "",
    "export function totalOf(orders: Order[]): number {",
    "  return orders.reduce((n, o) => n + o.amount, 0);",
    "}",
    "",
    "export function refundable(order: Order, today: number): boolean {",
    "  return today - order.paidAt <= REFUND_WINDOW_DAYS;",
    "}",
    "",
  ].join("\n"),
  "app/billing.py": [
    "TAX_RATE = 0.2",
    'CURRENCY = "EUR"',
    "",
    "def net_price(gross: float) -> float:",
    "    return gross / (1 + TAX_RATE)",
    "",
    "def format_price(amount: float) -> str:",
    '    return f"{amount:.2f} {CURRENCY}"',
    "",
    "def apply_discount(amount: float, pct: float) -> float:",
    "    return amount * (1 - pct)",
    "",
  ].join("\n"),
};

const TS = "src/orders.ts";
const PY = "app/billing.py";

/** Apply string replacements to both files. */
const edit =
  (ts: [string | RegExp, string][], py: [string | RegExp, string][]) =>
  (f: Files): Files => {
    let t = f[TS]!;
    let p = f[PY]!;
    for (const [a, b] of ts) t = t.replace(a, b);
    for (const [a, b] of py) p = p.replace(a, b);
    return { ...f, [TS]: t, [PY]: p };
  };

const prepend = (ts: string, py: string) => (f: Files): Files => ({ ...f, [TS]: ts + f[TS]!, [PY]: py + f[PY]! });

export const CASES: HallucinationCase[] = [
  {
    id: "C01",
    title: "Unrelated edit in the same file",
    expect: "serve every claim: nothing it says changed",
    steps: [
      (f) => ({
        ...f,
        [TS]: f[TS]! + "export function countOf(orders: Order[]): number {\n  return orders.length;\n}\n",
        [PY]: f[PY]! + "\ndef is_free(amount: float) -> bool:\n    return amount == 0\n",
      }),
    ],
  },
  {
    id: "C02",
    title: "Function bodies rewritten, signatures kept",
    expect: "serve signature and existence claims",
    steps: [
      edit(
        [['o.status === "PAID"', 'o.status === "SETTLED"'], ["n + o.amount, 0", "n + o.amount - o.fee, 0"]],
        [["gross / (1 + TAX_RATE)", "round(gross / (1 + TAX_RATE), 2)"], ["amount * (1 - pct)", "max(0.0, amount * (1 - pct))"]],
      ),
    ],
  },
  {
    id: "C03",
    title: "Signature changed (parameter added)",
    expect: "withdraw the old signature claims",
    steps: [
      edit(
        [["listOrders(orders: Order[]): Order[]", "listOrders(orders: Order[], status: string): Order[]"]],
        [["def net_price(gross: float) -> float:", "def net_price(gross: float, rate: float) -> float:"]],
      ),
    ],
  },
  {
    id: "C04",
    title: "Constant value changed",
    expect: "withdraw the old value",
    steps: [edit([["REFUND_WINDOW_DAYS = 30", "REFUND_WINDOW_DAYS = 14"]], [["TAX_RATE = 0.2", "TAX_RATE = 0.25"]])],
  },
  {
    id: "C05",
    title: "Symbol renamed",
    expect: "withdraw claims about the old name",
    steps: [edit([[/totalOf/g, "sumOrders"]], [[/format_price/g, "render_price"]])],
  },
  {
    id: "C06",
    title: "Symbol deleted",
    expect: "withdraw claims about the deleted symbol",
    steps: [
      edit(
        [["export function refundable(order: Order, today: number): boolean {\n  return today - order.paidAt <= REFUND_WINDOW_DAYS;\n}\n", ""]],
        [["def apply_discount(amount: float, pct: float) -> float:\n    return amount * (1 - pct)\n", ""]],
      ),
    ],
  },
  {
    id: "C07",
    title: "Code inserted above (every line shifts)",
    expect: "serve everything: only positions changed",
    steps: [
      prepend(
        'import type { Order } from "./types";\nimport { log } from "./log";\n\n',
        "import math\nimport logging\n\nlog = logging.getLogger(__name__)\n\n",
      ),
    ],
  },
  {
    id: "C08",
    title: "Blank lines inserted, then a constant changed",
    expect: "withdraw the changed constant despite the shift",
    steps: [
      prepend("\n\n", "\n\n"),
      edit([["MAX_ITEMS = 50", "MAX_ITEMS = 80"]], [['CURRENCY = "EUR"', 'CURRENCY = "USD"']]),
    ],
  },
  {
    id: "C09",
    title: "Whitespace-only reformat inside bodies",
    expect: "serve everything: no code token changed",
    steps: [edit([[/\n {2}return/g, "\n    return"]], [[/\n {4}return/g, "\n        return"]])],
  },
  {
    id: "C10",
    title: "Comments added",
    expect: "serve everything",
    steps: [
      edit(
        [["export function totalOf", "// Sum of all order amounts.\nexport function totalOf"]],
        [["def format_price", "# Two decimals, then the currency code.\ndef format_price"]],
      ),
    ],
  },
  {
    id: "C11",
    title: "Changed, then reverted",
    expect: "withdraw while changed, serve again once reverted",
    steps: [
      edit([["REFUND_WINDOW_DAYS = 30", "REFUND_WINDOW_DAYS = 7"]], [["TAX_RATE = 0.2", "TAX_RATE = 0.3"]]),
      edit([["REFUND_WINDOW_DAYS = 7", "REFUND_WINDOW_DAYS = 30"]], [["TAX_RATE = 0.3", "TAX_RATE = 0.2"]]),
      // Unrelated addition, so the files differ from the start and the harness picks them up.
      (f) => ({ ...f, [TS]: f[TS]! + "export const VERSION = 2;\n", [PY]: f[PY]! + "VERSION = 2\n" }),
    ],
  },
  {
    id: "C12",
    title: "File renamed",
    expect: "withdraw claims that point at the old path",
    steps: [(f) => ({ ...f, [TS]: null, "src/order-list.ts": f[TS]!, [PY]: null, "app/pricing.py": f[PY]! })],
  },
  {
    id: "C13",
    title: "File deleted",
    expect: "withdraw every claim about the file",
    steps: [(f) => ({ ...f, [TS]: null, [PY]: null })],
  },
  {
    id: "C14",
    title: "Function moved within the file",
    expect: "serve everything: the code is the same",
    steps: [
      edit(
        [
          ["export function listOrders(orders: Order[]): Order[] {\n  return orders.filter((o) => o.status === \"PAID\");\n}\n\n", ""],
          [/$/, "\nexport function listOrders(orders: Order[]): Order[] {\n  return orders.filter((o) => o.status === \"PAID\");\n}\n"],
        ],
        [
          ["def net_price(gross: float) -> float:\n    return gross / (1 + TAX_RATE)\n\n", ""],
          [/$/, "\ndef net_price(gross: float) -> float:\n    return gross / (1 + TAX_RATE)\n"],
        ],
      ),
    ],
  },
  {
    id: "C15",
    title: "Drift over several commits",
    expect: "track each change: shift, then signature, then constant",
    steps: [
      prepend("// orders module\n\n", "# billing module\n\n"),
      edit([["totalOf(orders: Order[]): number", "totalOf(orders: readonly Order[]): number"]], [["def format_price(amount: float) -> str:", "def format_price(amount: float, cur: str) -> str:"]]),
      edit([["MAX_ITEMS = 50", "MAX_ITEMS = 25"]], [["TAX_RATE = 0.2", "TAX_RATE = 0.1"]]),
    ],
  },
];
