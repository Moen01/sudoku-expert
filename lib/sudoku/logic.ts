import { bit, cellName, geoOf, lowestValue, popcount, symbolOf, valuesOf, type Geometry, type Grid } from "./grid";

/**
 * Human-style logical solver. Used for two things:
 *  1. Grading: solve a puzzle step by step with the easiest technique that
 *     works, and record the hardest technique that was needed.
 *  2. Hints: find the next logical move on the player's board.
 *
 * All techniques are sound (they never remove a true candidate), so if this
 * solver finishes, the puzzle has exactly one solution.
 */

export type Technique =
  | "hidden-single"
  | "naked-single"
  | "pointing"
  | "box-line"
  | "naked-pair"
  | "hidden-pair"
  | "naked-triple"
  | "hidden-triple"
  | "naked-quad"
  | "hidden-quad"
  | "x-wing"
  | "swordfish"
  | "xy-wing"
  | "xyz-wing"
  | "w-wing"
  | "x-chain"
  | "xy-chain";

export interface TechniqueInfo {
  name: string;
  /** 1 = singles, 2 = intersections and pairs, 3 = triples and quads, 4 = fish, 5 = wings and chains. */
  tier: 1 | 2 | 3 | 4 | 5;
  /** Added to the puzzle score each time the technique is used. */
  weight: number;
}

export const TECHNIQUES: Record<Technique, TechniqueInfo> = {
  "hidden-single": { name: "Hidden single", tier: 1, weight: 1 },
  "naked-single": { name: "Naked single", tier: 1, weight: 2 },
  pointing: { name: "Pointing pair/triple", tier: 2, weight: 4 },
  "box-line": { name: "Box/line reduction", tier: 2, weight: 4 },
  "naked-pair": { name: "Naked pair", tier: 2, weight: 5 },
  "hidden-pair": { name: "Hidden pair", tier: 2, weight: 6 },
  "naked-triple": { name: "Naked triple", tier: 3, weight: 9 },
  "hidden-triple": { name: "Hidden triple", tier: 3, weight: 11 },
  "naked-quad": { name: "Naked quad", tier: 3, weight: 13 },
  "hidden-quad": { name: "Hidden quad", tier: 3, weight: 15 },
  "x-wing": { name: "X-Wing", tier: 4, weight: 20 },
  swordfish: { name: "Swordfish", tier: 4, weight: 25 },
  "xy-wing": { name: "XY-Wing", tier: 5, weight: 30 },
  "xyz-wing": { name: "XYZ-Wing", tier: 5, weight: 35 },
  "w-wing": { name: "W-Wing", tier: 5, weight: 35 },
  "x-chain": { name: "X-Chain", tier: 5, weight: 40 },
  "xy-chain": { name: "XY-Chain", tier: 5, weight: 45 },
};

/** Hardest tier the logic solver knows. */
export const MAX_LOGIC_TIER = 5;
/** Tier 6 means "the techniques above were not enough" (needs forcing chains or trial and error). */
export const BEYOND_TIER = 6;

export interface Placement {
  cell: number;
  value: number;
}
export interface Elimination {
  cell: number;
  mask: number;
}

export interface Step {
  technique: Technique;
  placements: Placement[];
  eliminations: Elimination[];
  /** Short human-readable explanation. */
  description: string;
}

const unitName = (g: Geometry, u: number): string => {
  if (u < g.size) return `row ${u + 1}`;
  if (u < 2 * g.size) return `column ${u - g.size + 1}`;
  return `box ${u - 2 * g.size + 1}`;
};

const symbols = (mask: number): string => {
  const out: string[] = [];
  for (let v = 1; v <= 16; v++) if (mask & bit(v)) out.push(symbolOf(v));
  return out.join(", ");
};

function* combinations<T>(items: readonly T[], k: number, start = 0, acc: T[] = []): Generator<T[]> {
  if (acc.length === k) {
    yield acc.slice();
    return;
  }
  for (let i = start; i <= items.length - (k - acc.length); i++) {
    acc.push(items[i]);
    yield* combinations(items, k, i + 1, acc);
    acc.pop();
  }
}

export class LogicState {
  readonly geo: Geometry;
  readonly values: number[];
  /** Candidate mask per cell; 0 for filled cells. */
  readonly cands: Uint16Array;

  private constructor(geo: Geometry) {
    this.geo = geo;
    this.values = new Array<number>(geo.cells).fill(0);
    this.cands = new Uint16Array(geo.cells).fill(geo.all);
  }

  /** Build from a grid of values. Returns null if the grid breaks a rule. */
  static fromGrid(grid: Grid): LogicState | null {
    const s = new LogicState(geoOf(grid));
    for (let i = 0; i < s.geo.cells; i++) {
      const v = grid[i];
      if (!v) continue;
      if (!(s.cands[i] & bit(v))) return null;
      s.place(i, v);
    }
    return s;
  }

  place(i: number, v: number): void {
    this.values[i] = v;
    this.cands[i] = 0;
    const b = bit(v);
    for (const p of this.geo.peers[i]) this.cands[p] &= ~b;
  }

  apply(step: Step): void {
    for (const e of step.eliminations) this.cands[e.cell] &= ~e.mask;
    for (const p of step.placements) if (!this.values[p.cell]) this.place(p.cell, p.value);
  }

  isSolved(): boolean {
    return this.values.every((v) => v !== 0);
  }

  hasContradiction(): boolean {
    return this.values.some((v, i) => v === 0 && this.cands[i] === 0);
  }

  /** Cells in a unit that are empty and still allow digit mask b. */
  cellsWith(unit: readonly number[], b: number): number[] {
    return unit.filter((i) => !this.values[i] && this.cands[i] & b);
  }
}

// ---------- techniques ----------

// Boxes first, then rows, then columns: that is how most people scan.
const scanOrder = (g: Geometry): number[] => [
  ...Array.from({ length: g.size }, (_, b) => 2 * g.size + b),
  ...Array.from({ length: 2 * g.size }, (_, u) => u),
];

function hiddenSingle(s: LogicState): Step | null {
  const g = s.geo;
  for (const u of scanOrder(g)) {
    const unit = g.units[u];
    for (let v = 1; v <= g.size; v++) {
      const cells = s.cellsWith(unit, bit(v));
      if (cells.length === 1) {
        return {
          technique: "hidden-single",
          placements: [{ cell: cells[0], value: v }],
          eliminations: [],
          description: `In ${unitName(g, u)}, ${symbolOf(v)} can only go in ${cellName(cells[0], g.size)}.`,
        };
      }
    }
  }
  return null;
}

function nakedSingle(s: LogicState): Step | null {
  for (let i = 0; i < s.geo.cells; i++) {
    if (!s.values[i] && popcount(s.cands[i]) === 1) {
      const v = lowestValue(s.cands[i]);
      return {
        technique: "naked-single",
        placements: [{ cell: i, value: v }],
        eliminations: [],
        description: `${cellName(i, s.geo.size)} can only be ${symbolOf(v)}: every other symbol is already in its row, column or box.`,
      };
    }
  }
  return null;
}

/** A digit inside a box is confined to one row/column, so remove it from the rest of that line. */
function pointing(s: LogicState): Step | null {
  const g = s.geo;
  for (let b = 0; b < g.size; b++) {
    const box = g.units[2 * g.size + b];
    for (let v = 1; v <= g.size; v++) {
      const cells = s.cellsWith(box, bit(v));
      if (cells.length < 2) continue;
      for (const [lineOf, base, label] of [
        [g.rowOf, 0, "row"],
        [g.colOf, g.size, "column"],
      ] as const) {
        const line = lineOf(cells[0]);
        if (!cells.every((c) => lineOf(c) === line)) continue;
        const elim = s
          .cellsWith(g.units[base + line], bit(v))
          .filter((c) => g.boxOf(c) !== b)
          .map((cell) => ({ cell, mask: bit(v) }));
        if (elim.length) {
          return {
            technique: "pointing",
            placements: [],
            eliminations: elim,
            description: `In box ${b + 1}, ${symbolOf(v)} must be in ${label} ${line + 1}, so remove ${symbolOf(v)} from the rest of that ${label}.`,
          };
        }
      }
    }
  }
  return null;
}

/** A digit inside a row/column is confined to one box, so remove it from the rest of that box. */
function boxLine(s: LogicState): Step | null {
  const g = s.geo;
  for (let u = 0; u < 2 * g.size; u++) {
    for (let v = 1; v <= g.size; v++) {
      const cells = s.cellsWith(g.units[u], bit(v));
      if (cells.length < 2 || cells.length > g.box) continue;
      const b = g.boxOf(cells[0]);
      if (!cells.every((c) => g.boxOf(c) === b)) continue;
      const inLine = u < g.size ? (c: number) => g.rowOf(c) === u : (c: number) => g.colOf(c) === u - g.size;
      const elim = s
        .cellsWith(g.units[2 * g.size + b], bit(v))
        .filter((c) => !inLine(c))
        .map((cell) => ({ cell, mask: bit(v) }));
      if (elim.length) {
        return {
          technique: "box-line",
          placements: [],
          eliminations: elim,
          description: `In ${unitName(g, u)}, ${symbolOf(v)} must be inside box ${b + 1}, so remove ${symbolOf(v)} from the rest of box ${b + 1}.`,
        };
      }
    }
  }
  return null;
}

const NAKED: Record<number, Technique> = { 2: "naked-pair", 3: "naked-triple", 4: "naked-quad" };
const HIDDEN: Record<number, Technique> = { 2: "hidden-pair", 3: "hidden-triple", 4: "hidden-quad" };

/** k cells in a unit share exactly k candidates, so those digits leave the other cells. */
function nakedSubset(s: LogicState, k: number): Step | null {
  const g = s.geo;
  for (let u = 0; u < g.units.length; u++) {
    const empties = g.units[u].filter((i) => !s.values[i]);
    if (empties.length <= k) continue;
    const pool = empties.filter((i) => popcount(s.cands[i]) <= k);
    for (const combo of combinations(pool, k)) {
      let union = 0;
      for (const i of combo) union |= s.cands[i];
      if (popcount(union) !== k) continue;
      const elim = empties
        .filter((i) => !combo.includes(i) && s.cands[i] & union)
        .map((cell) => ({ cell, mask: s.cands[cell] & union }));
      if (elim.length) {
        return {
          technique: NAKED[k],
          placements: [],
          eliminations: elim,
          description: `In ${unitName(g, u)}, ${k} cells hold only {${symbols(union)}}, so those symbols leave the other cells of ${unitName(g, u)}.`,
        };
      }
    }
  }
  return null;
}

/** k digits in a unit fit only in the same k cells, so those cells lose every other candidate. */
function hiddenSubset(s: LogicState, k: number): Step | null {
  const g = s.geo;
  for (let u = 0; u < g.units.length; u++) {
    const unit = g.units[u];
    const digits: { v: number; cells: number[] }[] = [];
    for (let v = 1; v <= g.size; v++) {
      const cells = s.cellsWith(unit, bit(v));
      if (cells.length >= 2 && cells.length <= k) digits.push({ v, cells });
    }
    for (const combo of combinations(digits, k)) {
      const cells = new Set<number>();
      let dmask = 0;
      for (const d of combo) {
        dmask |= bit(d.v);
        for (const c of d.cells) cells.add(c);
      }
      if (cells.size !== k) continue;
      const elim = [...cells]
        .filter((c) => s.cands[c] & ~dmask)
        .map((cell) => ({ cell, mask: s.cands[cell] & ~dmask }));
      if (elim.length) {
        return {
          technique: HIDDEN[k],
          placements: [],
          eliminations: elim,
          description: `In ${unitName(g, u)}, {${symbols(dmask)}} fit only in ${k} cells, so those cells can hold nothing else.`,
        };
      }
    }
  }
  return null;
}

/** X-Wing (k = 2) and Swordfish (k = 3), on rows and on columns. */
function fish(s: LogicState, k: number): Step | null {
  const tech: Technique = k === 2 ? "x-wing" : "swordfish";
  const size = s.geo.size;
  for (let v = 1; v <= size; v++) {
    const b = bit(v);
    for (const byRow of [true, false]) {
      // For each line, the set of cross positions (as a bitmask) where v can go.
      const lines: { line: number; mask: number }[] = [];
      for (let line = 0; line < size; line++) {
        let mask = 0;
        for (let x = 0; x < size; x++) {
          const i = byRow ? line * size + x : x * size + line;
          if (!s.values[i] && s.cands[i] & b) mask |= 1 << x;
        }
        const n = popcount(mask);
        if (n >= 2 && n <= k) lines.push({ line, mask });
      }
      for (const combo of combinations(lines, k)) {
        let cover = 0;
        for (const l of combo) cover |= l.mask;
        if (popcount(cover) !== k) continue;
        const baseLines = new Set(combo.map((l) => l.line));
        const elim: Elimination[] = [];
        for (let x = 0; x < size; x++) {
          if (!(cover & (1 << x))) continue;
          for (let line = 0; line < size; line++) {
            if (baseLines.has(line)) continue;
            const i = byRow ? line * size + x : x * size + line;
            if (!s.values[i] && s.cands[i] & b) elim.push({ cell: i, mask: b });
          }
        }
        if (elim.length) {
          const kind = byRow ? "rows" : "columns";
          const other = byRow ? "columns" : "rows";
          return {
            technique: tech,
            placements: [],
            eliminations: elim,
            description: `${TECHNIQUES[tech].name} on ${symbolOf(v)}: in ${kind} ${[...baseLines].map((l) => l + 1).join(", ")} it fits only in the same ${k} ${other}, so remove ${symbolOf(v)} from the rest of those ${other}.`,
          };
        }
      }
    }
  }
  return null;
}

// ---------- wings and chains (tier 5) ----------

const seesCache = new WeakMap<Geometry, Uint8Array>();

/** cells x cells table: 1 when two different cells share a row, column or box. */
function seesTable(g: Geometry): Uint8Array {
  let t = seesCache.get(g);
  if (!t) {
    t = new Uint8Array(g.cells * g.cells);
    for (let i = 0; i < g.cells; i++) for (const p of g.peers[i]) t[i * g.cells + p] = 1;
    seesCache.set(g, t);
  }
  return t;
}

/** Empty cells outside `pins` that see every pin and still allow digit mask b. */
function seenByAll(s: LogicState, pins: readonly number[], b: number): Elimination[] {
  const t = seesTable(s.geo);
  const n = s.geo.cells;
  return s.geo.peers[pins[0]]
    .filter((p) => !s.values[p] && s.cands[p] & b && !pins.includes(p) && pins.every((x) => t[x * n + p]))
    .map((cell) => ({ cell, mask: b }));
}

const shortName = (i: number, size: number): string => `R${Math.floor(i / size) + 1}C${(i % size) + 1}`;
const pathName = (path: readonly number[], size: number): string => path.map((i) => shortName(i, size)).join(" → ");

const bivalueCells = (s: LogicState): number[] =>
  Array.from({ length: s.geo.cells }, (_, i) => i).filter((i) => !s.values[i] && popcount(s.cands[i]) === 2);

/** Pivot {x,y} sees wings {x,z} and {y,z}: one wing is z, so z leaves cells that see both wings. */
function xyWing(s: LogicState): Step | null {
  const size = s.geo.size;
  for (const pivot of bivalueCells(s)) {
    const pm = s.cands[pivot];
    const wings = s.geo.peers[pivot].filter(
      (p) => !s.values[p] && popcount(s.cands[p]) === 2 && popcount(s.cands[p] & pm) === 1,
    );
    for (const [w1, w2] of combinations(wings, 2)) {
      if ((s.cands[w1] & pm) === (s.cands[w2] & pm)) continue;
      const z = s.cands[w1] & s.cands[w2];
      if (popcount(z) !== 1 || z & pm) continue;
      const elim = seenByAll(s, [w1, w2], z);
      if (elim.length) {
        return {
          technique: "xy-wing",
          placements: [],
          eliminations: elim,
          description: `XY-Wing: ${shortName(pivot, size)} is {${symbols(pm)}}, its wings ${shortName(w1, size)} and ${shortName(w2, size)} both hold ${symbols(z)}. One wing must be ${symbols(z)}, so remove ${symbols(z)} from cells that see both wings.`,
        };
      }
    }
  }
  return null;
}

/** Pivot {x,y,z} sees wings {x,z} and {y,z}: z is in one of the three, so z leaves cells that see all three. */
function xyzWing(s: LogicState): Step | null {
  const size = s.geo.size;
  for (let pivot = 0; pivot < s.geo.cells; pivot++) {
    if (s.values[pivot] || popcount(s.cands[pivot]) !== 3) continue;
    const pm = s.cands[pivot];
    const wings = s.geo.peers[pivot].filter((p) => !s.values[p] && popcount(s.cands[p]) === 2 && (s.cands[p] & ~pm) === 0);
    for (const [w1, w2] of combinations(wings, 2)) {
      if ((s.cands[w1] | s.cands[w2]) !== pm) continue;
      const z = s.cands[w1] & s.cands[w2];
      if (popcount(z) !== 1) continue;
      const elim = seenByAll(s, [pivot, w1, w2], z);
      if (elim.length) {
        return {
          technique: "xyz-wing",
          placements: [],
          eliminations: elim,
          description: `XYZ-Wing: ${shortName(pivot, size)} is {${symbols(pm)}}, with wings ${shortName(w1, size)} and ${shortName(w2, size)}. One of the three is ${symbols(z)}, so remove ${symbols(z)} from cells that see all three.`,
        };
      }
    }
  }
  return null;
}

/** Two equal pairs {a,b} joined by a strong link on b: one of them is a, so a leaves cells that see both. */
function wWing(s: LogicState): Step | null {
  const g = s.geo;
  const t = seesTable(g);
  const sees = (x: number, y: number) => t[x * g.cells + y] === 1;
  for (const [c1, c2] of combinations(bivalueCells(s), 2)) {
    const m = s.cands[c1];
    if (s.cands[c2] !== m || sees(c1, c2)) continue;
    for (const link of valuesOf(m)) {
      const other = m & ~bit(link);
      for (let u = 0; u < g.units.length; u++) {
        const ends = s.cellsWith(g.units[u], bit(link));
        if (ends.length !== 2) continue;
        const [p, q] = ends;
        if (!((sees(p, c1) && sees(q, c2)) || (sees(p, c2) && sees(q, c1)))) continue;
        const elim = seenByAll(s, [c1, c2], other);
        if (elim.length) {
          return {
            technique: "w-wing",
            placements: [],
            eliminations: elim,
            description: `W-Wing: ${shortName(c1, g.size)} and ${shortName(c2, g.size)} are both {${symbols(m)}}. In ${unitName(g, u)}, ${symbolOf(link)} must be in ${shortName(p, g.size)} or ${shortName(q, g.size)}, so one of the pair is ${symbols(other)}. Remove ${symbols(other)} from cells that see both.`,
          };
        }
      }
    }
  }
  return null;
}

/**
 * Breadth-first search for an alternating inference chain from `start`.
 * `next(node, step)` lists the nodes one link away; `isEnd(node, path)` returns
 * eliminations when the chain may stop at that node. Any walk is sound, even one
 * that repeats a node, because each link is a valid "if ... then ..." step.
 */
function searchChain<N>(
  start: N,
  key: (n: N) => string,
  next: (n: N, depth: number) => N[],
  isEnd: (n: N, depth: number) => Elimination[] | null,
  maxDepth: number,
): { path: N[]; elim: Elimination[] } | null {
  const parent = new Map<string, N | null>([[key(start), null]]);
  let frontier: N[] = [start];
  for (let depth = 1; depth <= maxDepth && frontier.length; depth++) {
    const nextFrontier: N[] = [];
    for (const n of frontier) {
      for (const m of next(n, depth)) {
        const k = key(m);
        if (parent.has(k)) continue;
        parent.set(k, n);
        const elim = isEnd(m, depth);
        if (elim) {
          const path: N[] = [m];
          for (let p = parent.get(k) ?? null; p !== null; p = parent.get(key(p)) ?? null) path.unshift(p);
          return { path, elim };
        }
        nextFrontier.push(m);
      }
    }
    frontier = nextFrontier;
  }
  return null;
}

const MAX_CHAIN_LINKS = 12;

/**
 * X-Chain on one digit d: strong link, weak link, strong link, ... ending on a strong link.
 * If the start cell is not d, the end cell must be d, so d leaves cells that see both ends.
 */
function xChain(s: LogicState): Step | null {
  const g = s.geo;
  for (let d = 1; d <= g.size; d++) {
    const b = bit(d);
    const strong = new Map<number, number[]>();
    for (const unit of g.units) {
      const ends = s.cellsWith(unit, b);
      if (ends.length !== 2) continue;
      for (const [x, y] of [ends, [ends[1], ends[0]]]) strong.set(x, [...(strong.get(x) ?? []), y]);
    }
    // A node is (cell, lastLinkStrong). Odd depths are strong links, even depths are weak links.
    type Node = { cell: number; strong: boolean };
    for (const start of strong.keys()) {
      const found = searchChain<Node>(
        { cell: start, strong: false },
        (n) => `${n.cell}:${n.strong}`,
        (n, depth) =>
          depth % 2 === 1
            ? (strong.get(n.cell) ?? []).map((cell) => ({ cell, strong: true }))
            : g.peers[n.cell].filter((p) => !s.values[p] && s.cands[p] & b).map((cell) => ({ cell, strong: false })),
        (n, depth) => {
          if (!n.strong || depth < 3 || n.cell === start) return null;
          const elim = seenByAll(s, [start, n.cell], b);
          return elim.length ? elim : null;
        },
        MAX_CHAIN_LINKS,
      );
      if (found) {
        const path = found.path.map((n) => n.cell);
        return {
          technique: "x-chain",
          placements: [],
          eliminations: found.elim,
          description: `X-Chain on ${symbolOf(d)}: ${pathName(path, g.size)}. If ${shortName(path[0], g.size)} is not ${symbolOf(d)}, the chain forces ${symbolOf(d)} into ${shortName(path[path.length - 1], g.size)}. So remove ${symbolOf(d)} from cells that see both ends.`,
        };
      }
    }
  }
  return null;
}

/**
 * XY-Chain through two-candidate cells. Start cell is not x, so it is y; the next cell
 * (a peer holding y) is not y, so it is its other digit; ... until a cell is forced to x.
 * Then the start or the end is x, so x leaves cells that see both.
 */
function xyChain(s: LogicState): Step | null {
  const g = s.geo;
  const bivalue = bivalueCells(s);
  const isBivalue = new Set(bivalue);
  // A node is (cell, digit the cell is forced to be).
  type Node = { cell: number; on: number };
  for (const start of bivalue) {
    for (const x of valuesOf(s.cands[start])) {
      const first: Node = { cell: start, on: lowestValue(s.cands[start] & ~bit(x)) };
      const found = searchChain<Node>(
        first,
        (n) => `${n.cell}:${n.on}`,
        (n) =>
          g.peers[n.cell]
            .filter((p) => isBivalue.has(p) && s.cands[p] & bit(n.on))
            .map((cell) => ({ cell, on: lowestValue(s.cands[cell] & ~bit(n.on)) })),
        (n) => {
          if (n.on !== x || n.cell === start) return null;
          const elim = seenByAll(s, [start, n.cell], bit(x));
          return elim.length ? elim : null;
        },
        MAX_CHAIN_LINKS,
      );
      if (found) {
        const path = found.path.map((n) => n.cell);
        const end = path[path.length - 1];
        return {
          technique: "xy-chain",
          placements: [],
          eliminations: found.elim,
          description: `XY-Chain: ${pathName(path, g.size)}. If ${shortName(start, g.size)} is not ${symbolOf(x)}, each cell in the chain forces the next, and ${shortName(end, g.size)} becomes ${symbolOf(x)}. So remove ${symbolOf(x)} from cells that see both ends.`,
        };
      }
    }
  }
  return null;
}

const ORDER: { tier: number; find: (s: LogicState) => Step | null }[] = [
  { tier: 1, find: hiddenSingle },
  { tier: 1, find: nakedSingle },
  { tier: 2, find: pointing },
  { tier: 2, find: boxLine },
  { tier: 2, find: (s) => nakedSubset(s, 2) },
  { tier: 2, find: (s) => hiddenSubset(s, 2) },
  { tier: 3, find: (s) => nakedSubset(s, 3) },
  { tier: 3, find: (s) => hiddenSubset(s, 3) },
  { tier: 3, find: (s) => nakedSubset(s, 4) },
  { tier: 3, find: (s) => hiddenSubset(s, 4) },
  { tier: 4, find: (s) => fish(s, 2) },
  { tier: 4, find: (s) => fish(s, 3) },
  { tier: 5, find: xyWing },
  { tier: 5, find: xyzWing },
  { tier: 5, find: wWing },
  { tier: 5, find: xChain },
  { tier: 5, find: xyChain },
];

/** The easiest available step, using only techniques up to maxTier. */
export function nextStep(s: LogicState, maxTier = MAX_LOGIC_TIER): Step | null {
  for (const t of ORDER) {
    if (t.tier > maxTier) break;
    const step = t.find(s);
    if (step) return step;
  }
  return null;
}

export interface Grade {
  /** True when the logical solver filled every cell. */
  solved: boolean;
  /** Hardest tier used, or BEYOND_TIER (6) when the solver got stuck. */
  maxTier: number;
  score: number;
  counts: Partial<Record<Technique, number>>;
}

/** Steps that used fish, wings or chains (tier 4 and up). */
export function advancedSteps(g: Grade): number {
  let n = 0;
  for (const [t, count] of Object.entries(g.counts) as [Technique, number][]) if (TECHNIQUES[t].tier >= 4) n += count;
  return n;
}

export function grade(puzzle: Grid, maxTier = MAX_LOGIC_TIER): Grade {
  const s = LogicState.fromGrid(puzzle);
  const g: Grade = { solved: false, maxTier: 0, score: 0, counts: {} };
  if (!s) return { ...g, maxTier: BEYOND_TIER };
  while (!s.isSolved()) {
    if (s.hasContradiction()) return { ...g, maxTier: BEYOND_TIER };
    const step = nextStep(s, maxTier);
    if (!step) return { ...g, maxTier: BEYOND_TIER };
    const info = TECHNIQUES[step.technique];
    g.counts[step.technique] = (g.counts[step.technique] ?? 0) + 1;
    g.score += info.weight;
    g.maxTier = Math.max(g.maxTier, info.tier);
    s.apply(step);
  }
  g.solved = true;
  return g;
}
