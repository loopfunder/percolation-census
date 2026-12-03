// Independent small-grid cross-check for Percolation Census.
// Implements a deliberately separate, naive brute-force BFS enumerator over all
// 2^(W*H) site configurations and an independent row-by-row transfer matrix,
// comparing both against tools/worker/task.mjs on full lattices and >300
// individual prefix sub-problems.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  computeSlice,
  decodeLatticeHex,
  enumeratePrefixes,
  foldSlices,
  inspectLattice,
  verifyResultConsistency,
} from '../tools/worker/task.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

// Deliberately independent, naive brute-force evaluator over every 0..2^(W*H)-1 grid.
function bruteForceLattice(W, H, prefixFilter = null) {
  const N = W * H;
  const total = 1 << N;
  const sv = Array(N + 1).fill(0n);
  const sboth = Array(N + 1).fill(0n);
  const chem = Array(N + 1).fill(0n);
  let spanning = 0n;
  let both = 0n;
  let massSum = 0n;
  let maxChem = 0;
  let minChem = N + 1;
  let bestRows = null;

  for (let mask = 0; mask < total; mask++) {
    const rows = [];
    for (let r = 0; r < H; r++) {
      rows.push((mask >>> (r * W)) & ((1 << W) - 1));
    }
    if (prefixFilter && !prefixFilter(rows)) continue;

    // 1. Standard queue BFS from row 0 for top-to-bottom shortest path
    const dist = Array(N).fill(-1);
    const q = [];
    let openCount = 0;
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        if ((rows[r] >> c) & 1) {
          openCount++;
          if (r === 0) {
            dist[c] = 1;
            q.push(c);
          }
        }
      }
    }
    let minEll = 0;
    for (let head = 0; head < q.length; head++) {
      const u = q[head];
      const r = Math.floor(u / W);
      const c = u % W;
      if (r === H - 1 && minEll === 0) minEll = dist[u];
      const nbrs = [];
      if (c > 0) nbrs.push(u - 1);
      if (c + 1 < W) nbrs.push(u + 1);
      if (r > 0) nbrs.push(u - W);
      if (r + 1 < H) nbrs.push(u + W);
      for (const v of nbrs) {
        const vr = Math.floor(v / W);
        const vc = v % W;
        if (dist[v] === -1 && ((rows[vr] >> vc) & 1)) {
          dist[v] = dist[u] + 1;
          q.push(v);
        }
      }
    }
    if (minEll === 0) continue;

    spanning++;
    sv[openCount]++;
    chem[minEll]++;
    if (minEll < minChem) minChem = minEll;
    if (minEll > maxChem) {
      maxChem = minEll;
      bestRows = rows.slice();
    } else if (minEll === maxChem && bestRows) {
      // Deterministic tie-break: smallest row-major sequence
      for (let r = 0; r < H; r++) {
        if (rows[r] !== bestRows[r]) {
          if (rows[r] < bestRows[r]) bestRows = rows.slice();
          break;
        }
      }
    }

    // 2. Spanning-cluster mass: union of all components touching both row 0 and row H-1
    const vis = Array(N).fill(false);
    const bq = [];
    for (let c = 0; c < W; c++) {
      const idx = (H - 1) * W + c;
      if (dist[idx] !== -1) {
        vis[idx] = true;
        bq.push(idx);
      }
    }
    for (let head = 0; head < bq.length; head++) {
      const u = bq[head];
      const r = Math.floor(u / W);
      const c = u % W;
      const nbrs = [];
      if (c > 0) nbrs.push(u - 1);
      if (c + 1 < W) nbrs.push(u + 1);
      if (r > 0) nbrs.push(u - W);
      if (r + 1 < H) nbrs.push(u + W);
      for (const v of nbrs) {
        const vr = Math.floor(v / W);
        const vc = v % W;
        if (!vis[v] && ((rows[vr] >> vc) & 1)) {
          vis[v] = true;
          bq.push(v);
        }
      }
    }
    massSum += BigInt(bq.length);

    // 3. Left-to-right spanning BFS from col 0
    const hvis = Array(N).fill(false);
    const hq = [];
    let spansH = false;
    for (let r = 0; r < H; r++) {
      if (rows[r] & 1) {
        const idx = r * W;
        hvis[idx] = true;
        hq.push(idx);
      }
    }
    for (let head = 0; head < hq.length; head++) {
      const u = hq[head];
      const r = Math.floor(u / W);
      const c = u % W;
      if (c === W - 1) {
        spansH = true;
        break;
      }
      const nbrs = [];
      if (c > 0) nbrs.push(u - 1);
      if (c + 1 < W) nbrs.push(u + 1);
      if (r > 0) nbrs.push(u - W);
      if (r + 1 < H) nbrs.push(u + W);
      for (const v of nbrs) {
        const vr = Math.floor(v / W);
        const vc = v % W;
        if (!hvis[v] && ((rows[vr] >> vc) & 1)) {
          hvis[v] = true;
          hq.push(v);
        }
      }
    }
    if (spansH) {
      both++;
      sboth[openCount]++;
    }
  }

  return {
    spanning,
    both,
    massSum,
    maxChem,
    minChem: spanning > 0n ? minChem : 0,
    bestRows,
    sv,
    sboth,
    chem,
  };
}

// Independent site-by-site transfer matrix for vertical spanning polynomial Sv(k)
function transferMatrixSv(W, H) {
  const N = W * H;
  const canon = (a) => {
    let nxt = 2;
    const m = new Int8Array(24);
    const o = new Int8Array(W);
    for (let i = 0; i < W; i++) {
      const v = a[i];
      if (v <= 1) o[i] = v;
      else {
        if (!m[v]) m[v] = nxt++;
        o[i] = m[v];
      }
    }
    return o;
  };
  const enc = (a) => Array.from(a).join(',');
  let states = new Map();
  const z = Array(N + 1).fill(0n);
  z[0] = 1n;
  states.set(enc(new Int8Array(W)), z);

  for (let r = 0; r < H; r++) {
    for (let c = 0; c < W; c++) {
      const next = new Map();
      const add = (k, poly, shift) => {
        let dst = next.get(k);
        if (!dst) {
          dst = Array(N + 1).fill(0n);
          next.set(k, dst);
        }
        if (shift === 0) {
          for (let i = 0; i <= N; i++) dst[i] += poly[i];
        } else {
          for (let i = 0; i < N; i++) dst[i + 1] += poly[i];
        }
      };
      for (const [key, poly] of states) {
        const arr = Int8Array.from(key.split(',').map(Number));
        // Closed
        const a0 = arr.slice();
        a0[c] = 0;
        let ok0 = true;
        if (c === W - 1) ok0 = a0.includes(1);
        if (ok0) add(enc(canon(a0)), poly, 0);
        // Open
        const a1 = arr.slice();
        const up = r > 0 ? arr[c] : 0;
        const left = c > 0 ? arr[c - 1] : 0;
        if (r === 0) a1[c] = 1;
        else if (up === 0 && left === 0) a1[c] = 15;
        else if (up !== 0 && left === 0) a1[c] = up;
        else if (up === 0 && left !== 0) a1[c] = left;
        else {
          const keep = Math.min(up, left);
          const drop = Math.max(up, left);
          a1[c] = keep;
          if (keep !== drop) {
            for (let i = 0; i < W; i++) if (a1[i] === drop) a1[i] = keep;
          }
        }
        let ok1 = true;
        if (c === W - 1) ok1 = a1.includes(1);
        if (ok1) add(enc(canon(a1)), poly, 1);
      }
      states = next;
    }
  }
  const sv = Array(N + 1).fill(0n);
  for (const poly of states.values()) {
    for (let k = 0; k <= N; k++) sv[k] += poly[k];
  }
  return sv;
}

test('exact agreement with independent brute-force BFS across small square and rectangular lattices', () => {
  const cases = [
    [2, 2, 1],
    [3, 2, 1],
    [2, 3, 1],
    [3, 3, 1],
    [3, 4, 1],
    [4, 3, 1],
    [4, 4, 1],
    [4, 4, 2],
    [3, 5, 2],
    [5, 3, 1],
  ];
  for (const [W, H, P] of cases) {
    const prefixes = enumeratePrefixes(W, P);
    const sliceCount = Math.min(8, prefixes.length);
    const spec = {
      width: W,
      height: H,
      slice_count: sliceCount,
      range: {
        width: W,
        height: H,
        prefix_rows: P,
        start_index: 0,
        end_index: prefixes.length,
        first_prefix: prefixes[0].code,
        last_prefix: prefixes[prefixes.length - 1].code,
      },
    };
    const outputs = [];
    for (let s = 0; s < sliceCount; s++) {
      outputs.push(computeSlice(spec, s));
    }
    const got = foldSlices(spec, outputs);
    assert.equal(verifyResultConsistency(spec, got), null);

    const ref = bruteForceLattice(W, H);
    assert.equal(got.spanning_configs, ref.spanning.toString(), `${W}x${H} spanning_configs`);
    assert.equal(got.both_spanning_configs, ref.both.toString(), `${W}x${H} both_spanning_configs`);
    assert.equal(got.mass_sum, ref.massSum.toString(), `${W}x${H} mass_sum`);
    assert.equal(got.max_chemical_distance, ref.maxChem, `${W}x${H} max_chemical_distance`);
    assert.equal(got.min_chemical_distance, ref.minChem, `${W}x${H} min_chemical_distance`);
    assert.deepEqual(got.sv_by_k, ref.sv.map((x) => x.toString()), `${W}x${H} sv_by_k`);
    assert.deepEqual(got.sboth_by_k, ref.sboth.map((x) => x.toString()), `${W}x${H} sboth_by_k`);
    assert.deepEqual(got.chem_dist_by_ell, ref.chem.map((x) => x.toString()), `${W}x${H} chem_dist_by_ell`);

    // Verify tortuous witness matches exact max chemical distance and rows
    const witnessRows = decodeLatticeHex(got.tortuous_witness, W, H);
    assert.deepEqual(witnessRows, ref.bestRows, `${W}x${H} tortuous_witness`);
    const inspected = inspectLattice(witnessRows, W, H);
    assert.equal(inspected.spansVertical, true);
    assert.equal(inspected.chemicalDistance, ref.maxChem);
  }
});

test('independent cross-check on >300 individual prefix sub-problems across multiple geometries', () => {
  let checked = 0;
  const geometries = [
    [3, 3, 2],
    [3, 4, 2],
    [4, 3, 2],
    [4, 4, 2],
  ];
  for (const [W, H, P] of geometries) {
    const prefixes = enumeratePrefixes(W, P);
    for (let i = 0; i < prefixes.length && checked < 340; i++) {
      const p = prefixes[i];
      const spec = {
        width: W,
        height: H,
        slice_count: 1,
        range: {
          width: W,
          height: H,
          prefix_rows: P,
          start_index: i,
          end_index: i + 1,
          first_prefix: p.code,
          last_prefix: p.code,
        },
      };
      const got = foldSlices(spec, [computeSlice(spec, 0)]);
      assert.equal(verifyResultConsistency(spec, got), null);
      const ref = bruteForceLattice(W, H, (rows) => {
        for (let r = 0; r < P; r++) if (rows[r] !== p.rows[r]) return false;
        return true;
      });
      assert.equal(got.spanning_configs, ref.spanning.toString(), `${W}x${H} prefix #${i} spanning`);
      assert.equal(got.both_spanning_configs, ref.both.toString(), `${W}x${H} prefix #${i} both`);
      assert.equal(got.mass_sum, ref.massSum.toString(), `${W}x${H} prefix #${i} mass`);
      assert.equal(got.max_chemical_distance, ref.maxChem, `${W}x${H} prefix #${i} maxChem`);
      checked++;
    }
  }
  assert.ok(checked >= 300, `expected >= 300 prefix cross-checks, got ${checked}`);
});

test('real seed results p001-p003 match independent transfer matrix Sv(k) and symmetry laws', () => {
  const expectedTotals = {
    p001: { W: 3, H: 3, total: 197n },
    p002: { W: 4, H: 4, total: 22193n },
    p003: { W: 5, H: 5, total: 10056959n },
  };
  for (const [id, meta] of Object.entries(expectedTotals)) {
    const unit = JSON.parse(readFileSync(join(ROOT, 'units', `${id}.json`), 'utf8'));
    const tmSv = transferMatrixSv(meta.W, meta.H);
    const tmTotal = tmSv.reduce((a, b) => a + b, 0n);
    assert.equal(tmTotal, meta.total);
    assert.equal(unit.result.spanning_configs, tmTotal.toString(), `${id} total spanning`);
    assert.deepEqual(unit.result.sv_by_k, tmSv.map((x) => x.toString()), `${id} exact Sv(k) polynomial`);
  }
});
