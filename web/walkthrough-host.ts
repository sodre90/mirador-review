import { createContext, useContext } from "react";
import type { FindingDecision, GitHubCliProblem, PostAs } from "../shared/review.ts";
import type { PlaceInWalkthrough, ResolveSymbolResult } from "../shared/walkthrough-actions.ts";

/** The review's list as a part of its width (or height when stacked), and the Flow tab's steps as a part of its height, with their setters. */
export interface WalkthroughPaneShares {
  listShare: number;
  setListShare: (share: number) => void;
  bandShare: number;
  setBandShare: (share: number) => void;
  stackedListShare: number;
  setStackedListShare: (share: number) => void;
}

/**
 * What a review or tour reaches for outside itself, for one item: Mirador's panel provides it over its connection, and
 * the review plugin's view over its bridge.
 */
export interface WalkthroughHost {
  openInEditor(path: string, line: number): void;
  /** What buttons that open the editor say, such as "Open in VS Code". */
  openInLabel: string;
  updateFinding(findingId: string, change: { decision?: FindingDecision; body?: string }): void;
  updateAnswer(answerId: string, change: { decision?: FindingDecision; body?: string; resolve?: boolean }): void;
  /** Keeps how the user chose to post the review, and the summary of a submitted one, as they change them. */
  choosePost(change: { as?: PostAs; body?: string }): void;
  post(choice: { as: PostAs; body: string }): void;
  reviewAgain(): void;
  /** Has the review note it, in place of Post, when its pull request moved on since; `fresh` asks GitHub anew. */
  checkPullRequestHead(options: { fresh: boolean }): void;
  /** The reviewed or toured version of a file, line by line. */
  readFile(path: string): Promise<string[]>;
  /** Finds definition locations for the symbol at `path:line:column` across the reviewed commit or tour folder. */
  resolveSymbol?(query: { path: string; line: number; column: number; lineText?: string }): Promise<ResolveSymbolResult>;
  checkGitHubCli(): Promise<GitHubCliProblem | null>;
  /** Sends the agent a question as the composer sends; false when it couldn't go. */
  ask(text: string): Promise<boolean>;
  fullscreen: { isFullscreen: boolean; setFullscreen(on: boolean): void } | null;
  paneShares: WalkthroughPaneShares;
  typingAidAttributes: { autoCorrect: "on" | "off"; writingsuggestions: "true" | "false" };
  placeLeft(): PlaceInWalkthrough | undefined;
  leavePlace(place: PlaceInWalkthrough): void;
}

/** What buttons that open the editor say; a Mirador from before its editor setting opens files in IDEA. */
export const openInLabel = (opensIn: string | null | undefined) => (opensIn === undefined ? "Open in IDEA" : opensIn ? `Open in ${opensIn}` : "Open in editor");

export const WalkthroughHostContext = createContext<WalkthroughHost | null>(null);

export function useWalkthroughHost() {
  const host = useContext(WalkthroughHostContext);
  if (!host) throw new Error("A review or tour needs a WalkthroughHost.");
  return host;
}
