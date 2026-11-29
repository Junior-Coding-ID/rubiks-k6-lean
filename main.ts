// Rubik's Cube solver — pure 6-way two-phase Kociemba, single file, zero deps.
// Node 22 (erasable TypeScript only: no enums, no namespaces, no parameter
// properties). Deterministic by construction: the search is cut by counted
// work units only. This file never reads the wall clock, Math.random, the
// environment (except the two input/output directory overrides the starter
// also supports), or any file outside /bot, /input, /output and /tmp.
//
// Design (locked): facelet 54 -> cubie (cp/co/ep/eo); 6 starting orientations
// (3 axes x normal/inverse) built from 3D whole-cube rotations; phase 1
// (twist/flip/slice) IDA* into G1, phase 2 (corner perm / UD-edge perm /
// middle-edge perm) IDA* to solved; every candidate solution is replayed
// on the original cubie and checked facelet-by-facelet before it is
// written. All pruning/move tables are built at runtime (repo ships no
// tables, so the repo stays far under the 1 MiB cap).
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// ---------------------------------------------------------------- constants
export const FACES = 'URFDLB';

// The six basic clockwise face turns, as cubie permutations + orientation
// deltas. Convention (Kociemba/cubejs): applying a move M to a cube gives
// newCp[to] = oldCp[M.cp[to]], newCo[to] = (oldCo[M.cp[to]] + M.co[to]) % 3,
// and the same pattern for edges. Corners URF,UFL,ULB,UBR,DFR,DLF,DBL,DRB;
// edges UR,UF,UL,UB,DR,DF,DL,DB,FR,FL,BL,BR.
const B_CP = [
  [3, 0, 1, 2, 4, 5, 6, 7],
  [4, 1, 2, 0, 7, 5, 6, 3],
  [1, 5, 2, 3, 0, 4, 6, 7],
  [0, 1, 2, 3, 5, 6, 7, 4],
  [0, 2, 6, 3, 4, 1, 5, 7],
  [0, 1, 3, 7, 4, 5, 2, 6],
];
const B_CO = [
  [0, 0, 0, 0, 0, 0, 0, 0],
  [2, 0, 0, 1, 1, 0, 0, 2],
  [1, 2, 0, 0, 2, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 2, 0, 0, 2, 1, 0],
  [0, 0, 1, 2, 0, 0, 2, 1],
];
const B_EP = [
  [3, 0, 1, 2, 4, 5, 6, 7, 8, 9, 10, 11],
  [8, 1, 2, 3, 11, 5, 6, 7, 4, 9, 10, 0],
  [0, 9, 2, 3, 4, 8, 6, 7, 1, 5, 10, 11],
  [0, 1, 2, 3, 5, 6, 7, 4, 8, 9, 10, 11],
  [0, 1, 10, 3, 4, 5, 9, 7, 8, 2, 6, 11],
  [0, 1, 2, 11, 4, 5, 6, 10, 8, 9, 3, 7],
];
const B_EO = [
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 1, 0, 0, 0, 1, 0, 0, 1, 1, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  [0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 1, 1],
];

// Kociemba facelet order: faces U,R,F,D,L,B, nine facelets each, row by row
// as seen from outside with U up (F at the bottom of U's picture, F at the
// top of D's). CORNER_FACELET[i] lists the three facelet indices of corner
// slot i in the order of CORNER_COLOR[i]; EDGE_FACELET likewise.
const CORNER_FACELET = [
  [8, 9, 20], [6, 18, 38], [0, 36, 47], [2, 45, 11],
  [29, 26, 15], [27, 44, 24], [33, 53, 42], [35, 17, 51],
];
const EDGE_FACELET = [
  [5, 10], [7, 19], [3, 37], [1, 46],
  [32, 16], [28, 25], [30, 43], [34, 52],
  [23, 12], [21, 41], [50, 39], [48, 14],
];
const CORNER_COLOR = ['URF', 'UFL', 'ULB', 'UBR', 'DFR', 'DLF', 'DBL', 'DRB'];
const EDGE_COLOR = ['UR', 'UF', 'UL', 'UB', 'DR', 'DF', 'DL', 'DB', 'FR', 'FL', 'BL', 'BR'];

// 18 moves: m = face*3 + power, face in U,R,F,D,L,B order, power 0 = quarter
// turn clockwise, 1 = half turn, 2 = counter-clockwise quarter turn.
export function moveName(m: number): string {
  return FACES[(m / 3) | 0] + ['', '2', "'"][m % 3];
}
export function parseMoveToken(tok: string): number {
  const mm = /^([URFDLB])([2']?)$/.exec(tok);
  if (mm === null) return -1;
  return FACES.indexOf(mm[1]) * 3 + (mm[2] === '' ? 0 : mm[2] === '2' ? 1 : 2);
}

// ------------------------------------------------------- 18-move cubie tables
// Compose two cubie moves P then Q: (P∘Q).cp[to] = P.cp[Q.cp[to]],
// (P∘Q).co[to] = (P.co[Q.cp[to]] + Q.co[to]) % 3, same shape for edges.
function composeMove(pCp: number[], pCo: number[], pEp: number[], pEo: number[],
    qCp: number[], qCo: number[], qEp: number[], qEo: number[]): number[][] {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  for (let to = 0; to < 8; to++) {
    const f = qCp[to];
    cp[to] = pCp[f];
    co[to] = (pCo[f] + qCo[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const f = qEp[to];
    ep[to] = pEp[f];
    eo[to] = (pEo[f] + qEo[to]) % 2;
  }
  return [cp, co, ep, eo];
}

const CP18: number[][] = [];
const CO18: number[][] = [];
const EP18: number[][] = [];
const EO18: number[][] = [];
for (let f = 0; f < 6; f++) {
  // power 0: the basic turn once; power 1: twice; power 2: three times.
  let cur = [B_CP[f], B_CO[f], B_EP[f], B_EO[f]];
  for (let p = 0; p < 3; p++) {
    CP18.push(cur[0]);
    CO18.push(cur[1]);
    EP18.push(cur[2]);
    EO18.push(cur[3]);
    cur = composeMove(cur[0], cur[1], cur[2], cur[3], B_CP[f], B_CO[f], B_EP[f], B_EO[f]);
  }
}

// ------------------------------------------------------------------- cubie
export type Cubie = { cp: number[]; co: number[]; ep: number[]; eo: number[] };

export function solvedCubie(): Cubie {
  return {
    cp: [0, 1, 2, 3, 4, 5, 6, 7],
    co: [0, 0, 0, 0, 0, 0, 0, 0],
    ep: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11],
    eo: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
  };
}

export function cloneCubie(c: Cubie): Cubie {
  return { cp: c.cp.slice(), co: c.co.slice(), ep: c.ep.slice(), eo: c.eo.slice() };
}

export function isSolvedCubie(c: Cubie): boolean {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}

// Apply one of the 18 moves to a cubie state, in place.
export function applyMove18(c: Cubie, m: number): void {
  const cp = new Array(8);
  const co = new Array(8);
  const ep = new Array(12);
  const eo = new Array(12);
  const CP = CP18[m];
  const CO = CO18[m];
  const EP = EP18[m];
  const EO = EO18[m];
  for (let to = 0; to < 8; to++) {
    const from = CP[to];
    cp[to] = c.cp[from];
    co[to] = (c.co[from] + CO[to]) % 3;
  }
  for (let to = 0; to < 12; to++) {
    const from = EP[to];
    ep[to] = c.ep[from];
    eo[to] = (c.eo[from] + EO[to]) % 2;
  }
  for (let i = 0; i < 8; i++) { c.cp[i] = cp[i]; c.co[i] = co[i]; }
  for (let i = 0; i < 12; i++) { c.ep[i] = ep[i]; c.eo[i] = eo[i]; }
}

export function applyMoves(c: Cubie, moves: number[]): void {
  for (let k = 0; k < moves.length; k++) applyMove18(c, moves[k]);
}

// Facelet string -> cubie. The orientation of a corner is the slot index of
// its U/D coloured facelet; an edge is flipped when its colours appear in
// swapped order. A round-trip back to facelets must reproduce the input,
// which also rejects parity-impossible strings.
export function faceletsToCubie(s: string): Cubie | null {
  if (typeof s !== 'string' || s.length !== 54) return null;
  for (let i = 0; i < 6; i++) if (s[9 * i + 4] !== FACES[i]) return null;
  const c = solvedCubie();
  const seenC = new Array(8).fill(false);
  for (let i = 0; i < 8; i++) {
    let ori = 0;
    while (ori < 3 && s[CORNER_FACELET[i][ori]] !== 'U' && s[CORNER_FACELET[i][ori]] !== 'D') ori++;
    if (ori === 3) return null;
    const c0 = s[CORNER_FACELET[i][ori]];
    const c1 = s[CORNER_FACELET[i][(ori + 1) % 3]];
    const c2 = s[CORNER_FACELET[i][(ori + 2) % 3]];
    let j = -1;
    for (let k = 0; k < 8; k++) {
      if (CORNER_COLOR[k][0] === c0 && CORNER_COLOR[k][1] === c1 && CORNER_COLOR[k][2] === c2) { j = k; break; }
    }
    if (j < 0 || seenC[j]) return null;
    seenC[j] = true;
    c.cp[i] = j;
    c.co[i] = ori;
  }
  const seenE = new Array(12).fill(false);
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]];
    const b = s[EDGE_FACELET[i][1]];
    let j = -1;
    let o = 0;
    for (let k = 0; k < 12; k++) {
      if (EDGE_COLOR[k][0] === a && EDGE_COLOR[k][1] === b) { j = k; o = 0; break; }
    }
    if (j < 0) {
      for (let k = 0; k < 12; k++) {
        if (EDGE_COLOR[k][0] === b && EDGE_COLOR[k][1] === a) { j = k; o = 1; break; }
      }
    }
    if (j < 0 || seenE[j]) return null;
    seenE[j] = true;
    c.ep[i] = j;
    c.eo[i] = o;
  }
  if (cubieToFacelets(c) !== s) return null;
  return c;
}

export function cubieToFacelets(c: Cubie): string {
  const out = new Array(54);
  for (let i = 0; i < 6; i++) out[9 * i + 4] = FACES[i];
  for (let i = 0; i < 8; i++) {
    for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLOR[c.cp[i]][n];
  }
  for (let i = 0; i < 12; i++) {
    for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLOR[c.ep[i]][n];
  }
  return out.join('');
}

// ------------------------------------------------- whole-cube rotations (6x)
// A facelet is located by its face's outward normal plus the face's "up"
// (row 0 direction) and "right" (column direction) vectors:
//   U: up -> B, right -> R ; R: up -> U, right -> B ; F: up -> U, right -> R
//   D: up -> F, right -> R ; L: up -> U, right -> F ; B: up -> U, right -> L
// A rotation matrix moves every sticker (position, normal); the permuted
// facelet string is rebuilt from the moved stickers, so no hand-written
// rotation table is needed and every rotation is exact by construction.
const FACE_NORMAL = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
const FACE_UP = [[0, 0, -1], [0, 1, 0], [0, 1, 0], [0, 0, 1], [0, 1, 0], [0, 1, 0]];
const FACE_RIGHT = [[1, 0, 0], [0, 0, -1], [1, 0, 0], [1, 0, 0], [0, 0, 1], [-1, 0, 0]];

function matVec(m: number[], v: number[]): number[] {
  return [
    m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
    m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
    m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
  ];
}
function vecDot(a: number[], b: number[]): number {
  return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

// The six rotations, one per choice of which original face becomes U:
// identity (U), Rx^-1 (F), Rx^2 (D), Rx (B), Rz (R), Rz^-1 (L).
// Rx is +90 deg about the R axis (U->F, F->D, D->B, B->U); Rz is +90 deg
// about the F axis (R->U, U->L, L->D, D->R). Matrices map old -> new vectors.
const ROT_MATS = [
  [1, 0, 0, 0, 1, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 1, 0, -1, 0],
  [1, 0, 0, 0, -1, 0, 0, 0, -1],
  [1, 0, 0, 0, 0, -1, 0, 1, 0],
  [0, -1, 0, 1, 0, 0, 0, 0, 1],
  [0, 1, 0, -1, 0, 0, 0, 0, 1],
];

function faceletPermFor(mat: number[]): number[] {
  const perm = new Array(54);
  for (let f = 0; f < 6; f++) {
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        const i = f * 9 + r * 3 + c;
        const n = FACE_NORMAL[f];
        const up = FACE_UP[f];
        const rt = FACE_RIGHT[f];
        const pos = [
          n[0] + up[0] * (1 - r) + rt[0] * (c - 1),
          n[1] + up[1] * (1 - r) + rt[1] * (c - 1),
          n[2] + up[2] * (1 - r) + rt[2] * (c - 1),
        ];
        const np = matVec(mat, pos);
        const nn = matVec(mat, n);
        let f2 = -1;
        for (let g = 0; g < 6; g++) {
          if (FACE_NORMAL[g][0] === nn[0] && FACE_NORMAL[g][1] === nn[1] && FACE_NORMAL[g][2] === nn[2]) { f2 = g; break; }
        }
        const rel = [np[0] - FACE_NORMAL[f2][0], np[1] - FACE_NORMAL[f2][1], np[2] - FACE_NORMAL[f2][2]];
        const r2 = 1 - vecDot(rel, FACE_UP[f2]);
        const c2 = 1 + vecDot(rel, FACE_RIGHT[f2]);
        perm[f2 * 9 + r2 * 3 + c2] = i;
      }
    }
  }
  return perm;
}

// ROT_PERM[o][newIdx] = oldIdx. ROT_ORIG_FACE[o][f'] = the original face
// whose stickers now sit on face f' of the rotated cube, so a move turning
// face f' of the rotated cube is the move turning ROT_ORIG_FACE[o][f'] of
// the original cube, with the same power.
export const ROT_PERM: number[][] = ROT_MATS.map(faceletPermFor);
export const ROT_ORIG_FACE: number[][] = ROT_PERM.map((perm) => {
  const faces = new Array(6);
  for (let f = 0; f < 6; f++) faces[f] = (perm[f * 9 + 4] / 9) | 0;
  return faces;
});

export function rotateFacelets(s: string, o: number): string {
  const perm = ROT_PERM[o];
  let out = '';
  for (let i = 0; i < 54; i++) out += s[perm[i]];
  return out;
}

// ROT_FACE[o][f] = the face f moves to under rotation o (its image face).
export const ROT_FACE: number[][] = ROT_PERM.map((perm) => {
  const inv = new Array(54);
  for (let i = 0; i < 54; i++) inv[perm[i]] = i;
  const faces = new Array(6);
  for (let f = 0; f < 6; f++) faces[f] = (inv[f * 9 + 4] / 9) | 0;
  return faces;
});

// Reorient a cube: rotate it in space by o, then rename the colours so the
// centres match their positions again. The result is a valid facelet string
// naming the same physical cube with a different face as U. (A bare spatial
// rotation alone permutes the centres, so it is not a valid facelet string.)
export function reorientFacelets(s: string, o: number): string {
  const perm = ROT_PERM[o];
  const rf = ROT_FACE[o];
  let out = '';
  for (let i = 0; i < 54; i++) out += FACES[rf[FACES.indexOf(s[perm[i]])]];
  return out;
}

// Translate a solution found on the rotated cube (orientation o) back to
// moves on the original cube.
export function unrotateMoves(moves: number[], o: number): number[] {
  const faces = ROT_ORIG_FACE[o];
  const out = new Array(moves.length);
  for (let k = 0; k < moves.length; k++) {
    out[k] = faces[(moves[k] / 3) | 0] * 3 + (moves[k] % 3);
  }
  return out;
}

// ------------------------------------------------------------ solver (stage 3)
// Coordinates. twist = base-3 number of co[0..6] (0..2186); flip = base-2
// number of eo[0..10] (0..2047); slice = combinadic rank of the four middle
// edges' positions among the 12 edge slots (0..494); cp = factorial rank of
// the corner permutation (0..40319); epU = factorial rank of the eight UD
// edges' permutation (0..40319, meaningful in G1); epM = factorial rank of
// the four middle edges' permutation (0..23, meaningful in G1).
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const CNK: number[][] = [];
for (let n = 0; n <= 12; n++) {
  const row = new Array(13).fill(0);
  row[0] = 1;
  for (let k = 1; k <= n; k++) row[k] = CNK[n - 1][k - 1] + CNK[n - 1][k];
  CNK.push(row);
}

export function twistOf(co: number[]): number {
  let t = 0;
  for (let i = 0; i < 7; i++) t = t * 3 + co[i];
  return t;
}
function twistToCoInto(t: number, out: number[]): void {
  let s = 0;
  for (let i = 6; i >= 0; i--) { out[i] = t % 3; s += out[i]; t = (t / 3) | 0; }
  out[7] = (3 - (s % 3)) % 3;
}
export function flipOf(eo: number[]): number {
  let f = 0;
  for (let i = 0; i < 11; i++) f = f * 2 + eo[i];
  return f;
}
function flipToEoInto(f: number, out: number[]): void {
  let s = 0;
  for (let i = 10; i >= 0; i--) { out[i] = f % 2; s += out[i]; f = (f / 2) | 0; }
  out[11] = s % 2;
}
export function sliceOf(ep: number[]): number {
  // Combinadic rank of the four middle edges' positions, flipped so the
  // solved state (middle edges in slots 8..11, raw rank 494) is 0: every
  // coordinate's solved value is then 0, which is what the pruning BFS
  // (origin (0,0)) and the phase-1 target (tw, fl, sl) = (0, 0, 0) assume.
  let idx = 0;
  let k = 0;
  for (let pos = 0; pos < 12; pos++) {
    if (ep[pos] >= 8) { idx += CNK[pos][k + 1]; k++; }
  }
  return 494 - idx;
}
function sliceToIsMidInto(slice: number, out: boolean[]): void {
  for (let i = 0; i < 12; i++) out[i] = false;
  let rem = 494 - slice;
  for (let j = 3; j >= 0; j--) {
    let p = j;
    while (p + 1 <= 11 && CNK[p + 1][j + 1] <= rem) p++;
    out[p] = true;
    rem -= CNK[p][j + 1];
  }
}
export function permIndex8(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < 8; i++) {
    let c = 0;
    for (let j = i + 1; j < 8; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[7 - i];
  }
  return idx;
}
function permFromIndex8Into(idx: number, out: number[]): void {
  const used = [false, false, false, false, false, false, false, false];
  for (let i = 0; i < 8; i++) {
    const f = FACT[7 - i];
    let q = (idx / f) | 0;
    idx -= q * f;
    let v = -1;
    for (let k = 0; k < 8; k++) {
      if (!used[k]) { if (q === 0) { v = k; break; } q--; }
    }
    out[i] = v;
    used[v] = true;
  }
}
export function permIndex4(p: number[]): number {
  let idx = 0;
  for (let i = 0; i < 4; i++) {
    let c = 0;
    for (let j = i + 1; j < 4; j++) if (p[j] < p[i]) c++;
    idx += c * FACT[3 - i];
  }
  return idx;
}
function permFromIndex4Into(idx: number, out: number[]): void {
  const used = [false, false, false, false];
  for (let i = 0; i < 4; i++) {
    const f = FACT[3 - i];
    let q = (idx / f) | 0;
    idx -= q * f;
    let v = -1;
    for (let k = 0; k < 4; k++) {
      if (!used[k]) { if (q === 0) { v = k; break; } q--; }
    }
    out[i] = v;
    used[v] = true;
  }
}

// Phase-2 moves: the ten moves of the subgroup H = <U,D,R2,L2,F2,B2>,
// as indices into the 18-move tables.
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 13, 7, 16];
// Opposite face of each face (U<->D, R<->L, F<->B), for the canonical
// ordering prune: after a move on face f, a move on the opposite face is
// only allowed in the lower-face-first direction, because opposite-face
// moves commute, so every solution has a canonical form obeying this.
const OPP_FACE = [3, 4, 5, 0, 1, 2];

let TWIST_MOVE: Uint16Array;
let FLIP_MOVE: Uint16Array;
let SLICE_MOVE: Uint16Array;
let CP_MOVE: Uint16Array;
let EPUD_MOVE: Uint16Array;
let EPM_MOVE: Uint16Array;
let SLICE_TWIST_PRUN: Int8Array;
let SLICE_FLIP_PRUN: Int8Array;
let TWIST_FLIP_PRUN: Int8Array;
let MCPERM_PRUN: Int8Array;
let MEPERM_PRUN: Int8Array;
let TABLES_READY = false;

// Scratch arrays reused while building move tables (single-threaded).
const SC_CO = new Array(8);
const SC_CO2 = new Array(8);
const SC_EO = new Array(12);
const SC_EO2 = new Array(12);
const SC_CP = new Array(8);
const SC_CP2 = new Array(8);
const SC_EP = new Array(12);
const SC_MID: boolean[] = new Array(12);

function buildMoveTables(): void {
  TWIST_MOVE = new Uint16Array(2187 * 18);
  for (let t = 0; t < 2187; t++) {
    twistToCoInto(t, SC_CO);
    for (let m = 0; m < 18; m++) {
      const CP = CP18[m];
      const CO = CO18[m];
      for (let to = 0; to < 8; to++) SC_CO2[to] = (SC_CO[CP[to]] + CO[to]) % 3;
      TWIST_MOVE[t * 18 + m] = twistOf(SC_CO2);
    }
  }
  FLIP_MOVE = new Uint16Array(2048 * 18);
  for (let f = 0; f < 2048; f++) {
    flipToEoInto(f, SC_EO);
    for (let m = 0; m < 18; m++) {
      const EP = EP18[m];
      const EO = EO18[m];
      for (let to = 0; to < 12; to++) SC_EO2[to] = (SC_EO[EP[to]] + EO[to]) % 2;
      FLIP_MOVE[f * 18 + m] = flipOf(SC_EO2);
    }
  }
  SLICE_MOVE = new Uint16Array(495 * 18);
  for (let s = 0; s < 495; s++) {
    sliceToIsMidInto(s, SC_MID);
    for (let m = 0; m < 18; m++) {
      const EP = EP18[m];
      let idx = 0;
      let k = 0;
      for (let to = 0; to < 12; to++) {
        if (SC_MID[EP[to]]) { idx += CNK[to][k + 1]; k++; }
      }
      SLICE_MOVE[s * 18 + m] = 494 - idx;
    }
  }
  CP_MOVE = new Uint16Array(40320 * 10);
  EPUD_MOVE = new Uint16Array(40320 * 10);
  EPM_MOVE = new Uint16Array(24 * 10);
  for (let i = 0; i < 40320; i++) {
    permFromIndex8Into(i, SC_CP);
    for (let pm = 0; pm < 10; pm++) {
      const m = P2_MOVES[pm];
      const CP = CP18[m];
      for (let to = 0; to < 8; to++) SC_CP2[to] = SC_CP[CP[to]];
      CP_MOVE[i * 10 + pm] = permIndex8(SC_CP2);
    }
  }
  buildEpudMove();
  for (let i = 0; i < 24; i++) {
    permFromIndex4Into(i, SC_CP);
    for (let pm = 0; pm < 10; pm++) {
      const m = P2_MOVES[pm];
      const EP = EP18[m];
      const out = new Array(4);
      // new middle permutation: newEp[8+t] = oldEp[EP[8+t]], and the slot
      // EP[8+t] is a middle slot, so its old perm index is EP[8+t] - 8.
      for (let t = 0; t < 4; t++) out[t] = SC_CP[EP[8 + t] - 8];
      EPM_MOVE[i * 10 + pm] = permIndex4(out);
    }
  }
}

// Correct UD-edge move table: decode the 8-edge permutation, apply the
// move's edge permutation restricted to the UD slots, re-encode. (Phase-2
// moves keep UD edges inside the UD slots, so EP[m][to] < 8 for to < 8.)
function buildEpudMove(): void {
  const src = new Array(8);
  const dst = new Array(8);
  for (let i = 0; i < 40320; i++) {
    permFromIndex8Into(i, src);
    for (let pm = 0; pm < 10; pm++) {
      const m = P2_MOVES[pm];
      const EP = EP18[m];
      for (let to = 0; to < 8; to++) dst[to] = src[EP[to]];
      EPUD_MOVE[i * 10 + pm] = permIndex8(dst);
    }
  }
}

// Breadth-first pruning table over a pair of coordinates: state = a*sizeB+b,
// transitions from the two move tables. Values are exact distances from the
// solved pair (0,0); -1 would mean unreachable (never happens here).
function bfsPrun(sizeA: number, sizeB: number, moveA: Uint16Array, moveB: Uint16Array, nMoves: number): Int8Array {
  const total = sizeA * sizeB;
  const prun = new Int8Array(total);
  prun.fill(-1);
  const queue = new Int32Array(total);
  prun[0] = 0;
  queue[0] = 0;
  let head = 0;
  let tail = 1;
  let depth = 0;
  while (head < tail) {
    const levelEnd = tail;
    while (head < levelEnd) {
      const s = queue[head++];
      const a = (s / sizeB) | 0;
      const b = s % sizeB;
      const baseA = a * nMoves;
      const baseB = b * nMoves;
      for (let m = 0; m < nMoves; m++) {
        const ns = moveA[baseA + m] * sizeB + moveB[baseB + m];
        if (prun[ns] < 0) { prun[ns] = depth + 1; queue[tail++] = ns; }
      }
    }
    depth++;
  }
  return prun;
}

export function initTables(): void {
  if (TABLES_READY) return;
  buildMoveTables();
  SLICE_TWIST_PRUN = bfsPrun(495, 2187, SLICE_MOVE, TWIST_MOVE, 18);
  SLICE_FLIP_PRUN = bfsPrun(495, 2048, SLICE_MOVE, FLIP_MOVE, 18);
  TWIST_FLIP_PRUN = bfsPrun(2187, 2048, TWIST_MOVE, FLIP_MOVE, 18);
  MCPERM_PRUN = bfsPrun(40320, 24, CP_MOVE, EPM_MOVE, 10);
  MEPERM_PRUN = bfsPrun(40320, 24, EPUD_MOVE, EPM_MOVE, 10);
  TABLES_READY = true;
}

export function tablesReady(): boolean {
  return TABLES_READY;
}

// Max value stored in a pruning table (for diagnostics / tests).
export function prunMax(prun: Int8Array): number {
  let mx = 0;
  for (let i = 0; i < prun.length; i++) if (prun[i] > mx) mx = prun[i];
  return mx;
}
export function getPrunTables(): { sliceTwist: Int8Array; sliceFlip: Int8Array; twistFlip: Int8Array; mcPerm: Int8Array; mePerm: Int8Array } {
  return {
    sliceTwist: SLICE_TWIST_PRUN,
    sliceFlip: SLICE_FLIP_PRUN,
    twistFlip: TWIST_FLIP_PRUN,
    mcPerm: MCPERM_PRUN,
    mePerm: MEPERM_PRUN,
  };
}
export function getMoveTables(): { twist: Uint16Array; flip: Uint16Array; slice: Uint16Array; cp: Uint16Array; epUd: Uint16Array; epM: Uint16Array } {
  return { twist: TWIST_MOVE, flip: FLIP_MOVE, slice: SLICE_MOVE, cp: CP_MOVE, epUd: EPUD_MOVE, epM: EPM_MOVE };
}

// Work accounting: one unit per search node visited, plus a flat charge
// when a phase-1 solution reaches G1 and phase 2 is attempted. The global
// budget is split per cube as remaining/(cubes left); no clock is ever read.
const GLOBAL_WORK_BUDGET = 300000000;
const COST_G1_HIT = 12;
const ANCHOR_MAX_TOTAL = 24;
const DESPERATE_MAX_TOTAL = 30;
const MAX_D1 = 12;
const MAX_D2 = 18;

const S = {
  work: 0,
  limit: 0,
  aborted: false,
  bestLen: 999,
  bestMoves: null as number[] | null,
  trimmed15: false,
};

export function getWorkUnits(): number {
  return S.work;
}
export function getGlobalWorkBudget(): number {
  return GLOBAL_WORK_BUDGET;
}
export function resetWork(): void {
  S.work = 0;
}
export function getBestLen(): number {
  return S.bestLen;
}
// Test hook: set the absolute work limit for direct calls to the search
// functions from local tests. main() never uses this; solveCube sets the
// limit itself from the per-cube budget.
export function setWorkLimit(limit: number): void {
  S.limit = limit;
  S.aborted = false;
}

// ------------------------------------------------------- IDA* phase 1
// Enumerate phase-1 solutions of exactly maxD moves from (tw, fl, sl).
// The callback gets a copy of each solution path; returning false stops
// the enumeration. Returns false when the search was aborted by budget.
export function phase1Enumerate(tw: number, fl: number, sl: number, maxD: number,
    cb: (path: number[]) => boolean): boolean {
  const path = new Array(maxD);
  return p1Rec(tw, fl, sl, 0, maxD, -1, path, cb);
}

function p1Rec(tw: number, fl: number, sl: number, depth: number, maxD: number,
    lastFace: number, path: number[], cb: (path: number[]) => boolean): boolean {
  if (S.work >= S.limit) { S.aborted = true; return false; }
  S.work++;
  if (depth === maxD) {
    if (tw === 0 && fl === 0 && sl === 0) return cb(path.slice());
    return true;
  }
  let h = SLICE_TWIST_PRUN[sl * 2187 + tw];
  const hF = SLICE_FLIP_PRUN[sl * 2048 + fl];
  if (hF > h) h = hF;
  const hT = TWIST_FLIP_PRUN[tw * 2048 + fl];
  if (hT > h) h = hT;
  if (depth + h > maxD) return true;
  const baseT = tw * 18;
  const baseF = fl * 18;
  const baseS = sl * 18;
  for (let m = 0; m < 18; m++) {
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (face === OPP_FACE[lastFace] && face < lastFace) continue;
    path[depth] = m;
    if (!p1Rec(TWIST_MOVE[baseT + m], FLIP_MOVE[baseF + m], SLICE_MOVE[baseS + m],
        depth + 1, maxD, face, path, cb)) return false;
  }
  return true;
}

// ------------------------------------------------------- IDA* phase 2
// Find one phase-2 solution of length at most maxD (the caller raises maxD
// from the heuristic upward, so the first success is the shortest for this
// G1 state). path is filled with the solution; returns its length, or -1.
function phase2Search(cp: number, epU: number, epM: number, maxD: number, path: number[]): number {
  const found = p2Rec(cp, epU, epM, 0, maxD, -1, path);
  return found;
}

function p2Rec(cp: number, epU: number, epM: number, depth: number, maxD: number,
    lastFace: number, path: number[]): number {
  if (S.work >= S.limit) { S.aborted = true; return -1; }
  S.work++;
  if (cp === 0 && epU === 0 && epM === 0) return depth;
  if (depth === maxD) return -1;
  let h = MCPERM_PRUN[cp * 24 + epM];
  const hE = MEPERM_PRUN[epU * 24 + epM];
  if (hE > h) h = hE;
  if (depth + h > maxD) return -1;
  const baseC = cp * 10;
  const baseU = epU * 10;
  const baseM = epM * 10;
  for (let pm = 0; pm < 10; pm++) {
    const m = P2_MOVES[pm];
    const face = (m / 3) | 0;
    if (face === lastFace) continue;
    if (face === OPP_FACE[lastFace] && face < lastFace) continue;
    path[depth] = m;
    const r = p2Rec(CP_MOVE[baseC + pm], EPUD_MOVE[baseU + pm], EPM_MOVE[baseM + pm],
      depth + 1, maxD, face, path);
    if (r >= 0) return r;
    if (S.aborted) return -1;
  }
  return -1;
}

// Try to finish a phase-1 solution with phase 2, searching d2 from the
// heuristic upward to d2cap. Returns the phase-2 moves, or null.
export function tryPhase2(oriCubie: Cubie, p1: number[], d2cap: number): number[] | null {
  S.work += COST_G1_HIT;
  if (S.work >= S.limit) { S.aborted = true; return null; }
  const g1 = cloneCubie(oriCubie);
  applyMoves(g1, p1);
  const cp = permIndex8(g1.cp);
  const epU = permIndex8(g1.ep.slice(0, 8));
  const epM = permIndex4([g1.ep[8] - 8, g1.ep[9] - 8, g1.ep[10] - 8, g1.ep[11] - 8]);
  let h2 = MCPERM_PRUN[cp * 24 + epM];
  const hE = MEPERM_PRUN[epU * 24 + epM];
  if (hE > h2) h2 = hE;
  const path = new Array(MAX_D2);
  for (let d2 = h2; d2 <= d2cap; d2++) {
    if (S.aborted) return null;
    const len = phase2Search(cp, epU, epM, d2, path);
    if (len >= 0) return path.slice(0, len);
    if (S.aborted) return null;
  }
  return null;
}

function setBest(orientedMoves: number[], o: number): void {
  const moves = unrotateMoves(orientedMoves, o);
  if (moves.length >= S.bestLen) return;
  S.bestLen = moves.length;
  S.bestMoves = moves;
  // Early stop rule: a 15 only gets 15% of the cube's remaining budget.
  if (S.bestLen === 15 && !S.trimmed15) {
    S.trimmed15 = true;
    const remaining = S.limit - S.work;
    if (remaining > 0) S.limit = S.work + Math.floor(remaining * 0.15);
  }
}

// Phase-2 heuristic of the G1 state a phase-1 solution leads to: apply the
// path to the oriented cube and read the phase-2 pruning tables. Cheap
// (a dozen cubie moves + two lookups), so it can rank hundreds of phase-1
// solutions before any expensive phase-2 search is spent on one.
function g1Heuristic(oriCubie: Cubie, p1: number[]): number {
  const g1 = cloneCubie(oriCubie);
  applyMoves(g1, p1);
  const cp = permIndex8(g1.cp);
  const epU = permIndex8(g1.ep.slice(0, 8));
  const epM = permIndex4([g1.ep[8] - 8, g1.ep[9] - 8, g1.ep[10] - 8, g1.ep[11] - 8]);
  let h2 = MCPERM_PRUN[cp * 24 + epM];
  const hE = MEPERM_PRUN[epU * 24 + epM];
  if (hE > h2) h2 = hE;
  return h2;
}

// How many phase-1 solutions to collect per (orientation, depth) for
// ranking, and how many of the best-ranked get a phase-2 search.
const KMAX_P1 = 400;
const CAND_MAX = 20;

function comparePaths(a: number[], b: number[]): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] !== b[i]) return a[i] - b[i];
  }
  return a.length - b.length;
}

// ------------------------------------------------------------- solveCube
export function solveCube(cube: Cubie, cubeWorkBudget: number): number[] | null {
  initTables();
  const facelets = cubieToFacelets(cube);
  // The six orientations, best (lowest root phase-1 heuristic) first.
  const oris: { o: number; cubie: Cubie; tw: number; fl: number; sl: number; h1: number }[] = [];
  for (let o = 0; o < 6; o++) {
    const oc = faceletsToCubie(reorientFacelets(facelets, o));
    if (oc === null) continue; // cannot happen for a valid cube
    const tw = twistOf(oc.co);
    const fl = flipOf(oc.eo);
    const sl = sliceOf(oc.ep);
    let h1 = SLICE_TWIST_PRUN[sl * 2187 + tw];
    const hF = SLICE_FLIP_PRUN[sl * 2048 + fl];
    if (hF > h1) h1 = hF;
    const hT = TWIST_FLIP_PRUN[tw * 2048 + fl];
    if (hT > h1) h1 = hT;
    oris.push({ o, cubie: oc, tw, fl, sl, h1 });
  }
  oris.sort((a, b) => a.h1 - b.h1);
  S.bestLen = 999;
  S.bestMoves = null;
  S.aborted = false;
  S.trimmed15 = false;
  S.limit = S.work + cubeWorkBudget;

  // Phase A — anchor: first orientation(s), first phase-1 solution at the
  // smallest depth, phase 2 up to ANCHOR_MAX_TOTAL. Almost always yields a
  // valid solution immediately; everything after only improves it.
  const triedAnchor = new Set<string>();
  for (let oi = 0; oi < oris.length && S.bestMoves === null && !S.aborted; oi++) {
    const ori = oris[oi];
    for (let d1 = ori.h1; d1 <= MAX_D1 && S.bestMoves === null && !S.aborted; d1++) {
      let found: number[] | null = null;
      phase1Enumerate(ori.tw, ori.fl, ori.sl, d1, (path) => {
        found = path;
        return false;
      });
      if (found !== null) {
        triedAnchor.add(found.join(','));
        const p2 = tryPhase2(ori.cubie, found, Math.min(MAX_D2, ANCHOR_MAX_TOTAL - d1));
        if (p2 !== null) setBest(found.concat(p2), ori.o);
      }
    }
  }

  // Phase B — improve: all orientations, increasing d1. At each depth,
  // collect up to KMAX_P1 phase-1 solutions, rank them by their phase-2
  // heuristic (d1 + h2), and spend the expensive phase-2 search only on
  // the CAND_MAX most promising. Ranked selection beats taking the first
  // few solutions in fixed move order, which all share long prefixes.
  for (let oi = 0; oi < oris.length && !S.aborted; oi++) {
    const ori = oris[oi];
    for (let d1 = ori.h1; d1 <= MAX_D1 && !S.aborted; d1++) {
      if (d1 >= S.bestLen) break;
      if (S.bestLen <= 14) break;
      const cands: { p1: number[]; h2: number }[] = [];
      phase1Enumerate(ori.tw, ori.fl, ori.sl, d1, (path) => {
        if (S.bestLen <= 14) return false;
        if (triedAnchor.has(path.join(','))) return true;
        const h2 = g1Heuristic(ori.cubie, path);
        if (d1 + h2 < S.bestLen) cands.push({ p1: path, h2 });
        return cands.length < KMAX_P1 && !S.aborted;
      });
      cands.sort((a, b) => (a.h2 - b.h2) || comparePaths(a.p1, b.p1));
      const take = Math.min(CAND_MAX, cands.length);
      for (let k = 0; k < take; k++) {
        if (S.bestLen <= 14 || S.aborted) break;
        const d2cap = Math.min(MAX_D2, S.bestLen - 1 - d1);
        if (d2cap < 0) break;
        const p2 = tryPhase2(ori.cubie, cands[k].p1, d2cap);
        if (p2 !== null) {
          setBest(cands[k].p1.concat(p2), ori.o);
          if (S.bestLen <= 14) break;
        }
      }
    }
    if (S.bestLen <= 14) break;
  }

  // Phase C — desperate: only when nothing was found at all. Spend a bounded
  // slice of extra work, allow total up to 30 and d1 up to 13, first-solution
  // mode, so a valid answer is still produced instead of an empty file.
  if (S.bestMoves === null) {
    S.aborted = false;
    S.limit = S.work + 10000000;
    for (let oi = 0; oi < oris.length && S.bestMoves === null && !S.aborted; oi++) {
      const ori = oris[oi];
      for (let d1 = ori.h1; d1 <= MAX_D1 + 1 && S.bestMoves === null && !S.aborted; d1++) {
        let found: number[] | null = null;
        phase1Enumerate(ori.tw, ori.fl, ori.sl, d1, (path) => {
          found = path;
          return false;
        });
        if (found !== null) {
          const p2 = tryPhase2(ori.cubie, found, Math.min(MAX_D2, DESPERATE_MAX_TOTAL - d1));
          if (p2 !== null) setBest(found.concat(p2), ori.o);
        }
      }
    }
  }
  return S.bestMoves;
}

// --------------------------------------------------------------------- main
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';

function solveOne(id: string, cubeWorkBudget: number): void {
  let moves: number[] | null = null;
  const workBefore = S.work;
  try {
    const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
    const cube = faceletsToCubie(text);
    if (cube !== null) {
      const found = solveCube(cube, cubeWorkBudget);
      if (found !== null) {
        // Replay gate: never write a solution that does not solve the cube.
        const check = cloneCubie(cube);
        applyMoves(check, found);
        if (isSolvedCubie(check)) moves = found;
      }
    }
  } catch (_e) {
    moves = null;
  }
  if (process.env.RUBIKS_DEBUG) {
    console.error(`[${id}] moves=${moves === null ? 'NONE' : moves.length} work=${S.work - workBefore}`);
  }
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), (moves ?? []).map(moveName).join(' ') + '\n');
}

function main(): void {
  const ids = readdirSync(INPUT_DIR, { withFileTypes: true })
    .filter((e) => e.isDirectory())
    .map((e) => e.name)
    .sort();
  initTables();
  for (let i = 0; i < ids.length; i++) {
    // Deterministic split: each cube gets an equal share of what is left.
    const remaining = GLOBAL_WORK_BUDGET - S.work;
    const budget = Math.max(1000000, Math.floor(remaining / (ids.length - i)));
    solveOne(ids[i], budget);
  }
}

const isMain = process.argv[1] != null &&
  import.meta.url === pathToFileURL(process.argv[1]).href;
if (isMain) main();
