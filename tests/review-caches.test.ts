import { beforeEach, describe, expect, test } from "bun:test";
import { evictStaleReviewCaches, resolvedSymbols, resolveSymbolCached, reviewedFile, reviewedFiles, shownContexts } from "../web/Review.tsx";

describe("review caches and eviction", () => {
  beforeEach(() => {
    shownContexts.clear();
    reviewedFiles.clear();
    resolvedSymbols.clear();
  });

  test("evictStaleReviewCaches drops contexts, files and symbol lookups for older review items", () => {
    shownContexts.set("old-1:file.ts", { fileLines: ["line 1"], revealed: [] });
    shownContexts.set("old-2:file.ts", { fileLines: ["line 2"], revealed: [] });
    shownContexts.set("current:file.ts", { fileLines: ["line 3"], revealed: [] });

    reviewedFiles.set("old-1:file.ts", Promise.resolve(["line 1"]));
    reviewedFiles.set("current:file.ts", Promise.resolve(["line 3"]));

    resolvedSymbols.set("old-1:file.ts:1:0:", Promise.resolve({ symbol: "a", targets: [] }));
    resolvedSymbols.set("current:file.ts:1:0:", Promise.resolve({ symbol: "b", targets: [] }));

    evictStaleReviewCaches("current");

    expect(Array.from(shownContexts.keys())).toEqual(["current:file.ts"]);
    expect(Array.from(reviewedFiles.keys())).toEqual(["current:file.ts"]);
    expect(Array.from(resolvedSymbols.keys())).toEqual(["current:file.ts:1:0:"]);
  });

  test("reviewedFile caches the in-flight read and clears it on failure so retrying works", async () => {
    const failed = reviewedFile("item-1", "src/index.ts", () => Promise.reject(new Error("Not connected to the host.")));
    await expect(failed).rejects.toThrow("Not connected to the host.");
    expect(reviewedFiles.has("item-1:src/index.ts")).toBe(false);

    let reads = 0;
    const read = async () => {
      reads += 1;
      return ["first line", "second line"];
    };
    const retried = reviewedFile("item-1", "src/index.ts", read);
    expect(reviewedFiles.has("item-1:src/index.ts")).toBe(true);
    expect(await retried).toEqual(["first line", "second line"]);
    expect(await reviewedFile("item-1", "src/index.ts", read)).toEqual(["first line", "second line"]);
    expect(reads).toBe(1);
  });

  test("resolveSymbolCached shares one lookup between hover and click, and clears on failure", async () => {
    const query = { path: "src/a.ts", line: 4, column: 6, lineText: "  foo();" };
    await expect(resolveSymbolCached("item-1", query, () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    expect(resolvedSymbols.size).toBe(0);

    let calls = 0;
    const resolve = async () => {
      calls += 1;
      return { symbol: "foo", targets: [{ path: "src/b.ts", line: 1, kind: "Function", preview: "export function foo() {" }] };
    };
    expect(await resolveSymbolCached("item-1", query, resolve)).toMatchObject({ symbol: "foo" });
    expect(await resolveSymbolCached("item-1", query, resolve)).toMatchObject({ symbol: "foo" });
    expect(calls).toBe(1);
  });
});
