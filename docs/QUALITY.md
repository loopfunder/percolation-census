# Percolation Census Quality Floor and Tier Calibration

Percolation Census enforces quality and honesty purely through deterministic mathematics, base-branch limits, budgeted spot checks, and 2-way blind agreement.

## Tier structure and calibrated cost

Every open work unit belongs to one of three calibrated CPU cost tiers with proportional points:

| Tier | Nominal CPU cost | Slices per unit | Points | Target slice time (1 core) | Verification |
| --- | --- | ---: | ---: | ---: | --- |
| `starter` | ~5 core-minutes | 64 | 1 | 2–5 s | Layer 1 + spot check + `agree: 2` |
| `standard` | ~1 core-hour (60 core-minutes) | 512 | 12 | 4–7 s | Layer 1 + spot check + `agree: 2` |
| `showcase` | ~8 core-hours (480 core-minutes) | 4,096 | 96 | 5–7 s | Layer 1 + spot check + `agree: 2` |

## Why these slice counts matter

- GitHub Actions runs `desk-check` with a 20-second budget per check (`work-unit.mjs` enforces a 15-second deadline).
- Because each lattice band is partitioned into contiguous prefix blocks of equal exact spanning-configuration weight (using the exact row-automaton DP) and subdivided across slices via strided prefix/sub-prefix assignment, every individual slice runs in a few seconds on a single CPU core across all three tiers.
- A 4,096-slice showcase result JSON is ~46.2 KB, staying well below the 65,536-byte file size cap.

## What makes a valid vs rejected submission

- **Accepted example**: running `node tools/worker/run.mjs desk/items/p004.json --agreement` completes all 64 slices deterministically, produces canonical JSON with `measured: null`, passes every Layer 1 arithmetic and witness check, matches the base-commit-selected spot slice digest in Layer 2, and matches a second independent contributor's SHA-256 hash on the desk in Layer 3.
- **Rejected examples**:
  - Modifying any polynomial entry, mass sum, or spanning count without matching the rest of the vector fails Layer 1 arithmetic consistency.
  - Forging a consistent-looking polynomial with placeholder `slice_digests` fails Layer 2 when the base-commit spot check recomputes the chosen slice.
  - Submitting a stale `worker_version`, a truncated `range`, or a file for a different slot fails Layer 1 immediately.
  - Submitting a non-spanning or wrong-distance `tortuous_witness` fails Layer 1 independent BFS verification.
  - Submitting `--measured` timing fields to a blind-agreement unit causes byte mismatch against another machine's run; always pass `--agreement` for open units.

## Checking locally

```bash
node tools/desk-check/local.mjs units/<id>.json
```

This runs the full Layer 1 schema, arithmetic, witness, and digest check plus a local Layer 2 spot check.
