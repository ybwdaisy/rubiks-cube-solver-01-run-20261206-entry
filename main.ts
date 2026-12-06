// Rubik's Cube solver — entry for make.fun rubiks-cube-solver-01-run-20261206.
//
// A self-written implementation of Herbert Kociemba's two-phase algorithm, built from the algorithm's published
// description: phase 1 drives a cube into the subgroup <U, D, R2, F2, L2, B2> (orientation + slice fixed), phase 2
// solves inside it. Everything here is derived in this file: the six face turns come from rotating cubie positions
// in 3D (a clockwise turn is a -90 degree rotation about the face's outward normal), the cubie coordinates are
// combinatorial rankings, and the pruning tables are breadth-first distances. The kit's house baseline was studied
// for the algorithm's structure; no code was copied from it or from any external solver.
//
// Determinism: the search counts nodes, never the clock. The same input set always writes the same bytes.
// Work budget: each cube first gets a fast first solution, then up to NODES_PER_CUBE improvement nodes; the
// improvement pass stops early at 17 moves. Nothing is read outside /input and this file, and nothing varies
// with the environment, so the two graded executions agree byte for byte.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

export const FACES = 'URFDLB';
// Outward normal of each face, in (x, y, z): x R+/L-, y U+/D-, z F+/B-.
const FACE_NORMAL: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1],
];
// Which coordinate selects the face's layer (0=x, 1=y, 2=z) and which sign (+1 the U/R/F side, -1 the D/L/B side).
const FACE_AXIS = [1, 0, 2, 1, 0, 2];
const FACE_SIGN = [1, 1, 1, -1, -1, -1];

// A clockwise quarter turn as seen looking at the face is a -90 degree rotation about its outward normal.
// Each is a signed permutation of (x, y, z), written out per face.
const ROT: ReadonlyArray<(v: readonly [number, number, number]) => [number, number, number]> = [
  ([x, y, z]) => [-z, y, x], // U: about +y by -90
  ([x, y, z]) => [x, z, -y], // R: about +x by -90
  ([x, y, z]) => [y, -x, z], // F: about +z by -90
  ([x, y, z]) => [z, y, -x], // D: about +y by +90 (outward normal is -y)
  ([x, y, z]) => [x, -z, y], // L: about +x by +90 (outward normal is -x)
  ([x, y, z]) => [-y, x, z], // B: about +z by +90 (outward normal is -z)
];

// Corner and edge positions, Kociemba's order: corners URF UFL ULB UBR DFR DLF DBL DRB,
// edges UR UF UL UB DR DF DL DB FR FL BL BR.
export const CORNER_POS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 1], [-1, 1, 1], [-1, 1, -1], [1, 1, -1],
  [1, -1, 1], [-1, -1, 1], [-1, -1, -1], [1, -1, -1],
];
export const EDGE_POS: ReadonlyArray<readonly [number, number, number]> = [
  [1, 1, 0], [0, 1, 1], [-1, 1, 0], [0, 1, -1],
  [1, -1, 0], [0, -1, 1], [-1, -1, 0], [0, -1, -1],
  [1, 0, 1], [-1, 0, 1], [-1, 0, -1], [1, 0, -1],
];
// The faces meeting at each corner / edge, in the facelet string's order: the U/D face first, then the other two
// clockwise as seen from the U/D side (corners); the two faces in their named order (edges).
const CORNER_FACES: ReadonlyArray<readonly [number, number, number]> = [
  [0, 1, 2], [0, 2, 4], [0, 4, 5], [0, 5, 1],
  [3, 2, 1], [3, 4, 2], [3, 5, 4], [3, 1, 5],
];
const EDGE_FACES: ReadonlyArray<readonly [number, number]> = [
  [0, 1], [0, 2], [0, 4], [0, 5], [3, 1], [3, 2], [3, 4], [3, 5],
  [2, 1], [2, 4], [5, 4], [5, 1],
];

// Facelet number (0-based within its face) of a cubie position on a face, from the net: U's picture has F at the
// bottom, D's has F at the top, side faces have U at the top.
function faceletNumber(face: number, p: readonly [number, number, number]): number {
  const [x, y, z] = p;
  let row: number;
  let col: number;
  if (face === 0) { row = z + 1; col = x + 1; } // U: top B, bottom F; left L, right R
  else if (face === 3) { row = 1 - z; col = x + 1; } // D: top F, bottom B; left L, right R
  else if (face === 1) { row = 1 - y; col = 1 - z; } // R: left F, right B
  else if (face === 4) { row = 1 - y; col = z + 1; } // L: left B, right F
  else if (face === 2) { row = 1 - y; col = x + 1; } // F: left L, right R
  else { row = 1 - y; col = 1 - x; } // B: left R, right L
  return row * 3 + col;
}

// Facelet indices (into the 54-letter string) of every corner / edge slot.
export const CORNER_FACELET: number[][] = CORNER_POS.map((p, i) =>
  CORNER_FACES[i].map((f) => f * 9 + faceletNumber(f, p)));
export const EDGE_FACELET: number[][] = EDGE_POS.map((p, i) =>
  EDGE_FACES[i].map((f) => f * 9 + faceletNumber(f, p)));
// The colour letters of the cubie that belongs at each position, in slot order.
const CORNER_COLOR = CORNER_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));
const EDGE_COLOR = EDGE_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));

const posKey = (p: readonly [number, number, number]): string => `${p[0]},${p[1]},${p[2]}`;
const cornerIndexByPos = new Map(CORNER_POS.map((p, i) => [posKey(p), i]));
const edgeIndexByPos = new Map(EDGE_POS.map((p, i) => [posKey(p), i]));
// Facelet-sticker centres (x3, so integers): position*3 + face normal. A rotation permutes them exactly.
const cornerSlotByCenter = new Map<string, number>();
const edgeSlotByCenter = new Map<string, number>();
for (let i = 0; i < 8; i++) {
  for (let k = 0; k < 3; k++) {
    const n = FACE_NORMAL[CORNER_FACES[i][k]];
    const p = CORNER_POS[i];
    cornerSlotByCenter.set(posKey([3 * p[0] + n[0], 3 * p[1] + n[1], 3 * p[2] + n[2]]), i * 3 + k);
  }
}
for (let i = 0; i < 12; i++) {
  for (let k = 0; k < 2; k++) {
    const n = FACE_NORMAL[EDGE_FACES[i][k]];
    const p = EDGE_POS[i];
    edgeSlotByCenter.set(posKey([3 * p[0] + n[0], 3 * p[1] + n[1], 3 * p[2] + n[2]]), i * 2 + k);
  }
}

// ---------------------------------------------------------------- the cube

export interface CubieMove {
  cp: number[]; co: number[]; ep: number[]; eo: number[];
}
// A cubie transform: after the move, position t holds the piece from src[t], its orientation shifted by delta[t].
function composeMoves(a: CubieMove, b: CubieMove): CubieMove {
  const cp = new Array<number>(8);
  const co = new Array<number>(8);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12);
  for (let t = 0; t < 8; t++) {
    const s = b.cp[t];
    cp[t] = a.cp[s];
    co[t] = (a.co[s] + b.co[t]) % 3;
  }
  for (let t = 0; t < 12; t++) {
    const s = b.ep[t];
    ep[t] = a.ep[s];
    eo[t] = (a.eo[s] + b.eo[t]) % 2;
  }
  return { cp, co, ep, eo };
}

// One clockwise quarter turn of a face, derived by rotating the layer's cubies in 3D. Orientation deltas come
// from the primary sticker: a corner's U/D-coloured sticker (an edge's first-named sticker) starts in slot 0 of
// its position, and the delta is the slot it lands in after the rotation.
function deriveQuarterTurn(face: number): CubieMove {
  const rot = ROT[face];
  const axis = FACE_AXIS[face];
  const sign = FACE_SIGN[face];
  const cp = new Array<number>(8);
  const co = new Array<number>(8).fill(0);
  const ep = new Array<number>(12);
  const eo = new Array<number>(12).fill(0);
  for (let s = 0; s < 8; s++) {
    const p = CORNER_POS[s];
    const inLayer = p[axis] === sign;
    const t = inLayer ? cornerIndexByPos.get(posKey(rot(p)))! : s;
    cp[t] = s;
    if (inLayer) {
      const n = FACE_NORMAL[CORNER_FACES[s][0]];
      const c = rot([3 * p[0] + n[0], 3 * p[1] + n[1], 3 * p[2] + n[2]]);
      co[t] = cornerSlotByCenter.get(posKey(c))! % 3;
    }
  }
  for (let s = 0; s < 12; s++) {
    const p = EDGE_POS[s];
    const inLayer = p[axis] === sign;
    const t = inLayer ? edgeIndexByPos.get(posKey(rot(p)))! : s;
    ep[t] = s;
    if (inLayer) {
      const n = FACE_NORMAL[EDGE_FACES[s][0]];
      const c = rot([3 * p[0] + n[0], 3 * p[1] + n[1], 3 * p[2] + n[2]]);
      eo[t] = edgeSlotByCenter.get(posKey(c))! % 2;
    }
  }
  return { cp, co, ep, eo };
}

const QUARTER: CubieMove[] = [0, 1, 2, 3, 4, 5].map(deriveQuarterTurn);
// The 18 moves: face*3 + power, power 0 a quarter turn, 1 a half turn, 2 a counter-quarter turn.
export const MOVES: CubieMove[] = [];
for (let f = 0; f < 6; f++) {
  MOVES.push(QUARTER[f]);
  MOVES.push(composeMoves(QUARTER[f], QUARTER[f]));
  MOVES.push(composeMoves(MOVES[f * 3 + 1], QUARTER[f]));
}
export const moveName = (m: number): string => FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];

export interface CubeState {
  cp: number[]; co: number[]; ep: number[]; eo: number[];
}
export function solvedCube(): CubeState {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}
export function applyMove(c: CubeState, m: number): CubeState {
  const out = solvedCube();
  applyMoveInto(c, m, out);
  return out;
}

// applyMove without allocating: writes the moved state into `out` (which must hold its own arrays).
export function applyMoveInto(c: CubeState, m: number, out: CubeState): void {
  const mv = MOVES[m];
  for (let t = 0; t < 8; t++) {
    out.cp[t] = c.cp[mv.cp[t]];
    out.co[t] = (c.co[mv.cp[t]] + mv.co[t]) % 3;
  }
  for (let t = 0; t < 12; t++) {
    out.ep[t] = c.ep[mv.ep[t]];
    out.eo[t] = (c.eo[mv.ep[t]] + mv.eo[t]) % 2;
  }
}

/** The facelet string of a cubie state. */
export function toFacelets(c: CubeState): string {
  const out = new Array<string>(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

/** The cube a facelet string names, or null when it names none a cube can be in. */
export function fromFacelets(s: string): CubeState | null {
  if (typeof s !== 'string' || !/^[URFDLB]{54}$/.test(s)) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCube();
  const seenC = new Set<number>();
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const col1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const col2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    const j = CORNER_COLOR.findIndex(
      (cc) => cc[0] === s[CORNER_FACELET[i][ori]] && cc[1] === col1 && cc[2] === col2,
    );
    if (j < 0 || seenC.has(j)) return null;
    seenC.add(j);
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Set<number>();
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLOR.findIndex((ec) => ec[0] === a && ec[1] === b);
    let o = 0;
    if (j < 0) {
      j = EDGE_COLOR.findIndex((ec) => ec[0] === b && ec[1] === a);
      o = 1;
    }
    if (j < 0 || seenE.has(j)) return null;
    seenE.add(j);
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (toFacelets(c) !== s) return null;
  return c;
}

// ---------------------------------------------------------------- coordinates

const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320, 362880, 3628800, 479001600];
// Binomial coefficients C[n][k] for n <= 12, precomputed once.
const CNK: number[][] = Array.from({ length: 13 }, (_, n) =>
  Array.from({ length: 13 }, (_, k) => {
    if (k < 0 || k > n) return 0;
    let kk = k > n - k ? n - k : k;
    let s = 1;
    for (let i = 0; i < kk; i++) s = (s * (n - i)) / (i + 1);
    return Math.round(s);
  }),
);
function cnk(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  return CNK[n][k];
}

// The permutation coordinate of a set of pieces: the combination rank of the positions they occupy (combinadic)
// times k!, plus the Lehmer rank of their order in increasing position order. A bijection onto
// C(n, k) * k! values; the same definition, run backwards, is its set().
function permCoord(pieces: number[], nPos: number, arr: number[]): number {
  const k = pieces.length;
  const positions = new Array<number>(k);
  for (let i = 0; i < k; i++) {
    const pc = pieces[i];
    for (let p = 0; p < nPos; p++) {
      if (arr[p] === pc) {
        positions[i] = p;
        break;
      }
    }
  }
  // Insertion sort (k <= 6).
  for (let i = 1; i < k; i++) {
    const v = positions[i];
    let j = i - 1;
    while (j >= 0 && positions[j] > v) {
      positions[j + 1] = positions[j];
      j--;
    }
    positions[j + 1] = v;
  }
  let comb = 0;
  for (let i = 0; i < k; i++) comb += CNK[positions[i]][i + 1];
  // Lehmer rank of the piece order, with the unused pieces as a bitmask (pieces are ascending).
  let mask = (1 << k) - 1;
  let rank = 0;
  for (let i = 0; i < k; i++) {
    const pc = arr[positions[i]];
    let idx = 0;
    for (let j = 0; j < k; j++) {
      if (pieces[j] === pc) {
        idx = j;
        break;
      }
    }
    let smaller = 0;
    for (let j = 0; j < idx; j++) if (mask & (1 << j)) smaller++;
    rank = rank * (k - i) + smaller;
    mask &= ~(1 << idx);
  }
  return comb * FACT[k] + rank;
}

// Inverse of permCoord. `partial` leaves the untracked pieces as -1 instead of filling them in order.
function permSet(coord: number, pieces: number[], nPos: number, partial = false): number[] {
  const k = pieces.length;
  const permRank = coord % FACT[k];
  let comb = (coord / FACT[k]) | 0;
  const positions = new Array<number>(k);
  for (let i = k - 1; i >= 0; i--) {
    let s = i;
    while (cnk(s + 1, i + 1) <= comb) s++;
    positions[i] = s;
    comb -= cnk(s, i + 1);
  }
  const remaining = pieces.slice().sort((a, b) => a - b);
  const seq = new Array<number>(k);
  let r = permRank;
  for (let i = 0; i < k; i++) {
    const f = FACT[k - 1 - i];
    const idx = (r / f) | 0;
    r = r % f;
    seq[i] = remaining[idx];
    remaining.splice(idx, 1);
  }
  const arr = new Array<number>(nPos).fill(-1);
  for (let i = 0; i < k; i++) arr[positions[i]] = seq[i];
  if (!partial) {
    const used = new Array<boolean>(nPos).fill(false);
    for (const pc of pieces) used[pc] = true;
    const rest: number[] = [];
    for (let p = 0; p < nPos; p++) if (!used[p]) rest.push(p);
    let ri = 0;
    for (let p = 0; p < nPos; p++) if (arr[p] === -1) arr[p] = rest[ri++];
  }
  return arr;
}

// Corner twist: base-3 digits of co[0..6] (co[7] follows from the sum being 0 mod 3). 2187 values.
const N_TWIST = 2187;
export function twistOf(c: CubeState): number {
  let v = 0;
  for (let i = 0; i <= 6; i++) v = 3 * v + c.co[i];
  return v;
}
function twistSet(v: number): CubeState {
  const c = solvedCube();
  let sum = 0;
  for (let i = 6; i >= 0; i--) {
    c.co[i] = v % 3;
    sum += c.co[i];
    v = (v / 3) | 0;
  }
  c.co[7] = (3 - (sum % 3)) % 3;
  return c;
}
// Edge flip: bits of eo[0..10] (eo[11] follows from the sum being 0 mod 2). 2048 values.
const N_FLIP = 2048;
export function flipOf(c: CubeState): number {
  let v = 0;
  for (let i = 0; i <= 10; i++) v = 2 * v + c.eo[i];
  return v;
}
function flipSet(v: number): CubeState {
  const c = solvedCube();
  let sum = 0;
  for (let i = 10; i >= 0; i--) {
    c.eo[i] = v % 2;
    sum += c.eo[i];
    v = (v / 2) | 0;
  }
  c.eo[11] = (2 - (sum % 2)) % 2;
  return c;
}

const SLICE_PIECES = [8, 9, 10, 11]; // FR FL BL BR, the middle-slice edges
const N_SLICE = 495; // C(12, 4): the sets of positions the slice edges can occupy
const N_FRTOBR = 11880; // 495 * 4!
const N_URFTODLF = 20160; // C(8, 6) * 6!
const N_URTODF = 20160; // C(8, 6) * 6!, edges 0..5 inside the U/D positions (phase 2 only)
const N_URTOUL = 1320; // C(12, 3) * 3!
const N_UBTODF = 1320;
const N_SLICE2 = 24; // 4!: the permutation of the slice edges among the slice positions
const N_PARITY = 2;
const CORNERS_6 = [0, 1, 2, 3, 4, 5];
const EDGES_6 = [0, 1, 2, 3, 4, 5];

export const sliceCoordOf = (c: CubeState): number => permCoord(SLICE_PIECES, 12, c.ep);
export const urfToDlfOf = (c: CubeState): number => permCoord(CORNERS_6, 8, c.cp);
export const urToDfOf = (c: CubeState): number => permCoord(EDGES_6, 12, c.ep);
export const urToUlOf = (c: CubeState): number => permCoord([0, 1, 2], 12, c.ep);
export const ubToDfOf = (c: CubeState): number => permCoord([3, 4, 5], 12, c.ep);
export function cornerParity(c: CubeState): number {
  let s = 0;
  for (let i = 7; i >= 1; i--) for (let j = i - 1; j >= 0; j--) if (c.cp[j] > c.cp[i]) s++;
  return s % 2;
}

// ---------------------------------------------------------------- tables

/** Phase 2's moves: U, U2, U', R2, F2, D, D2, D', L2, B2. */
const MOVES2 = [0, 1, 2, 4, 7, 9, 10, 11, 13, 16];
const IN_MOVES2 = new Uint8Array(18);
for (const m of MOVES2) IN_MOVES2[m] = 1;

/** The moves allowed after a move of face f (no face twice running, opposite faces only in the order U D, R L, F B). */
const NEXT1: Int8Array[] = Array.from({ length: 7 }, (_, last) => {
  const out: number[] = [];
  for (let face = 0; face < 6; face++) {
    if (last === 6 || (face !== last && face !== last - 3)) {
      for (let p = 0; p < 3; p++) out.push(face * 3 + p);
    }
  }
  return Int8Array.from(out);
});
const NEXT2: Int8Array[] = Array.from({ length: 7 }, (_, last) =>
  Int8Array.from(MOVES2.filter((m) => last === 6 || (((m / 3) | 0) !== last && ((m / 3) | 0) !== last - 3))));

interface Tables {
  twist: Int32Array;
  flip: Int32Array;
  frToBr: Int32Array;
  urfToDlf: Int32Array;
  urToDf: Int32Array;
  urToUl: Int32Array;
  ubToDf: Int32Array;
  slicePerm: Int32Array;
  merge: Int32Array;
  sliceTwist: Uint8Array;
  sliceFlip: Uint8Array;
  sliceUrfParity: Uint8Array;
  sliceUrParity: Uint8Array;
}

// A coordinate's move table: apply every move to every representative state and read the coordinate back.
// `moves` restricts which move columns are filled (the rest stay -1); the caller only reads filled columns.
function moveTable(
  size: number,
  set: (i: number) => CubeState,
  get: (c: CubeState) => number,
  moves: number[],
): Int32Array {
  const table = new Int32Array(size * 18).fill(-1);
  const next = solvedCube();
  for (let i = 0; i < size; i++) {
    const base = set(i);
    for (const m of moves) {
      applyMoveInto(base, m, next);
      table[i * 18 + m] = get(next);
    }
  }
  return table;
}

// A pruning table by breadth-first search with an explicit queue: table[start] = 0, every other entry the
// shortest distance from `start` under `moves`, following `next`. Unreached entries stay 255 (none here: every
// table is connected). `start` is the solved state's index in this coordinate system.
function pruningTable(
  size: number,
  moves: number[],
  next: (i: number, m: number) => number,
  start = 0,
): Uint8Array {
  const table = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  table[start] = 0;
  queue[0] = start;
  let head = 0;
  let tail = 1;
  while (head < tail) {
    const i = queue[head++];
    const d = table[i];
    for (const m of moves) {
      const j = next(i, m);
      if (table[j] === 255) {
        table[j] = d + 1;
        queue[tail++] = j;
      }
    }
  }
  return table;
}

const ALL_MOVES = Array.from({ length: 18 }, (_, m) => m);
let T: Tables | null = null;

export function initTables(): Tables {
  if (T !== null) return T;
  const twist = moveTable(N_TWIST, twistSet, twistOf, ALL_MOVES);
  const flip = moveTable(N_FLIP, flipSet, flipOf, ALL_MOVES);
  const frToBr = moveTable(
    N_FRTOBR,
    (i) => {
      const c = solvedCube();
      c.ep = permSet(i, SLICE_PIECES, 12);
      return c;
    },
    sliceCoordOf,
    ALL_MOVES,
  );
  const urfToDlf = moveTable(
    N_URFTODLF,
    (i) => {
      const c = solvedCube();
      c.cp = permSet(i, CORNERS_6, 8);
      return c;
    },
    urfToDlfOf,
    ALL_MOVES,
  );
  const urToDf = moveTable(
    N_URTODF,
    (i) => {
      const c = solvedCube();
      c.ep = permSet(i, EDGES_6, 12);
      return c;
    },
    urToDfOf,
    MOVES2,
  );
  const urToUl = moveTable(
    N_URTOUL,
    (i) => {
      const c = solvedCube();
      c.ep = permSet(i, [0, 1, 2], 12);
      return c;
    },
    urToUlOf,
    ALL_MOVES,
  );
  const ubToDf = moveTable(
    N_UBTODF,
    (i) => {
      const c = solvedCube();
      c.ep = permSet(i, [3, 4, 5], 12);
      return c;
    },
    ubToDfOf,
    ALL_MOVES,
  );
  // The slice permutation inside phase 2: the FRtoBR coordinate's low part, restricted to phase-2 moves.
  // In phase 2 the slice edges sit on the slice positions, so their combination rank is 494 and only the
  // permutation (0..23) varies.
  const slicePerm = new Int32Array(N_SLICE2 * 18).fill(-1);
  for (let p = 0; p < N_SLICE2; p++) {
    for (const m of MOVES2) slicePerm[p * 18 + m] = frToBr[(494 * 24 + p) * 18 + m] % 24;
  }
  // Merge: the URtoDF coordinate from a URtoUL index (edges 0..2 inside the U/D positions: 336 values) and a
  // UBtoDF index (edges 3..5: 336 values); -1 where the two placements collide.
  const merge = new Int32Array(336 * 336);
  for (let x = 0; x < 336; x++) {
    for (let y = 0; y < 336; y++) {
      const a = permSet(x, [0, 1, 2], 12, true);
      const b = permSet(y, [3, 4, 5], 12, true);
      let bad = false;
      for (let i = 0; i < 8; i++) {
        if (a[i] !== -1) {
          if (b[i] !== -1) {
            bad = true;
            break;
          }
          b[i] = a[i];
        }
      }
      if (bad) {
        merge[x * 336 + y] = -1;
      } else {
        const c = solvedCube();
        c.ep = b;
        merge[x * 336 + y] = urToDfOf(c);
      }
    }
  }
  // The solved state's slice combination: the slice edges sit on the slice positions, which this ranking
  // numbers 494, so the phase-1 pruning tables are searched from there, not from 0.
  const solvedSlice = (sliceCoordOf(solvedCube()) / 24) | 0;
  const sliceTwist = pruningTable(N_SLICE * N_TWIST, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const tw = (i / N_SLICE) | 0;
    return twist[tw * 18 + m] * N_SLICE + ((frToBr[slice * 24 * 18 + m] / 24) | 0);
  }, solvedSlice);
  const sliceFlip = pruningTable(N_SLICE * N_FLIP, ALL_MOVES, (i, m) => {
    const slice = i % N_SLICE;
    const fl = (i / N_SLICE) | 0;
    return flip[fl * 18 + m] * N_SLICE + ((frToBr[slice * 24 * 18 + m] / 24) | 0);
  }, solvedSlice);
  const parityAfter = (parity: number, m: number): number => parity ^ (m % 3 === 1 ? 0 : 1);
  const sliceUrfParity = pruningTable(N_SLICE2 * N_URFTODLF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urfToDlf[c * 18 + m] * N_SLICE2 + slicePerm[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  const sliceUrParity = pruningTable(N_SLICE2 * N_URTODF * N_PARITY, MOVES2, (i, m) => {
    const parity = i % 2;
    const slice = ((i / 2) | 0) % N_SLICE2;
    const c = (i / 2 / N_SLICE2) | 0;
    return (urToDf[c * 18 + m] * N_SLICE2 + slicePerm[slice * 18 + m]) * 2 + parityAfter(parity, m);
  });
  T = {
    twist, flip, frToBr, urfToDlf, urToDf, urToUl, ubToDf, slicePerm, merge,
    sliceTwist, sliceFlip, sliceUrfParity, sliceUrParity,
  };
  return T;
}

// ---------------------------------------------------------------- the search

export const NODES_PER_CUBE = 20000000;
export const MAX_LENGTH = 22;
export const EARLY_STOP_LENGTH = 17;

export interface SolveOptions {
  maxLength?: number;
  nodes?: number;
  first?: boolean;
  seed?: number[] | null;
}

/**
 * Kociemba's two-phase search. Phase 1 runs iterative deepening to the subgroup; every phase-1 solution found
 * starts phase 2, which runs iterative deepening inside the moves left. With `first` it stops at the first
 * solution; otherwise it keeps looking for shorter ones until `nodes` search nodes are spent. The search counts
 * nodes only, so it is deterministic: same cube, same answer, every run.
 */
export function solveCube(
  cube: CubeState,
  { maxLength = MAX_LENGTH, nodes = Infinity, first = false, seed = null }: SolveOptions = {},
): { moves: number[] | null; nodes: number } {
  const t = initTables();
  const flip0 = flipOf(cube);
  const twist0 = twistOf(cube);
  const slice0 = sliceCoordOf(cube);
  const sliceComb0 = (slice0 / 24) | 0;
  const parity0 = cornerParity(cube);
  const urfToDlf0 = urfToDlfOf(cube);
  const urToUl0 = urToUlOf(cube);
  const ubToDf0 = ubToDfOf(cube);

  const path = new Int8Array(64);
  let best: number[] | null = seed ? seed.slice() : null;
  let bestLen = best ? best.length : maxLength + 1;
  let spent = 0;
  let stop = false;

  const dist1 = (flip: number, twist: number, slice: number): number =>
    Math.max(t.sliceFlip[flip * N_SLICE + slice], t.sliceTwist[twist * N_SLICE + slice]);
  const dist2 = (urtodf: number, urftodlf: number, sperm: number, parity: number): number =>
    Math.max(
      t.sliceUrParity[(urtodf * N_SLICE2 + sperm) * 2 + parity],
      t.sliceUrfParity[(urftodlf * N_SLICE2 + sperm) * 2 + parity],
    );

  function phase2(
    depth: number,
    togo: number,
    urtodf: number,
    urftodlf: number,
    sperm: number,
    parity: number,
    last: number,
  ): boolean {
    if (++spent > nodes) {
      stop = true;
      return false;
    }
    if (togo === 0) return dist2(urtodf, urftodlf, sperm, parity) === 0;
    if (dist2(urtodf, urftodlf, sperm, parity) > togo) return false;
    const next = NEXT2[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      if (
        phase2(
          depth + 1,
          togo - 1,
          t.urToDf[urtodf * 18 + m],
          t.urfToDlf[urftodlf * 18 + m],
          t.slicePerm[sperm * 18 + m],
          parity ^ (m % 3 === 1 ? 0 : 1),
          (m / 3) | 0,
        )
      ) {
        return true;
      }
      if (stop) return false;
    }
    return false;
  }

  function startPhase2(d1: number): void {
    let urftodlf = urfToDlf0;
    let frtobr = slice0;
    let parity = parity0;
    let urtoul = urToUl0;
    let ubtodf = ubToDf0;
    for (let i = 0; i < d1; i++) {
      const m = path[i];
      urftodlf = t.urfToDlf[urftodlf * 18 + m];
      frtobr = t.frToBr[frtobr * 18 + m];
      parity = parity ^ (m % 3 === 1 ? 0 : 1);
      urtoul = t.urToUl[urtoul * 18 + m];
      ubtodf = t.ubToDf[ubtodf * 18 + m];
    }
    const urtodf = t.merge[urtoul * 336 + ubtodf];
    const last = d1 === 0 ? 6 : (path[d1 - 1] / 3) | 0;
    const d2min = dist2(urtodf, urftodlf, frtobr % 24, parity);
    for (let d2 = d2min; d1 + d2 < bestLen; d2++) {
      if (phase2(d1, d2, urtodf, urftodlf, frtobr % 24, parity, last)) {
        best = Array.from(path.subarray(0, d1 + d2));
        bestLen = d1 + d2;
        if (first) stop = true;
        return;
      }
      if (stop) return;
    }
  }

  function phase1(
    depth: number,
    togo: number,
    flip: number,
    twist: number,
    slice: number,
    last: number,
  ): void {
    if (++spent > nodes) {
      stop = true;
      return;
    }
    if (togo === 0) {
      if (dist1(flip, twist, slice) === 0 && (depth === 0 || !IN_MOVES2[path[depth - 1]])) {
        startPhase2(depth);
      }
      return;
    }
    if (dist1(flip, twist, slice) > togo) return;
    const next = NEXT1[last];
    for (let k = 0; k < next.length; k++) {
      const m = next[k];
      path[depth] = m;
      phase1(
        depth + 1,
        togo - 1,
        t.flip[flip * 18 + m],
        t.twist[twist * 18 + m],
        (t.frToBr[slice * 24 * 18 + m] / 24) | 0,
        (m / 3) | 0,
      );
      if (stop) return;
    }
  }

  for (let d1 = 0; d1 < bestLen && !stop; d1++) {
    phase1(0, d1, flip0, twist0, sliceComb0, 6);
  }
  return { moves: best, nodes: Math.min(spent, nodes) };
}

// ---------------------------------------------------------------- the driver

function solveOne(cube: CubeState): number[] {
  const first = solveCube(cube, { first: true });
  if (first.moves === null) return [];
  let moves = first.moves;
  if (moves.length > EARLY_STOP_LENGTH) {
    const improved = solveCube(cube, { nodes: NODES_PER_CUBE, seed: moves });
    if (improved.moves !== null) moves = improved.moves;
  }
  return moves;
}

function main(): void {
  const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
  const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
  initTables();
  for (const id of readdirSync(I).sort()) {
    const cube = fromFacelets(readFileSync(join(I, id, 'cube.txt'), 'utf8').trim());
    if (cube === null) throw new Error(`${id}/cube.txt names no cube`);
    const moves = solveOne(cube);
    mkdirSync(join(O, id), { recursive: true });
    writeFileSync(join(O, id, 'solution.txt'), moves.map(moveName).join(' ') + '\n');
  }
}

const isMain =
  process.argv[1] != null && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
