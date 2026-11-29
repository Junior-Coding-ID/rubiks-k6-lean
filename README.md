# Rubik's Cube Solver — 6-Way Two-Phase Kociemba

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) [![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Junior-Coding-ID/rubiks-k6-lean/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129) [![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/Junior-Coding-ID/rubiks-k6-lean/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

Pure two-phase Kociemba solver in a single `main.ts` (Node 22, zero
dependencies, no tables shipped in the repo). Solves a set of 10 cubes in
one run, deterministically: the search is cut by counted work units only,
never by the wall clock, so two runs are byte-identical.

## How it works

- **Representation:** 54 facelets → cubie `(cp/co/ep/eo)`.
- **6 orientations:** the cube is reoriented (whole-cube rotation + colour
  relabel, built from 3D geometry) so each of the 3 axes, normal and
  inverse, can serve as the U/D axis; orientations are tried best-first
  by their root phase-1 heuristic.
- **Phase 1:** IDA\* on `(twist, flip, slice)` into the G1 subgroup, guided
  by three exact pruning tables (slice×twist, slice×flip, twist×flip).
- **Phase 2:** IDA\* on `(corner perm, UD-edge perm, middle-edge perm)`
  inside G1, guided by two exact pruning tables.
- **Selection:** phase-1 solutions are ranked by their phase-2 heuristic
  and only the most promising get a phase-2 search; the incumbent is
  improved until the cube's work budget is spent (anchor first, so a valid
  solution exists almost immediately).
- **Safety:** every candidate solution is replayed on the original cube
  and checked facelet-by-facelet before it is written; an unverified
  solution is never written.
- **Tables:** all move/pruning tables (~10 MB) are built at runtime by
  BFS in ~1.4 s on 1 CPU; the repository ships no tables.

## Run

```sh
node main.ts
# reads /input/<id>/cube.txt, writes /output/<id>/solution.txt
# local test:
MAKEFUN_INPUT_DIR=practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

`RUBIKS_DEBUG=1` prints per-cube moves and work units to stderr.

## Results (practice set, 1 CPU)

Score **685,153** (house baseline two-phase 1.0.0: 564,967). All 10 cubes
solved, average 19.2 moves. See `BENCHMARK.md` for the full numbers.
