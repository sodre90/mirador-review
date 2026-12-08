import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Locator, type Page } from "@playwright/test";
import { callPluginTool, helpers, installThisPlugin, testHost, untilWalkthroughPainted } from "./mirador.ts";

const { addWorkspace, callCanvasTool, signIn, startConversation, walkthroughView } = helpers;
const { TestHost, writeBunProgram } = testHost;

async function pressMouseButton(page: Page, over: Locator, button: "back" | "forward") {
  const box = (await over.boundingBox())!;
  const at = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  const session = await page.context().newCDPSession(page);
  await session.send("Input.dispatchMouseEvent", { type: "mouseMoved", ...at });
  await session.send("Input.dispatchMouseEvent", { type: "mousePressed", ...at, button, buttons: button === "back" ? 8 : 16, clickCount: 1 });
  await session.send("Input.dispatchMouseEvent", { type: "mouseReleased", ...at, button, buttons: 0, clickCount: 1 });
  await session.detach();
}

const host = new TestHost({ fakePrograms: true });
const ideaLog = join(host.root, "idea.log");

const LAUNCH_PATH = "aws/src/main/java/com/acme/aws/LaunchService.java";
const STACK_PATH = "core/src/main/java/com/acme/model/CloudStack.java";
const NETWORK_PATH = "core/src/main/java/com/acme/model/NetworkConfig.java";
const COMMON_IFACE_PATH = "aws/src/main/java/com/acme/aws/LoadBalancerService.java";
const COMMON_IMPL_A = "aws/src/main/java/com/acme/aws/AwsLoadBalancerService.java";
const COMMON_IMPL_B = "aws/src/main/java/com/acme/aws/MockLoadBalancerService.java";

function writeProjectFile(relativePath: string, content: string) {
  const full = join(host.projectDir, relativePath);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}

function git(...args: string[]) {
  return execFileSync("git", ["-C", host.projectDir, "-c", "user.name=Test", "-c", "user.email=test@example.com", "-c", "commit.gpgsign=false", ...args], {
    encoding: "utf8",
  }).trim();
}

const logLines = (file: string) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);

test.beforeAll(async () => {
  mkdirSync(host.projectDir, { recursive: true });
  git("init", "-q", "-b", "main");

  writeProjectFile(
    NETWORK_PATH,
    [
      "package com.acme.model;",
      "",
      "public class NetworkConfig {",
      "  private final String subnetId;",
      "",
      "  public NetworkConfig(String subnetId) {",
      "    this.subnetId = subnetId;",
      "  }",
      "",
      "  public String getSubnetId() {",
      "    return subnetId;",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  writeProjectFile(
    STACK_PATH,
    [
      "package com.acme.model;",
      "",
      "public class CloudStack {",
      "  private final NetworkConfig network;",
      "",
      "  public CloudStack(NetworkConfig network) {",
      "    this.network = network;",
      "  }",
      "",
      "  public NetworkConfig getNetwork() {",
      "    return network;",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  writeProjectFile(
    COMMON_IFACE_PATH,
    [
      "package com.acme.aws;",
      "",
      "import com.acme.model.CloudStack;",
      "",
      "public interface LoadBalancerService {",
      "  int countLoadBalancers(CloudStack stack);",
      "}",
      "",
    ].join("\n"),
  );

  writeProjectFile(
    COMMON_IMPL_A,
    [
      "package com.acme.aws;",
      "",
      "import com.acme.model.CloudStack;",
      "",
      "public class AwsLoadBalancerService implements LoadBalancerService {",
      "  @Override",
      "  public int countLoadBalancers(CloudStack stack) {",
      "    return 2;",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  writeProjectFile(
    COMMON_IMPL_B,
    [
      "package com.acme.aws;",
      "",
      "import com.acme.model.CloudStack;",
      "",
      "public class MockLoadBalancerService implements LoadBalancerService {",
      "  @Override",
      "  public int countLoadBalancers(CloudStack stack) {",
      "    return 0;",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  writeProjectFile(
    LAUNCH_PATH,
    [
      "package com.acme.aws;",
      "",
      "import com.acme.model.CloudStack;",
      "import software.amazon.awssdk.services.ec2.Ec2Client;",
      "",
      "public class LaunchService {",
      "  private final LoadBalancerService loadBalancerService;",
      "",
      "  public LaunchService(LoadBalancerService loadBalancerService) {",
      "    this.loadBalancerService = loadBalancerService;",
      "  }",
      "",
      "  public void launch(CloudStack stack, Ec2Client ec2Client) {",
      "    resolveCount(stack);",
      "  }",
      "",
      "  private int resolveCount(CloudStack stack) {",
      "    return loadBalancerService.countLoadBalancers(stack);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );

  git("add", ".");
  git("commit", "-q", "-m", "base");
  git("checkout", "-q", "-b", "feature");

  writeProjectFile(
    LAUNCH_PATH,
    [
      "package com.acme.aws;",
      "",
      "import com.acme.model.CloudStack;",
      "import software.amazon.awssdk.services.ec2.Ec2Client;",
      "",
      "public class LaunchService {",
      "  private final LoadBalancerService loadBalancerService;",
      "",
      "  public LaunchService(LoadBalancerService loadBalancerService) {",
      "    this.loadBalancerService = loadBalancerService;",
      "  }",
      "",
      "  public void launch(CloudStack stack, Ec2Client ec2Client) {",
      "    stack.getNetwork();",
      "    int total = resolveCount(stack);",
      "    ec2Client.describeSubnets();",
      "  }",
      "",
      "  private int resolveCount(CloudStack stack) {",
      "    return loadBalancerService.countLoadBalancers(stack);",
      "  }",
      "}",
      "",
    ].join("\n"),
  );
  git("commit", "-q", "-am", "validate subnet capacity");

  writeBunProgram(host.fakeProgramsDir, "idea", join(import.meta.dirname, "fake-idea.ts"), { FAKE_IDEA_LOG: ideaLog });
  installThisPlugin(host);
  await host.start();
});

test.afterAll(async () => {
  await host.stop();
  await host.cleanUp();
});

test("primary-clicking symbols jumps across modified and unmodified files with history, disambiguation, external hints, and editor/ask actions", async ({ page }) => {
  await signIn(page, host);
  await addWorkspace(page, host.projectDir);
  const conversationId = await startConversation(page);
  const modifier = "ControlOrMeta" as const;

  await callPluginTool(host, conversationId, "review", {
    title: "PR 42: validate subnets",
    repository: host.projectDir,
    base: "main",
    verdict: "Approve.",
    summary: "Checks subnet availability before launching.",
    flow: [
      { title: "Launch entry", at: `${LAUNCH_PATH}:13-17`, say: "Calls getNetwork, resolveCount, and AWS." },
      { title: "Network model", at: `${STACK_PATH}:10-12`, say: "Unmodified model read by launch." },
    ],
    findings: [],
  });

  await untilWalkthroughPainted(page);
  const view = walkthroughView(page).locator(".review");
  await view.getByRole("tab", { name: /Flow/ }).click();
  await expect(view.locator(".flow-step h3")).toHaveText("Launch entry");

  await test.step("modifier-hovering underlines jumpable symbols and shows target or implementation count, even without iframe focus", async () => {
    // Focus the chat composer (outside the review iframe) to verify modifier-hover works purely from mousemove.
    await page.getByRole("textbox").focus();
    const holdKey = process.platform === "darwin" ? "Meta" : "Control";

    const getNetwork = view.locator(".flow-step .code-sym", { hasText: "getNetwork" }).first();
    const lbService = view.locator(".flow-step .code-sym", { hasText: "LoadBalancerService" }).first();
    const describeSubnets = view.locator(".flow-step .code-sym", { hasText: "describeSubnets" }).first();

    await page.keyboard.down(holdKey);
    try {
      await getNetwork.hover();
      await expect(getNetwork).toHaveClass(/\bcode-sym-jumpable\b/);
      const tip = view.getByRole("tooltip");
      await expect(tip).toBeVisible();
      await expect(tip).toContainText("CloudStack.java:10");
      await expect(tip).toContainText("public NetworkConfig getNetwork()");

      // Hovering an interface type underlines it and reports its implementations.
      await lbService.hover();
      await expect(lbService).toHaveClass(/\bcode-sym-jumpable\b/);
      await expect(tip).toContainText("Interface + 2 implementations");
      await expect(tip).toContainText("LoadBalancerService.java:5");

      // Hovering an external dependency shows a muted External tooltip and does not falsely underline it as jumpable.
      await describeSubnets.hover();
      await expect(tip).toContainText("External");
      await expect(tip).toContainText("software.amazon.awssdk.services.ec2.Ec2Client.describeSubnets");
      await expect(describeSubnets).not.toHaveClass(/\bcode-sym-jumpable\b/);
    } finally {
      await page.keyboard.up(holdKey);
    }

    // Moving the mouse after releasing the modifier clears the tooltip and underline.
    await getNetwork.hover();
    await expect(view.getByRole("tooltip")).toHaveCount(0);
    await expect(getNetwork).not.toHaveClass(/\bcode-sym-jumpable\b/);
  });

  await test.step("jumps into an unmodified imported class and deeper into a second unmodified file with breadcrumbs and back/forward history", async () => {
    // Primary-click `getNetwork` in `stack.getNetwork();` -> jumps directly to unmodified CloudStack.java:10.
    await view.locator(".flow-step .code-sym", { hasText: "getNetwork" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view")).toBeVisible();
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);
    await expect(view.locator(".unmodified-badge")).toHaveText("Unmodified");
    await expect(view.locator(".code-view .code-row.anchored")).toContainText("public NetworkConfig getNetwork()");

    // Jump deeper from inside the unmodified file: click `NetworkConfig` -> opens NetworkConfig.java:3.
    await view.locator(".code-view .code-row.anchored .code-sym", { hasText: "NetworkConfig" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view-path")).toHaveText(`${NETWORK_PATH}:3`);
    await expect(view.locator(".code-breadcrumbs .code-crumb")).toHaveText([
      "Step 1: Launch entry",
      "CloudStack.java:10",
      "NetworkConfig.java:3",
    ]);

    // Select a line inside the unmodified file and open it in IDEA with `o`.
    await view.locator(".code-view").getByRole("button", { name: "Line 10", exact: true }).click();
    await expect(view.locator(".selection-label")).toHaveText(`${NETWORK_PATH}:10`);
    await page.keyboard.press("o");
    await expect.poll(() => logLines(ideaLog).at(-1)).toMatch(/--line 10 .*NetworkConfig\.java$/);
    await page.keyboard.press("Escape");
    await expect(view.locator(".selection-label")).toHaveCount(0);

    // Back (`←`) steps back to CloudStack.java:10, then Back again returns to Flow Step 1, and Forward (`]`) jumps back in.
    await view.getByRole("button", { name: "Back" }).click();
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);
    await page.keyboard.press("[");
    await expect(view.locator(".code-view")).toHaveCount(0);
    await expect(view.locator(".flow-step h3")).toHaveText("Launch entry");
    await page.keyboard.press("]");
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);
  });

  await test.step("jumps to a same-file method on a modified file showing diff markers and View diff, then picks among multiple implementations", async () => {
    await view.getByRole("button", { name: "Close code view" }).click();
    await expect(view.locator(".flow-step h3")).toHaveText("Launch entry");

    // Primary-click `resolveCount` -> opens full modified LaunchService.java at line 19 with diff markers and View diff.
    await view.locator(".flow-step .code-sym", { hasText: "resolveCount" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view-path")).toHaveText(`${LAUNCH_PATH}:19`);
    await expect(view.locator(".code-view .code-row.added")).toHaveCount(3);
    await expect(view.getByRole("button", { name: "View diff" })).toBeVisible();

    // Primary-click `countLoadBalancers` on the interface field -> opens disambiguation popover with interface + 2 implementations.
    await view.locator(".code-view .code-sym", { hasText: "countLoadBalancers" }).first().click({ modifiers: [modifier] });
    const popover = view.getByRole("dialog", { name: "Definitions of countLoadBalancers" });
    await expect(popover).toBeVisible();
    await expect(popover.locator("li")).toHaveCount(3);
    await expect(popover).toContainText("LoadBalancerService.java");
    await expect(popover).toContainText("AwsLoadBalancerService.java");
    await expect(popover).toContainText("MockLoadBalancerService.java");

    // Pick the second item via keyboard (`ArrowDown` + `Enter`) -> jumps straight to AwsLoadBalancerService.java:7.
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await expect(popover).toHaveCount(0);
    await expect(view.locator(".code-view-path")).toHaveText(`${COMMON_IMPL_A}:7`);
    await expect(view.locator(".code-view .code-row.anchored")).toContainText("public int countLoadBalancers(CloudStack stack)");

    // Clicking the LaunchService breadcrumb returns to it, and View diff switches to the Files diff tab.
    await view.locator(".code-breadcrumbs .code-crumb", { hasText: "LaunchService.java:19" }).click();
    await expect(view.locator(".code-view-path")).toHaveText(`${LAUNCH_PATH}:19`);
    await view.getByRole("button", { name: "View diff" }).click();
    await expect(view.locator(".code-view")).toHaveCount(0);
    await expect(view.locator(".file-diff .file-header h3")).toHaveText(LAUNCH_PATH);
  });

  await test.step("flags external symbols with an Open in IDEA fallback, and opens unmodified Flow anchors inside the plugin", async () => {
    await view.getByRole("tab", { name: /Flow/ }).click();
    await view.locator(".flow-step .code-sym", { hasText: "describeSubnets" }).first().click({ modifiers: [modifier] });
    const notice = view.getByRole("dialog", { name: "Symbol describeSubnets" });
    await expect(notice).toBeVisible();
    await expect(notice).toContainText("External symbol");
    await expect(notice).toContainText("software.amazon.awssdk.services.ec2.Ec2Client.describeSubnets");
    await notice.getByRole("button", { name: /Open in/ }).click();
    await expect(notice).toHaveCount(0);
    await expect.poll(() => logLines(ideaLog).at(-1)).toMatch(/--line 16 .*LaunchService\.java$/);

    // Step 2 points to an unmodified file; clicking its anchor opens it right inside the plugin instead of kicking out to IDEA.
    await view.getByRole("button", { name: "Network model" }).click();
    await view.locator(".flow-step-header .anchor").click();
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10-12`);
    await expect(view.locator(".code-view .code-row.anchored")).toHaveCount(3);
  });

  await test.step("mouse back and forward buttons step through code jumps first, then hand off to Mirador's canvas history", async () => {
    await callCanvasTool(host, conversationId, "show", { title: "Before review", html: "<p>earlier page</p>" });
    await callPluginTool(host, conversationId, "review", {
      title: "PR 43: mouse back check",
      repository: host.projectDir,
      base: "main",
      verdict: "Approve.",
      summary: "Checks mouse back/forward.",
      flow: [{ title: "Launch entry", at: `${LAUNCH_PATH}:13-17`, say: "Calls getNetwork." }],
      findings: [],
    });
    await untilWalkthroughPainted(page);
    await view.getByRole("tab", { name: /Flow/ }).click();
    await view.locator(".flow-step .code-sym", { hasText: "getNetwork" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);
    await view.locator(".code-view .code-row.anchored .code-sym", { hasText: "NetworkConfig" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view-path")).toHaveText(`${NETWORK_PATH}:3`);

    const reviewFrame = page.locator(".canvas-panel:visible .canvas-body > .canvas-frame.plugin iframe");
    const canvasTitle = page.locator(".canvas-panel:visible .canvas-title");

    // Mouse Back steps NetworkConfig -> CloudStack -> Flow Step 1 while staying on the review page.
    await pressMouseButton(page, reviewFrame, "back");
    await expect(canvasTitle).toHaveText(/PR 43: mouse back check/);
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);

    await pressMouseButton(page, reviewFrame, "back");
    await expect(canvasTitle).toHaveText(/PR 43: mouse back check/);
    await expect(view.locator(".code-view")).toHaveCount(0);
    await expect(view.locator(".flow-step h3")).toHaveText("Launch entry");

    // Mouse Forward steps back into CloudStack.
    await pressMouseButton(page, reviewFrame, "forward");
    await expect(view.locator(".code-view-path")).toHaveText(`${STACK_PATH}:10`);

    // Stepping back to Flow Step 1 and pressing Back one more time hands off to Mirador's canvas history.
    await pressMouseButton(page, reviewFrame, "back");
    await expect(view.locator(".code-view")).toHaveCount(0);
    await pressMouseButton(page, reviewFrame, "back");
    await expect(canvasTitle).toHaveText("Before review");
  });

  await test.step("works in a plain tour without since (no Files tab)", async () => {
    await callPluginTool(host, conversationId, "tour", {
      title: "Plain code tour",
      folder: host.projectDir,
      summary: "Walks the unmodified models.",
      flow: [{ title: "Stack network", at: `${STACK_PATH}:10-12`, say: "Returns NetworkConfig." }],
    });
    await untilWalkthroughPainted(page);
    await view.getByRole("tab", { name: /Flow/ }).click();
    await view.locator(".flow-step .code-sym", { hasText: "NetworkConfig" }).first().click({ modifiers: [modifier] });
    await expect(view.locator(".code-view-path")).toHaveText(`${NETWORK_PATH}:3`);
    await expect(view.locator(".unmodified-badge")).toHaveCount(0);
  });
});
