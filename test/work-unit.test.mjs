// Work-unit verification, determinism, resume, and catalog integrity tests
// for Percolation Census.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  buildResultObject,
  canonicalAgreementBytes,
  computeRunningDigest,
  packSliceDigests,
  serializeResult,
  unpackSliceDigests,
} from '../tools/worker/lib.mjs';
import { runWorker } from '../tools/worker/run.mjs';
import { checkUnitText, validateWorkUnitItem } from '../tools/desk-check/work-unit.mjs';
import * as task from '../tools/worker/task.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const TEST_SHA = 'a'.repeat(40);

function makeMiniUnit(dir, id = 'p001') {
  const itemPath = join(dir, `${id}.json`);
  const item = JSON.parse(readFileSync(join(ROOT, 'desk', 'items', 'p002.json'), 'utf8'));
  const mini = { ...item, item_id: id, slot_path: `units/${id}.json` };
  writeFileSync(itemPath, JSON.stringify(mini, null, 2));
  return { itemPath, item: mini };
}

test('rejects lying worker (Layer 1 & Layer 2), skipped range, stale version, wrong unit, and bad witness', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'perc-wu-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { itemPath, item } = makeMiniUnit(dir, 'p002');
  const outPath = join(dir, 'p002.result.json');

  const run = await runWorker({
    unitFile: itemPath,
    outPath,
    threads: 2,
    agreement: true,
    quiet: true,
  });
  assert.equal(run.completed, true);
  const validText = readFileSync(outPath, 'utf8');
  const validObj = JSON.parse(validText);

  const ok = await checkUnitText(validText, {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(ok.ok, true, ok.errors?.join('; '));

  // 1. Lying worker (wrong result, recomputed running digest -> caught by Layer 1 consistency)
  const badSum = structuredClone(validObj);
  badSum.result.spanning_configs = String(BigInt(badSum.result.spanning_configs) + 1n);
  badSum.digest = computeRunningDigest({
    unitId: badSum.unit_id,
    workerVersion: badSum.worker_version,
    range: badSum.range,
    sliceDigestsB64: badSum.slice_digests,
    result: badSum.result,
  });
  const rBadSum = await checkUnitText(serializeResult(badSum), {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rBadSum.ok, false);

  // 2. Lying worker (internally consistent forged polynomial + forged slice digest -> caught by Layer 2 spot check)
  const forged = structuredClone(validObj);
  const unpacked = unpackSliceDigests(forged.slice_digests, item.spec.slice_count);
  for (let i = 0; i < unpacked.length; i++) unpacked[i] = 'deadbeefcafebabe';
  forged.slice_digests = packSliceDigests(unpacked);
  forged.digest = computeRunningDigest({
    unitId: forged.unit_id,
    workerVersion: forged.worker_version,
    range: forged.range,
    sliceDigestsB64: forged.slice_digests,
    result: forged.result,
  });
  const rForged = await checkUnitText(serializeResult(forged), {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rForged.ok, false);
  assert.match(rForged.errors[0], /spot check failed/);

  // 3. Skipped range
  const skipped = structuredClone(validObj);
  skipped.range = { ...skipped.range, end_index: skipped.range.end_index - 1 };
  skipped.digest = computeRunningDigest({
    unitId: skipped.unit_id,
    workerVersion: skipped.worker_version,
    range: skipped.range,
    sliceDigestsB64: skipped.slice_digests,
    result: skipped.result,
  });
  const rSkipped = await checkUnitText(serializeResult(skipped), {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rSkipped.ok, false);
  assert.match(rSkipped.errors[0], /range does not match/);

  // 4. Stale worker version
  const stale = structuredClone(validObj);
  stale.worker_version = '0.9.0';
  const rStale = await checkUnitText(serializeResult(stale), {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rStale.ok, false);
  assert.match(rStale.errors[0], /stale or unknown worker_version/);

  // 5. Result submitted for wrong unit slot
  const rWrongSlot = await checkUnitText(validText, {
    expectedId: 'p003',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rWrongSlot.ok, false);
  assert.match(rWrongSlot.errors[0], /not slot p003/);

  // 6. Forged tortuous witness (non-spanning all-zero grid)
  const badWitness = structuredClone(validObj);
  badWitness.result.tortuous_witness = '0'.repeat(badWitness.result.tortuous_witness.length);
  badWitness.digest = computeRunningDigest({
    unitId: badWitness.unit_id,
    workerVersion: badWitness.worker_version,
    range: badWitness.range,
    sliceDigestsB64: badWitness.slice_digests,
    result: badWitness.result,
  });
  const rBadWitness = await checkUnitText(serializeResult(badWitness), {
    expectedId: 'p002',
    item,
    task,
    baseSha: TEST_SHA,
  });
  assert.equal(rBadWitness.ok, false);
  assert.match(rBadWitness.errors[0], /tortuous_witness/);
});

test('deterministic across thread counts, bit-identical agreement bytes, and resumable after interruption', async (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'perc-det-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const { itemPath } = makeMiniUnit(dir, 'p002');
  const out1 = join(dir, 't1.json');
  const out4 = join(dir, 't4.json');
  const outResume = join(dir, 'resume.json');
  const ckpt = join(dir, 'resume.ckpt.json');

  const r1 = await runWorker({ unitFile: itemPath, outPath: out1, threads: 1, agreement: true, quiet: true });
  const r4 = await runWorker({ unitFile: itemPath, outPath: out4, threads: 4, agreement: true, quiet: true });
  assert.equal(r1.completed, true);
  assert.equal(r4.completed, true);
  assert.deepEqual(readFileSync(out1), readFileSync(out4));
  assert.deepEqual(canonicalAgreementBytes(r1.result), canonicalAgreementBytes(r4.result));
  assert.equal(r1.result.measured, null);

  // Interrupt after 5 slices, then resume to completion
  const partial = await runWorker({
    unitFile: itemPath,
    outPath: outResume,
    checkpointPath: ckpt,
    threads: 2,
    agreement: true,
    maxSlicesToRun: 5,
    quiet: true,
  });
  assert.equal(partial.completed, false);
  assert.ok(existsSync(ckpt));

  const resumed = await runWorker({
    unitFile: itemPath,
    outPath: outResume,
    checkpointPath: ckpt,
    threads: 2,
    agreement: true,
    quiet: true,
  });
  assert.equal(resumed.completed, true);
  assert.deepEqual(readFileSync(outResume), readFileSync(out1));
});

test('all generated work items, partition completeness, units/index.json, and thumbnails are valid', () => {
  const { seeds, units } = task.partitionProblem();
  assert.equal(seeds.length, 3);
  assert.ok(units.length >= 200, `expected >= 200 open units, got ${units.length}`);
  assert.equal(task.verifyPartition({ seeds, units }), null);

  const tiers = { starter: 0, standard: 0, showcase: 0 };
  for (const item of seeds) {
    assert.deepEqual(validateWorkUnitItem(item, { isSeed: true }), []);
  }
  for (const item of units) {
    assert.deepEqual(validateWorkUnitItem(item, { isSeed: false }), []);
    assert.equal(item.agree, 2);
    tiers[item.detail.tier]++;
  }
  assert.ok(tiers.standard >= units.length / 3, `standard share too small: ${tiers.standard}/${units.length}`);
  assert.ok(tiers.showcase >= units.length / 6, `showcase share too small: ${tiers.showcase}/${units.length}`);

  const index = JSON.parse(readFileSync(join(ROOT, 'units', 'index.json'), 'utf8'));
  assert.equal(index.accepted.length, 3);
  assert.equal(index.openSlots.length, units.length);
  assert.equal(BigInt(index.totals.spanning_configs), 197n + 22193n + 10056959n);

  for (const acc of index.accepted) {
    const svg = readFileSync(join(ROOT, 'thumbs', `${acc.id}.svg`), 'utf8');
    assert.ok(svg.startsWith('<svg ') && Buffer.byteLength(svg, 'utf8') < 20_000);
  }
  for (const slot of index.openSlots) {
    const svg = readFileSync(join(ROOT, 'thumbs', `slot-${slot.id}.svg`), 'utf8');
    assert.ok(svg.startsWith('<svg ') && Buffer.byteLength(svg, 'utf8') < 20_000);
  }
});
