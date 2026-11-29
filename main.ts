// Rubik's Cube solver — my own two-phase search, written from scratch.
// A scrambled cube (54 facelets, Kociemba order U,R,F,D,L,B) is turned into
// cubie coordinates, then solved with an iterative-deepening two-phase
// search: phase 1 drives twist / flip / slice to zero (the G1 subgroup),
// phase 2 permutes within G1. Pruning tables are built at run time by BFS,
// so the repository ships no lookup data. The search is budgeted by a
// deterministic node count (never the wall clock), so two runs agree
// byte for byte. Node 22, standard library only.
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const FACES = 'URFDLB';
// The six quarter turns as cubie permutations / orientation deltas.
// cp/co index corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB; ep/eo index edges
// UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR. new[i] = old[perm[i]].
const BASIC = [
  { cp: [3, 0, 1, 2, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // U
  { cp: [4, 1, 2, 0, 7, 5, 6, 3], co: [2, 0, 0, 1, 1, 0, 0, 2], ep: [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // R
  { cp: [1, 5, 2, 3, 0, 4, 6, 7], co: [1, 2, 0, 0, 2, 1, 0, 0], ep: [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11], eo: [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0] }, // F
  { cp: [0, 1, 2, 3, 5, 6, 7, 4], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // D
  { cp: [0, 2, 6, 3, 4, 1, 5, 7], co: [0, 1, 2, 0, 0, 2, 1, 0], ep: [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }, // L
  { cp: [0, 1, 3, 7, 4, 5, 2, 6], co: [0, 0, 1, 2, 0, 0, 2, 1], ep: [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7], eo: [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1] }, // B
];
// Facelet indices (face*9 + row-major 0..8) of each corner / edge slot,
// from the standard net: URF = U9,R1,F3 etc.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46], [32, 16], [28, 25],
  [30, 43], [34, 52], [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];
const MOVE_NAME: string[] = [];
for (let f = 0; f < 6; f++) for (let p = 0; p < 3; p++)
  MOVE_NAME.push(FACES[f] + (p === 0 ? '' : p === 1 ? '2' : "'"));
// Phase-2 moves: U,D any power; R,L,F,B half turns only.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16];
const OPP = [3, 4, 5, 0, 1, 2]; // opposite face of face f

// ---------- small combinatorics ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
function binom(n: number, k: number): number {
  if (k < 0 || k > n) return 0;
  let r = 1;
  for (let i = 0; i < k; i++) r = (r * (n - i)) / (i + 1);
  return r;
}
function lehmerEncode(a: number[]): number {
  let code = 0;
  for (let i = 0; i < a.length - 1; i++) {
    let c = 0;
    for (let j = i + 1; j < a.length; j++) if (a[j] < a[i]) c++;
    code += c * FACT[a.length - 1 - i];
  }
  return code;
}
function lehmerDecode(code: number, n: number): number[] {
  const pool = [];
  for (let i = 0; i < n; i++) pool.push(i);
  const out = [];
  for (let i = 0; i < n; i++) {
    const f = FACT[n - 1 - i];
    const q = Math.floor(code / f);
    code -= q * f;
    out.push(pool.splice(q, 1)[0]);
  }
  return out;
}

// ---------- cubie state ----------
interface Cubie { cp: number[]; co: number[]; ep: number[]; eo: number[]; }
function solvedCubie(): Cubie {
  return { cp: [0, 1, 2, 3, 4, 5, 6, 7], co: [0, 0, 0, 0, 0, 0, 0, 0], ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11], eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] };
}
function applyQuarter(c: Cubie, face: number): void {
  const m = BASIC[face];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[i] = c.cp[m.cp[i]]; co[i] = (c.co[m.cp[i]] + m.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[i] = c.ep[m.ep[i]]; eo[i] = (c.eo[m.ep[i]] + m.eo[i]) % 2; }
  c.cp = cp; c.co = co; c.ep = ep; c.eo = eo;
}
function applyMoveCubie(c: Cubie, m: number): void {
  const face = (m / 3) | 0, times = (m % 3) + 1;
  for (let k = 0; k < times; k++) applyQuarter(c, face);
}
// The 18 moves as cubie tables, for an allocation-free apply in the search.
const MOVE_CUBIE: Cubie[] = [];
for (let m = 0; m < 18; m++) {
  const c = solvedCubie();
  applyMoveCubie(c, m);
  MOVE_CUBIE.push(c);
}
const _scp = new Array(8), _sco = new Array(8), _sep = new Array(12), _seo = new Array(12);
function applyMoveFast(c: Cubie, m: number): void {
  const t = MOVE_CUBIE[m];
  for (let i = 0; i < 8; i++) { _scp[i] = c.cp[t.cp[i]]; _sco[i] = (c.co[t.cp[i]] + t.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { _sep[i] = c.ep[t.ep[i]]; _seo[i] = (c.eo[t.ep[i]] + t.eo[i]) % 2; }
  for (let i = 0; i < 8; i++) { c.cp[i] = _scp[i]; c.co[i] = _sco[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = _sep[i]; c.eo[i] = _seo[i]; }
}

// Parse a 54-char facelet string into cubie coordinates.
function parseFacelets(s: string): Cubie {
  const c = solvedCubie();
  for (let i = 0; i < 8; i++) {
    const letters = CORNER_FACELET[i].map((f) => s[f]).join('');
    let cubie = -1;
    for (let j = 0; j < 8; j++) {
      const cols = CORNER_COLOR[j];
      if ([...cols].every((ch) => letters.includes(ch))) { cubie = j; break; }
    }
    if (cubie < 0) throw new Error('bad corner');
    c.cp[i] = cubie;
    // orientation: index of the facelet holding the cubie's U/D colour.
    const prim = CORNER_COLOR[cubie][0];
    c.co[i] = CORNER_FACELET[i].findIndex((f) => s[f] === prim);
  }
  for (let i = 0; i < 12; i++) {
    const letters = EDGE_FACELET[i].map((f) => s[f]).join('');
    let edge = -1;
    for (let j = 0; j < 12; j++) {
      const cols = EDGE_COLOR[j];
      if ([...cols].every((ch) => letters.includes(ch))) { edge = j; break; }
    }
    if (edge < 0) throw new Error('bad edge');
    c.ep[i] = edge;
    const prim = EDGE_COLOR[edge][0];
    c.eo[i] = EDGE_FACELET[i].findIndex((f) => s[f] === prim);
  }
  return c;
}

// ---------- coordinates ----------
// twist: co[0..6] base 3 (0..2186). flip: eo[0..10] bits (0..2047).
// slice: combination rank of the 4 slice-edge slots (0..494).
// cp: Lehmer code of corner permutation (0..40319).
// ep: Lehmer code of the 8 U/D edge permutation (0..40319).
// sp: Lehmer code of the 4 slice-edge permutation (0..23).
function encodeTwist(co: number[]): number {
  let v = 0;
  for (let i = 6; i >= 0; i--) v = v * 3 + co[i];
  return v;
}
function decodeTwist(v: number): number[] {
  const co = [0, 0, 0, 0, 0, 0, 0, 0];
  let sum = 0;
  for (let i = 0; i < 7; i++) { co[i] = v % 3; v = (v / 3) | 0; sum += co[i]; }
  co[7] = (3 - (sum % 3)) % 3;
  return co;
}
function encodeFlip(eo: number[]): number {
  let v = 0;
  for (let i = 10; i >= 0; i--) v = v * 2 + eo[i];
  return v;
}
function decodeFlip(v: number): number[] {
  const eo = new Array(12).fill(0);
  let sum = 0;
  for (let i = 0; i < 11; i++) { eo[i] = v % 2; v = (v / 2) | 0; sum += eo[i]; }
  eo[11] = sum % 2;
  return eo;
}
function encodeSlice(ep: number[]): number {
  const pos: number[] = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) pos.push(i);
  let r = 0;
  for (let k = 0; k < 4; k++) r += binom(pos[k], k + 1);
  return r;
}
function decodeSlice(rank: number): number[] {
  const pos = [0, 0, 0, 0];
  let r = rank;
  for (let k = 3; k >= 0; k--) {
    let p = k;
    while (binom(p + 1, k + 1) <= r) p++;
    pos[k] = p;
    r -= binom(p, k + 1);
  }
  return pos;
}
function encodeCP(cp: number[]): number { return lehmerEncode(cp); }
function encodeEP(ep: number[]): number {
  const ud = [];
  for (let i = 0; i < 12; i++) if (ep[i] < 8) ud.push(ep[i]);
  return lehmerEncode(ud);
}
function encodeSP(ep: number[]): number {
  const sl = [];
  for (let i = 0; i < 12; i++) if (ep[i] >= 8) sl.push(ep[i] - 8);
  return lehmerEncode(sl);
}
interface Coords { twist: number; flip: number; slice: number; cp: number; ep: number; sp: number; }
function toCoords(c: Cubie): Coords {
  return { twist: encodeTwist(c.co), flip: encodeFlip(c.eo), slice: encodeSlice(c.ep), cp: encodeCP(c.cp), ep: encodeEP(c.ep), sp: encodeSP(c.ep) };
}
// The slice coordinate of the solved cube: slice edges sit in slots
// 8..11, whose combination rank is 494 — not 0.
const SLICE_SOLVED = encodeSlice(solvedCubie().ep);

// ---------- move tables (built once, by applying each move to decoded coordinates) ----------
function buildMoveTables() {
  const twistMove: Int32Array[] = [], flipMove: Int32Array[] = [], sliceMove: Int32Array[] = [];
  const spMove: Int32Array[] = [], cpMove: Int32Array[] = [], epMove: Int32Array[] = [];
  for (let m = 0; m < 18; m++) {
    const tw = new Int32Array(2187), fl = new Int32Array(2048), sl = new Int32Array(495);
    const sp = new Int32Array(24), cp = new Int32Array(40320), ep = new Int32Array(40320);
    for (let v = 0; v < 2187; v++) { const c = solvedCubie(); c.co = decodeTwist(v); applyMoveCubie(c, m); tw[v] = encodeTwist(c.co); }
    for (let v = 0; v < 2048; v++) { const c = solvedCubie(); c.eo = decodeFlip(v); applyMoveCubie(c, m); fl[v] = encodeFlip(c.eo); }
    for (let v = 0; v < 495; v++) {
      const c = solvedCubie();
      const pos = decodeSlice(v);
      const epArr = new Array(12).fill(-1);
      for (let k = 0; k < 4; k++) epArr[pos[k]] = 8 + k;
      let w = 0;
      for (let i = 0; i < 12; i++) if (epArr[i] < 0) epArr[i] = w++;
      c.ep = epArr;
      applyMoveCubie(c, m);
      sl[v] = encodeSlice(c.ep);
    }
    for (let v = 0; v < 24; v++) {
      const c = solvedCubie();
      const perm = lehmerDecode(v, 4);
      for (let i = 0; i < 12; i++) c.ep[i] = i < 8 ? i : 8 + perm[i - 8];
      applyMoveCubie(c, m);
      sp[v] = encodeSP(c.ep);
    }
    for (let v = 0; v < 40320; v++) { const c = solvedCubie(); c.cp = lehmerDecode(v, 8); applyMoveCubie(c, m); cp[v] = encodeCP(c.cp); }
    for (let v = 0; v < 40320; v++) {
      const c = solvedCubie();
      const perm = lehmerDecode(v, 8);
      for (let i = 0; i < 8; i++) c.ep[i] = perm[i];
      applyMoveCubie(c, m);
      ep[v] = encodeEP(c.ep);
    }
    twistMove.push(tw); flipMove.push(fl); sliceMove.push(sl); spMove.push(sp); cpMove.push(cp); epMove.push(ep);
  }
  return { twistMove, flipMove, sliceMove, spMove, cpMove, epMove };
}

// ---------- pruning tables (BFS distances, built once) ----------
function bfs2(aMove: Int32Array[], bMove: Int32Array[], aSize: number, bSize: number, moves: number[], startA: number, startB: number): Int8Array {
  const total = aSize * bSize;
  const dist = new Int8Array(total).fill(-1);
  const queue = new Int32Array(total);
  let head = 0, tail = 0;
  const start = startA * bSize + startB;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const s = queue[head++];
    const a = (s / bSize) | 0, b = s % bSize;
    const d = dist[s] + 1;
    for (const m of moves) {
      const ns = aMove[m][a] * bSize + bMove[m][b];
      if (dist[ns] < 0) { dist[ns] = d; queue[tail++] = ns; }
    }
  }
  return dist;
}
const ALL_MOVES = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17];

const TABLES = buildMoveTables();
const D_TS = bfs2(TABLES.twistMove, TABLES.sliceMove, 2187, 495, ALL_MOVES, 0, SLICE_SOLVED);
const D_FS = bfs2(TABLES.flipMove, TABLES.sliceMove, 2048, 495, ALL_MOVES, 0, SLICE_SOLVED);
const D_TF = bfs2(TABLES.twistMove, TABLES.flipMove, 2187, 2048, ALL_MOVES, 0, 0);
const D_CP = bfs2(TABLES.cpMove, TABLES.spMove, 40320, 24, P2_MOVES, 0, 0);
const D_EP = bfs2(TABLES.epMove, TABLES.spMove, 40320, 24, P2_MOVES, 0, 0);

// ---------- two-phase search ----------
// Current coordinates, mutated in place by apply/undo of a move.
let cur: Coords = { twist: 0, flip: 0, slice: 0, cp: 0, ep: 0, sp: 0 };
// The start cube of the current search: at a G1 node the phase-1 path
// is replayed from it to get the phase-2 coordinates (ep/sp are not
// closed under phase-1 moves, so they cannot be table-maintained).
let startCub: Cubie = solvedCubie();
let nodes = 0;          // nodes spent in the current search call
let nodeBudget = 0;     // abort when nodes exceeds this
let aborted = false;
let p2nodes = 0;        // nodes spent in the current top-level phase-2 attempt
let p2Failed: Set<number>;
const P2_CAP = 300000;  // per-attempt phase-2 node cap

function applyM(m: number): void {
  cur.twist = TABLES.twistMove[m][cur.twist];
  cur.flip = TABLES.flipMove[m][cur.flip];
  cur.slice = TABLES.sliceMove[m][cur.slice];
  cur.sp = TABLES.spMove[m][cur.sp];
  cur.cp = TABLES.cpMove[m][cur.cp];
  cur.ep = TABLES.epMove[m][cur.ep];
}
function undoM(m: number): void {
  const face = (m / 3) | 0, p = m % 3;
  applyM(face * 3 + (2 - p)); // inverse: a (p+1)-quarter move undoes with (3-p) quarters
}
// Phase-1 apply/undo: coordinates only (twist/flip/slice/cp are closed
// under every move; ep/sp are recomputed by replay at G1 nodes).
function apply1(m: number): void { applyM(m); }
function undo1(m: number): void {
  const face = (m / 3) | 0, p = m % 3;
  applyM(face * 3 + (2 - p));
}
function prune1(): number {
  const a = D_TS[cur.twist * 495 + cur.slice];
  const b = D_FS[cur.flip * 495 + cur.slice];
  const c = D_TF[cur.twist * 2048 + cur.flip];
  let m = a > b ? a : b;
  return c > m ? c : m;
}
function prune2(): number {
  const a = D_CP[cur.cp * 24 + cur.sp];
  const b = D_EP[cur.ep * 24 + cur.sp];
  return a > b ? a : b;
}

// Depth-first phase 2 (G1 moves only). path holds the full move list.
function dfs2(remaining: number, lastFace: number, path: number[]): boolean {
  if (aborted) return false;
  if (++p2nodes > P2_CAP) return false;
  if (++nodes > nodeBudget) { aborted = true; return false; }
  if (cur.cp === 0 && cur.ep === 0 && cur.sp === 0) return true;
  if (remaining === 0) return false;
  if (prune2() > remaining) return false;
  // Candidate moves, best-first by resulting prune2.
  const cand: number[] = [];
  const score: number[] = [];
  for (const m of P2_MOVES) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === OPP[lastFace] && f < lastFace) continue;
    const cp2 = TABLES.cpMove[m][cur.cp], ep2 = TABLES.epMove[m][cur.ep], sp2 = TABLES.spMove[m][cur.sp];
    const a = D_CP[cp2 * 24 + sp2], b = D_EP[ep2 * 24 + sp2];
    cand.push(m); score.push(a > b ? a : b);
  }
  // insertion sort by score
  for (let i = 1; i < cand.length; i++) {
    const cm = cand[i], cs = score[i];
    let j = i - 1;
    while (j >= 0 && score[j] > cs) { cand[j + 1] = cand[j]; score[j + 1] = score[j]; j--; }
    cand[j + 1] = cm; score[j + 1] = cs;
  }
  for (const m of cand) {
    applyM(m); path.push(m);
    if (dfs2(remaining - 1, (m / 3) | 0, path)) return true;
    path.pop(); undoM(m);
    if (aborted || p2nodes > P2_CAP) return false;
  }
  return false;
}

// Depth-first phase 1 to exactly rem1 moves; at a G1 state on the last
// move it tries phase 2 with at most d2 moves. Trying phase 2 only at a
// fixed phase-1 depth keeps the phase-2 attempts short: a G1 state met
// early with a huge depth left would make phase 2 prove a negative over
// an enormous tree.
function dfs1exact(rem1: number, d2: number, lastFace: number, path: number[]): boolean {
  if (aborted) return false;
  if (++nodes > nodeBudget) { aborted = true; return false; }
  if (rem1 === 0) {
    if (cur.twist === 0 && cur.flip === 0 && cur.slice === SLICE_SOLVED) {
      // Recompute the phase-2 coordinates by replaying the phase-1
      // path from the start cube (the table-maintained ep/sp are
      // stale after phase-1 moves; cp is closed, so it agrees).
      const rc: Cubie = { cp: startCub.cp.slice(), co: startCub.co.slice(), ep: startCub.ep.slice(), eo: startCub.eo.slice() };
      for (const pm of path) applyMoveFast(rc, pm);
      cur.cp = encodeCP(rc.cp); cur.ep = encodeEP(rc.ep); cur.sp = encodeSP(rc.ep);
      const key = ((cur.cp * 24 + cur.sp) * 40320 + cur.ep) * 25 + d2;
      if (!p2Failed.has(key)) {
        p2nodes = 0;
        if (dfs2(d2, -1, path)) return true;
        if (aborted) return false;
        p2Failed.add(key);
      }
    }
    return false;
  }
  if (prune1() > rem1) return false;
  const cand: number[] = [];
  const score: number[] = [];
  for (let m = 0; m < 18; m++) {
    const f = (m / 3) | 0;
    if (f === lastFace) continue;
    if (f === OPP[lastFace] && f < lastFace) continue;
    const tw = TABLES.twistMove[m][cur.twist], fl = TABLES.flipMove[m][cur.flip], sl = TABLES.sliceMove[m][cur.slice];
    const a = D_TS[tw * 495 + sl], b = D_FS[fl * 495 + sl], c = D_TF[tw * 2048 + fl];
    let sc = a > b ? a : b;
    cand.push(m); score.push(c > sc ? c : sc);
  }
  for (let i = 1; i < cand.length; i++) {
    const cm = cand[i], cs = score[i];
    let j = i - 1;
    while (j >= 0 && score[j] > cs) { cand[j + 1] = cand[j]; score[j + 1] = score[j]; j--; }
    cand[j + 1] = cm; score[j + 1] = cs;
  }
  for (const m of cand) {
    apply1(m); path.push(m);
    if (dfs1exact(rem1 - 1, d2, (m / 3) | 0, path)) return true;
    path.pop(); undo1(m);
    if (aborted) return false;
  }
  return false;
}

// Search for a solution of at most `depth` moves: for each phase-1 depth
// d1 (from the phase-1 lower bound up), phase 2 gets depth - d1 moves.
// Returns the move list, or null when none was found (proved impossible,
// or the node budget ran out).
function searchUpTo(start: Cubie, depth: number, budget: number): number[] | null {
  cur = toCoords(start);
  startCub = start;
  nodes = 0; nodeBudget = budget; aborted = false;
  p2Failed = new Set<number>();
  const p1min = prune1();
  for (let d1 = p1min; d1 <= depth; d1++) {
    const d2 = depth - d1;
    const path: number[] = [];
    if (dfs1exact(d1, d2, -1, path)) return path;
    if (aborted) return null;
  }
  return null;
}

// Budgets (node counts, deterministic). Tuned on the practice set:
// the phase-1 tree to depth 11 is up to ~1.2M nodes, so a shortening
// target needs ~1.5M to enumerate it fully; a first solution at depth
// 22 is found in ~0.7M.
const FIRST_BUDGET = 2000000;
const TARGET_BUDGET = 4000000;
const TOTAL_BUDGET = 20000000;

function solveCube(start: Cubie): number[] {
  let best: number[] | null = null;
  let spent = 0;
  // 1) A first solution at depth 22 (a two-phase solution is found
  // there in well under a million nodes); escalate only if that fails.
  for (const depth of [22, 24, 26]) {
    if (best || spent >= TOTAL_BUDGET) break;
    const b = Math.min(FIRST_BUDGET, TOTAL_BUDGET - spent);
    const r = searchUpTo(start, depth, b);
    spent += nodes;
    if (r) best = r;
  }
  if (!best) return [];
  // 2) Shorten, one move at a time, down to par territory (14).
  for (let target = best.length - 1; target >= 14; target--) {
    if (spent >= TOTAL_BUDGET) break;
    const b = Math.min(TARGET_BUDGET, TOTAL_BUDGET - spent);
    const r = searchUpTo(start, target, b);
    spent += nodes;
    if (r) { best = r; continue; }
    break; // proved impossible at this length, or budget out: stop.
  }
  return best;
}

// ---------- driver ----------
const I = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const O = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
for (const id of readdirSync(I).sort()) {
  const facelets = readFileSync(join(I, id, 'cube.txt'), 'utf8').trim();
  const moves = solveCube(parseFacelets(facelets));
  mkdirSync(join(O, id), { recursive: true });
  writeFileSync(join(O, id, 'solution.txt'), moves.map((m) => MOVE_NAME[m]).join(' ') + '\n');
}
