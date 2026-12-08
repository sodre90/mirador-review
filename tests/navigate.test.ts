import { afterAll, describe, expect, test } from "bun:test";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  clearNavigateCaches,
  extractSymbolAt,
  findDeclarationsInLines,
  inferReceiverType,
  resolveReviewSymbol,
  resolveTourSymbol,
} from "../host/review/navigate.ts";
import { reviewedFileLines, snapshotReview } from "../host/review/snapshot.ts";
import { snapshotTour, touredFileLines } from "../host/review/tour.ts";

const createdDirs: string[] = [];
afterAll(() => createdDirs.forEach((dir) => rmSync(dir, { recursive: true, force: true })));

function createDir(prefix: string, files: Record<string, string | Uint8Array>) {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  createdDirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

function runGit(dir: string, ...args: string[]) {
  return execFileSync("git", ["-C", dir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
  }).trim();
}

describe("extractSymbolAt", () => {
  test("extracts identifiers, call flags, receivers, method references, and ignores keywords", () => {
    const line = "  Map<String, Long> counts = loadBalancerCommonService.getAwsLoadBalancers(stack, Subnet::availableIpAddressCount);";
    expect(extractSymbolAt(line, line.indexOf("loadBalancerCommonService") + 2, "jvm")).toMatchObject({
      kind: "identifier",
      symbol: "loadBalancerCommonService",
      isCall: false,
      hasReceiver: false,
    });
    expect(extractSymbolAt(line, line.indexOf("getAwsLoadBalancers") + 3, "jvm")).toMatchObject({
      kind: "identifier",
      symbol: "getAwsLoadBalancers",
      isCall: true,
      hasReceiver: true,
      receiver: "loadBalancerCommonService",
      operator: ".",
    });
    expect(extractSymbolAt(line, line.indexOf("availableIpAddressCount") + 1, "jvm")).toMatchObject({
      kind: "identifier",
      symbol: "availableIpAddressCount",
      hasReceiver: true,
      receiver: "Subnet",
      operator: "::",
    });
    expect(extractSymbolAt("  return resolveLoadBalancers();", 4, "jvm")).toBeNull();
  });

  test("extracts quoted JS/TS import specifiers and chained receiver calls", () => {
    const imp = 'import { excerptRows } from "../shared/review.ts";';
    expect(extractSymbolAt(imp, imp.indexOf("../shared") + 3, "js")).toEqual({
      kind: "import-path",
      symbol: "../shared/review.ts",
      specifier: "../shared/review.ts",
    });
    const chained = "const result = resolveLoadBalancers(stack).stream();";
    expect(extractSymbolAt(chained, chained.indexOf("stream") + 1, "jvm")).toMatchObject({
      kind: "identifier",
      symbol: "stream",
      hasReceiver: true,
      receiver: null,
      receiverCall: "resolveLoadBalancers",
    });
  });
});

describe("findDeclarationsInLines and inferReceiverType", () => {
  test("ignores comments and distinguishes Java declarations from method calls", () => {
    const lines = [
      "public class Service {",
      "  // private void helper() {}",
      "  /* public void fake() {} */",
      "  private static final int MIN_FREE_IPS = 8;",
      "  private LoadBalancerCommonService commonService;",
      "  public void validate(CloudStack stack) {",
      "    helper(stack);",
      "    commonService.getAwsLoadBalancers(stack);",
      "  }",
      "  private void helper(CloudStack stack) {",
      "    int x = MIN_FREE_IPS;",
      "  }",
      "}",
    ];
    expect(findDeclarationsInLines(lines, "helper", "jvm", { isCall: true })).toMatchObject([{ line: 10, kind: "Method" }]);
    expect(findDeclarationsInLines(lines, "fake", "jvm", { isCall: true })).toEqual([]);
    expect(findDeclarationsInLines(lines, "MIN_FREE_IPS", "jvm")).toMatchObject([{ line: 4, kind: "Field" }]);
    expect(inferReceiverType(lines, 8, "commonService", "jvm")).toBe("LoadBalancerCommonService");
    expect(inferReceiverType(lines, 8, "stack", "jvm")).toBe("CloudStack");
  });

  test("infers JVM lambda element types from a same-file stream source method", () => {
    const lines = [
      "public class Launcher {",
      "  public void run(CloudStack stack) {",
      "    resolveLoadBalancers(stack).stream()",
      "      .flatMap(loadBalancer -> loadBalancer.getSubnetIds().stream());",
      "  }",
      "  private List<AwsLoadBalancer> resolveLoadBalancers(CloudStack stack) {",
      "    return List.of();",
      "  }",
      "}",
    ];
    expect(inferReceiverType(lines, 4, "loadBalancer", "jvm")).toBe("AwsLoadBalancer");
  });
});

describe("resolveReviewSymbol on a multi-module Java repository", () => {
  test("jumps to same-file methods, imported unmodified classes, same-package types, receiver methods, interface implementations, and flags external deps", async () => {
    clearNavigateCaches();
    const dir = createDir("mirador-nav-java-", {
      "core/src/main/java/com/acme/model/CloudStack.java": [
        "package com.acme.model;",
        "",
        "public class CloudStack {",
        "  public String getNetwork() {",
        '    return "vpc-1";',
        "  }",
        "}",
        "",
      ].join("\n"),
      "core/src/main/java/com/acme/model/AwsLoadBalancer.java": [
        "package com.acme.model;",
        "",
        "import java.util.List;",
        "",
        "public class AwsLoadBalancer {",
        "  public List<String> getSubnetIds() {",
        "    return List.of();",
        "  }",
        "}",
        "",
      ].join("\n"),
      "aws/src/main/java/com/acme/aws/AwsNetworkView.java": [
        "package com.acme.aws;",
        "",
        "public class AwsNetworkView {",
        "  private final String network;",
        "  public AwsNetworkView(String network) {",
        "    this.network = network;",
        "  }",
        "}",
        "",
      ].join("\n"),
      "aws/src/main/java/com/acme/aws/LoadBalancerCommonService.java": [
        "package com.acme.aws;",
        "",
        "import com.acme.model.AwsLoadBalancer;",
        "import com.acme.model.CloudStack;",
        "import java.util.List;",
        "",
        "public interface LoadBalancerCommonService {",
        "  List<AwsLoadBalancer> getAwsLoadBalancers(CloudStack stack);",
        "}",
        "",
      ].join("\n"),
      "aws/src/main/java/com/acme/aws/DefaultLoadBalancerCommonService.java": [
        "package com.acme.aws;",
        "",
        "import com.acme.model.AwsLoadBalancer;",
        "import com.acme.model.CloudStack;",
        "import java.util.List;",
        "",
        "public class DefaultLoadBalancerCommonService implements LoadBalancerCommonService {",
        "  @Override",
        "  public List<AwsLoadBalancer> getAwsLoadBalancers(CloudStack stack) {",
        "    return List.of();",
        "  }",
        "}",
        "",
      ].join("\n"),
      "aws/src/main/java/com/acme/aws/AwsNativeLaunchService.java": [
        "package com.acme.aws;",
        "",
        "import com.acme.model.AwsLoadBalancer;",
        "import com.acme.model.CloudStack;",
        "import software.amazon.awssdk.services.ec2.Ec2Client;",
        "import java.util.List;",
        "",
        "public class AwsNativeLaunchService {",
        "  private static final int MIN_FREE_IPS = 8;",
        "  private final LoadBalancerCommonService loadBalancerCommonService;",
        "",
        "  public void validate(CloudStack stack, Ec2Client ec2Client) {",
        "    new AwsNetworkView(stack.getNetwork());",
        "  }",
        "}",
        "",
      ].join("\n"),
      "assets/logo.png": new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01, 0x02]),
    });

    runGit(dir, "init", "-q", "-b", "main");
    runGit(dir, "add", ".");
    runGit(dir, "commit", "-q", "-m", "base");
    runGit(dir, "checkout", "-q", "-b", "feature");

    const launchPath = "aws/src/main/java/com/acme/aws/AwsNativeLaunchService.java";
    const updatedLaunch = [
      "package com.acme.aws;",
      "",
      "import com.acme.model.AwsLoadBalancer;",
      "import com.acme.model.CloudStack;",
      "import software.amazon.awssdk.services.ec2.Ec2Client;",
      "import java.util.List;",
      "",
      "public class AwsNativeLaunchService {",
      "  private static final int MIN_FREE_IPS = 8;",
      "  private final LoadBalancerCommonService loadBalancerCommonService;",
      "",
      "  public void validate(CloudStack stack, Ec2Client ec2Client) {",
      "    AwsNetworkView view = new AwsNetworkView(stack.getNetwork());",
      "    resolveLoadBalancers(stack).stream()",
      "      .flatMap(loadBalancer -> loadBalancer.getSubnetIds().stream());",
      "    ec2Client.describeSubnets();",
      "    int min = MIN_FREE_IPS;",
      "  }",
      "",
      "  private List<AwsLoadBalancer> resolveLoadBalancers(CloudStack stack) {",
      "    return loadBalancerCommonService.getAwsLoadBalancers(stack);",
      "  }",
      "}",
      "",
    ].join("\n");
    writeFileSync(join(dir, launchPath), updatedLaunch);
    runGit(dir, "commit", "-q", "-am", "validate subnet capacity");

    const review = await snapshotReview({
      title: "Validate subnets",
      repository: dir,
      base: "main",
      verdict: "Approve.",
      summary: "Checks subnet IPs.",
      flow: [{ title: "Validate", at: `${launchPath}:12-18`, say: "Runs check." }],
      findings: [],
    });

    // Switch working tree back to main to verify resolution & file reading stay pinned to review.headCommit!
    runGit(dir, "checkout", "-q", "main");

    // 1. Unmodified file can be read from headCommit; binary and escaping paths are refused.
    const cloudStackLines = await reviewedFileLines(review, "core/src/main/java/com/acme/model/CloudStack.java");
    expect(cloudStackLines[2]).toBe("public class CloudStack {");
    await expect(reviewedFileLines(review, "assets/logo.png")).rejects.toThrow("assets/logo.png is a binary file.");
    await expect(reviewedFileLines(review, "../outside.java")).rejects.toThrow("is outside the repository");

    // 2. Same-file method call (`resolveLoadBalancers`) and constant (`MIN_FREE_IPS`).
    const sameFileMethod = await resolveReviewSymbol(review, { path: launchPath, line: 14, column: 6 });
    expect(sameFileMethod).toMatchObject({ symbol: "resolveLoadBalancers", targets: [{ path: launchPath, line: 20 }] });
    const sameFileConst = await resolveReviewSymbol(review, { path: launchPath, line: 17, column: 16 });
    expect(sameFileConst).toMatchObject({ symbol: "MIN_FREE_IPS", targets: [{ path: launchPath, line: 9 }] });

    // 3. Explicit import to an unmodified file in another module (`CloudStack`).
    const importedClass = await resolveReviewSymbol(review, { path: launchPath, line: 12, column: 26 });
    expect(importedClass).toMatchObject({
      symbol: "CloudStack",
      targets: [{ path: "core/src/main/java/com/acme/model/CloudStack.java", line: 3 }],
    });

    // 4. Same-package unmodified class constructor (`new AwsNetworkView(...)`).
    const samePackage = await resolveReviewSymbol(review, { path: launchPath, line: 13, column: 32 });
    expect(samePackage).toMatchObject({
      symbol: "AwsNetworkView",
      targets: [{ path: "aws/src/main/java/com/acme/aws/AwsNetworkView.java", line: 5 }],
    });

    // 5. Receiver method on imported unmodified class (`stack.getNetwork()`).
    const line13 = updatedLaunch.split("\n")[12]!;
    const receiverMethod = await resolveReviewSymbol(review, { path: launchPath, line: 13, column: line13.indexOf("getNetwork") + 2 });
    expect(receiverMethod).toMatchObject({
      symbol: "getNetwork",
      targets: [{ path: "core/src/main/java/com/acme/model/CloudStack.java", line: 4 }],
    });

    // 6. Receiver method on an interface returns BOTH the interface method and its implementation!
    const ifaceCall = await resolveReviewSymbol(review, { path: launchPath, line: 21, column: 40 });
    expect(ifaceCall.symbol).toBe("getAwsLoadBalancers");
    expect(ifaceCall.targets.map((target) => [target.path, target.line])).toEqual([
      ["aws/src/main/java/com/acme/aws/LoadBalancerCommonService.java", 8],
      ["aws/src/main/java/com/acme/aws/DefaultLoadBalancerCommonService.java", 9],
    ]);

    // 7. Lambda parameter type inferred from stream source (`loadBalancer.getSubnetIds()`).
    const lambdaMember = await resolveReviewSymbol(review, { path: launchPath, line: 15, column: 46 });
    expect(lambdaMember).toMatchObject({
      symbol: "getSubnetIds",
      targets: [{ path: "core/src/main/java/com/acme/model/AwsLoadBalancer.java", line: 6 }],
    });

    // 8. External AWS SDK receiver & type are clearly flagged as external instead of returning noise.
    const externalCall = await resolveReviewSymbol(review, { path: launchPath, line: 16, column: 16 });
    expect(externalCall).toEqual({
      symbol: "describeSubnets",
      targets: [],
      external: "software.amazon.awssdk.services.ec2.Ec2Client.describeSubnets",
    });
    const externalImportLine = await resolveReviewSymbol(review, { path: launchPath, line: 5, column: 46 });
    expect(externalImportLine).toEqual({
      symbol: "Ec2Client",
      targets: [],
      external: "software.amazon.awssdk.services.ec2.Ec2Client",
    });

    // 9. Clicking directly on an internal import line jumps to the imported class.
    const internalImportLine = await resolveReviewSymbol(review, { path: launchPath, line: 4, column: 28 });
    expect(internalImportLine).toMatchObject({
      symbol: "CloudStack",
      targets: [{ path: "core/src/main/java/com/acme/model/CloudStack.java", line: 3 }],
    });

    // 10. Clicking directly on an interface or interface method's own declaration jumps to its implementations,
    // and clicking the interface type from a usage returns both the interface and its implementing classes.
    const ifacePath = "aws/src/main/java/com/acme/aws/LoadBalancerCommonService.java";
    const impls = await resolveReviewSymbol(review, { path: ifacePath, line: 8, column: 28 });
    expect(impls).toMatchObject({
      symbol: "getAwsLoadBalancers",
      targets: [{ path: "aws/src/main/java/com/acme/aws/DefaultLoadBalancerCommonService.java", line: 9, kind: "Implementation" }],
    });
    const ifaceTypeFromUsage = await resolveReviewSymbol(review, { path: launchPath, line: 10, column: 20 });
    expect(ifaceTypeFromUsage.targets.map((target) => [target.path, target.line, target.kind])).toEqual([
      [ifacePath, 7, "Imported · Interface"],
      ["aws/src/main/java/com/acme/aws/DefaultLoadBalancerCommonService.java", 7, "Implementation"],
    ]);
    const ifaceTypeFromDecl = await resolveReviewSymbol(review, { path: ifacePath, line: 7, column: 20 });
    expect(ifaceTypeFromDecl).toMatchObject({
      symbol: "LoadBalancerCommonService",
      targets: [{ path: "aws/src/main/java/com/acme/aws/DefaultLoadBalancerCommonService.java", line: 7, kind: "Implementation" }],
    });

    // 11. Clicking on a concrete class's own declaration reports alreadyAtDeclaration instead of empty not-found.
    const atDecl = await resolveReviewSymbol(review, { path: "core/src/main/java/com/acme/model/CloudStack.java", line: 3, column: 16 });
    expect(atDecl).toEqual({ symbol: "CloudStack", targets: [], alreadyAtDeclaration: true });

    // 12. Repo-wide git grep fallback finds a declaration even when the receiver's type isn't known locally.
    const grepFallback = await resolveReviewSymbol(review, {
      path: launchPath,
      line: 13,
      column: 18,
      lineText: "    unknownHelper.getSubnetIds();",
    });
    expect(grepFallback).toMatchObject({
      symbol: "getSubnetIds",
      targets: [{ path: "core/src/main/java/com/acme/model/AwsLoadBalancer.java", line: 6 }],
    });
  });
});

describe("resolveReviewSymbol and resolveTourSymbol on TypeScript, Python, Go, and plain disk tours", () => {
  test("follows TS relative imports, barrel re-exports, namespace imports, quoted specifiers, and detects external packages", async () => {
    clearNavigateCaches();
    const dir = createDir("mirador-nav-ts-", {
      "src/core/math.ts": ["export function computeScore(value: number) {", "  return value * 2;", "}", ""].join("\n"),
      "src/core/index.ts": ['export { computeScore } from "./math.ts";', ""].join("\n"),
      "src/utils.ts": ["export function formatScore(score: number) {", '  return `${score} pts`;', "}", ""].join("\n"),
      "src/app.ts": [
        'import { useState } from "react";',
        'import { computeScore } from "./core";',
        'import * as utils from "./utils.js";',
        "",
        "export function run() {",
        "  const [n] = useState(1);",
        "  return utils.formatScore(computeScore(n));",
        "}",
        "",
      ].join("\n"),
    });
    runGit(dir, "init", "-q", "-b", "main");
    runGit(dir, "add", ".");
    runGit(dir, "commit", "-q", "-m", "base");
    runGit(dir, "checkout", "-q", "-b", "feature");
    writeFileSync(join(dir, "src/app.ts"), [
      'import { useState } from "react";',
      'import { computeScore } from "./core";',
      'import * as utils from "./utils.js";',
      "",
      "export function run() {",
      "  const [n] = useState(2);",
      "  return utils.formatScore(computeScore(n));",
      "}",
      "",
    ].join("\n"));
    runGit(dir, "commit", "-q", "-am", "bump default");

    const review = await snapshotReview({
      title: "Bump default",
      repository: dir,
      base: "main",
      verdict: "Approve.",
      summary: "Bumps default.",
      flow: [{ title: "Run", at: "src/app.ts:5-8", say: "Runs." }],
      findings: [],
    });

    // Barrel re-export (`./core` -> `src/core/index.ts` -> `src/core/math.ts`).
    expect(await resolveReviewSymbol(review, { path: "src/app.ts", line: 7, column: 30 })).toMatchObject({
      symbol: "computeScore",
      targets: [{ path: "src/core/math.ts", line: 1 }],
    });

    // Namespace import with `.js` -> `.ts` ESM remapping (`utils.formatScore`).
    expect(await resolveReviewSymbol(review, { path: "src/app.ts", line: 7, column: 18 })).toMatchObject({
      symbol: "formatScore",
      targets: [{ path: "src/utils.ts", line: 1 }],
    });

    // Clicking directly on quoted specifier string `"./utils.js"`.
    expect(await resolveReviewSymbol(review, { path: "src/app.ts", line: 3, column: 26 })).toMatchObject({
      symbol: "./utils.js",
      targets: [{ path: "src/utils.ts", line: 1 }],
    });

    // External npm package (`useState` from `"react"`).
    expect(await resolveReviewSymbol(review, { path: "src/app.ts", line: 6, column: 16 })).toEqual({
      symbol: "useState",
      targets: [],
      external: "react",
    });
  });

  test("resolves symbols in a plain disk tour outside git (Python & Go) and blocks symlink escapes", async () => {
    clearNavigateCaches();
    const outside = createDir("mirador-nav-outside-", { "secret.txt": "top secret\n" });
    const folder = createDir("mirador-nav-disk-", {
      "pkg/calc.py": ["def double(n):", "    return n * 2", ""].join("\n"),
      "app.py": ["from pkg.calc import double", "", "def main():", "    return double(4)", ""].join("\n"),
      "go/types.go": ["package svc", "", "type Account struct {", "    ID string", "}", ""].join("\n"),
      "go/handler.go": ["package svc", "", "func Load(a Account) string {", "    return a.ID", "}", ""].join("\n"),
    });
    symlinkSync(join(outside, "secret.txt"), join(folder, "escape.txt"));

    const tour = await snapshotTour({
      title: "Plain folder tour",
      folder,
      summary: "Walks disk files.",
      flow: [{ title: "Main", at: "app.py:3-4", say: "Calls double." }],
    });

    expect(await resolveTourSymbol(tour, { path: "app.py", line: 4, column: 14 })).toMatchObject({
      symbol: "double",
      targets: [{ path: "pkg/calc.py", line: 1 }],
    });
    expect(await resolveTourSymbol(tour, { path: "go/handler.go", line: 3, column: 14 })).toMatchObject({
      symbol: "Account",
      targets: [{ path: "go/types.go", line: 3 }],
    });
    expect(await touredFileLines(tour, "pkg/calc.py")).toEqual(["def double(n):", "    return n * 2"]);
    await expect(touredFileLines(tour, "escape.txt")).rejects.toThrow("escape.txt is not a file in");
  });
});
