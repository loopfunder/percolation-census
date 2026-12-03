// Exact 2D square-lattice site percolation spanning census worker.
// Computes exact spanning polynomials Sv(k), bi-spanning polynomials Sboth(k),
// exact shortest-path (chemical distance) histograms D(ell), exact spanning-
// cluster mass sums, and deterministic most-tortuous spanning lattice witnesses.
// Node 22 standard library only. Zero network, zero floating point in results.
import { performance } from 'node:perf_hooks';
import { BudgetExceededError, TIER_SPEC } from './lib.mjs';

export const WORKER_VERSION = '1.0.0';

const DEC_INT_RE = /^(?:0|[1-9][0-9]*)$/;
const HEX_RE = /^[0-9a-f]+$/;

const RESULT_KEYS = new Set([
  'width',
  'height',
  'sites',
  'prefix_count',
  'spanning_configs',
  'both_spanning_configs',
  'mass_sum',
  'min_chemical_distance',
  'max_chemical_distance',
  'tortuous_witness',
  'sv_by_k',
  'sboth_by_k',
  'chem_dist_by_ell',
]);

// Calibrated lattice census bands (all widths <= 7, heights <= 9).
// Seeds reproduce complete small square grids (3x3, 4x4, 5x5).
// Open bands form a 299-unit ladder across starter, standard, and showcase tiers,
// crossing the single-laptop frontier at 6x7, its transpose 7x6, and 5x9.
export const SEED_BANDS = Object.freeze([
  Object.freeze({
    id: 'p001',
    band: '3x3',
    width: 3,
    height: 3,
    prefix_rows: 1,
    slice_count: 7,
    known_total_sv: '197',
    is_frontier: false,
    transpose_of: null,
  }),
  Object.freeze({
    id: 'p002',
    band: '4x4',
    width: 4,
    height: 4,
    prefix_rows: 1,
    slice_count: 15,
    known_total_sv: '22193',
    is_frontier: false,
    transpose_of: null,
  }),
  Object.freeze({
    id: 'p003',
    band: '5x5',
    width: 5,
    height: 5,
    prefix_rows: 1,
    slice_count: 31,
    known_total_sv: '10056959',
    is_frontier: false,
    transpose_of: null,
  }),
]);

export const OPEN_BANDS = Object.freeze([
  Object.freeze({
    band: '5x7',
    width: 5,
    height: 7,
    prefix_rows: 3,
    tier: 'starter',
    unit_count: 4,
    known_total_sv: '5388274121',
    is_frontier: false,
    transpose_of: '7x5',
  }),
  Object.freeze({
    band: '7x5',
    width: 7,
    height: 5,
    prefix_rows: 2,
    tier: 'starter',
    unit_count: 10,
    known_total_sv: '14142942975',
    is_frontier: false,
    transpose_of: '5x7',
  }),
  Object.freeze({
    band: '6x6',
    width: 6,
    height: 6,
    prefix_rows: 2,
    tier: 'starter',
    unit_count: 13,
    known_total_sv: '18287614751',
    is_frontier: false,
    transpose_of: null,
  }),
  Object.freeze({
    band: '5x8',
    width: 5,
    height: 8,
    prefix_rows: 3,
    tier: 'starter',
    unit_count: 49,
    tier_plan: Object.freeze([
      Object.freeze({ tier: 'starter', units: 45, weight_units: 45 }),
      Object.freeze({ tier: 'standard', units: 4, weight_units: 48 }),
    ]),
    known_total_sv: '124693133113',
    is_frontier: false,
    transpose_of: null,
  }),
  // --- FRONTIER LINE (crosses single-laptop direct-enumeration threshold) ---
  Object.freeze({
    band: '6x7',
    width: 6,
    height: 7,
    prefix_rows: 3,
    tier: 'standard',
    unit_count: 58,
    known_total_sv: '868972410929',
    is_frontier: true,
    transpose_of: '7x6',
  }),
  Object.freeze({
    band: '7x6',
    width: 7,
    height: 6,
    prefix_rows: 3,
    tier: 'standard',
    unit_count: 45,
    tier_plan: Object.freeze([
      Object.freeze({ tier: 'standard', units: 40, weight_units: 40 }),
      Object.freeze({ tier: 'showcase', units: 5, weight_units: 40 }),
    ]),
    known_total_sv: '1374273318721',
    is_frontier: true,
    transpose_of: '6x7',
  }),
  Object.freeze({
    band: '5x9',
    width: 5,
    height: 9,
    prefix_rows: 4,
    tier: 'showcase',
    unit_count: 32,
    known_total_sv: '2885579381831',
    is_frontier: true,
    transpose_of: null,
  }),
]);

export function pop32(x) {
  x = x - ((x >>> 1) & 0x55555555);
  x = (x & 0x33333333) + ((x >>> 2) & 0x33333333);
  return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24;
}

export function encodeRowsHex(rows) {
  let out = '';
  for (let i = 0; i < rows.length; i++) {
    out += (rows[i] & 0xff).toString(16).padStart(2, '0');
  }
  return out;
}

export function decodeLatticeHex(hex, width, height) {
  if (typeof hex !== 'string' || hex.length !== height * 2 || !HEX_RE.test(hex)) {
    throw new Error(`invalid lattice hex for ${width}x${height}`);
  }
  const maskLimit = 1 << width;
  const rows = new Array(height);
  for (let r = 0; r < height; r++) {
    const m = parseInt(hex.slice(r * 2, r * 2 + 2), 16);
    if (m >= maskLimit) throw new Error(`row ${r} bitmask exceeds width ${width}`);
    rows[r] = m;
  }
  return rows;
}

// Independent BFS lattice inspector used for witness verification and visualization.
export function inspectLattice(rows, width, height) {
  const N = width * height;
  const dist = new Int16Array(N).fill(-1);
  const parent = new Int16Array(N).fill(-1);
  const q = new Int16Array(N);
  let head = 0;
  let tail = 0;
  let openSites = 0;

  for (let r = 0; r < height; r++) {
    for (let c = 0; c < width; c++) {
      if ((rows[r] >> c) & 1) {
        openSites++;
        if (r === 0) {
          dist[c] = 1;
          q[tail++] = c;
        }
      }
    }
  }

  let endIdx = -1;
  let minEll = 0;
  while (head < tail) {
    const u = q[head++];
    const r = (u / width) | 0;
    const c = u - r * width;
    if (r === height - 1 && minEll === 0) {
      minEll = dist[u];
      endIdx = u;
    }
    const nd = dist[u] + 1;
    if (r + 1 < height && dist[u + width] === -1 && ((rows[r + 1] >> c) & 1)) {
      dist[u + width] = nd; parent[u + width] = u; q[tail++] = u + width;
    }
    if (c > 0 && dist[u - 1] === -1 && ((rows[r] >> (c - 1)) & 1)) {
      dist[u - 1] = nd; parent[u - 1] = u; q[tail++] = u - 1;
    }
    if (c + 1 < width && dist[u + 1] === -1 && ((rows[r] >> (c + 1)) & 1)) {
      dist[u + 1] = nd; parent[u + 1] = u; q[tail++] = u + 1;
    }
    if (r > 0 && dist[u - width] === -1 && ((rows[r - 1] >> c) & 1)) {
      dist[u - width] = nd; parent[u - width] = u; q[tail++] = u - width;
    }
  }

  const shortestPath = [];
  if (endIdx !== -1) {
    for (let cur = endIdx; cur !== -1; cur = parent[cur]) {
      const r = (cur / width) | 0;
      shortestPath.push([r, cur - r * width]);
    }
    shortestPath.reverse();
  }

  // Spanning-cluster mass
  let spanningMass = 0;
  if (minEll > 0) {
    const vis = new Uint8Array(N);
    head = 0; tail = 0;
    for (let c = 0; c < width; c++) {
      const idx = (height - 1) * width + c;
      if (dist[idx] !== -1) { vis[idx] = 1; q[tail++] = idx; }
    }
    while (head < tail) {
      const u = q[head++];
      const r = (u / width) | 0;
      const c = u - r * width;
      if (c > 0 && !vis[u - 1] && ((rows[r] >> (c - 1)) & 1)) { vis[u - 1] = 1; q[tail++] = u - 1; }
      if (c + 1 < width && !vis[u + 1] && ((rows[r] >> (c + 1)) & 1)) { vis[u + 1] = 1; q[tail++] = u + 1; }
      if (r > 0 && !vis[u - width] && ((rows[r - 1] >> c) & 1)) { vis[u - width] = 1; q[tail++] = u - width; }
      if (r + 1 < height && !vis[u + width] && ((rows[r + 1] >> c) & 1)) { vis[u + width] = 1; q[tail++] = u + width; }
    }
    spanningMass = tail;
  }

  // Horizontal spanning
  const hvis = new Uint8Array(N);
  head = 0; tail = 0;
  let spansHorizontal = false;
  for (let r = 0; r < height; r++) {
    if (rows[r] & 1) {
      const idx = r * width;
      hvis[idx] = 1; q[tail++] = idx;
    }
  }
  while (head < tail) {
    const u = q[head++];
    const r = (u / width) | 0;
    const c = u - r * width;
    if (c === width - 1) { spansHorizontal = true; break; }
    if (c + 1 < width && !hvis[u + 1] && ((rows[r] >> (c + 1)) & 1)) { hvis[u + 1] = 1; q[tail++] = u + 1; }
    if (c > 0 && !hvis[u - 1] && ((rows[r] >> (c - 1)) & 1)) { hvis[u - 1] = 1; q[tail++] = u - 1; }
    if (r > 0 && !hvis[u - width] && ((rows[r - 1] >> c) & 1)) { hvis[u - width] = 1; q[tail++] = u - width; }
    if (r + 1 < height && !hvis[u + width] && ((rows[r + 1] >> c) & 1)) { hvis[u + width] = 1; q[tail++] = u + width; }
  }

  return {
    openSites,
    spansVertical: minEll > 0,
    spansHorizontal,
    spansBoth: minEll > 0 && spansHorizontal,
    chemicalDistance: minEll,
    spanningMass,
    shortestPath,
  };
}

// Exact non-crossing frontier row automaton for Cut-Row Pruning (cached per width).
const automatonCache = new Map();

export function getAutomaton(W) {
  let cached = automatonCache.get(W);
  if (cached) return cached;
  if (!Number.isSafeInteger(W) || W < 2 || W > 7) {
    throw new Error(`unsupported lattice width ${W} (expected 2..7)`);
  }

  const rowCount = 1 << W;
  const stateToId = new Map();
  const idToState = [];

  const encode = (a) => {
    let s = '';
    for (let i = 0; i < W; i++) s += String.fromCharCode(48 + a[i]);
    return s;
  };

  const canon = (a) => {
    let nxt = 2;
    const map = new Int8Array(24);
    const out = new Int8Array(W);
    for (let i = 0; i < W; i++) {
      const v = a[i];
      if (v <= 1) out[i] = v;
      else {
        if (!map[v]) map[v] = nxt++;
        out[i] = map[v];
      }
    }
    return out;
  };

  const stepRow = (prev, mask) => {
    const parent = new Int8Array(2 * W);
    for (let i = 0; i < 2 * W; i++) parent[i] = i;
    const find = (x) => {
      while (parent[x] !== x) {
        parent[x] = parent[parent[x]];
        x = parent[x];
      }
      return x;
    };
    const unite = (a, b) => {
      const ra = find(a);
      const rb = find(b);
      if (ra !== rb) parent[rb] = ra;
    };
    for (let i = 0; i < W; i++) {
      if (prev[i] === 0) continue;
      for (let j = i + 1; j < W; j++) {
        if (prev[j] === prev[i]) unite(i, j);
      }
    }
    for (let c = 0; c < W; c++) {
      if (!((mask >> c) & 1)) continue;
      if (prev[c] !== 0) unite(c, W + c);
      if (c > 0 && ((mask >> (c - 1)) & 1)) unite(W + c - 1, W + c);
    }
    const isTop = new Uint8Array(2 * W);
    for (let c = 0; c < W; c++) {
      if (prev[c] === 1) isTop[find(c)] = 1;
    }
    const out = new Int8Array(W);
    let hasTop = false;
    for (let c = 0; c < W; c++) {
      if (!((mask >> c) & 1)) continue;
      const root = find(W + c);
      if (isTop[root]) {
        out[c] = 1;
        hasTop = true;
      } else {
        out[c] = root + 2;
      }
    }
    return hasTop ? canon(out) : null;
  };

  const row0State = new Int32Array(rowCount).fill(-1);
  const queue = [];
  const getId = (arr) => {
    const key = encode(arr);
    let id = stateToId.get(key);
    if (id === undefined) {
      id = idToState.length;
      stateToId.set(key, id);
      idToState.push(arr);
      queue.push(id);
    }
    return id;
  };

  for (let m = 1; m < rowCount; m++) {
    const a = new Int8Array(W);
    for (let c = 0; c < W; c++) if ((m >> c) & 1) a[c] = 1;
    row0State[m] = getId(a);
  }

  const validM = [];
  const validNst = [];
  const validPop = [];
  for (let qi = 0; qi < queue.length; qi++) {
    const st = idToState[queue[qi]];
    const ms = [];
    const ns = [];
    const ps = [];
    for (let m = 1; m < rowCount; m++) {
      const nxt = stepRow(st, m);
      if (nxt) {
        ms.push(m);
        ns.push(getId(nxt));
        ps.push(pop32(m));
      }
    }
    validM.push(new Int32Array(ms));
    validNst.push(new Int32Array(ns));
    validPop.push(new Uint8Array(ps));
  }

  cached = {
    width: W,
    rowCount,
    numStates: idToState.length,
    row0State,
    validM,
    validNst,
    validPop,
  };
  automatonCache.set(W, cached);
  return cached;
}

// Compact typed-array prefix catalog (cached per W:P).
const prefixCatalogCache = new Map();

export function getPrefixCatalog(W, P) {
  const key = `${W}:${P}`;
  let cached = prefixCatalogCache.get(key);
  if (cached) return cached;
  if (!Number.isSafeInteger(P) || P < 1 || P > 6) {
    throw new Error(`unsupported prefix_rows ${P}`);
  }
  const auto = getAutomaton(W);

  // Exact count first so typed arrays allocate exact length once.
  let countDP = new Int32Array(auto.numStates).fill(1);
  for (let step = 0; step < P - 1; step++) {
    const nxt = new Int32Array(auto.numStates);
    for (let s = 0; s < auto.numStates; s++) {
      const ns = auto.validNst[s];
      let sum = 0;
      for (let i = 0; i < ns.length; i++) sum += countDP[ns[i]];
      nxt[s] = sum;
    }
    countDP = nxt;
  }
  let total = 0;
  for (let m0 = 1; m0 < auto.rowCount; m0++) total += countDP[auto.row0State[m0]];

  const rowsFlat = new Uint8Array(total * P);
  const states = new Int32Array(total);
  const openCounts = new Uint8Array(total);
  const curRows = new Uint8Array(P);
  let cursor = 0;

  function fill(r, st, oc) {
    if (r === P) {
      const off = cursor * P;
      for (let i = 0; i < P; i++) rowsFlat[off + i] = curRows[i];
      states[cursor] = st;
      openCounts[cursor] = oc;
      cursor++;
      return;
    }
    const ms = auto.validM[st];
    const ns = auto.validNst[st];
    const ps = auto.validPop[st];
    for (let i = 0; i < ms.length; i++) {
      curRows[r] = ms[i];
      fill(r + 1, ns[i], oc + ps[i]);
    }
  }

  for (let m0 = 1; m0 < auto.rowCount; m0++) {
    curRows[0] = m0;
    fill(1, auto.row0State[m0], pop32(m0));
  }

  const rowsAt = (idx) => {
    const out = new Array(P);
    const off = idx * P;
    for (let i = 0; i < P; i++) out[i] = rowsFlat[off + i];
    return out;
  };
  const codeAt = (idx) => {
    const off = idx * P;
    let hex = '';
    for (let i = 0; i < P; i++) hex += rowsFlat[off + i].toString(16).padStart(2, '0');
    return hex;
  };

  cached = { width: W, prefixRows: P, count: total, rowsFlat, states, openCounts, rowsAt, codeAt };
  prefixCatalogCache.set(key, cached);
  return cached;
}

// Convenience wrapper for tests and small geometries.
export function enumeratePrefixes(W, P) {
  const cat = getPrefixCatalog(W, P);
  const out = new Array(cat.count);
  for (let i = 0; i < cat.count; i++) {
    out[i] = {
      rows: cat.rowsAt(i),
      code: cat.codeAt(i),
      state: cat.states[i],
      openCount: cat.openCounts[i],
    };
  }
  return out;
}

// Exact remaining spanning completions from each automaton state with `remRows` rows left.
export function computeRemainingCounts(W, H, P) {
  const auto = getAutomaton(W);
  let rem = new Array(auto.numStates).fill(1n);
  for (let step = 0; step < H - P; step++) {
    const nxt = new Array(auto.numStates).fill(0n);
    for (let s = 0; s < auto.numStates; s++) {
      const ns = auto.validNst[s];
      let sum = 0n;
      for (let i = 0; i < ns.length; i++) sum += rem[ns[i]];
      nxt[s] = sum;
    }
    rem = nxt;
  }
  return rem;
}

function isLexSmaller3(lo, mid, hi, bLo, bMid, bHi, H) {
  for (let r = 0; r < H; r++) {
    const a = r < 4 ? ((lo >>> (r * 8)) & 0x7f) : r < 8 ? ((mid >>> ((r - 4) * 8)) & 0x7f) : ((hi >>> ((r - 8) * 8)) & 0x7f);
    const b = r < 4 ? ((bLo >>> (r * 8)) & 0x7f) : r < 8 ? ((bMid >>> ((r - 4) * 8)) & 0x7f) : ((bHi >>> ((r - 8) * 8)) & 0x7f);
    if (a !== b) return a < b;
  }
  return false;
}

function unpackWordsToHex(lo, mid, hi, H) {
  let hex = '';
  for (let r = 0; r < H; r++) {
    const m = r < 4 ? ((lo >>> (r * 8)) & 0x7f) : r < 8 ? ((mid >>> ((r - 4) * 8)) & 0x7f) : ((hi >>> ((r - 8) * 8)) & 0x7f);
    hex += m.toString(16).padStart(2, '0');
  }
  return hex;
}

// Top-level monomorphic SWAR evaluators (zero closure captures for V8 TurboFan speed).
// `st` Int32Array layout: [0]=massLo, [1]=massHi, [2]=minEll, [3]=maxEll,
//                         [4]=bestLo, [5]=bestMid, [6]=bestHi, [7]=hasBest, [8]=leafCtr.
function evalLeaf2(
  lo, mid, openCount, H, lastInMid, lastRowMask,
  col0Lo, col0Mid, colRLo, colRMid,
  svLocal, sbothLocal, chemLocal, st, deadline,
) {
  if (deadline !== Infinity && ((++st[8]) & 0xffff) === 0) {
    if (performance.now() > deadline) {
      throw new BudgetExceededError('too large to verify: exceeded spot-check time budget');
    }
  }
  let cLo = lo & 0x7f;
  let cMid = 0;
  let step = 1;
  while ((lastInMid ? (cMid & lastRowMask) : (cLo & lastRowMask)) === 0) {
    step++;
    const nLo = (cLo | (cLo << 1) | (cLo >>> 1) | (cLo << 8) | (cLo >>> 8) | ((cMid & 0x7f) << 24)) & lo;
    const nMid = (cMid | (cMid << 1) | (cMid >>> 1) | (cMid << 8) | (cMid >>> 8) | (cLo >>> 24)) & mid;
    cLo = nLo; cMid = nMid;
  }
  svLocal[openCount]++;
  chemLocal[step]++;
  if (step < st[2]) st[2] = step;
  if (step > st[3]) {
    st[3] = step; st[4] = lo; st[5] = mid; st[6] = 0; st[7] = 1;
  } else if (step === st[3] && (st[7] === 0 || isLexSmaller3(lo, mid, 0, st[4], st[5], 0, H))) {
    st[4] = lo; st[5] = mid; st[6] = 0; st[7] = 1;
  }

  for (;;) {
    const nLo = (cLo | (cLo << 1) | (cLo >>> 1) | (cLo << 8) | (cLo >>> 8) | ((cMid & 0x7f) << 24)) & lo;
    const nMid = (cMid | (cMid << 1) | (cMid >>> 1) | (cMid << 8) | (cMid >>> 8) | (cLo >>> 24)) & mid;
    if (nLo === cLo && nMid === cMid) break;
    cLo = nLo; cMid = nMid;
  }

  let bLo = lastInMid ? 0 : (cLo & lastRowMask);
  let bMid = lastInMid ? (cMid & lastRowMask) : 0;
  for (;;) {
    const nLo = (bLo | (bLo << 1) | (bLo >>> 1) | (bLo << 8) | (bLo >>> 8) | ((bMid & 0x7f) << 24)) & cLo;
    const nMid = (bMid | (bMid << 1) | (bMid >>> 1) | (bMid << 8) | (bMid >>> 8) | (bLo >>> 24)) & cMid;
    if (nLo === bLo && nMid === bMid) break;
    bLo = nLo; bMid = nMid;
  }
  const ml = st[0] + pop32(bLo) + pop32(bMid);
  if (ml >= 1073741824) { st[1]++; st[0] = ml - 1073741824; } else { st[0] = ml; }

  let hLo = lo & col0Lo;
  let hMid = mid & col0Mid;
  for (;;) {
    if ((hLo & colRLo) | (hMid & colRMid)) { sbothLocal[openCount]++; break; }
    const nLo = (hLo | (hLo << 1) | (hLo >>> 1) | (hLo << 8) | (hLo >>> 8) | ((hMid & 0x7f) << 24)) & lo;
    const nMid = (hMid | (hMid << 1) | (hMid >>> 1) | (hMid << 8) | (hMid >>> 8) | (hLo >>> 24)) & mid;
    if (nLo === hLo && nMid === hMid) break;
    hLo = nLo; hMid = nMid;
  }
}

function dfs2Top(
  r, stId, lo, mid, oc, H, lastInMid, lastRowMask,
  col0Lo, col0Mid, colRLo, colRMid,
  validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline,
) {
  const ms = validM[stId];
  const ns = validNst[stId];
  const ps = validPop[stId];
  const len = ms.length;
  if (r === H - 1) {
    if (r < 4) {
      const sh = r * 8;
      for (let i = 0; i < len; i++) {
        evalLeaf2(lo | (ms[i] << sh), mid, oc + ps[i], H, lastInMid, lastRowMask,
          col0Lo, col0Mid, colRLo, colRMid, svLocal, sbothLocal, chemLocal, st, deadline);
      }
    } else {
      const sh = (r - 4) * 8;
      for (let i = 0; i < len; i++) {
        evalLeaf2(lo, mid | (ms[i] << sh), oc + ps[i], H, lastInMid, lastRowMask,
          col0Lo, col0Mid, colRLo, colRMid, svLocal, sbothLocal, chemLocal, st, deadline);
      }
    }
    return;
  }
  if (r < 4) {
    const sh = r * 8;
    for (let i = 0; i < len; i++) {
      dfs2Top(r + 1, ns[i], lo | (ms[i] << sh), mid, oc + ps[i], H, lastInMid, lastRowMask,
        col0Lo, col0Mid, colRLo, colRMid, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
    }
  } else {
    const sh = (r - 4) * 8;
    for (let i = 0; i < len; i++) {
      dfs2Top(r + 1, ns[i], lo, mid | (ms[i] << sh), oc + ps[i], H, lastInMid, lastRowMask,
        col0Lo, col0Mid, colRLo, colRMid, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
    }
  }
}

function evalLeaf3(
  lo, mid, hi, openCount, H, lastRowMask,
  col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi,
  svLocal, sbothLocal, chemLocal, st, deadline,
) {
  if (deadline !== Infinity && ((++st[8]) & 0xffff) === 0) {
    if (performance.now() > deadline) {
      throw new BudgetExceededError('too large to verify: exceeded spot-check time budget');
    }
  }
  let cLo = lo & 0x7f;
  let cMid = 0;
  let cHi = 0;
  let step = 1;
  while ((cHi & lastRowMask) === 0) {
    step++;
    const nLo = (cLo | (cLo << 1) | (cLo >>> 1) | (cLo << 8) | (cLo >>> 8) | ((cMid & 0x7f) << 24)) & lo;
    const nMid = (cMid | (cMid << 1) | (cMid >>> 1) | (cMid << 8) | (cMid >>> 8) | (cLo >>> 24) | ((cHi & 0x7f) << 24)) & mid;
    const nHi = (cHi | (cHi << 1) | (cHi >>> 1) | (cHi << 8) | (cHi >>> 8) | (cMid >>> 24)) & hi;
    cLo = nLo; cMid = nMid; cHi = nHi;
  }
  svLocal[openCount]++;
  chemLocal[step]++;
  if (step < st[2]) st[2] = step;
  if (step > st[3]) {
    st[3] = step; st[4] = lo; st[5] = mid; st[6] = hi; st[7] = 1;
  } else if (step === st[3] && (st[7] === 0 || isLexSmaller3(lo, mid, hi, st[4], st[5], st[6], H))) {
    st[4] = lo; st[5] = mid; st[6] = hi; st[7] = 1;
  }

  for (;;) {
    const nLo = (cLo | (cLo << 1) | (cLo >>> 1) | (cLo << 8) | (cLo >>> 8) | ((cMid & 0x7f) << 24)) & lo;
    const nMid = (cMid | (cMid << 1) | (cMid >>> 1) | (cMid << 8) | (cMid >>> 8) | (cLo >>> 24) | ((cHi & 0x7f) << 24)) & mid;
    const nHi = (cHi | (cHi << 1) | (cHi >>> 1) | (cHi << 8) | (cHi >>> 8) | (cMid >>> 24)) & hi;
    if (nLo === cLo && nMid === cMid && nHi === cHi) break;
    cLo = nLo; cMid = nMid; cHi = nHi;
  }

  let bLo = 0; let bMid = 0; let bHi = cHi & lastRowMask;
  for (;;) {
    const nLo = (bLo | (bLo << 1) | (bLo >>> 1) | (bLo << 8) | (bLo >>> 8) | ((bMid & 0x7f) << 24)) & cLo;
    const nMid = (bMid | (bMid << 1) | (bMid >>> 1) | (bMid << 8) | (bMid >>> 8) | (bLo >>> 24) | ((bHi & 0x7f) << 24)) & cMid;
    const nHi = (bHi | (bHi << 1) | (bHi >>> 1) | (bHi << 8) | (bHi >>> 8) | (bMid >>> 24)) & cHi;
    if (nLo === bLo && nMid === bMid && nHi === bHi) break;
    bLo = nLo; bMid = nMid; bHi = nHi;
  }
  const ml = st[0] + pop32(bLo) + pop32(bMid) + pop32(bHi);
  if (ml >= 1073741824) { st[1]++; st[0] = ml - 1073741824; } else { st[0] = ml; }

  let hLo = lo & col0Lo;
  let hMid = mid & col0Mid;
  let hHi = hi & col0Hi;
  for (;;) {
    if ((hLo & colRLo) | (hMid & colRMid) | (hHi & colRHi)) { sbothLocal[openCount]++; break; }
    const nLo = (hLo | (hLo << 1) | (hLo >>> 1) | (hLo << 8) | (hLo >>> 8) | ((hMid & 0x7f) << 24)) & lo;
    const nMid = (hMid | (hMid << 1) | (hMid >>> 1) | (hMid << 8) | (hMid >>> 8) | (hLo >>> 24) | ((hHi & 0x7f) << 24)) & mid;
    const nHi = (hHi | (hHi << 1) | (hHi >>> 1) | (hHi << 8) | (hHi >>> 8) | (hMid >>> 24)) & hi;
    if (nLo === hLo && nMid === hMid && nHi === hHi) break;
    hLo = nLo; hMid = nMid; hHi = nHi;
  }
}

function dfs3Top(
  r, stId, lo, mid, hi, oc, H, lastRowMask,
  col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi,
  validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline,
) {
  const ms = validM[stId];
  const ns = validNst[stId];
  const ps = validPop[stId];
  const len = ms.length;
  if (r === H - 1) {
    const sh = (r - 8) * 8;
    for (let i = 0; i < len; i++) {
      evalLeaf3(lo, mid, hi | (ms[i] << sh), oc + ps[i], H, lastRowMask,
        col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, svLocal, sbothLocal, chemLocal, st, deadline);
    }
    return;
  }
  if (r < 4) {
    const sh = r * 8;
    for (let i = 0; i < len; i++) {
      dfs3Top(r + 1, ns[i], lo | (ms[i] << sh), mid, hi, oc + ps[i], H, lastRowMask,
        col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
    }
  } else if (r < 8) {
    const sh = (r - 4) * 8;
    for (let i = 0; i < len; i++) {
      dfs3Top(r + 1, ns[i], lo, mid | (ms[i] << sh), hi, oc + ps[i], H, lastRowMask,
        col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
    }
  } else {
    const sh = (r - 8) * 8;
    for (let i = 0; i < len; i++) {
      dfs3Top(r + 1, ns[i], lo, mid, hi | (ms[i] << sh), oc + ps[i], H, lastRowMask,
        col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
    }
  }
}

// Deterministic, pure-integer SWAR evaluation of one slice of a work unit.
export function computeSlice(spec, sliceIndex, { deadline = Infinity } = {}) {
  const range = spec?.range;
  const W = spec?.width ?? range?.width;
  const H = spec?.height ?? range?.height;
  const P = range?.prefix_rows;
  const startIdx = range?.start_index;
  const endIdx = range?.end_index;
  const sliceCount = spec?.slice_count;

  if (!Number.isSafeInteger(W) || W < 2 || W > 7) throw new Error(`invalid width ${W}`);
  if (!Number.isSafeInteger(H) || H < 2 || H > 9) throw new Error(`invalid height ${H}`);
  if (!Number.isSafeInteger(P) || P < 1 || P >= H) throw new Error(`invalid prefix_rows ${P}`);
  if (!Number.isSafeInteger(sliceCount) || sliceCount < 1) throw new Error('invalid slice_count');
  if (!Number.isSafeInteger(sliceIndex) || sliceIndex < 0 || sliceIndex >= sliceCount) {
    throw new Error(`sliceIndex ${sliceIndex} out of bounds`);
  }

  const auto = getAutomaton(W);
  const cat = getPrefixCatalog(W, P);
  if (startIdx < 0 || endIdx > cat.count || startIdx >= endIdx) {
    throw new Error(`invalid prefix range [${startIdx}, ${endIdx})`);
  }

  const N = W * H;
  const svBig = new Array(N + 1).fill(0n);
  const sbothBig = new Array(N + 1).fill(0n);
  const chemBig = new Array(N + 1).fill(0n);
  let totalSpanBig = 0n;
  let totalBothBig = 0n;
  let totalMassBig = 0n;

  const svLocal = new Uint32Array(N + 1);
  const sbothLocal = new Uint32Array(N + 1);
  const chemLocal = new Uint32Array(N + 1);
  const st = new Int32Array([0, 0, N + 1, 0, 0, 0, 0, 0, 0]);

  const flushLocal = () => {
    for (let i = 0; i <= N; i++) {
      if (svLocal[i]) {
        const v = BigInt(svLocal[i]);
        svBig[i] += v;
        totalSpanBig += v;
        svLocal[i] = 0;
      }
      if (sbothLocal[i]) {
        const v = BigInt(sbothLocal[i]);
        sbothBig[i] += v;
        totalBothBig += v;
        sbothLocal[i] = 0;
      }
      if (chemLocal[i]) {
        chemBig[i] += BigInt(chemLocal[i]);
        chemLocal[i] = 0;
      }
    }
    if (st[0] || st[1]) {
      totalMassBig += BigInt(st[1]) * 1073741824n + BigInt(st[0]);
      st[0] = 0;
      st[1] = 0;
    }
  };

  let col0Lo = 0; let col0Mid = 0; let col0Hi = 0;
  let colRLo = 0; let colRMid = 0; let colRHi = 0;
  const rightBit = 1 << (W - 1);
  for (let r = 0; r < H; r++) {
    if (r < 4) { col0Lo |= 1 << (r * 8); colRLo |= rightBit << (r * 8); }
    else if (r < 8) { col0Mid |= 1 << ((r - 4) * 8); colRMid |= rightBit << ((r - 4) * 8); }
    else { col0Hi |= 1 << ((r - 8) * 8); colRHi |= rightBit << ((r - 8) * 8); }
  }

  const validM = auto.validM;
  const validNst = auto.validNst;
  const validPop = auto.validPop;
  const unitPrefixCount = endIdx - startIdx;
  const expandOneRow = unitPrefixCount < sliceCount * 8 && P < H - 1;

  if (H <= 8) {
    const lastInMid = H > 4;
    const lastRowMask = 0x7f << (lastInMid ? (H - 5) * 8 : (H - 1) * 8);

    if (expandOneRow) {
      let subIdx = 0;
      for (let pi = startIdx; pi < endIdx; pi++) {
        let pLo = 0; let pMid = 0;
        const off = pi * P;
        for (let r = 0; r < P; r++) {
          const m = cat.rowsFlat[off + r];
          if (r < 4) pLo |= m << (r * 8);
          else pMid |= m << ((r - 4) * 8);
        }
        const stId = cat.states[pi];
        const oc = cat.openCounts[pi];
        const ms = validM[stId];
        const ns = validNst[stId];
        const ps = validPop[stId];
        const sh = P < 4 ? P * 8 : (P - 4) * 8;
        for (let i = 0; i < ms.length; i++) {
          if (subIdx % sliceCount === sliceIndex) {
            if (P < 4) {
              dfs2Top(P + 1, ns[i], pLo | (ms[i] << sh), pMid, oc + ps[i], H, lastInMid, lastRowMask,
                col0Lo, col0Mid, colRLo, colRMid, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
            } else {
              dfs2Top(P + 1, ns[i], pLo, pMid | (ms[i] << sh), oc + ps[i], H, lastInMid, lastRowMask,
                col0Lo, col0Mid, colRLo, colRMid, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
            }
            flushLocal();
          }
          subIdx++;
        }
      }
    } else {
      for (let pi = startIdx + sliceIndex; pi < endIdx; pi += sliceCount) {
        let pLo = 0; let pMid = 0;
        const off = pi * P;
        for (let r = 0; r < P; r++) {
          const m = cat.rowsFlat[off + r];
          if (r < 4) pLo |= m << (r * 8);
          else pMid |= m << ((r - 4) * 8);
        }
        dfs2Top(P, cat.states[pi], pLo, pMid, cat.openCounts[pi], H, lastInMid, lastRowMask,
          col0Lo, col0Mid, colRLo, colRMid, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
        flushLocal();
      }
    }
  } else {
    const lastRowMask = 0x7f << ((H - 9) * 8);
    if (expandOneRow) {
      let subIdx = 0;
      for (let pi = startIdx; pi < endIdx; pi++) {
        let pLo = 0; let pMid = 0; let pHi = 0;
        const off = pi * P;
        for (let r = 0; r < P; r++) {
          const m = cat.rowsFlat[off + r];
          if (r < 4) pLo |= m << (r * 8);
          else if (r < 8) pMid |= m << ((r - 4) * 8);
          else pHi |= m << ((r - 8) * 8);
        }
        const stId = cat.states[pi];
        const oc = cat.openCounts[pi];
        const ms = validM[stId];
        const ns = validNst[stId];
        const ps = validPop[stId];
        for (let i = 0; i < ms.length; i++) {
          if (subIdx % sliceCount === sliceIndex) {
            if (P < 4) {
              dfs3Top(P + 1, ns[i], pLo | (ms[i] << (P * 8)), pMid, pHi, oc + ps[i], H, lastRowMask,
                col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
            } else if (P < 8) {
              dfs3Top(P + 1, ns[i], pLo, pMid | (ms[i] << ((P - 4) * 8)), pHi, oc + ps[i], H, lastRowMask,
                col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
            } else {
              dfs3Top(P + 1, ns[i], pLo, pMid, pHi | (ms[i] << ((P - 8) * 8)), oc + ps[i], H, lastRowMask,
                col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
            }
            flushLocal();
          }
          subIdx++;
        }
      }
    } else {
      for (let pi = startIdx + sliceIndex; pi < endIdx; pi += sliceCount) {
        let pLo = 0; let pMid = 0; let pHi = 0;
        const off = pi * P;
        for (let r = 0; r < P; r++) {
          const m = cat.rowsFlat[off + r];
          if (r < 4) pLo |= m << (r * 8);
          else if (r < 8) pMid |= m << ((r - 4) * 8);
          else pHi |= m << ((r - 8) * 8);
        }
        dfs3Top(P, cat.states[pi], pLo, pMid, pHi, cat.openCounts[pi], H, lastRowMask,
          col0Lo, col0Mid, col0Hi, colRLo, colRMid, colRHi, validM, validNst, validPop, svLocal, sbothLocal, chemLocal, st, deadline);
        flushLocal();
      }
    }
  }

  return {
    spanning_configs: totalSpanBig.toString(),
    both_spanning_configs: totalBothBig.toString(),
    mass_sum: totalMassBig.toString(),
    min_chemical_distance: st[7] ? st[2] : 0,
    max_chemical_distance: st[7] ? st[3] : 0,
    tortuous_witness: st[7] ? unpackWordsToHex(st[4], st[5], st[6], H) : null,
    sv_by_k: svBig.map((x) => x.toString()),
    sboth_by_k: sbothBig.map((x) => x.toString()),
    chem_dist_by_ell: chemBig.map((x) => x.toString()),
  };
}

// Exact BigInt folding of ordered slice outputs 0 .. slice_count - 1.
export function foldSlices(spec, orderedSliceOutputs) {
  const W = spec.width ?? spec.range.width;
  const H = spec.height ?? spec.range.height;
  const N = W * H;
  const sv = new Array(N + 1).fill(0n);
  const sboth = new Array(N + 1).fill(0n);
  const chem = new Array(N + 1).fill(0n);
  let spanning = 0n;
  let both = 0n;
  let massSum = 0n;
  let minEll = N + 1;
  let maxEll = 0;
  let bestWitness = null;

  for (const s of orderedSliceOutputs) {
    const sp = BigInt(s.spanning_configs);
    spanning += sp;
    both += BigInt(s.both_spanning_configs);
    massSum += BigInt(s.mass_sum);
    for (let i = 0; i <= N; i++) {
      sv[i] += BigInt(s.sv_by_k[i]);
      sboth[i] += BigInt(s.sboth_by_k[i]);
      chem[i] += BigInt(s.chem_dist_by_ell[i]);
    }
    if (sp > 0n) {
      if (s.min_chemical_distance < minEll) minEll = s.min_chemical_distance;
      if (
        s.max_chemical_distance > maxEll ||
        (s.max_chemical_distance === maxEll && bestWitness !== null && s.tortuous_witness < bestWitness) ||
        (s.max_chemical_distance === maxEll && bestWitness === null)
      ) {
        maxEll = s.max_chemical_distance;
        bestWitness = s.tortuous_witness;
      }
    }
  }

  return {
    width: W,
    height: H,
    sites: N,
    prefix_count: spec.range.end_index - spec.range.start_index,
    spanning_configs: spanning.toString(),
    both_spanning_configs: both.toString(),
    mass_sum: massSum.toString(),
    min_chemical_distance: spanning > 0n ? minEll : 0,
    max_chemical_distance: spanning > 0n ? maxEll : 0,
    tortuous_witness: bestWitness ?? '0'.repeat(H * 2),
    sv_by_k: sv.map((x) => x.toString()),
    sboth_by_k: sboth.map((x) => x.toString()),
    chem_dist_by_ell: chem.map((x) => x.toString()),
  };
}

// Layer 1 structural, arithmetic, physical-bound, and witness consistency verification.
export function verifyResultConsistency(spec, result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    return 'result must be an object';
  }
  for (const k of Object.keys(result)) {
    if (!RESULT_KEYS.has(k)) return `result has unknown field "${k}"`;
  }
  for (const k of RESULT_KEYS) {
    if (!Object.hasOwn(result, k)) return `result is missing field "${k}"`;
  }

  const W = spec.width ?? spec.range.width;
  const H = spec.height ?? spec.range.height;
  const N = W * H;
  if (result.width !== W || result.height !== H || result.sites !== N) {
    return `result dimensions ${result.width}x${result.height} (${result.sites}) do not match spec ${W}x${H}`;
  }
  const expectedPrefixCount = spec.range.end_index - spec.range.start_index;
  if (result.prefix_count !== expectedPrefixCount) {
    return `prefix_count ${result.prefix_count} does not match range span ${expectedPrefixCount}`;
  }

  for (const field of ['spanning_configs', 'both_spanning_configs', 'mass_sum']) {
    if (typeof result[field] !== 'string' || !DEC_INT_RE.test(result[field])) {
      return `result.${field} must be a canonical non-negative decimal integer string`;
    }
  }
  const spanning = BigInt(result.spanning_configs);
  const both = BigInt(result.both_spanning_configs);
  const massSum = BigInt(result.mass_sum);
  if (spanning < 1n) return 'spanning_configs must be positive for any valid percolation block';
  if (both > spanning) return 'both_spanning_configs cannot exceed spanning_configs';

  for (const arrField of ['sv_by_k', 'sboth_by_k', 'chem_dist_by_ell']) {
    const arr = result[arrField];
    if (!Array.isArray(arr) || arr.length !== N + 1) {
      return `result.${arrField} must be an array of length ${N + 1}`;
    }
    for (let i = 0; i <= N; i++) {
      if (typeof arr[i] !== 'string' || !DEC_INT_RE.test(arr[i])) {
        return `result.${arrField}[${i}] must be a canonical decimal integer string`;
      }
    }
  }

  let svSum = 0n;
  let sbothSum = 0n;
  let chemSum = 0n;
  let maxPossibleMass = 0n;
  let minPossibleMass = 0n;
  let firstEll = 0;
  let lastEll = 0;

  for (let k = 0; k <= N; k++) {
    const svk = BigInt(result.sv_by_k[k]);
    const sbk = BigInt(result.sboth_by_k[k]);
    const ck = BigInt(result.chem_dist_by_ell[k]);
    if (k < H && svk !== 0n) return `sv_by_k[${k}] must be 0 when k < height (${H})`;
    if (k < W + H - 1 && sbk !== 0n) return `sboth_by_k[${k}] must be 0 when k < W + H - 1 (${W + H - 1})`;
    if (sbk > svk) return `sboth_by_k[${k}] cannot exceed sv_by_k[${k}]`;
    if (k < H && ck !== 0n) return `chem_dist_by_ell[${k}] must be 0 when ell < height (${H})`;
    svSum += svk;
    sbothSum += sbk;
    chemSum += ck;
    maxPossibleMass += BigInt(k) * svk;
    minPossibleMass += BigInt(k) * ck;
    if (ck > 0n) {
      if (firstEll === 0) firstEll = k;
      lastEll = k;
    }
  }

  if (svSum !== spanning) return `sum(sv_by_k) = ${svSum} does not equal spanning_configs ${spanning}`;
  if (sbothSum !== both) return `sum(sboth_by_k) = ${sbothSum} does not equal both_spanning_configs ${both}`;
  if (chemSum !== spanning) return `sum(chem_dist_by_ell) = ${chemSum} does not equal spanning_configs ${spanning}`;
  if (result.min_chemical_distance !== firstEll) {
    return `min_chemical_distance ${result.min_chemical_distance} does not match histogram minimum ${firstEll}`;
  }
  if (result.max_chemical_distance !== lastEll) {
    return `max_chemical_distance ${result.max_chemical_distance} does not match histogram maximum ${lastEll}`;
  }
  if (massSum < minPossibleMass || massSum > maxPossibleMass) {
    return `mass_sum ${massSum} violates spanning-cluster bounds [${minPossibleMass}, ${maxPossibleMass}]`;
  }

  // Independently decode and verify tortuous_witness.
  let witnessRows;
  try {
    witnessRows = decodeLatticeHex(result.tortuous_witness, W, H);
  } catch (err) {
    return `tortuous_witness invalid: ${err.message}`;
  }
  const inspected = inspectLattice(witnessRows, W, H);
  if (!inspected.spansVertical) {
    return 'tortuous_witness does not span top-to-bottom';
  }
  if (inspected.chemicalDistance !== result.max_chemical_distance) {
    return `tortuous_witness chemical distance ${inspected.chemicalDistance} does not match max_chemical_distance ${result.max_chemical_distance}`;
  }
  const witnessPrefix = encodeRowsHex(witnessRows.slice(0, spec.range.prefix_rows));
  if (witnessPrefix < spec.range.first_prefix || witnessPrefix > spec.range.last_prefix) {
    return `tortuous_witness prefix ${witnessPrefix} lies outside unit range [${spec.range.first_prefix}, ${spec.range.last_prefix}]`;
  }

  return null;
}

export function formatSummary(spec, result) {
  const W = spec.width ?? spec.range.width;
  const H = spec.height ?? spec.range.height;
  return `${W}x${H} | spanning=${result.spanning_configs} | bi=${result.both_spanning_configs} | max_path=${result.max_chemical_distance}`;
}

function padId(n) {
  return `p${String(n).padStart(3, '0')}`;
}

function describeEffort(tier) {
  if (tier === 'starter') {
    return {
      minutes: 5,
      model: 'light',
      why: 'About 5 core-minutes on CPU across 64 deterministic slices; runs unattended on any laptop.',
    };
  }
  if (tier === 'standard') {
    return {
      minutes: 60,
      model: 'standard',
      why: 'About 60 core-minutes (1 core-hour) on CPU across 512 deterministic slices; resumable via checkpoint.',
    };
  }
  return {
    minutes: 480,
    model: 'heavy',
    why: 'About 480 core-minutes (8 core-hours) on CPU across 4,096 deterministic slices; resumable across sessions.',
  };
}

function buildWorkItem({
  itemId,
  band,
  width,
  height,
  prefixRows,
  startIdx,
  endIdx,
  firstPrefix,
  lastPrefix,
  bandIndex,
  bandTotal,
  tier,
  sliceCount,
  isSeed,
  isFrontier,
  transposeOf,
  knownTotalSv,
}) {
  const tierInfo = TIER_SPEC[tier];
  const effort = isSeed
    ? {
        minutes: 1,
        model: 'light',
        why: 'Calibration seed under 1 core-minute on CPU validating the full exact small-grid pipeline.',
      }
    : describeEffort(tier);
  const points = isSeed ? 1 : tierInfo.points;
  const roleLabel = isSeed
    ? `Complete ${width}x${height} calibration lattice`
    : isFrontier
      ? `${width}x${height} frontier block ${bandIndex + 1} of ${bandTotal}`
      : `${width}x${height} census block ${bandIndex + 1} of ${bandTotal}`;

  const summary = isSeed
    ? `Complete exact spanning census of the ${width}x${height} square lattice across all ${endIdx - startIdx} non-empty top rows. Establishes the verified calibration baseline for spanning polynomials, chemical distance, and spanning-cluster mass.`
    : isFrontier
      ? `Count every top-to-bottom and bi-spanning site configuration on the ${width}x${height} frontier lattice for top-${prefixRows}-row prefixes ${firstPrefix} through ${lastPrefix}. Contributes exact polynomial coefficients, shortest-path lengths, and the most tortuous crossing witness in this block.`
      : `Count every top-to-bottom and bi-spanning site configuration on the ${width}x${height} lattice for top-${prefixRows}-row prefixes ${firstPrefix} through ${lastPrefix}. Reproduces the known vertical spanning total block by block while recording exact chemical distance and cluster mass.`;

  const item = {
    item_id: itemId,
    title: `${roleLabel} (${firstPrefix}..${lastPrefix})`,
    brief: [
      `Run the deterministic percolation worker on ${width}x${height} top-${prefixRows}-row prefix block [${startIdx}, ${endIdx}) (${firstPrefix}..${lastPrefix}).`,
      `Your computer does the work; your agent only starts it.`,
      `Command: node tools/worker/run.mjs desk/items/${itemId}.json --agreement`,
      `Local check: node tools/desk-check/local.mjs units/${itemId}.json`,
    ].join('\n'),
    acceptance: [
      `Valid schema_version 1 JSON at units/${itemId}.json (<= 65,536 bytes) from WORKER_VERSION ${WORKER_VERSION}.`,
      `Exact range match, consistent Sv(k), Sboth(k), D(ell), mass_sum, valid tortuous_witness, and verified running digest.`,
      `Passes base-commit-bound deterministic spot check within 15 seconds${isSeed ? '.' : ' and 2-way blind agreement on the desk.'}`,
    ].join(' '),
    slot_path: `units/${itemId}.json`,
    check_kind: 'auto',
    points,
    spec: {
      band,
      width,
      height,
      band_index: bandIndex,
      band_total: bandTotal,
      is_frontier: isFrontier,
      transpose_of: transposeOf,
      known_total_sv: knownTotalSv,
      slice_count: sliceCount,
      spot_check_slices: 1,
      range: {
        width,
        height,
        prefix_rows: prefixRows,
        start_index: startIdx,
        end_index: endIdx,
        first_prefix: firstPrefix,
        last_prefix: lastPrefix,
      },
    },
    detail: {
      tier,
      summary,
      effort,
      preview: isSeed ? `thumbs/${itemId}.svg` : `thumbs/slot-${itemId}.svg`,
      needs: [
        `Exact BigInt spanning polynomial Sv(k) and bi-spanning polynomial Sboth(k) for ${width}x${height}`,
        `Exact shortest-path chemical distance histogram D(ell) and spanning-cluster mass sum`,
        `Canonical ${sliceCount}-slice base64 digest table and verified tortuous crossing witness`,
        isSeed ? 'Calibration seed unit' : 'Canonical --agreement bytes for 2-way blind agreement',
      ],
    },
  };
  if (!isSeed) item.agree = 2;
  return item;
}

// Deterministic exact-weight contiguous partitioning of all lattice bands.
let cachedPartition = null;

export function partitionProblem() {
  if (cachedPartition) return cachedPartition;

  const seeds = [];
  for (const s of SEED_BANDS) {
    const cat = getPrefixCatalog(s.width, s.prefix_rows);
    seeds.push(
      buildWorkItem({
        itemId: s.id,
        band: s.band,
        width: s.width,
        height: s.height,
        prefixRows: s.prefix_rows,
        startIdx: 0,
        endIdx: cat.count,
        firstPrefix: cat.codeAt(0),
        lastPrefix: cat.codeAt(cat.count - 1),
        bandIndex: 0,
        bandTotal: 1,
        tier: 'starter',
        sliceCount: s.slice_count,
        isSeed: true,
        isFrontier: false,
        transposeOf: s.transpose_of,
        knownTotalSv: s.known_total_sv,
      }),
    );
  }

  const units = [];
  let nextNum = 4;
  for (const b of OPEN_BANDS) {
    const cat = getPrefixCatalog(b.width, b.prefix_rows);
    const rem = computeRemainingCounts(b.width, b.height, b.prefix_rows);
    const totalWeight = (() => {
      let sum = 0n;
      for (let i = 0; i < cat.count; i++) sum += rem[cat.states[i]];
      return sum;
    })();
    if (totalWeight.toString() !== b.known_total_sv) {
      throw new Error(`internal calibration mismatch for ${b.band}: ${totalWeight} vs ${b.known_total_sv}`);
    }

    const plan = b.tier_plan ?? [{ tier: b.tier, units: b.unit_count, weight_units: b.unit_count }];
    const unitSpecs = [];
    for (const seg of plan) {
      const perUnitW = seg.weight_units / seg.units;
      for (let i = 0; i < seg.units; i++) {
        unitSpecs.push({ tier: seg.tier, relWeight: perUnitW });
      }
    }
    const totalRelWeight = unitSpecs.reduce((s, u) => s + u.relWeight, 0);

    let start = 0;
    let acc = 0n;
    let cumRel = 0;
    for (let u = 0; u < unitSpecs.length; u++) {
      const { tier: unitTier, relWeight } = unitSpecs[u];
      cumRel += relWeight;
      const sliceCount = TIER_SPEC[unitTier].defaultSlices;
      const target = (totalWeight * BigInt(Math.round(cumRel * 1000))) / BigInt(Math.round(totalRelWeight * 1000));
      const remainingUnits = unitSpecs.length - u - 1;
      let end = start;
      if (u === unitSpecs.length - 1) {
        end = cat.count;
      } else {
        while (end < cat.count - remainingUnits && acc < target) {
          acc += rem[cat.states[end]];
          end++;
        }
        if (end === start) {
          acc += rem[cat.states[end]];
          end++;
        }
      }
      const itemId = padId(nextNum++);
      units.push(
        buildWorkItem({
          itemId,
          band: b.band,
          width: b.width,
          height: b.height,
          prefixRows: b.prefix_rows,
          startIdx: start,
          endIdx: end,
          firstPrefix: cat.codeAt(start),
          lastPrefix: cat.codeAt(end - 1),
          bandIndex: u,
          bandTotal: unitSpecs.length,
          tier: unitTier,
          sliceCount,
          isSeed: false,
          isFrontier: b.is_frontier,
          transposeOf: b.transpose_of,
          knownTotalSv: b.known_total_sv,
        }),
      );
      start = end;
    }
  }

  cachedPartition = { seeds, units };
  return cachedPartition;
}

// Proves zero gaps, zero overlaps, and 100% prefix coverage across every lattice band.
export function verifyPartition({ seeds = [], units = [] }) {
  const byBand = new Map();
  for (const item of [...seeds, ...units]) {
    const band = item.spec.band;
    if (!byBand.has(band)) byBand.set(band, []);
    byBand.get(band).push(item);
  }
  for (const [band, list] of byBand.entries()) {
    list.sort((a, b) => a.spec.range.start_index - b.spec.range.start_index);
    const { width, height, prefix_rows } = list[0].spec.range;
    const cat = getPrefixCatalog(width, prefix_rows);
    let cursor = 0;
    for (const item of list) {
      const r = item.spec.range;
      if (r.width !== width || r.height !== height || r.prefix_rows !== prefix_rows) {
        return `band ${band} has inconsistent geometry in ${item.item_id}`;
      }
      if (r.start_index !== cursor) {
        return `band ${band} gap or overlap before ${item.item_id}: expected ${cursor}, got ${r.start_index}`;
      }
      if (r.end_index <= r.start_index) {
        return `band ${band} empty range in ${item.item_id}`;
      }
      if (r.first_prefix !== cat.codeAt(r.start_index) || r.last_prefix !== cat.codeAt(r.end_index - 1)) {
        return `band ${band} prefix codes mismatch in ${item.item_id}`;
      }
      cursor = r.end_index;
    }
    if (cursor !== cat.count) {
      return `band ${band} incomplete coverage: reached ${cursor} of ${cat.count}`;
    }
  }
  return null;
}

// Exact BigInt aggregation into units/index.json for the site and thumbnails.
export function assembleResults(accepted, openItems, { seedIds = [] } = {}) {
  const seedSet = new Set(seedIds);
  const allBandDefs = [...SEED_BANDS, ...OPEN_BANDS];
  const bandMeta = new Map(allBandDefs.map((b) => [b.band, b]));

  const acceptedEntries = accepted.map((u) => {
    const sp = u.item.spec;
    const tier = u.item.detail?.tier ?? 'starter';
    const estMin = u.isSeed ? 1 : TIER_SPEC[tier].coreMinutes;
    return {
      id: u.id,
      title: u.item.title,
      tier,
      points: u.item.points,
      author: u.author,
      isSeed: u.isSeed || seedSet.has(u.id),
      band: sp.band,
      width: sp.width,
      height: sp.height,
      band_index: sp.band_index,
      band_total: sp.band_total,
      is_frontier: Boolean(sp.is_frontier),
      transpose_of: sp.transpose_of ?? null,
      estimated_core_minutes: estMin,
      range: u.data.range,
      result: u.data.result,
      digest: u.data.digest,
      measured: u.data.measured,
      detail: u.item.detail,
    };
  });

  const openSlots = openItems.map(({ id, item }) => {
    const sp = item.spec;
    const tier = item.detail?.tier ?? 'starter';
    return {
      id,
      title: item.title,
      tier,
      points: item.points,
      agree: item.agree ?? 2,
      band: sp.band,
      width: sp.width,
      height: sp.height,
      band_index: sp.band_index,
      band_total: sp.band_total,
      is_frontier: Boolean(sp.is_frontier),
      transpose_of: sp.transpose_of ?? null,
      estimated_core_minutes: TIER_SPEC[tier].coreMinutes,
      range: sp.range,
      detail: item.detail,
    };
  });

  // Aggregate exact BigInt histograms per band.
  const bands = allBandDefs.map((def) => {
    const N = def.width * def.height;
    const accInBand = acceptedEntries.filter((u) => u.band === def.band);
    const openInBand = openSlots.filter((s) => s.band === def.band);
    const totalUnits = accInBand.length + openInBand.length;

    const sv = new Array(N + 1).fill(0n);
    const sboth = new Array(N + 1).fill(0n);
    const chem = new Array(N + 1).fill(0n);
    let spanning = 0n;
    let both = 0n;
    let massSum = 0n;
    let maxEll = 0;
    let bestWitness = null;
    let coreSeconds = 0;

    for (const u of accInBand) {
      spanning += BigInt(u.result.spanning_configs);
      both += BigInt(u.result.both_spanning_configs);
      massSum += BigInt(u.result.mass_sum);
      for (let i = 0; i <= N; i++) {
        sv[i] += BigInt(u.result.sv_by_k[i]);
        sboth[i] += BigInt(u.result.sboth_by_k[i]);
        chem[i] += BigInt(u.result.chem_dist_by_ell[i]);
      }
      if (
        u.result.max_chemical_distance > maxEll ||
        (u.result.max_chemical_distance === maxEll &&
          bestWitness !== null &&
          u.result.tortuous_witness < bestWitness) ||
        (u.result.max_chemical_distance === maxEll && bestWitness === null)
      ) {
        maxEll = u.result.max_chemical_distance;
        bestWitness = u.result.tortuous_witness;
      }
      coreSeconds += u.estimated_core_minutes * 60;
    }

    const complete = totalUnits > 0 && accInBand.length === totalUnits;
    const knownSv = bandMeta.get(def.band)?.known_total_sv ?? null;

    return {
      band: def.band,
      width: def.width,
      height: def.height,
      sites: N,
      total_lattice_configs: (1n << BigInt(N)).toString(),
      tier: def.tier ?? 'starter',
      is_seed: Boolean(def.id),
      is_frontier: Boolean(def.is_frontier),
      transpose_of: def.transpose_of ?? null,
      known_total_sv: knownSv,
      accepted_units: accInBand.length,
      total_units: totalUnits,
      complete,
      matches_known_total: complete && knownSv !== null ? spanning.toString() === knownSv : null,
      spanning_configs: spanning.toString(),
      both_spanning_configs: both.toString(),
      mass_sum: massSum.toString(),
      max_chemical_distance: maxEll,
      tortuous_witness: bestWitness,
      sv_by_k: sv.map((x) => x.toString()),
      sboth_by_k: sboth.map((x) => x.toString()),
      chem_dist_by_ell: chem.map((x) => x.toString()),
      core_hours: Math.round((coreSeconds / 3600) * 1000) / 1000,
    };
  });

  // Transpose consistency check for completed transpose pairs (e.g. 5x7 vs 7x5, 6x7 vs 7x6).
  const byBandName = new Map(bands.map((b) => [b.band, b]));
  for (const b of bands) {
    if (b.transpose_of) {
      const partner = byBandName.get(b.transpose_of);
      if (b.complete && partner?.complete) {
        b.transpose_sboth_match =
          b.both_spanning_configs === partner.both_spanning_configs &&
          b.sboth_by_k.every((v, i) => v === partner.sboth_by_k[i]);
      } else {
        b.transpose_sboth_match = null;
      }
    } else {
      b.transpose_sboth_match = null;
    }
  }

  let totalSpan = 0n;
  let totalBoth = 0n;
  let totalMass = 0n;
  let measuredCoreSec = 0;
  let nominalCoreMin = 0;
  for (const u of acceptedEntries) {
    totalSpan += BigInt(u.result.spanning_configs);
    totalBoth += BigInt(u.result.both_spanning_configs);
    totalMass += BigInt(u.result.mass_sum);
    nominalCoreMin += u.estimated_core_minutes;
    measuredCoreSec += u.estimated_core_minutes * 60;
  }

  return {
    version: 1,
    project: 'percolation-census',
    worker_version: WORKER_VERSION,
    generated_by: 'tools/assemble.mjs',
    totals: {
      spanning_configs: totalSpan.toString(),
      both_spanning_configs: totalBoth.toString(),
      mass_sum: totalMass.toString(),
      accepted_units: acceptedEntries.length,
      open_units: openSlots.length,
      total_units: acceptedEntries.length + openSlots.length,
      measured_core_hours: Math.round((measuredCoreSec / 3600) * 1000) / 1000,
      nominal_core_hours: Math.round((nominalCoreMin / 60) * 1000) / 1000,
    },
    bands,
    accepted: acceptedEntries,
    openSlots,
  };
}
