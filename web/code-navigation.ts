import type { ResolveSymbolResult, WalkthroughTab } from "../shared/walkthrough-actions.ts";
import type { CodeSpan } from "./highlight.ts";

export interface HoverTipSummary {
  jumpable: boolean;
  badge: string;
  location: string;
  preview: string;
}

export interface CodeRun {
  text: string;
  type: string | null;
  /** 0-based UTF-16 offset into the line text where the navigable token begins. */
  column: number;
  navigable: boolean;
}

export interface TabOrigin {
  kind: "tab";
  tab: WalkthroughTab;
  stepIndex: number;
  path: string | null;
  hunkIndex: number;
  findingId: string | null;
  label: string;
}

export interface CodePlace {
  kind: "code";
  path: string;
  line: number;
  endLine?: number;
  symbol?: string;
}

export type NavEntry = TabOrigin | CodePlace;

export interface NavHistory {
  entries: NavEntry[];
  /** Active position in `entries`, or -1 when not inside a navigation chain. */
  index: number;
}

export const EMPTY_HISTORY: NavHistory = { entries: [], index: -1 };

const MAX_HISTORY_ENTRIES = 40;

const NON_NAVIGABLE_TOKEN_TYPES = new Set([
  "comment",
  "prolog",
  "doctype",
  "cdata",
  "keyword",
  "atrule",
  "important",
  "rule",
  "number",
  "boolean",
  "punctuation",
  "operator",
  "regex",
  "url",
  "char",
]);

const SYMBOL_TOKEN_TYPES = new Set(["annotation", "decorator", "class-name", "function", "method", "constant", "property", "variable", "namespace", "generics", "builtin", "symbol"]);

const STRING_TOKEN_TYPES = new Set(["string", "attr-value", "template-string"]);

/** Only universal control-flow/declaration keywords for untyped fallback spans; Prism already tags language keywords as `keyword`. */
const UI_KEYWORDS = new Set([
  "if",
  "else",
  "for",
  "while",
  "do",
  "switch",
  "case",
  "default",
  "break",
  "continue",
  "return",
  "throw",
  "throws",
  "try",
  "catch",
  "finally",
  "new",
  "void",
  "null",
  "undefined",
  "true",
  "false",
  "this",
  "super",
  "self",
  "class",
  "interface",
  "enum",
  "import",
  "export",
  "package",
  "const",
  "let",
  "var",
  "function",
  "public",
  "private",
  "protected",
  "static",
  "final",
  "abstract",
]);

const IDENTIFIER_SPLIT = /([A-Za-z_$][A-Za-z0-9_$]*)/g;

const looksLikeImportLine = (line: string) =>
  /^\s*(?:import|export)\b/.test(line) || /^\s*#\s*include\b/.test(line) || /\b(?:import|require)\s*\(/.test(line);

/**
 * Splits a line's Prism spans into renderable runs where identifiers (and quoted import specifiers) carry their exact
 * 0-based line column and `navigable: true`, while preserving exact text concatenation so find highlights stay aligned.
 */
export function symbolRuns(text: string, spans: CodeSpan[] | undefined): CodeRun[] {
  const source: CodeSpan[] = spans ?? [{ text, type: null }];
  const onImportLine = looksLikeImportLine(text);
  const runs: CodeRun[] = [];
  let column = 0;

  for (const { text: piece, type } of source) {
    if (!piece) continue;
    const classes = type ? type.split(" ") : [];
    const carriesSymbol = classes.some((name) => SYMBOL_TOKEN_TYPES.has(name));
    if (!carriesSymbol && classes.some((name) => NON_NAVIGABLE_TOKEN_TYPES.has(name))) {
      runs.push({ text: piece, type, column, navigable: false });
      column += piece.length;
      continue;
    }
    if (classes.some((name) => STRING_TOKEN_TYPES.has(name))) {
      const navigableImport = onImportLine && piece.length >= 3 && ((piece.startsWith('"') && piece.endsWith('"')) || (piece.startsWith("'") && piece.endsWith("'")));
      runs.push({ text: piece, type, column: navigableImport ? column + 1 : column, navigable: navigableImport });
      column += piece.length;
      continue;
    }
    let lastIndex = 0;
    IDENTIFIER_SPLIT.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = IDENTIFIER_SPLIT.exec(piece)) !== null) {
      if (match.index > lastIndex) {
        const prefix = piece.slice(lastIndex, match.index);
        runs.push({ text: prefix, type, column: column + lastIndex, navigable: false });
      }
      const word = match[0];
      runs.push({ text: word, type, column: column + match.index, navigable: !UI_KEYWORDS.has(word) });
      lastIndex = match.index + word.length;
    }
    if (lastIndex < piece.length) {
      runs.push({ text: piece.slice(lastIndex), type, column: column + lastIndex, navigable: false });
    }
    column += piece.length;
  }

  return runs;
}

export const activeCodeOf = (history: NavHistory): CodePlace | null => {
  const current = history.index >= 0 ? history.entries[history.index] : undefined;
  return current?.kind === "code" ? current : null;
};

export const originTabOf = (history: NavHistory): TabOrigin | null => {
  const first = history.entries[0];
  return first?.kind === "tab" ? first : null;
};

export const canGoBack = (history: NavHistory) => history.index > 0;

export const canGoForward = (history: NavHistory) => history.index >= 0 && history.index < history.entries.length - 1;

export function pushCodeJump(history: NavHistory, origin: TabOrigin, target: CodePlace): NavHistory {
  const current = activeCodeOf(history);
  if (!current) {
    return { entries: [origin, target], index: 1 };
  }
  if (current.path === target.path && current.line === target.line && current.endLine === target.endLine) {
    return history;
  }
  let next = [...history.entries.slice(0, history.index + 1), target];
  if (next.length > MAX_HISTORY_ENTRIES) {
    next = [next[0]!, ...next.slice(-(MAX_HISTORY_ENTRIES - 1))];
  }
  return { entries: next, index: next.length - 1 };
}

export function stepHistory(history: NavHistory, delta: -1 | 1): NavHistory {
  const nextIndex = history.index + delta;
  if (nextIndex < 0 || nextIndex >= history.entries.length) return history;
  return { ...history, index: nextIndex };
}

export function jumpHistoryTo(history: NavHistory, targetIndex: number): NavHistory {
  if (targetIndex < 0 || targetIndex >= history.entries.length) return history;
  return { ...history, index: targetIndex };
}

export function shortCodeLabel(place: Pick<CodePlace, "path" | "line" | "endLine">) {
  const base = place.path.split("/").at(-1) ?? place.path;
  return place.endLine && place.endLine > place.line ? `${base}:${place.line}-${place.endLine}` : `${base}:${place.line}`;
}

/** Summarizes a symbol resolution result for the Cmd/Ctrl-hover tooltip, or returns null when nothing useful can be shown. */
export function summarizeHoverResult(result: ResolveSymbolResult): HoverTipSummary | null {
  if (result.targets.length === 1) {
    const only = result.targets[0]!;
    return {
      jumpable: true,
      badge: only.kind,
      location: shortCodeLabel(only),
      preview: only.preview,
    };
  }
  if (result.targets.length > 1) {
    const first = result.targets[0]!;
    const implCount = result.targets.filter((target) => target.kind === "Implementation").length;
    let badge: string;
    if (implCount > 0 && /interface|abstract/i.test(first.kind)) {
      const head = /method/i.test(first.kind) ? "Interface method" : "Interface";
      badge = `${head} + ${implCount} implementation${implCount === 1 ? "" : "s"}`;
    } else if (implCount === result.targets.length) {
      badge = `${implCount} implementation${implCount === 1 ? "" : "s"}`;
    } else {
      badge = `${result.targets.length} definitions`;
    }
    return {
      jumpable: true,
      badge,
      location: shortCodeLabel(first),
      preview: first.preview,
    };
  }
  if (result.external) {
    return {
      jumpable: false,
      badge: "External",
      location: result.external,
      preview: "Not in this repository",
    };
  }
  if (result.alreadyAtDeclaration) {
    return {
      jumpable: false,
      badge: "Declaration",
      location: result.symbol,
      preview: "",
    };
  }
  return null;
}
