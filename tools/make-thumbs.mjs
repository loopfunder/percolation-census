#!/usr/bin/env node
// Deterministic SVG thumbnail generator for Percolation Census.
// Renders the actual most-tortuous spanning lattice + shortest crossing path for
// every accepted unit (thumbs/<id>.svg) and the fixed top-row prefix configuration
// + open lattice blueprint for every open unit (thumbs/slot-<id>.svg).
// Node 22 standard library only, no network, light and dark safe, under 20 KB.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { decodeLatticeHex, inspectLattice } from './worker/task.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

const TIER_COLORS = {
  starter: { stroke: '#14b8a6', accent: '#2dd4bf', fill: 'rgba(20,184,166,0.16)', path: '#facc15' },
  standard: { stroke: '#f59e0b', accent: '#fbbf24', fill: 'rgba(245,158,11,0.16)', path: '#38bdf8' },
  showcase: { stroke: '#f43f5e', accent: '#fb7185', fill: 'rgba(244,63,94,0.16)', path: '#fde047' },
};

function escapeXml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatCompactCount(decStr) {
  const n = Number(decStr);
  if (!Number.isFinite(n)) return decStr;
  if (n < 10_000) return n.toLocaleString('en-US');
  if (n < 1e6) return `${(n / 1e3).toFixed(1)}k`;
  if (n < 1e9) return `${(n / 1e6).toFixed(2)}M`;
  if (n < 1e12) return `${(n / 1e9).toFixed(2)}B`;
  return `${(n / 1e12).toFixed(2)}T`;
}

function decodePrefixHex(hex, width, prefixRows) {
  const rows = [];
  for (let r = 0; r < prefixRows; r++) {
    rows.push(parseInt(hex.slice(r * 2, r * 2 + 2), 16));
  }
  return rows;
}

export function renderUnitSvg(entry, { accepted = false } = {}) {
  const palette = TIER_COLORS[entry.tier] ?? TIER_COLORS.starter;
  const W = entry.width ?? entry.range.width;
  const H = entry.height ?? entry.range.height;
  const P = entry.range.prefix_rows;

  const plotX = 18;
  const plotY = 34;
  const plotW = 124;
  const plotH = 98;
  const cell = Math.min(plotW / W, plotH / H);
  const gridW = cell * W;
  const gridH = cell * H;
  const ox = plotX + (plotW - gridW) / 2;
  const oy = plotY + (plotH - gridH) / 2;
  const pad = Math.max(1.2, cell * 0.12);
  const inner = Math.max(2, cell - pad * 2);
  const rad = Math.min(3, inner * 0.22);

  const cells = [];
  let pathSvg = '';

  if (accepted && entry.result?.tortuous_witness) {
    const rows = decodeLatticeHex(entry.result.tortuous_witness, W, H);
    const info = inspectLattice(rows, W, H);
    const pathSet = new Set(info.shortestPath.map(([r, c]) => `${r},${c}`));
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const open = ((rows[r] >> c) & 1) === 1;
        const onPath = pathSet.has(`${r},${c}`);
        const x = (ox + c * cell + pad).toFixed(1);
        const y = (oy + r * cell + pad).toFixed(1);
        const fill = onPath ? palette.path : open ? palette.stroke : '#1e293b';
        const op = onPath ? '0.96' : open ? '0.78' : '0.85';
        cells.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="${fill}" opacity="${op}"/>`);
      }
    }
    if (info.shortestPath.length >= 2) {
      const d = info.shortestPath
        .map(([r, c], idx) => {
          const cx = (ox + (c + 0.5) * cell).toFixed(1);
          const cy = (oy + (r + 0.5) * cell).toFixed(1);
          return `${idx === 0 ? 'M' : 'L'}${cx},${cy}`;
        })
        .join(' ');
      pathSvg = `<path d="${d}" fill="none" stroke="#ffffff" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" opacity="0.92"/>`;
    }
  } else {
    const firstRows = decodePrefixHex(entry.range.first_prefix, W, P);
    for (let r = 0; r < H; r++) {
      for (let c = 0; c < W; c++) {
        const x = (ox + c * cell + pad).toFixed(1);
        const y = (oy + r * cell + pad).toFixed(1);
        if (r < P) {
          const open = ((firstRows[r] >> c) & 1) === 1;
          const fill = open ? palette.stroke : '#1e293b';
          const op = open ? '0.82' : '0.85';
          cells.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="${fill}" opacity="${op}"/>`);
        } else {
          cells.push(`<rect x="${x}" y="${y}" width="${inner.toFixed(1)}" height="${inner.toFixed(1)}" rx="${rad.toFixed(1)}" fill="none" stroke="${palette.stroke}" stroke-opacity="0.32" stroke-width="0.9" stroke-dasharray="2 1.5"/>`);
        }
      }
    }
    const splitY = (oy + P * cell).toFixed(1);
    pathSvg = `<line x1="${(ox - 3).toFixed(1)}" y1="${splitY}" x2="${(ox + gridW + 3).toFixed(1)}" y2="${splitY}" stroke="${palette.accent}" stroke-width="1.1" stroke-dasharray="3 2" opacity="0.8"/>`;
  }

  const tag = entry.is_frontier ? 'FRONTIER' : entry.isSeed ? 'SEED' : 'KNOWN';
  const estLabel = entry.estimated_core_minutes >= 60
    ? `${entry.estimated_core_minutes / 60}h CPU`
    : `${entry.estimated_core_minutes}m CPU`;
  const footer = accepted
    ? `${W}x${H} · ${formatCompactCount(entry.result.spanning_configs)} span · L=${entry.result.max_chemical_distance}`
    : `${W}x${H} · ${entry.tier} · ${estLabel}`;

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 160 160" width="160" height="160" role="img" aria-label="${escapeXml(entry.id)} ${escapeXml(entry.title)}">`,
    `  <rect x="1" y="1" width="158" height="158" rx="12" fill="#0b1120" stroke="${palette.stroke}" stroke-opacity="${accepted ? '0.85' : '0.45'}" stroke-width="1.5"/>`,
    `  <rect x="8" y="8" width="144" height="20" rx="5" fill="${palette.fill}"/>`,
    `  <text x="14" y="21" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10" font-weight="700" fill="#f8fafc">${escapeXml(entry.id)}</text>`,
    `  <text x="146" y="21" text-anchor="end" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="8.5" font-weight="700" fill="${palette.accent}">${tag}</text>`,
    `  <g>${cells.join('')}</g>`,
    `  ${pathSvg}`,
    `  <text x="80" y="148" text-anchor="middle" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="8.8" fill="#cbd5e1">${escapeXml(footer)}</text>`,
    `</svg>`,
    '',
  ].join('\n');
}

export function writeThumbnails(index, { root = ROOT, check = false } = {}) {
  const dir = join(resolve(root), 'thumbs');
  mkdirSync(dir, { recursive: true });
  let changed = 0;

  const emit = (filename, svg) => {
    const filePath = join(dir, filename);
    const prev = existsSync(filePath) ? readFileSync(filePath, 'utf8') : null;
    if (prev !== svg) {
      if (check) throw new Error(`thumbs/${filename} is out of date`);
      writeFileSync(filePath, svg, { mode: 0o644 });
      changed++;
    }
  };

  for (const unit of index.accepted ?? []) {
    emit(`${unit.id}.svg`, renderUnitSvg(unit, { accepted: true }));
  }
  for (const slot of index.openSlots ?? []) {
    emit(`slot-${slot.id}.svg`, renderUnitSvg(slot, { accepted: false }));
  }
  return { changed, total: (index.accepted?.length ?? 0) + (index.openSlots?.length ?? 0) };
}

if (import.meta.main) {
  const indexPath = join(ROOT, 'units', 'index.json');
  const index = JSON.parse(readFileSync(indexPath, 'utf8'));
  const check = process.argv.includes('--check');
  const res = writeThumbnails(index, { root: ROOT, check });
  console.log(`thumbs: ${res.total} svgs (${res.changed} updated)`);
}
