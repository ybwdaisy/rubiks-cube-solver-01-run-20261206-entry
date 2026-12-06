# Rubik's Cube Solver

Entry for [make.fun rubiks-cube-solver-01-run-20261206](https://make.fun/bounty/rubiks-cube-solver-01-run-20261206): one program answers 10 scrambled 3x3x3 cubes in a single run of at most 60 seconds, writing each solution to `/output/<id>/solution.txt`.

## How it works

A self-written implementation of Herbert Kociemba's two-phase algorithm:

- **Phase 1** drives the cube into the subgroup `<U, D, R2, F2, L2, B2>` (corner/edge orientation and the middle slice fixed), by iterative deepening over the twist, flip and slice coordinates.
- **Phase 2** solves inside the subgroup by iterative deepening over the corner/edge permutation coordinates.
- The six face turns are derived in code from rotating cubie positions in 3D (a clockwise turn is a −90° rotation about the face's outward normal); the coordinates are combinatorial rankings, and the pruning tables are breadth-first distances built at startup.
- Each cube first gets a fast first solution, then up to 20,000,000 improvement search nodes (stopping early at 17 moves). The search counts nodes, never the clock, so two runs on the same set write byte-identical output.

No code was copied from the kit's house baseline or from any external solver; the algorithm's published description was the reference.

## Run it (practice set)

```sh
mkdir -p out
MAKEFUN_INPUT_DIR=path/to/kit/practice/input MAKEFUN_OUTPUT_DIR=out node main.ts
```

Node 22+, no dependencies, no network. On the kit's practice set it scores **667,388** (house baseline two-phase 1.0.0: 585,405), in about 23 seconds for all 10 cubes.

## License

MIT — see `LICENSE`.
