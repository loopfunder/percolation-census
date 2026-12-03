// Site state machine (spec 27B), replay ordering, click-to-claim & presence (spec 28B),
// and public copy-rule tests for Percolation Census.
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { LiveCensus, pollCensus } from '../src/live.js';
import { ReplayController, buildReplaySchedule } from '../src/replay.js';
import { connectPresence, sanitizePresence } from '../src/presence.js';
import { claimUrlFor } from '../src/data.js';

const ROOT = fileURLToPath(new URL('../', import.meta.url));

test('spec 27B live state machine handles claimed -> submitted -> accepted, released, removed, and offline fallback', async () => {
  const state = new LiveCensus();
  const baseIndex = JSON.parse(readFileSync(join(ROOT, 'units', 'index.json'), 'utf8'));
  state.applyIndex(baseIndex, 1000);

  // Claimed -> submitted -> accepted
  state.applyActivity({
    cursor: 'c1',
    live: [{ item_id: 'p004', title: 'Unit p004', handle: '~ada', state: 'claimed', since: '2026-12-01T10:00:00Z' }],
    events: [{ seq: 1, at: '2026-12-01T10:00:00Z', kind: 'claimed', item_id: 'p004', title: 'Unit p004', handle: '~ada' }],
  });
  assert.equal(state.liveStateFor('p004')?.state, 'claimed');
  assert.equal(state.liveStateFor('p004')?.handle, '~ada');

  state.applyActivity({
    cursor: 'c2',
    live: [{ item_id: 'p004', title: 'Unit p004', handle: '~ada', state: 'agreeing', since: '2026-12-01T10:04:00Z' }],
    events: [{ seq: 2, at: '2026-12-01T10:04:00Z', kind: 'submitted', item_id: 'p004', title: 'Unit p004', handle: '~ada' }],
  });
  assert.equal(state.liveStateFor('p004')?.state, 'agreeing');

  state.applyActivity({
    cursor: 'c3',
    live: [],
    events: [{ seq: 3, at: '2026-12-01T10:05:00Z', kind: 'accepted', item_id: 'p004', title: 'Unit p004', handle: '~ada' }],
  });
  assert.equal(state.liveStateFor('p004'), null);
  assert.equal(state.creditFor('p004'), '~ada');
  assert.equal(state.fresh.has('p004'), true);

  // Claimed -> released
  state.applyActivity({
    cursor: 'c4',
    live: [{ item_id: 'p005', title: 'Unit p005', handle: '~lin', state: 'claimed', since: '2026-12-01T10:06:00Z' }],
    events: [{ seq: 4, at: '2026-12-01T10:06:00Z', kind: 'claimed', item_id: 'p005', title: 'Unit p005', handle: '~lin' }],
  });
  assert.equal(state.liveStateFor('p005')?.state, 'claimed');
  state.applyActivity({
    cursor: 'c5',
    live: [],
    events: [{ seq: 5, at: '2026-12-01T10:07:00Z', kind: 'released', item_id: 'p005', title: 'Unit p005', handle: '~lin' }],
  });
  assert.equal(state.liveStateFor('p005'), null);

  // Accepted -> removed
  state.applyActivity({
    cursor: 'c6',
    live: [],
    events: [{ seq: 6, at: '2026-12-01T10:08:00Z', kind: 'removed', item_id: 'p003', title: '5x5', handle: '~mod' }],
  });
  const vis = state.visibleIndex();
  assert.equal(vis.accepted.some((u) => u.id === 'p003'), false);
  assert.equal(vis.openSlots.some((s) => s.id === 'p003'), true);

  // Offline fallback: desk fails, local index succeeds
  const offline = new LiveCensus();
  const fakeFetch = async (url) => {
    if (String(url).includes('api/desk')) throw new Error('network down');
    return { ok: true, json: async () => baseIndex };
  };
  await pollCensus(offline, fakeFetch, 5000);
  assert.equal(offline.deskOnline, false);
  assert.equal(offline.index.accepted.length, 3);
  assert.ok(offline.retryAt > 5000);
});

test('spec 27B replay ordering, removals, and deterministic end state identical to live', () => {
  const index = JSON.parse(readFileSync(join(ROOT, 'units', 'index.json'), 'utf8'));
  const timeline = {
    project: 'percolation-census',
    items: [
      { item_id: 'p002', title: '4x4', handle: '~b', accepted_at: '2026-12-01T02:00:00Z', removed_at: null },
      { item_id: 'p001', title: '3x3', handle: '~a', accepted_at: '2026-12-01T01:00:00Z', removed_at: '2026-12-01T02:30:00Z' },
      { item_id: 'p003', title: '5x5', handle: '~c', accepted_at: '2026-12-01T03:00:00Z', removed_at: null },
    ],
  };
  const schedule = buildReplaySchedule(index, timeline);
  assert.equal(schedule.steps.length, 4);
  assert.equal(schedule.steps[0].item_id, 'p001');
  assert.equal(schedule.steps[0].kind, 'add');
  assert.equal(schedule.steps[2].item_id, 'p001');
  assert.equal(schedule.steps[2].kind, 'remove');

  const ctrl = new ReplayController(index, timeline);
  assert.equal(ctrl.snapshot().accepted.length, 0);
  ctrl.seek(schedule.steps.length);
  const end = ctrl.snapshot();
  assert.deepEqual(end.accepted.map((u) => u.id), ['p002', 'p003']);

  // Without removals, end state matches live index accepted ids identically
  const cleanCtrl = new ReplayController(index, null);
  cleanCtrl.seek(cleanCtrl.totalSteps);
  assert.deepEqual(
    cleanCtrl.snapshot().accepted.map((u) => u.id),
    index.accepted.map((u) => u.id),
  );
});

test('spec 28B click-to-claim URLs and visitor presence sanitization with fake module', async () => {
  assert.equal(claimUrlFor('p004'), 'https://loopfunder.com/help-build/percolation-census?claim=p004');

  const sanitized = sanitizePresence([
    { x: -1, y: 2, handle: '<script>alert(1)</script>', slot: 'p004' },
    { x: 0.4, y: 0.6, handle: '~ada', slot: 'p099' },
    { x: NaN, y: 0.5, handle: '~bad' },
  ]);
  assert.equal(sanitized.length, 2);
  assert.deepEqual(sanitized[0], { x: 0, y: 1, handle: 'a visitor', slot: 'p004' });
  assert.deepEqual(sanitized[1], { x: 0.4, y: 0.6, handle: '~ada', slot: 'p099' });

  let pushed = null;
  let joinedSlug = null;
  let moved = null;
  let left = false;
  let cb = null;
  const fakeLoader = async () => ({
    async join(slug, opts) {
      joinedSlug = slug;
      cb = opts.onChange;
    },
    move(pt) { moved = pt; },
    leave() { left = true; },
  });

  const client = await connectPresence({
    loader: fakeLoader,
    reducedMotion: false,
    onChange: (snap) => { pushed = snap; },
  });
  assert.equal(joinedSlug, 'percolation-census');
  cb([{ x: 0.2, y: 0.8, handle: '~kai', slot: 'p010' }]);
  assert.equal(pushed.count, 1);
  assert.equal(pushed.markers[0].handle, '~kai');
  client.move({ x: 0.5, y: 0.5, slot: 'p010' });
  assert.deepEqual(moved, { x: 0.5, y: 0.5, slot: 'p010' });
  client.setHidden(true);
  assert.equal(pushed.markers.length, 0);
  client.leave();
  assert.equal(left, true);
});

test('public copy obeys all forbidden-word and punctuation rules', () => {
  const forbidden = [
    /\btokens?\b/i,
    /\bsokoban\b/i,
    /\b(?:openai|anthropic|claude|chatgpt|gpt-?\d|gemini|deepmind|llama|copilot|codex)\b/i,
    /\b(?:money|prizes?|bount(?:y|ies)|cash|dollars?|earn\s+money|paid\s+out)\b/i,
  ];
  const publicFiles = [
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    'docs/FORMAT.md',
    'docs/QUALITY.md',
    'desk/words.json',
    'index.html',
  ];
  for (const rel of publicFiles) {
    const text = readFileSync(join(ROOT, rel), 'utf8');
    for (const re of forbidden) {
      assert.doesNotMatch(text, re, `forbidden pattern ${re} found in ${rel}`);
    }
    // Check no exclamation marks in public copy (allowing <!DOCTYPE html> and HTML comments)
    const stripped = rel.endsWith('.html')
      ? text.replace(/<!DOCTYPE[^>]*>/gi, '').replace(/<!--[\s\S]*?-->/g, '')
      : text;
    assert.doesNotMatch(stripped, /!/, `exclamation mark found in public copy ${rel}`);
  }
  const itemDir = join(ROOT, 'desk', 'items');
  for (const file of readdirSync(itemDir)) {
    if (!file.endsWith('.json')) continue;
    const item = JSON.parse(readFileSync(join(itemDir, file), 'utf8'));
    const blob = [item.title, item.brief, item.acceptance, item.detail?.summary, item.detail?.effort?.why, ...(item.detail?.needs ?? [])].join('\n');
    for (const re of forbidden) {
      assert.doesNotMatch(blob, re, `forbidden pattern ${re} in desk/items/${file}`);
    }
    assert.doesNotMatch(blob, /!/, `exclamation mark in desk/items/${file}`);
  }
});
