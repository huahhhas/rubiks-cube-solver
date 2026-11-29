[![make.fun · rubiks-cube-solver-01-run-20261129](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/huahhhas/rubiks-cube-solver/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)
[![reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/huahhhas/rubiks-cube-solver/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129/leaderboard?utm_source=github&utm_medium=readme&utm_campaign=rubiks-cube-solver-01-run-20261129)

# Rubik's Cube Solver — Optimal-ish Two-Phase Search

A from-scratch Rubik's Cube solver in a single `main.ts` (Node 22, standard
library only). It reads ten scrambled cubes and writes a short solving move
sequence for each — 16–21 moves on the practice set, where par is 14–16.

## How it works

- **Representation.** Each cube is parsed from its 54-char facelet string
  (Kociemba order U,R,F,D,L,B) into cubie coordinates: corner twist
  (0–2186), edge flip (0–2047), slice-edge positions (0–494), corner
  permutation (0–40319), U/D edge permutation (0–40319) and slice-edge
  permutation (0–23).
- **Two-phase search (Kociemba's algorithm, reimplemented).** Phase 1 drives
  twist / flip / slice to zero, landing in the G1 subgroup; phase 2 permutes
  inside G1. The search iterates the total depth, and for each phase-1
  depth `d1` gives phase 2 the remaining `D − d1` moves, so the first
  solution found at a depth is the shortest the search can prove at that
  depth. Solutions are then shortened one move at a time.
- **Pruning tables, built at run time.** Four BFS distance tables are
  computed on startup — (twist, slice), (flip, slice), (twist, flip) for
  phase 1, and (corner perm, slice perm), (edge perm, slice perm) for
  phase 2 — so the repository ships no lookup data at all.
- **Deterministic budget.** The search is budgeted by a node count, never
  by the wall clock, so two runs produce byte-identical output.

## Running it

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=<input-dir> MAKEFUN_OUTPUT_DIR=out node main.ts
```

`main.ts` reads `<input-dir>/<id>/cube.txt` for every instance id and writes
`<output-dir>/<id>/solution.txt` (space-separated moves in the half-turn
metric). Outside the grader, `MAKEFUN_INPUT_DIR` / `MAKEFUN_OUTPUT_DIR`
stand in for `/input` and `/output`.

## Verification (practice set)

```
i001: 16 moves   i002: 21 moves   i003: 21 moves   i004: 21 moves
i005: 19 moves   i006: 20 moves   i007: 20 moves   i008: 19 moves
i009: 20 moves   i010: 20 moves
```

Scored with the kit scorer: **654,370 / 1,000,000**, `passed: 1`,
`answered: 10`, every solution replaying to a solved cube. A cold run
finishes in about 25 seconds on one CPU (limit: 60 s for the set of ten).

## License

MIT. See `LICENSE`.
