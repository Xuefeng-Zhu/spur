# Spur status

## Live demo

[Open the public dashboard](https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app). The production web sandbox runs `spur-demo` on port 4400 alongside the existing `web` and `db-tunnel` services. Only the public server modules, private fallback snapshot, demo manifest and dashboard build are uploaded. The Archil SDK and its credential stay local.

The server holds eight pending jobs at most. Browser requests get a job ID and poll for completion. An authenticated worker long-polls over HTTPS, checks the policy again against local state, runs one job at a time, and pushes filtered progress and state every few seconds. Runtime logs include selected startup and checkpoint messages. The queue and IP limits reset on server restart. Worker job IDs are journaled locally before effects, so a retry cannot repeat a write after an interruption.

Public forks clone the database, rotate its admin password, disable reader login on the clone and install the local `examples/guestbook` in a clean web sandbox. This prevents inheriting the production dashboard, relay token or a live tunnel back to the parent. The regular operator fork still snapshots both machines. Keep demo data synthetic. The existing production and pr-1 guestbook services were left untouched and still accept form posts. New guestbooks cap POST bodies at 4096 bytes.

- Only worker-created `demo-*` previews support deletion, guestbook redeploy and BANNER edits (120 characters). BANNER is public on the guestbook. The dashboard masks its value.
- Data supports one limited notes SELECT (200 rows) and literal INSERT, UPDATE and DELETE on preview notes. SQL uses a 3-second statement timeout. Protected environments use existing restricted reader accounts.
- Three previews share six sandbox slots. Pending names reserve slots. The worker checks creation times in local state between jobs and on startup, removing previews after 30 minutes. If the worker stops, cleanup resumes when it restarts.
- After around 15 seconds without a heartbeat, the dashboard falls back to protected environments, HTTPS health probes, filtered recorded logs and live read-only queries.

## Maintainer commands

Use this configured Linux checkout with the existing private `.spur/state.json`, mode-600 `.spur/relay-token` and authenticated local Archil access. Keep service definitions private. The hosting script reuses the existing service's reader credentials inside the sandbox and restarts only `spur-demo`. Changing the token recreates that service. Avoid redeployment while jobs are active.

```sh
export SPUR_PUBLIC_URL=https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app
export SPUR_SANDBOX_LIMIT=20
npm test
node scripts/snapshot-demo.mjs
npm --prefix web run build
node scripts/host-demo.mjs
scripts/start-worker.sh
node scripts/verify-demo.mjs "$SPUR_PUBLIC_URL"
```

The launcher detaches with `setsid` and writes to `.spur/worker.log`. For foreground operation use `node scripts/relay-worker.mjs`. A Linux abstract socket prevents duplicate workers. To restart after worker changes, stop the process identified by `.spur/worker.pid` when idle, then run the launcher. Keep this machine running through judging.

## Public verification, December 14, 2026

- Forked production into `demo-test` through the public queue. The database and clean web provisioning stage took 7.0 s. The guestbook passed local HTTP 2xx readiness at 9.6 s and returned public HTTPS 200.
- Inserted a preview-only note through Data and found it in the app and preview SELECT. The ordered production result stayed identical (three rows). UPDATE, DELETE, BANNER, redeploy, masked state and oversized POST rejection also passed.
- Forked from a preview and pr-1. A fourth fork returned 429 with a slot estimate. After freeing a slot the hourly IP limit returned 429. Deleted all three test environments and checked all six IDs against Archil inventory.
- Production and pr-1 deletion returned 403. With the worker stopped, the public dashboard became read-only, a fork returned 503 and production SELECT still worked. Verified reconnect and duplicate-worker rejection.
- Exercised the public assets and API in Chromium via a local fetch proxy with SSE disabled. Checked the offline and online controls, forked a preview (11.2 s), inserted data, edited BANNER, redeployed and deleted it. No demo environments remained.
- Offline tests cover permissions, SQL policy, reservations, state redaction and the expiry boundary with a simulated clock. The full 30-minute wait was not part of the live run.
