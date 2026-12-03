# Percolation Census Result Format

One contribution is one small UTF-8 JSON file at `units/<id>.json` (at most 65,536 bytes), produced by running the repository's deterministic worker `tools/worker/run.mjs` on the base item file `desk/items/<id>.json`.

## Running the worker

```bash
# Produce the canonical file for blind-agreement submission (agree: 2):
node tools/worker/run.mjs desk/items/p004.json --agreement --threads 4

# Optional local run that records measured wall-clock and core-seconds in the file:
node tools/worker/run.mjs desk/items/p004.json --threads 4
```

Progress, core count, and measured wall-clock and core-seconds always print to `stderr`. Completed slices are saved atomically to `<unit-file>.checkpoint.json` (configurable via `--checkpoint <path>`). Re-running the same command after an interruption resumes cleanly from the last completed slice and produces bit-for-bit identical output.

## Result file schema

Exact top-level keys (no extra or duplicate keys allowed):

| Field | Type | Rule |
| --- | --- | --- |
| `schema_version` | integer | Must be `1`. |
| `unit_id` | string | Must match the slot id (for example `"p004"`). |
| `worker_version` | string | Must equal `WORKER_VERSION` on the base branch (`"1.0.0"`). |
| `range` | object | Must equal `spec.range` from `desk/items/<id>.json` on the base branch: `{ width, height, prefix_rows, start_index, end_index, first_prefix, last_prefix }`. |
| `result` | object | `{ width, height, sites, prefix_count, spanning_configs, both_spanning_configs, mass_sum, min_chemical_distance, max_chemical_distance, tortuous_witness, sv_by_k, sboth_by_k, chem_dist_by_ell }`. All large counts are canonical non-negative decimal integer strings. |
| `digest` | string | 64 lowercase hex characters: `SHA-256("work-unit-v1\0" + unit_id + "\0" + worker_version + "\0" + canonicalJson(range) + "\0" + slice_digests + "\0" + canonicalJson(result))`. |
| `slice_digests` | string | Canonical base64 string encoding `spec.slice_count * 8` bytes (the first 8 bytes of each slice's SHA-256 digest, ordered `0 .. slice_count - 1`). |
| `measured` | object or `null` | `null` in `--agreement` mode (so two independent machines produce identical SHA-256 bytes for blind agreement), or `{ wall_seconds, core_seconds, threads }` (reported for display, never trusted for acceptance). |

## Lattice and witness encoding

Each row of a `W x H` lattice is encoded as a 2-character lowercase hex byte whose bit `c` (`0 <= c < W`) is `1` if site `(row, c)` is open and `0` if closed. A top-`P`-row prefix is `2 * P` hex characters (`first_prefix`, `last_prefix`). The `tortuous_witness` is `2 * H` hex characters encoding the lexicographically smallest lattice configuration in the unit that attains `max_chemical_distance`.

## Complete example (abbreviated `slice_digests`)

```json
{
  "schema_version": 1,
  "unit_id": "p001",
  "worker_version": "1.0.0",
  "range": {
    "width": 3,
    "height": 3,
    "prefix_rows": 1,
    "start_index": 0,
    "end_index": 7,
    "first_prefix": "01",
    "last_prefix": "07"
  },
  "result": {
    "width": 3,
    "height": 3,
    "sites": 9,
    "prefix_count": 7,
    "spanning_configs": "197",
    "both_spanning_configs": "123",
    "mass_sum": "1063",
    "min_chemical_distance": 3,
    "max_chemical_distance": 5,
    "tortuous_witness": "010704",
    "sv_by_k": ["0", "0", "0", "3", "22", "59", "67", "36", "9", "1"],
    "sboth_by_k": ["0", "0", "0", "0", "0", "25", "52", "36", "9", "1"],
    "chem_dist_by_ell": ["0", "0", "0", "169", "26", "2", "0", "0", "0", "0"]
  },
  "digest": "3341ac8e0d5ed868...",
  "slice_digests": "...",
  "measured": null
}
```

## Acceptance layers (no manual approval)

1. **Layer 1 (Type, arithmetic, and witness check)**: strict UTF-8 JSON parse, exact key set, `unit_id` equals slot id, `worker_version` is current, `range` equals the base item's `spec.range`, `slice_digests` decodes to `spec.slice_count * 8` bytes, exact polynomial sums and bounds hold (`sum(sv_by_k) === spanning_configs`, `sum(sboth_by_k) === both_spanning_configs`, `sum(chem_dist_by_ell) === spanning_configs`, `0 <= sboth_by_k[k] <= sv_by_k[k]`, `sv_by_k[k] === 0` for `k < height`, `sboth_by_k[k] === 0` for `k < width + height - 1`, spanning-cluster mass bounds hold), `tortuous_witness` decodes inside the unit's prefix range and independently spans top-to-bottom with exact chemical distance `max_chemical_distance`, and recomputed running `digest` matches.
2. **Layer 2 (Deterministic spot check inside 20 seconds)**: selects a slice index from `SHA-256("spot-check-v1\0" + base_sha + "\0" + unit_id)` so the slice cannot be predicted before the base commit moves, re-executes that slice within a 15-second budget, and requires the recomputed 8-byte slice digest to match `slice_digests[index]`.
3. **Layer 3 (Blind agreement)**: every open unit item declares `"agree": 2`. Two independent contributors on different networks must submit matching canonical bytes directly to the desk before publication.

## Local verification

```bash
node tools/desk-check/local.mjs units/p004.json
```

See [docs/QUALITY.md](QUALITY.md) for tier cost calibration and spot-check timing guarantees.
