# BENCHMARK — Rubik's Cube Solver v1 (measured, 30 Nov 2026)

All runs on this VM with `taskset -c 0` (1 CPU), Node v24.22.1.
Grader runs Node 22; the code uses erasable TypeScript only + `node:fs` /
`node:path` / `node:url`, so it runs as `node main.ts` on Node 22.23.4.

## Table build (initTables, once per run)

| table | size | max depth | unreachable |
|---|---|---|---|
| sliceTwistPrun 495×2187 | 1,082,565 | 9 | 0 |
| sliceFlipPrun 495×2048 | 1,013,760 | 9 | 0 |
| twistFlipPrun 2187×2048 | 4,478,976 | 9 | 0 |
| mcPermPrun 40320×24 | 967,680 | 14 | 0 |
| mePermPrun 40320×24 | 967,680 | 12 | 0 |

- Total table build: **1.41 s** (1 CPU). Runtime tables ≈ 10 MB.
- Search throughput: **~15,000,000 nodes/s** (10–19M measured per cube).

## Practice set (kit, pars i001:14 i002:15 i003:14 i004:14 i005:16 i006:14 i007:14 i008:15 i009:16 i010:15)

Final config: GLOBAL_WORK_BUDGET 300,000,000, KMAX_P1 400, CAND_MAX 20.

| cube | par | moves | points | work units |
|---|---|---|---|---|
| i001 | 14 | 16 | 812.50 | 30,000,000 |
| i002 | 15 | 21 | 608.16 | 11,068,791 |
| i003 | 14 | 16 | 812.50 | 21,875,889 |
| i004 | 14 | 21 | 555.56 | 12,995,721 |
| i005 | 16 | 17 | 908.65 | 37,343,266 |
| i006 | 14 | 20 | 592.00 | 34,142,965 |
| i007 | 14 | 20 | 592.00 | 28,372,334 |
| i008 | 15 | 20 | 650.00 | 27,181,645 |
| i009 | 16 | 20 | 712.00 | 11,296,495 |
| i010 | 15 | 21 | 608.16 | 11,763,405 |

- Solved **10/10**, average **19.2 moves**, total **6,851.53 / 10,000** points.
- **Score 685,153** (1,000 × mean points).
- House baseline two-phase 1.0.0 on the same set (measured): all 21–22
  moves, total 5,649.67, **score 564,967**. Margin: **+120,186**.
- Wall time (taskset 1 CPU): **17.4 s / 17.9 s** over two runs
  (build ~1.4 s + search). Worst case is bounded by the work budget:
  300M units ≈ 20 s search + 1.4 s build.
- Determinism: **2 runs byte-identical** (`diff -r` clean).

## Calibration history (practice score, 1 CPU)

| config | score | avg moves | wall |
|---|---|---|---|
| caps 6/2, budget 180M | 591,676 | 21.1 | 2.5 s |
| caps 40/20, budget 180M | 641,681 | 20.0 | 2.7 s |
| caps 200/100, budget 180M | 648,970 | 19.8 | 3.9 s |
| h2-ranked Phase B, KMAX 200 / CAND 10, budget 180M | 658,343 | 19.9 | 11.8 s |
| h2-ranked, KMAX 400 / CAND 20, budget 300M | **685,153** | **19.2** | **17.4 s** |
| h2-ranked, KMAX 1000 / CAND 20, budget 300M | 685,153 | 19.2 | 27.6 s |

KMAX 1000 gave zero gain over KMAX 400 (identical moves), so 400 was kept.
A full-enumeration probe (KMAX 5000) on i002 showed the best real total
reachable by this architecture is ~21–22 for the stubborn cubes: the
phase-2 heuristic underestimates the true phase-2 depth by ~4–6 there, so
wider sampling cannot fix them. D4h symmetry pruning was NOT implemented
(sanctioned fallback to non-symmetry 6-way; see report).

## Extra robustness set (20 fresh random cubes, seed 7, 16–18 moves)

- Solved **20/20**, average **18.0 moves**, 6 cubes at/below par (1,000 pts).
- Score **769,077** on that set; wall 23.6 s for 20 cubes in one run
  (budget split 20 ways, so each cube had less budget than in a 10-cube run).

## Repo size estimate (submit set)

- `main.ts` 35,193 bytes + `LICENSE` 1,065 + `README.md` ~1,600 +
  `.makefun/owner.json` ~50 ≈ **38 KB** — far under the 1 MiB cap.
- `test-local/` is harness-only and is NOT part of the submit repo.
