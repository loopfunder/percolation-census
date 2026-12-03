// Main browser controller for Percolation Census.
// Implements live desk polling (spec 27B), deterministic replay (?replay=1),
// clickable open slots with claim links (spec 28B), visitor presence,
// and exact lattice & polynomial inspection.
import { boardUrl, claimUrlFor, readTimeline } from './data.js';
import { LiveCensus, POLL_INTERVAL_MS, pollCensus } from './live.js';
import { connectPresence } from './presence.js';
import { ReplayController } from './replay.js';
import {
  formatBigInt,
  formatRelativeTime,
  renderChemDistSvg,
  renderLatticeSvg,
  renderProbabilityCurveSvg,
} from './render.js';

const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const liveState = new LiveCensus();

let replay = null;
let replayTimer = null;
let selectedId = null;
let selectedBand = '5x5';
let tierFilter = 'all';
let presenceClient = null;
let presenceSnapshot = { count: 0, visible: !reducedMotion, markers: [] };

const $ = (sel) => document.querySelector(sel);

function activeIndex() {
  return replay ? replay.snapshot() : liveState.visibleIndex();
}

function allEntries(index) {
  const map = new Map();
  for (const u of index.accepted ?? []) map.set(u.id, { ...u, _accepted: true });
  for (const s of index.openSlots ?? []) map.set(s.id, { ...s, _accepted: false });
  return map;
}

function renderTotals(index) {
  const t = index.totals;
  $('#stat-spanning').textContent = formatBigInt(t.spanning_configs);
  $('#stat-both').textContent = formatBigInt(t.both_spanning_configs);
  $('#stat-units').textContent = `${t.accepted_units} / ${t.total_units}`;
  $('#stat-hours').textContent = `${t.measured_core_hours.toFixed(2)} core-h`;
  $('#board-link').href = boardUrl();
}

function esc(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeLiveState(state) {
  return ['claimed', 'submitted', 'review'].includes(state) ? state : 'active';
}

function renderBandTabs(index) {
  const container = $('#band-tabs');
  container.replaceChildren();
  for (const band of index.bands ?? []) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `band-tab${band.band === selectedBand ? ' active' : ''}${band.is_frontier ? ' frontier' : ''}${band.complete ? ' complete' : ''}`;
    btn.setAttribute('aria-pressed', String(band.band === selectedBand));
    const status = band.complete
      ? (band.matches_known_total ? 'verified' : 'complete')
      : `${band.accepted_units}/${band.total_units}`;
    const strong = document.createElement('strong');
    strong.textContent = band.band;
    const span = document.createElement('span');
    span.textContent = status;
    btn.append(strong, span);
    btn.addEventListener('click', () => {
      selectedBand = band.band;
      renderAnalytics(activeIndex());
      renderBandTabs(activeIndex());
    });
    container.appendChild(btn);
  }
}

function renderAnalytics(index) {
  const band = (index.bands ?? []).find((b) => b.band === selectedBand) ?? index.bands?.[0];
  if (!band) return;
  $('#chart-band-title').textContent = `${band.band} lattice (${band.sites} sites, ${band.accepted_units} of ${band.total_units} blocks accepted)`;
  const note = band.complete && band.matches_known_total
    ? `Exact total ${formatBigInt(band.spanning_configs)} matches the independent transfer-matrix reference.`
    : band.transpose_of
      ? `Transpose partner ${band.transpose_of} shares an identical bi-spanning polynomial Sboth(k).`
      : `Known vertical spanning target: ${formatBigInt(band.known_total_sv)} configurations.`;
  $('#chart-band-note').textContent = note;
  $('#prob-chart').innerHTML = renderProbabilityCurveSvg(band);
  $('#chem-chart').innerHTML = renderChemDistSvg(band);
}

function renderMap(index) {
  const host = $('#census-map');
  host.replaceChildren();

  const entries = allEntries(index);
  let frontierInserted = false;

  for (const band of index.bands ?? []) {
    if (band.is_frontier && !frontierInserted) {
      frontierInserted = true;
      const divider = document.createElement('div');
      divider.className = 'frontier-divider';
      divider.setAttribute('role', 'separator');
      divider.innerHTML = '<span>Frontier Line — beyond a single laptop in one sitting</span>';
      host.appendChild(divider);
    }

    const bandItems = [...entries.values()]
      .filter((e) => e.band === band.band)
      .filter((e) => tierFilter === 'all' || e.tier === tierFilter)
      .sort((a, b) => a.id.localeCompare(b.id, 'en'));

    if (bandItems.length === 0) continue;

    const group = document.createElement('section');
    group.className = `band-group${band.is_frontier ? ' is-frontier' : ''}`;
    group.setAttribute('aria-label', `${band.band} lattice units`);

    const hdr = document.createElement('div');
    hdr.className = 'band-group-head';
    const badge = band.is_seed
      ? 'Calibration seed'
      : band.is_frontier
        ? `Frontier · ${band.tier}`
        : `Known ladder · ${band.tier}`;
    const verifiedBadge = band.complete && band.matches_known_total ? ' · verified' : '';
    hdr.innerHTML = `
      <div>
        <h3>${esc(band.band)} square lattice <span class="muted">(${esc(band.sites)} sites)</span></h3>
        <p class="band-meta">${esc(badge)}${esc(verifiedBadge)} · ${esc(band.accepted_units)}/${esc(band.total_units)} blocks · target ${esc(formatBigInt(band.known_total_sv))} spanning</p>
      </div>
    `;
    group.appendChild(hdr);

    const grid = document.createElement('div');
    grid.className = 'unit-grid';
    for (const item of bandItems) {
      const liveInfo = replay ? null : liveState.liveStateFor(item.id);
      const isFresh = !replay && liveState.fresh.has(item.id);
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.dataset.id = item.id;
      const safeState = liveInfo ? safeLiveState(liveInfo.state) : null;
      const stateCls = item._accepted
        ? `accepted${isFresh ? ' fresh' : ''}`
        : safeState
          ? `live-${safeState}`
          : 'open';
      btn.className = `unit-tile tier-${item.tier} ${stateCls}${selectedId === item.id ? ' selected' : ''}`;
      const statusText = item._accepted
        ? `accepted by ${liveState.creditFor(item.id) || item.author}`
        : liveInfo
          ? `${safeState} by ${liveInfo.handle}`
          : `open ${item.tier} unit`;
      btn.setAttribute('aria-label', `${item.id}, ${item.band} lattice, ${statusText}`);
      btn.title = `${item.id} · ${item.band} · ${statusText}`;
      const idSpan = document.createElement('span');
      idSpan.className = 'tile-id';
      idSpan.textContent = item.id;
      btn.appendChild(idSpan);
      if (liveInfo) {
        const badgeSpan = document.createElement('span');
        badgeSpan.className = 'tile-badge';
        badgeSpan.textContent = safeState === 'claimed' ? 'C' : '...';
        btn.appendChild(badgeSpan);
      }
      btn.addEventListener('click', () => {
        selectUnit(item.id, true);
      });
      btn.addEventListener('focus', () => notifyPresenceFocus(btn, item.id));
      btn.addEventListener('mouseenter', () => notifyPresenceFocus(btn, item.id));
      grid.appendChild(btn);
    }
    group.appendChild(grid);
    host.appendChild(group);
  }

  renderPresenceOverlay();
}

function notifyPresenceFocus(el, itemId) {
  if (!presenceClient) return;
  const stage = $('#map-section');
  if (!stage) return;
  const sr = stage.getBoundingClientRect();
  const er = el.getBoundingClientRect();
  if (sr.width <= 0 || sr.height <= 0) return;
  const x = (er.left + er.width / 2 - sr.left) / sr.width;
  const y = (er.top + er.height / 2 - sr.top) / sr.height;
  presenceClient.move({ x, y, slot: itemId });
}

function renderPresenceOverlay() {
  const countEl = $('#presence-count');
  const layer = $('#presence-layer');
  if (!countEl || !layer) return;
  const n = presenceSnapshot.count;
  countEl.textContent = n === 1 ? '1 person here' : `${n} people here`;
  layer.replaceChildren();
  if (!presenceSnapshot.visible) return;
  for (const peer of presenceSnapshot.markers) {
    const dot = document.createElement('div');
    dot.className = 'presence-dot';
    dot.style.left = `${(peer.x * 100).toFixed(2)}%`;
    dot.style.top = `${(peer.y * 100).toFixed(2)}%`;
    const tag = document.createElement('span');
    tag.className = 'presence-label';
    tag.textContent = peer.handle;
    dot.appendChild(tag);
    layer.appendChild(dot);
  }
}

function renderInspector(index) {
  const entries = allEntries(index);
  const entry = (selectedId && entries.get(selectedId)) || index.accepted?.[index.accepted.length - 1] || index.openSlots?.[0];
  if (!entry) return;
  selectedId = entry.id;

  const liveInfo = replay ? null : liveState.liveStateFor(entry.id);
  const panel = $('#inspector');
  const accepted = entry._accepted;
  const author = accepted ? (liveState.creditFor(entry.id) || entry.author || 'Loopfunder') : null;
  const estLabel = entry.estimated_core_minutes >= 60
    ? `${entry.estimated_core_minutes / 60} core-hours CPU`
    : `${entry.estimated_core_minutes} core-minutes CPU`;

  const svgHtml = renderLatticeSvg(entry, { accepted });

  if (accepted) {
    const hours = `${estLabel} (nominal tier cost)`;
    const r = entry.result;
    panel.innerHTML = `
      <div class="inspector-head">
        <span class="pill tier-${esc(entry.tier)}">${entry.isSeed ? 'seed' : esc(entry.tier)}</span>
        <span class="pill pill-ok">accepted</span>
      </div>
      <h3>${esc(entry.id)}: ${esc(entry.title)}</h3>
      <p class="credit-line">Placed by <strong>${esc(author)}</strong> · ${esc(hours)}</p>
      <div class="inspector-visual">
        ${svgHtml}
        <p class="visual-caption">Most tortuous spanning configuration in this block (shortest crossing path length ${esc(r.max_chemical_distance)}, white path from top to bottom).</p>
      </div>
      <dl class="stat-list">
        <div><dt>Lattice</dt><dd>${esc(r.width)} x ${esc(r.height)} (${esc(r.sites)} sites)</dd></div>
        <div><dt>Top-to-bottom spanning</dt><dd>${esc(formatBigInt(r.spanning_configs))}</dd></div>
        <div><dt>Bi-spanning (both ways)</dt><dd>${esc(formatBigInt(r.both_spanning_configs))}</dd></div>
        <div><dt>Spanning-cluster mass sum</dt><dd>${esc(formatBigInt(r.mass_sum))}</dd></div>
        <div><dt>Chemical distance range</dt><dd>${esc(r.min_chemical_distance)} to ${esc(r.max_chemical_distance)} sites</dd></div>
        <div><dt>Prefix range</dt><dd><code>${esc(entry.range.first_prefix)}..${esc(entry.range.last_prefix)}</code> (${esc(r.prefix_count)} prefixes)</dd></div>
        <div><dt>Running digest</dt><dd><code>${esc(entry.digest.slice(0, 16))}...</code></dd></div>
      </dl>
    `;
  } else {
    const liveBanner = liveInfo
      ? `<p class="live-banner">Currently <strong>${esc(safeLiveState(liveInfo.state))}</strong> by <strong>${esc(liveInfo.handle)}</strong> (${esc(formatRelativeTime(liveInfo.since))}).</p>`
      : '';
    const needsItems = (entry.detail?.needs ?? []).map((n) => `<li>${esc(n)}</li>`).join('');
    panel.innerHTML = `
      <div class="inspector-head">
        <span class="pill tier-${esc(entry.tier)}">${esc(entry.tier)}</span>
        <span class="pill">${esc(entry.points)} ${entry.points === 1 ? 'point' : 'points'}</span>
        <span class="pill">agree: ${esc(entry.agree ?? 2)}</span>
      </div>
      <h3>${esc(entry.id)}: ${esc(entry.title)}</h3>
      ${liveBanner}
      <p class="slot-summary">${esc(entry.detail?.summary ?? '')}</p>
      <div class="inspector-visual">
        ${svgHtml}
        <p class="visual-caption">Fixed top ${esc(entry.range.prefix_rows)} rows (sample prefix <code>${esc(entry.range.first_prefix)}</code>) above dashed unsearched lower rows.</p>
      </div>
      <dl class="stat-list">
        <div><dt>Estimated compute</dt><dd>${esc(estLabel)}</dd></div>
        <div><dt>Prefix range</dt><dd><code>${esc(entry.range.first_prefix)}..${esc(entry.range.last_prefix)}</code> (${esc(entry.range.end_index - entry.range.start_index)} prefixes)</dd></div>
        <div><dt>Verification</dt><dd>Spot check + 2-way blind agreement</dd></div>
      </dl>
      <ul class="needs-list">${needsItems}</ul>
      <div class="claim-actions">
        <a class="btn-primary" id="claim-slot-link" href="${esc(claimUrlFor(entry.id))}" target="_blank" rel="noopener">Claim this spot</a>
      </div>
      <p class="how-it-works">How it works: claim this unit on Loopfunder, let your agent start the deterministic worker on your machine, and submit the verified result bytes directly to the desk.</p>
    `;
  }
}

function renderHappeningNow() {
  const list = $('#activity-list');
  if (!list) return;
  list.replaceChildren();
  const items = [];
  for (const row of liveState.live.values()) {
    items.push(`${row.item_id} ${row.state} by ${row.handle} (${formatRelativeTime(row.since)})`);
  }
  const recent = [...liveState.events].reverse().slice(0, 6);
  for (const ev of recent) {
    items.push(`${ev.item_id} ${ev.kind} by ${ev.handle || 'contributor'} (${formatRelativeTime(ev.at)})`);
  }
  if (items.length === 0) {
    const li = document.createElement('li');
    li.className = 'muted';
    li.textContent = liveState.deskOnline
      ? 'No units currently in flight. Pick any open block on the map to begin.'
      : 'Showing published census snapshot. Live desk updates reconnect automatically when reachable.';
    list.appendChild(li);
    return;
  }
  for (const text of items.slice(0, 8)) {
    const li = document.createElement('li');
    li.textContent = text;
    list.appendChild(li);
  }
}

function selectUnit(id, updateHash = false) {
  selectedId = id;
  if (updateHash && window.location.hash !== `#${id}`) {
    window.history.replaceState(null, '', `#${id}`);
  }
  const idx = activeIndex();
  if (!idx) return;
  const entry = allEntries(idx).get(id);
  if (entry && entry.band !== selectedBand) {
    selectedBand = entry.band;
    renderBandTabs(idx);
    renderAnalytics(idx);
  }
  renderMap(idx);
  renderInspector(idx);
}

function renderAll() {
  const idx = activeIndex();
  if (!idx) return;
  renderTotals(idx);
  renderBandTabs(idx);
  renderAnalytics(idx);
  renderMap(idx);
  renderInspector(idx);
  renderHappeningNow();
  if (replay) updateReplayUi(idx);
}

function updateReplayUi(snap) {
  const panel = $('#replay-panel');
  panel.hidden = false;
  panel.dataset.ready = 'true';
  const scrub = $('#replay-scrub');
  scrub.max = String(replay.totalSteps);
  scrub.value = String(replay.cursor);
  $('#replay-status').textContent = `${snap.accepted.length} / ${snap.totals.total_units} blocks · ${snap.replayMeta.at ? snap.replayMeta.at.slice(0, 10) : 'start'}`;
  $('#replay-play').textContent = replay.playing ? 'Pause' : 'Play';
}

function stopReplayTimer() {
  if (replayTimer) {
    clearInterval(replayTimer);
    replayTimer = null;
  }
}

function startReplayPlayback() {
  stopReplayTimer();
  if (!replay) return;
  if (replay.cursor >= replay.totalSteps) replay.seek(0);
  replay.playing = true;
  const tickMs = Math.max(16, Math.floor(replay.stepMs / replay.speed));
  replayTimer = setInterval(() => {
    if (!replay || !replay.playing) {
      stopReplayTimer();
      return;
    }
    replay.advance();
    renderAll();
    if (!replay.playing) stopReplayTimer();
  }, tickMs);
  renderAll();
}

async function enterReplayMode() {
  const idx = liveState.visibleIndex();
  if (!idx) return;
  let timeline = null;
  try {
    timeline = await readTimeline();
  } catch {
    timeline = null;
  }
  replay = new ReplayController(idx, timeline);
  replay.seek(0);
  renderAll();
}

function exitReplayMode() {
  stopReplayTimer();
  replay = null;
  const panel = $('#replay-panel');
  panel.hidden = true;
  delete panel.dataset.ready;
  renderAll();
}

function bindControls() {
  $('#copy-agent-cmd').addEventListener('click', async () => {
    const cmd = $('#agent-cmd').textContent.trim();
    try {
      await navigator.clipboard.writeText(cmd);
      $('#copy-agent-cmd').textContent = 'Copied';
      setTimeout(() => { $('#copy-agent-cmd').textContent = 'Copy one-line start'; }, 1800);
    } catch {
      $('#copy-agent-cmd').textContent = 'Select text above';
    }
  });

  for (const btn of document.querySelectorAll('.tier-filter')) {
    btn.addEventListener('click', () => {
      tierFilter = btn.dataset.tier;
      for (const b of document.querySelectorAll('.tier-filter')) {
        b.classList.toggle('active', b === btn);
        b.setAttribute('aria-pressed', String(b === btn));
      }
      renderMap(activeIndex());
    });
  }

  $('#open-replay').addEventListener('click', () => {
    if (replay) exitReplayMode();
    else enterReplayMode();
  });

  $('#replay-live').addEventListener('click', exitReplayMode);
  $('#replay-play').addEventListener('click', () => {
    if (!replay) return;
    if (replay.playing) {
      replay.playing = false;
      stopReplayTimer();
      renderAll();
    } else {
      startReplayPlayback();
    }
  });
  $('#replay-scrub').addEventListener('input', (e) => {
    if (!replay) return;
    replay.playing = false;
    stopReplayTimer();
    replay.seek(Number(e.target.value));
    renderAll();
  });
  for (const btn of document.querySelectorAll('.replay-speed')) {
    btn.addEventListener('click', () => {
      if (!replay) return;
      replay.speed = Number(btn.dataset.speed) || 1;
      for (const b of document.querySelectorAll('.replay-speed')) {
        b.classList.toggle('active', b === btn);
      }
      if (replay.playing) startReplayPlayback();
    });
  }

  $('#toggle-presence').addEventListener('click', () => {
    const nextHidden = presenceSnapshot.visible;
    presenceSnapshot = { ...presenceSnapshot, visible: !nextHidden };
    presenceClient?.setHidden(nextHidden);
    $('#toggle-presence').textContent = presenceSnapshot.visible ? 'Hide visitors' : 'Show visitors';
    renderPresenceOverlay();
  });

  window.addEventListener('hashchange', () => {
    const h = window.location.hash.replace(/^#/, '');
    if (/^p[0-9]{3}$/.test(h)) selectUnit(h, false);
  });
}

async function init() {
  bindControls();
  await pollCensus(liveState, fetch, Date.now(), renderAll);

  const hashId = window.location.hash.replace(/^#/, '');
  if (/^p[0-9]{3}$/.test(hashId)) {
    selectedId = hashId;
  }
  renderAll();

  const params = new URLSearchParams(window.location.search);
  if (params.get('replay') === '1') {
    await enterReplayMode();
  }

  // Poll live desk state every 15 s while page is visible.
  setInterval(() => {
    if (document.visibilityState === 'visible' && !replay) {
      pollCensus(liveState, fetch, Date.now(), renderAll);
    }
  }, POLL_INTERVAL_MS);

  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible' && !replay) {
      pollCensus(liveState, fetch, Date.now(), renderAll);
    }
  });

  // Connect optional cross-origin presence (fails silently when unavailable).
  presenceClient = await connectPresence({
    reducedMotion,
    onChange: (snap) => {
      presenceSnapshot = snap;
      $('#toggle-presence').textContent = snap.visible ? 'Hide visitors' : 'Show visitors';
      renderPresenceOverlay();
    },
  });
  window.addEventListener('beforeunload', () => presenceClient?.leave());
}

init();
