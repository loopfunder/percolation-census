# Security Policy

Percolation Census has two trust boundaries: the repository check that accepts untrusted result files, and the contributor's own machine running our shipped worker program.

## Trust model for the check

- Contributions are plain UTF-8 JSON data files at `units/p###.json`, bounded to 65,536 bytes, regular non-executable blobs (`mode 100644`).
- The check (`tools/desk-check/gate.mjs`, `tools/desk-check/work-unit.mjs`, `tools/desk-check/final.mjs`) runs exclusively from the base branch checkout with read-only permissions and never executes any code or strings from a pull request.
- Every loop has an explicit work budget so one check finishes inside the 20-second runner limit (15-second spot-check deadline). Exceeding the budget is a clear rejection, never a pass.
- All open work units declare `"agree": 2` so two independent contributors on distinct networks must submit byte-identical canonical results before publication.

## Trust model for contributors running the worker

Contributors run our code (`tools/worker/run.mjs`, `tools/worker/lib.mjs`, `tools/worker/thread-entry.mjs`, `tools/worker/task.mjs`) on their own hardware for minutes to hours. The worker is kept safe and auditable by construction:

- **Zero external dependencies**: Node 22 standard library only. No `node_modules`, no binary downloads, no install scripts in `package.json`.
- **Zero network and zero subprocesses**: the worker never opens sockets, never calls `fetch`, never spawns child processes, and never calls `eval` or `new Function`.
- **Pinned and readable**: small plain ES modules pinned by `WORKER_VERSION` on the base branch.
- **Optional OS/runtime sandbox**: run inside Node 22's permission model with filesystem writes restricted strictly to `units/` and the checkpoint path:
  ```bash
  node --experimental-permission \
    --allow-fs-read=. \
    --allow-fs-write=./units \
    --allow-fs-write=./desk/items \
    tools/worker/run.mjs desk/items/<id>.json --agreement
  ```

## Reporting a vulnerability

If you find a way to forge a result, bypass the spot check or gate, exhaust verifier memory or time, or leak private credentials, report it privately to the Loopfunder maintainers rather than opening a public issue.
