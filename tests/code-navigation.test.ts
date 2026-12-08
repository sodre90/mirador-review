import { describe, expect, test } from "bun:test";
import { highlightRows } from "../web/highlight.ts";
import {
  activeCodeOf,
  canGoBack,
  canGoForward,
  EMPTY_HISTORY,
  jumpHistoryTo,
  pushCodeJump,
  shortCodeLabel,
  stepHistory,
  summarizeHoverResult,
  symbolRuns,
  type TabOrigin,
} from "../web/code-navigation.ts";

describe("symbolRuns", () => {
  test("preserves exact text concatenation and computes exact column offsets for Java code", () => {
    const line = "  @Inject private List<AwsLoadBalancer> resolveLoadBalancers(CloudStack stack) { // note";
    const highlighted = highlightRows("Service.java", [{ kind: "context", oldLine: 1, newLine: 1, text: line }])![0]!;
    const runs = symbolRuns(line, highlighted);

    expect(runs.map((run) => run.text).join("")).toBe(line);
    const navigable = runs.filter((run) => run.navigable);
    expect(navigable.map((run) => [run.text, run.column])).toEqual([
      ["Inject", line.indexOf("Inject")],
      ["List", line.indexOf("List")],
      ["AwsLoadBalancer", line.indexOf("AwsLoadBalancer")],
      ["resolveLoadBalancers", line.indexOf("resolveLoadBalancers")],
      ["CloudStack", line.indexOf("CloudStack")],
      ["stack", line.indexOf("stack")],
    ]);
    // Keywords and comments stay non-navigable.
    expect(navigable.some((run) => run.text === "private" || run.text === "note")).toBe(false);
  });

  test("marks quoted strings navigable only on import/export lines", () => {
    const importLine = 'import { helper } from "./util.ts";';
    const stringLine = 'const label = "./util.ts";';
    const importSpans = highlightRows("app.ts", [{ kind: "context", oldLine: 1, newLine: 1, text: importLine }])![0]!;
    const stringSpans = highlightRows("app.ts", [{ kind: "context", oldLine: 2, newLine: 2, text: stringLine }])![0]!;

    const importNav = symbolRuns(importLine, importSpans).filter((run) => run.navigable);
    expect(importNav).toEqual([
      { text: "helper", type: null, column: importLine.indexOf("helper"), navigable: true },
      { text: '"./util.ts"', type: "string", column: importLine.indexOf('"./util.ts"') + 1, navigable: true },
    ]);

    const stringNav = symbolRuns(stringLine, stringSpans).filter((run) => run.navigable);
    expect(stringNav.map((run) => run.text)).toEqual(["label"]);
  });
});

describe("NavHistory", () => {
  const origin: TabOrigin = {
    kind: "tab",
    tab: "flow",
    stepIndex: 5,
    path: "a.java",
    hunkIndex: 0,
    findingId: null,
    label: "Step 6: Check subnets",
  };

  test("pushes jumps, steps back to origin and forward again, and truncates forward branch on a new jump", () => {
    let history = EMPTY_HISTORY;
    expect(activeCodeOf(history)).toBeNull();
    expect(canGoBack(history)).toBe(false);

    history = pushCodeJump(history, origin, { kind: "code", path: "a/B.java", line: 20 });
    expect(activeCodeOf(history)).toEqual({ kind: "code", path: "a/B.java", line: 20 });
    expect(canGoBack(history)).toBe(true);
    expect(canGoForward(history)).toBe(false);

    history = pushCodeJump(history, origin, { kind: "code", path: "a/C.java", line: 42 });
    expect(shortCodeLabel(activeCodeOf(history)!)).toBe("C.java:42");

    // Jumping to the exact same location is a no-op.
    expect(pushCodeJump(history, origin, { kind: "code", path: "a/C.java", line: 42 })).toBe(history);

    history = stepHistory(history, -1);
    expect(activeCodeOf(history)).toEqual({ kind: "code", path: "a/B.java", line: 20 });
    expect(canGoForward(history)).toBe(true);

    // Jumping somewhere new discards the old forward entry (C.java).
    history = pushCodeJump(history, origin, { kind: "code", path: "a/D.java", line: 7 });
    expect(canGoForward(history)).toBe(false);
    expect(history.entries).toHaveLength(3);

    // Jumping back to origin (index 0) exits CodeView while keeping forward history intact.
    history = jumpHistoryTo(history, 0);
    expect(activeCodeOf(history)).toBeNull();
    expect(canGoBack(history)).toBe(false);
    expect(canGoForward(history)).toBe(true);

    history = stepHistory(history, 1);
    expect(activeCodeOf(history)).toEqual({ kind: "code", path: "a/B.java", line: 20 });
  });
});

describe("summarizeHoverResult", () => {
  test("summarizes single definitions, interface + implementations, external symbols, declarations, and empty misses", () => {
    expect(
      summarizeHoverResult({
        symbol: "getNetwork",
        targets: [{ path: "core/CloudStack.java", line: 10, kind: "CloudStack · Method", preview: "public NetworkConfig getNetwork() {" }],
      }),
    ).toEqual({
      jumpable: true,
      badge: "CloudStack · Method",
      location: "CloudStack.java:10",
      preview: "public NetworkConfig getNetwork() {",
    });

    expect(
      summarizeHoverResult({
        symbol: "countLoadBalancers",
        targets: [
          { path: "aws/LoadBalancerService.java", line: 6, kind: "LoadBalancerService · Interface method", preview: "int countLoadBalancers(CloudStack stack);" },
          { path: "aws/AwsLoadBalancerService.java", line: 7, kind: "Implementation", preview: "public int countLoadBalancers(CloudStack stack) {" },
          { path: "aws/MockLoadBalancerService.java", line: 7, kind: "Implementation", preview: "public int countLoadBalancers(CloudStack stack) {" },
        ],
      }),
    ).toEqual({
      jumpable: true,
      badge: "Interface method + 2 implementations",
      location: "LoadBalancerService.java:6",
      preview: "int countLoadBalancers(CloudStack stack);",
    });

    expect(
      summarizeHoverResult({
        symbol: "LoadBalancerService",
        targets: [
          { path: "aws/LoadBalancerService.java", line: 5, kind: "Imported · Interface", preview: "public interface LoadBalancerService {" },
          { path: "aws/AwsLoadBalancerService.java", line: 5, kind: "Implementation", preview: "public class AwsLoadBalancerService implements LoadBalancerService {" },
        ],
      }),
    ).toMatchObject({ jumpable: true, badge: "Interface + 1 implementation", location: "LoadBalancerService.java:5" });

    expect(summarizeHoverResult({ symbol: "describeSubnets", targets: [], external: "Ec2Client.describeSubnets" })).toEqual({
      jumpable: false,
      badge: "External",
      location: "Ec2Client.describeSubnets",
      preview: "Not in this repository",
    });

    expect(summarizeHoverResult({ symbol: "CloudStack", targets: [], alreadyAtDeclaration: true })).toEqual({
      jumpable: false,
      badge: "Declaration",
      location: "CloudStack",
      preview: "",
    });

    expect(summarizeHoverResult({ symbol: "unknownToken", targets: [] })).toBeNull();
  });
});
