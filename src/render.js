// Pure DOM/SVG visualizers for Percolation Census (zero dependencies).

const TIER_PALETTE = {
  starter: { stroke: '#14b8a6', accent: '#2dd4bf', soft: 'rgba(20,184,166,0.16)', path: '#facc15' },
  standard: { stroke: '#f59e0b', accent: '#fbbf24', soft: 'rgba(245,158,11,0.16)', path: '#38bdf8' },
  showcase: { stroke: '#f43f5e', accent: '#fb7185', soft: 'rgba(244,63,94,0.16)', path: '#fde047' },
};

export function formatBigInt(decStr) {
  const s = String(decStr ?? '0');
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

export function formatRelativeTime(iso, now = Date.now()) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return 'just now';
  const diff = Math.max(0, Math.round((now - t) / 1000));
  if (diff < 60) return `${diff}s ago`;
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return `${Math.floor(diff / 86400)}d ago`;
}

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function decodeHexRows(hex, count) {
  const rows = [];
  for (let r = 0; r < count; r++) {
    rows.push(parseInt((hex || '').slice(r * 2, r * 2 + 2) || '0', 16));
  }
  return rows;
}

function shortestCrossingPath(rows, W, H) {
  const N = W * H;
  const dist = new Int16Array(N).fill(-1);
  const parent = new Int16Array(N).fill(-1);
  const q = [];
  for (let c = 0; c < W; c++) {
    if ((rows[0] >> c) & 1) {
      dist[c] = 1;
      q.push(c);
    }
  }
  let endIdx = -1;
  for (let head = 0; head < q.length; head++) {
    const u = q[head];
    const r = Math.floor(u / W);
    const c = u % W;
    if (r === H - 1) {
      endIdx = u;
      break;
    }
    const nbrs = [];
    if (r + 1 < H) nbrs.push(u + W);
    if (c > 0) nbrs.push(u - 1);
    if (c + 1 < W) nbrs.push(u + 1);
    if (r > 0) nbrs.push(u - W);
    for (const v of nbrs) {
      const vr = Math.floor(v / W);
      const vc = v % W;
      if (dist[v] === -1 && ((rows[vr] >> vc) & 1)) {
        dist[v] = dist[u] + 1;
        parent[v] = u;
        q.push(v);
      }
    }
  }
  const path = [];
  for (let cur = endIdx; cur !== -1; cur = parent[cur]) {
    path.push([Math.floor(cur / W), cur % W]);
  }
  path.reverse();
  return path;
}

export function renderLatticeSvg(entry, { accepted = false } = {}) {
  const W = entry.width ?? entry.range.width;
  const H = entry.height ?? entry.range.height;
  const P = entry.range.prefix_rows;
  const pal = TIER_PALETTE[entry.tier] ?? TIER_PALETTE.starter;

  const svgW = 280;
  const svgH = 260;
  const padX = 24;
  const padY = 20;
  const cell = Math.min((svgW - padX * 2) / W, (svgH - padY * 2) / H);
  const gridW = cell * W;
  const gridH = cell * H;
  const ox = (svgW - gridW) / 2;
  const oy = (svgH - gridH) / 2;
  const gap = Math.max(2, cell * 0.12);
  const inner = Math.max(6, cell - gap * 2);
  const rad = Math.min(6, inner * 0.22);

  const parts = [];
  parts.push(`<rect x="1" y="1" width="${svgW - 2}" height="${svgH - 2}" rx="12" fill="#0b1120" stroke="${pal.stroke}" stroke-opacity="0.45" stroke-width="1.5"/>`);

  if (accepted && entry.result?.tortuous_witness) {
    const rows = decodeHexRows(entry.result.tortuous_witness, H);
    const path = shortestCrossingPath(rows, W, H);
    const pathSet = new Set(path.map(([r, c]) => `${r},${c}`));
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const open = ((rows[r] >> c) & 1) === 1;
        const onPath = pathSet.has(`${r},${c}`);
        const x = (ox + c * cell + gap).toFixed(1);
        const y = (oy + r * cell + gap).toFixed(1);
        const fill = onPath ? pal.path : open ? pal.stroke : '#1e293b';
        const op = onPath ? '0.96' : open ? '0.72' : '0.88';
        parts.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="${fill}" opacity="${op}"/>`);
      }
    }
    if (path.length >= 2) {
      const d = path
        .map(([r, c], i) => `${i === 0 ? 'M' : 'L'}${(ox + (c + 0.5) * cell).toFixed(1)},${(oy + (r + 0.5) * cell).toFixed(1)}`)
        .join(' ');
      parts.push(`<path d="${d}" fill="none" stroke="#ffffff" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" opacity="0.94"/>`);
      const [sr, sc] = path[0];
      const [er, ec] = path[path.length - 1];
      parts.push(`<circle cx="${(ox + (sc + 0.5) * cell).toFixed(1)}" cy="${(oy + (sr + 0.5) * cell).toFixed(1)}" r="4" fill="#ffffff"/>`);
      parts.push(`<circle cx="${(ox + (ec + 0.5) * cell).toFixed(1)}" cy="${(oy + (er + 0.5) * cell).toFixed(1)}" r="4" fill="#ffffff"/>`);
    }
  } else {
    const prefixRows = decodeHexRows(entry.range.first_prefix, P);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const x = (ox + c * cell + gap).toFixed(1);
        const y = (oy + r * cell + gap).toFixed(1);
        if (r < P) {
          const open = ((prefixRows[r] >> c) & 1) === 1;
          parts.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="${open ? pal.stroke : '#1e293b'}" opacity="${open ? '0.85' : '0.88'}"/>`);
        } else {
          parts.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="none" stroke="${pal.stroke}" stroke-opacity="0.35" stroke-width="1.2" stroke-dasharray="3 2"/>`);
        }
      }
    }
    const splitY = (oy + P * cell).toFixed(1);
    parts.push(`<line x1="${(ox - 8).toFixed(1)}" y1="${splitY}" x2="${(ox + gridW + 8).toFixed(1)}" y2="${splitY}" stroke="${pal.accent}" stroke-width="1.5" stroke-dasharray="5 3"/>`);
  }

  const label = accepted
    ? `${entry.id} tortuous spanning lattice ${W} by ${H}, shortest crossing path ${entry.result.max_chemical_distance}`
    : `${entry.id} open ${W} by ${H} lattice block, top ${P} rows fixed from ${entry.range.first_prefix} to ${entry.range.last_prefix}`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgW} ${svgH}" class="lattice-svg" role="img" aria-label="${escapeHtml(label)}">${parts.join('')}</svg>`;
}

export function renderProbabilityCurveSvg(band) {
  const W = 420;
  const H = 190;
  const padL = 40;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const N = band.sites;

  const evalPoly = (coeffs, p) => {
    let sum = 0;
    for (let k = 0; k <= N; k++) {
      const c = Number(coeffs[k]);
      if (!c) continue;
      sum += c * (p ** k) * ((1 - p) ** (N - k));
    }
    return Math.max(0, Math.min(1, sum));
  };

  const steps = 40;
  const svPts = [];
  const sbPts = [];
  for (let i = 0; i <= steps; i++) {
    const p = i / steps;
    const x = padL + p * plotW;
    const yv = padT + (1 - evalPoly(band.sv_by_k, p)) * plotH;
    const yb = padT + (1 - evalPoly(band.sboth_by_k, p)) * plotH;
    svPts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yv.toFixed(1)}`);
    sbPts.push(`${i === 0 ? 'M' : 'L'}${x.toFixed(1)},${yb.toFixed(1)}`);
  }

  const pcX = (padL + 0.592746 * plotW).toFixed(1);
  const halfY = (padT + 0.5 * plotH).toFixed(1);

  return `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Exact spanning probability curves for ${escapeHtml(band.band)}">
      <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#0b1120"/>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
      <line x1="${padL}" y1="${halfY}" x2="${padL + plotW}" y2="${halfY}" stroke="#334155" stroke-dasharray="3 3" stroke-width="1"/>
      <line x1="${pcX}" y1="${padT}" x2="${pcX}" y2="${padT + plotH}" stroke="#f43f5e" stroke-dasharray="4 3" stroke-width="1.2" opacity="0.8"/>
      <text x="${Number(pcX) + 4}" y="${padT + 12}" font-size="10" font-family="ui-monospace,monospace" fill="#fb7185">pc 0.5927</text>
      <path d="${svPts.join(' ')}" fill="none" stroke="#2dd4bf" stroke-width="2.4" stroke-linejoin="round"/>
      <path d="${sbPts.join(' ')}" fill="none" stroke="#fbbf24" stroke-width="2.1" stroke-linejoin="round"/>
      <text x="${padL - 6}" y="${padT + 4}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">1.0</text>
      <text x="${padL - 6}" y="${Number(halfY) + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">0.5</text>
      <text x="${padL - 6}" y="${padT + plotH + 3}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">0.0</text>
      <text x="${padL}" y="${H - 8}" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">p=0</text>
      <text x="${padL + plotW / 2}" y="${H - 8}" text-anchor="middle" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">site occupancy p</text>
      <text x="${padL + plotW}" y="${H - 8}" text-anchor="end" font-size="10" font-family="ui-monospace,monospace" fill="#94a3b8">p=1</text>
    </svg>
  `;
}

export function renderChemDistSvg(band) {
  const W = 420;
  const H = 190;
  const padL = 40;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;

  const entries = [];
  let maxVal = 1;
  for (let ell = band.height; ell <= band.sites; ell++) {
    const val = Number(band.chem_dist_by_ell[ell] || '0');
    if (val > 0) {
      entries.push({ ell, val });
      if (val > maxVal) maxVal = val;
    }
  }
  if (entries.length === 0) {
    return `
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="No accepted blocks yet for ${escapeHtml(band.band)}">
        <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#0b1120"/>
        <text x="${W / 2}" y="${H / 2}" text-anchor="middle" font-size="12" font-family="ui-monospace,monospace" fill="#94a3b8">Awaiting first accepted block for ${escapeHtml(band.band)}</text>
      </svg>
    `;
  }

  const barW = Math.max(8, Math.min(34, plotW / entries.length - 4));
  const step = plotW / entries.length;
  const bars = entries.map((e, i) => {
    const h = Math.max(2, (e.val / maxVal) * plotH);
    const x = padL + i * step + (step - barW) / 2;
    const y = padT + plotH - h;
    const labelY = padT + plotH + 13;
    const showTick = entries.length <= 14 || i % 2 === 0 || i === entries.length - 1;
    return [
      `<rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${h.toFixed(1)}" rx="3" fill="#38bdf8" opacity="0.88"/>`,
      showTick ? `<text x="${(x + barW / 2).toFixed(1)}" y="${labelY}" text-anchor="middle" font-size="9.5" font-family="ui-monospace,monospace" fill="#94a3b8">${e.ell}</text>` : '',
    ].join('');
  });

  return `
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${W} ${H}" class="chart-svg" role="img" aria-label="Shortest crossing path histogram for ${escapeHtml(band.band)}">
      <rect x="0" y="0" width="${W}" height="${H}" rx="10" fill="#0b1120"/>
      <line x1="${padL}" y1="${padT}" x2="${padL}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
      <line x1="${padL}" y1="${padT + plotH}" x2="${padL + plotW}" y2="${padT + plotH}" stroke="#334155" stroke-width="1"/>
      ${bars.join('')}
      <text x="${padL + plotW / 2}" y="${H - 4}" text-anchor="middle" font-size="9.5" font-family="ui-monospace,monospace" fill="#94a3b8">shortest crossing path length (sites)</text>
    </svg>
  `;
}
