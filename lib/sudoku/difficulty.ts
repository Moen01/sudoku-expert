import type { BoardSize } from "./grid";
import { BEYOND_TIER, advancedSteps, type Grade } from "./logic";

/** Four 16x16 levels, plus classic 9x9 which only comes in Extreme. */
export type Difficulty = "easy" | "medium" | "hard" | "extreme" | "classic-extreme";

export const DIFFICULTY_ORDER: readonly Difficulty[] = ["easy", "medium", "hard", "extreme", "classic-extreme"];

export interface DifficultyRule {
  size: BoardSize;
  /** Short level name, e.g. "Extreme". */
  label: string;
  /** Name with board size, e.g. "16×16 Extreme". */
  fullLabel: string;
  /** What the player needs, shown in the UI. */
  summary: string;
  /** Hardest technique tier the digger may require (BEYOND_TIER = anything with a unique solution). */
  digMaxTier: number;
  /** Digger stops at this clue count, so easier levels keep more givens. */
  digMinClues: number;
  /** Accepted when grade.maxTier is in [minTier, maxTier]. */
  minTier: number;
  maxTier: number;
  /** Puzzles the logic solver finishes must also use at least this many fish/wing/chain steps. */
  minAdvancedSteps?: number;
}

/**
 * Difficulty is measured, not labelled: every bank puzzle is solved by the
 * logic solver in lib/sudoku/logic.ts and classified by the hardest
 * technique tier it needed. See README "Difficulty classification".
 */
export const DIFFICULTY_RULES: Record<Difficulty, DifficultyRule> = {
  easy: {
    size: 16,
    label: "Easy",
    fullLabel: "16×16 Easy",
    summary: "Singles only, many givens",
    digMaxTier: 1,
    digMinClues: 136,
    minTier: 1,
    maxTier: 1,
  },
  medium: {
    size: 16,
    label: "Medium",
    fullLabel: "16×16 Medium",
    summary: "Needs pointing, box/line or pairs",
    digMaxTier: 2,
    digMinClues: 112,
    minTier: 2,
    maxTier: 2,
  },
  hard: {
    size: 16,
    label: "Hard",
    fullLabel: "16×16 Hard",
    summary: "Needs triples, quads, X-Wing or Swordfish",
    digMaxTier: 4,
    digMinClues: 0,
    minTier: 3,
    maxTier: 4,
  },
  extreme: {
    size: 16,
    label: "Extreme",
    fullLabel: "16×16 Extreme",
    summary: "Beyond Swordfish: wings, chains or trial and error",
    digMaxTier: BEYOND_TIER,
    digMinClues: 0,
    minTier: 5,
    maxTier: BEYOND_TIER,
  },
  // One XY-Wing in an otherwise easy 9x9 puzzle is not expert, so demand several advanced steps.
  // About 1 in 9 dug 9x9 puzzles qualifies (measured on 600).
  "classic-extreme": {
    size: 9,
    label: "Extreme",
    fullLabel: "9×9 Extreme",
    summary: "Expert: several wings and chains, or harder",
    digMaxTier: BEYOND_TIER,
    digMinClues: 0,
    minTier: 5,
    maxTier: BEYOND_TIER,
    minAdvancedSteps: 3,
  },
};

export function matchesDifficulty(g: Grade, d: Difficulty): boolean {
  const rule = DIFFICULTY_RULES[d];
  if (g.maxTier < rule.minTier || g.maxTier > rule.maxTier) return false;
  return g.maxTier === BEYOND_TIER || advancedSteps(g) >= (rule.minAdvancedSteps ?? 0);
}

export const isDifficulty = (x: unknown): x is Difficulty =>
  typeof x === "string" && (DIFFICULTY_ORDER as readonly string[]).includes(x);
