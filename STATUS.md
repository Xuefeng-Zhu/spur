# Spur status

## Live demo

[Open the read-only Spur dashboard](https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app) and switch between `production` and `pr-1`. The preview was live in 9.4s when recorded. Green dots reflect HTTPS checks of each guestbook homepage. Open **postgres → Data** to query live notes with a single SELECT (200 rows, 3s timeout).

The `spur-demo` service shares the existing production web sandbox on port 4400. It runs from `/opt/spur-demo` with `SPUR_DEMO=1`. Only the demo manifest, dashboard build, demo server modules and ignored snapshot are uploaded. The Archil SDK stays local.

Refresh from the repo root with the existing guestbook state and local Archil access.

```bash
source devenv.sh
node scripts/snapshot-demo.mjs
npm --prefix web run build
node scripts/host-demo.mjs
node scripts/verify-demo.mjs https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app
```

The snapshot in `demo/state.json` contains public endpoints, timings and filtered startup and checkpoint logs. The hosting script installs production dependencies inside the sandbox and restarts only `spur-demo`. On first deployment it creates a dedicated `spur_demo_reader` login in each database and sets independent passwords in the service environment. Refreshes reuse those credentials. Keep service environment dumps private.

The Data tab supports a limited SELECT syntax for `notes`, including filters, sorting and common aggregates. Queries use direct TLS, a read-only transaction and a server-side limit. The linked guestbook apps still accept notes. Dashboard mutations return 403.

## Working

- The dashboard runs on port 4400 with live Archil status, a service canvas, environment switching, fork progress and timing, and service panels for Deployments, Variables, Logs, Data, and Settings.
- The `spur` CLI provides `up`, `fork`, `envs`, `logs`, `sql`, and `down`. The dashboard and CLI share local state. The existing `.spur/state.json` was preserved locally and removed from Git tracking.

## Verified

- Built `web/dist` with Vite and exercised the production and preview canvases in Chromium at desktop and mobile widths. Opened all five panel views, ran SQL, and checked capacity feedback in the fork dialog.
- Ran `source devenv.sh && node test-e2e.mjs --verify-write`. Both guestbook URLs returned HTTPS 200, the API reported four running Spur sandboxes, and the existing preview reported a 9.4s fork. A temporary note sent to the preview appeared in its app and database only, then was removed. Sandbox inventory was unchanged.
- Checked CLI listings, runtime logs, SQL, production deletion protection, and deletion of an empty environment in temporary local state. Fresh deployment and fork requests returned a capacity error before provisioning.

## Remaining

- A fresh live deploy, fork, and sandbox deletion were outside this verification run. The account had all five concurrent slots occupied, including one running sandbox outside Spur. The existing production and preview sandboxes were preserved.
- Git webhooks and automatic pull request previews are pending.
