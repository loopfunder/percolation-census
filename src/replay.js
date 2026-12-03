// Spec 27B deterministic replay schedule and controller for Percolation Census.
// Replays accepted units in accepted_at order (removing any at removed_at)
// with time compression (whole history in ~40 s, never slower than 1 piece per 250 ms)
// and guarantees an end state identical to the live census.

export function buildReplaySchedule(index, timeline) {
  const acceptedById = new Map((index?.accepted ?? []).map((u) => [u.id, u]));
  const events = [];

  if (timeline && Array.isArray(timeline.items) && timeline.items.length > 0) {
    for (const row of timeline.items) {
      if (!row || !acceptedById.has(row.item_id)) continue;
      events.push({
        at: row.accepted_at || '2026-12-01T00:00:00Z',
        kind: 'add',
        item_id: row.item_id,
        handle: row.handle || acceptedById.get(row.item_id).author || 'Loopfunder',
      });
      if (row.removed_at) {
        events.push({
          at: row.removed_at,
          kind: 'remove',
          item_id: row.item_id,
          handle: row.handle || '',
        });
      }
    }
    // Include any local accepted units not yet in the desk timeline (such as seeds).
    const seen = new Set(events.map((e) => e.item_id));
    for (const u of index.accepted ?? []) {
      if (!seen.has(u.id)) {
        events.push({
          at: '2026-12-01T00:00:00Z',
          kind: 'add',
          item_id: u.id,
          handle: u.author || 'Loopfunder',
        });
      }
    }
  } else {
    for (const [idx, u] of (index?.accepted ?? []).entries()) {
      const ts = new Date(Date.UTC(2026, 11, 1, 0, idx, 0)).toISOString();
      events.push({
        at: ts,
        kind: 'add',
        item_id: u.id,
        handle: u.author || 'Loopfunder',
      });
    }
  }

  events.sort((a, b) => {
    const cmp = a.at.localeCompare(b.at, 'en');
    if (cmp !== 0) return cmp;
    if (a.kind !== b.kind) return a.kind === 'add' ? -1 : 1;
    return a.item_id.localeCompare(b.item_id, 'en');
  });

  const stepCount = events.length;
  const stepMs = stepCount > 0 ? Math.min(250, Math.max(25, Math.floor(40_000 / stepCount))) : 250;
  return { steps: events, stepMs };
}

export class ReplayController {
  constructor(index, timeline) {
    this.baseIndex = index;
    const { steps, stepMs } = buildReplaySchedule(index, timeline);
    this.steps = steps;
    this.stepMs = stepMs;
    this.cursor = 0;
    this.speed = 1;
    this.playing = false;
    this.acceptedById = new Map((index?.accepted ?? []).map((u) => [u.id, u]));
  }

  get totalSteps() {
    return this.steps.length;
  }

  seek(step) {
    this.cursor = Math.max(0, Math.min(this.steps.length, Math.floor(step)));
    return this.snapshot();
  }

  advance() {
    if (this.cursor >= this.steps.length) {
      this.playing = false;
      return this.snapshot();
    }
    this.cursor++;
    if (this.cursor >= this.steps.length) this.playing = false;
    return this.snapshot();
  }

  snapshot() {
    const present = new Map();
    let lastEvent = null;
    for (let i = 0; i < this.cursor; i++) {
      const ev = this.steps[i];
      lastEvent = ev;
      if (ev.kind === 'add') {
        const unit = this.acceptedById.get(ev.item_id);
        if (unit) present.set(ev.item_id, { ...unit, author: ev.handle || unit.author });
      } else if (ev.kind === 'remove') {
        present.delete(ev.item_id);
      }
    }

    const accepted = [...present.values()].sort((a, b) => a.id.localeCompare(b.id, 'en'));
    const presentIds = new Set(accepted.map((u) => u.id));
    const hiddenAccepted = (this.baseIndex?.accepted ?? [])
      .filter((u) => !presentIds.has(u.id))
      .map((u) => ({
        id: u.id,
        title: u.title,
        tier: u.tier,
        points: u.points,
        agree: 2,
        band: u.band,
        width: u.width,
        height: u.height,
        band_index: u.band_index,
        band_total: u.band_total,
        is_frontier: u.is_frontier,
        transpose_of: u.transpose_of,
        estimated_core_minutes: u.estimated_core_minutes,
        range: u.range,
        detail: u.detail,
      }));
    const openSlots = [...(this.baseIndex?.openSlots ?? []), ...hiddenAccepted]
      .sort((a, b) => a.id.localeCompare(b.id, 'en'));

    let span = 0n;
    let both = 0n;
    let mass = 0n;
    let coreSec = 0;
    for (const u of accepted) {
      span += BigInt(u.result.spanning_configs);
      both += BigInt(u.result.both_spanning_configs);
      mass += BigInt(u.result.mass_sum);
      coreSec += u.measured?.core_seconds ?? u.estimated_core_minutes * 60;
    }

    return {
      ...this.baseIndex,
      accepted,
      openSlots,
      totals: {
        ...this.baseIndex.totals,
        spanning_configs: span.toString(),
        both_spanning_configs: both.toString(),
        mass_sum: mass.toString(),
        accepted_units: accepted.length,
        open_units: openSlots.length,
        measured_core_hours: Math.round((coreSec / 3600) * 1000) / 1000,
      },
      replayMeta: {
        cursor: this.cursor,
        totalSteps: this.steps.length,
        lastEvent,
        at: lastEvent?.at ?? null,
      },
    };
  }
}
