import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const worker = fileURLToPath(new URL('../tools/worker/run.mjs', import.meta.url));

async function runCli(unit, out, signal) {
  const child = spawn(process.execPath, [worker, unit, '--out', out, '--threads', '1', '--agreement'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    timeout: 60_000,
    killSignal: 'SIGKILL',
  });
  let stderr = '';
  let signaledAt;
  child.stderr.setEncoding('utf8').on('data', (chunk) => {
    stderr += chunk;
    if (signal && signaledAt === undefined) {
      const progress = stderr.match(/\] (\d+)\/\d+ .* \| eta /);
      if (progress && child.kill(signal)) signaledAt = Number(progress[1]);
    }
  });
  const [code, exitSignal] = await once(child, 'close');
  return { code, exitSignal, stderr, signaledAt };
}

for (const signal of ['SIGINT', 'SIGTERM']) {
  test(`single-thread CLI checkpoints and resumes after ${signal}`, async (t) => {
    const dir = mkdtempSync(join(tmpdir(), 'perc-signal-'));
    t.after(() => rmSync(dir, { recursive: true, force: true }));
    const unit = join(dir, 'unit.json');
    const checkpoint = `${unit}.checkpoint.json`;
    const resumedOut = join(dir, 'resumed.json');
    const directOut = join(dir, 'direct.json');
    // A short, unregistered range leaves time to signal after the first progress line.
    const sliceCount = 8;
    writeFileSync(unit, JSON.stringify({
      item_id: 'signal-test',
      spec: {
        slice_count: sliceCount,
        range: { width: 5, height: 6, prefix_rows: 2, start_index: 0, end_index: 256 },
      },
    }));

    const paused = await runCli(unit, resumedOut, signal);
    assert.ok(paused.signaledAt > 0, `sent ${signal} after a slice completed`);
    assert.equal(paused.exitSignal, null, 'worker should handle the signal itself');
    assert.equal(paused.code, 130, 'worker should exit with its paused status');
    assert.ok(!existsSync(resumedOut), 'pausing leaves no final result');
    const savedSlices = Object.keys(JSON.parse(readFileSync(checkpoint, 'utf8')).slices).length;
    assert.ok(savedSlices >= paused.signaledAt,
      `signaled at ${paused.signaledAt} slices and paused at ${savedSlices}`);
    assert.ok(savedSlices < sliceCount, 'checkpoint is partial');
    assert.ok(paused.stderr.includes(`paused at ${savedSlices}/${sliceCount} slices; checkpoint saved`));

    const resumed = await runCli(unit, resumedOut);
    assert.equal(resumed.code, 0, 'resume should finish');
    assert.ok(resumed.stderr.includes(`slices ${savedSlices}/${sliceCount} (resumed)`));
    assert.ok(!existsSync(checkpoint), 'completion removes the checkpoint');
    const direct = await runCli(unit, directOut);
    assert.equal(direct.code, 0, 'direct run should finish');
    assert.ok(readFileSync(resumedOut).equals(readFileSync(directOut)), 'canonical bytes match');
  });
}
