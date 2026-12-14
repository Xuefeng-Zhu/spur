# Spur status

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
