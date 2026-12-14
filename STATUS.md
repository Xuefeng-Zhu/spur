# Spur status

## Parallel QA verification · December 14, 2026

**The public dashboard serves the QA build.** On December 14, 2026, only the `spur-demo` process on port 4400 inside the guestbook production web sandbox was updated and restarted (first to 70ee100, then to the planner fix e1d6320). The `web` and `db-tunnel` services, application code, environment variables and databases were not changed; production kept 3 notes and pr-1 kept 5, both HTTP 200. Chromium on the original public URL forked production, clicked **QA → Run QA**, and Mistral planned three parallel scenarios that all passed in 19.1 s. Five consecutive live plans used Mistral (two through scenario salvage). Screenshots: `design-shots/public-final-qa2-{planning,finished}.png`.

- `npm test` passed 22 offline tests. The dashboard production build passed. Coverage includes invalid plans, fallback, capped workers, cleanup after partial provisioning and execution errors, hints, and relay permissions.
- `node scripts/verify-qa.mjs` deployed a disposable GitHub project from `Xuefeng-Zhu/spur` at `63b361ae`, root `examples/guestbook`, with Postgres. One seeded note survived unchanged. Three parallel Mistral scenarios passed in 36.2 s wall time including planning and teardown. HTTP 200 took 20.7 s, browser submission and growth from 1 to 2 took 22.3 s, and deleting one row then verifying zero took 13.9 s. All three captured screenshots. Two earlier smoke runs took 14.9 s and 14.4 s while diagnosing the SDK’s change to the global HTTP dispatcher. The planner now uses an explicit environment proxy.
- Before the public update, a temporary Archil HTTPS dashboard served the updated build and relay API. Chromium forked guestbook production into `demo-qa-9437` in 23.1 s, clicked **QA → Run QA**, and observed three simultaneous forks. Mistral planned a home check, a browser form submission and deletion with a zero-count assertion. All passed in 50.9 s engine time, 56.9 s click to verdict. The screenshots show 3, 4 and 0 notes. Local files are `design-shots/public-qa-{running,results,screenshot}.png`.
- Deleted the temporary dashboard, projects, preview and QA forks. Account inventory returned to 12 entries with no test sandboxes. Only guestbook production and pr-1 remained in Spur. No live PR event or live failure hint was exercised. GitHub has no write path here.

## Live demo

[Open the public dashboard](https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app). The production web sandbox runs `spur-demo` on port 4400 alongside the existing `web` and `db-tunnel` services. Only the public server modules, private fallback snapshot, demo manifest and dashboard build are uploaded. The Archil SDK and its credential stay local.

The server holds eight pending jobs at most. Browser requests get a job ID and poll for completion. An authenticated worker long-polls over HTTPS, checks the policy again against local state, runs one job at a time, and pushes filtered progress and state every few seconds. The shared guestbook publishes selected startup and checkpoint messages. Visitor projects publish bounded, redacted app log tails and build progress. The queue and IP limits reset on server restart. Worker job IDs are journaled locally before effects, so a retry cannot repeat a write after an interruption.

Forks of the shared guestbook clone the database, rotate its admin password, disable reader login on the clone and install the local `examples/guestbook` in a clean web sandbox. GitHub projects instead clone the selected branch in clean web compute and rotate the fork’s application password when PostgreSQL is present. The public app uses the non-superuser `spur_app` role. This prevents inheriting the production dashboard, relay token or a live tunnel back to the parent. Local directory deployments in operator mode still snapshot both machines. Keep demo data synthetic. The existing production and pr-1 guestbook services were left untouched and still accept form posts. New guestbooks cap POST bodies at 4096 bytes.

- Choose **guestbook → New project** to deploy a public GitHub repository. The worker verifies public metadata and size, then runs a shallow clone, build detection and start inside the app sandbox. GitHub projects require public HTTPS 2xx readiness. Build failures retain the log tail. Failed candidates are collected and a previously healthy web release stays live.
- Both relay peers check project ownership and allowed operations. Worker-created GitHub projects support deletion, forks, redeploy and up to 20 public variables (120 characters each). Edits on shared guestbook previews remain limited to BANNER. The dashboard masks variable values, but visitor code can display them.
- GitHub repositories are limited to 200 MB, clones to 60 seconds, builds to four minutes and readiness to three minutes. GitHub API outages or anonymous rate limits can prevent new deployments.
- Data supports one limited notes SELECT (200 rows) and literal INSERT, UPDATE and DELETE on preview notes. SQL uses a 3-second statement timeout. Protected environments use existing restricted reader accounts.
- Eight visitor sandboxes are shared across GitHub projects, their forks and up to three shared guestbook previews. Pending requests reserve slots. Each IP can submit two projects and three forks per hour. The worker checks creation times in local state between jobs and on startup, removing projects with all their forks and independent guestbook previews after 30 minutes. If the worker stops, cleanup resumes when it restarts.
- After around 15 seconds without a heartbeat, the dashboard falls back to protected environments, HTTPS health probes, filtered recorded logs and live read-only queries.

## Maintainer commands

Use this configured Linux checkout with the existing private `.spur/state.json`, mode-600 `.spur/relay-token` and authenticated local Archil access. Keep service definitions private. The hosting script reuses the existing service's reader credentials inside the sandbox and restarts only `spur-demo`. Changing the token recreates that service. Avoid redeployment while jobs are active.

```sh
source devenv.sh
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

## GitHub automation, Dockerfiles and rollback · December 14, 2026

Tested in Chromium at the public dashboard with two disposable projects. The creating browser linked the GitHub guestbook. Only the local operator enabled a temporary per-project secret for signed fixtures. The public server received verification keys in memory over the authenticated relay, verified the raw JSON and queued normalized events. An invalid signature returned 401 and signed events returned 202. No GitHub resources were created or modified.

| Public check | Elapsed | Result |
| --- | ---: | --- |
| Create Spur guestbook with Postgres | 16.9 s | HTTPS 200 at `b6720bf7` |
| Signed push to `main` | 12.4 s | `97368008`, new subject and trigger in history, changed banner served |
| Signed PR #731 open | 17.0 s | `pr-731` at `b6720bf7`, title and link, inherited production note |
| Synchronize on a second PR run | 14.0 s | Updated to `97368008`, retained preview-only note |
| Signed close | 13.8 s | Removed preview including DB, app and checkpoint, including queue wait behind a poll deployment |
| Click Rollback | 4.3 s | 3.9 s engine time, `b6720bf7` and original Holiday Guestbook banner restored, later note preserved |
| [GoogleCloudPlatform/nodejs-docs-samples](https://github.com/GoogleCloudPlatform/nodejs-docs-samples/tree/42ecb4a279a87430d95ffdaeaa25a92eff47a883/run/helloworld), `run/helloworld` | 28.2 s | Dockerfile on `node:20-slim`, public HTTPS 200 with “Hello World!” |

Times include browser or fixture submission through the live dashboard state. The push fixture deliberately selected an older reachable commit. Read-only REST polling saw the real `main` SHA and reconciled it back to `b6720bf7` (11.7 s engine time in the first run). Both GitHub endpoints supplied ETags. Offline tests cover 304 reuse, exhausted quota, incomplete and paginated PR lists, event mapping, signature checks, history ordering and Dockerfile parsing. No real GitHub webhook delivery or live rate exhaustion was attempted.

The installed `disk` SDK exposes `images.build({ dockerfile, context })`. Its context upload failed here with an invalid content-length header. Spur instead uses [OCI base images](https://docs.archil.com/compute/sandboxes/images) and replays the [documented subset](README.md#dockerfile-support) in fresh compute. The worker transfers a bounded tarball between isolated VMs without extracting it locally. The SDK's stopped sandbox [fork operation](https://docs.archil.com/api-reference/sandboxes/fork-sandbox) worked. Checkpoints contain app build disks only. History privately stores release variables. The dashboard switches URLs after health succeeds, then releases superseded compute. The old URL is not a stable alias. A separate local directory app served its first version again after a 3.5 s checkpoint rollback.

Deleted both projects, their previews and the isolated probe sandboxes. Archil inventory returned to eight entries with no test IDs. Only guestbook production and pr-1 remained in Spur. Six gitignored 1440×900 screenshots are in `design-shots/public-f5-{linked,push,pr,sync,rollback,dockerfile}.png`.

## GitHub project verification, December 14, 2026

Chromium used the public HTTPS dashboard through the workspace proxy with live events enabled. Times run from the submit click to the live link or preview canvas, including queue and browser updates.

| Source | Create to live | Fork |
| --- | ---: | ---: |
| [Spur](https://github.com/Xuefeng-Zhu/spur), `examples/guestbook`, PostgreSQL | 19.6 s | 8.9 s |
| [MDN beginner site](https://github.com/mdn/beginner-html-site-styled), repository root, no database | 3.4 s | — |

- The final guestbook run used the dedicated application role. The worker measured 7.3 s to fork readiness. Both URLs returned 200. Signed a note in the new project, queried Data and saw the note in the fork. A second note stayed in the fork. Changed BANNER and verified it after redeploy. An earlier run before the role change took 8.5 s to deploy and 14.6 s to fork.
- The static site returned 200. Deleted the test projects and previews. Local and public project lists returned to just guestbook, with production and pr-1. No test sandboxes remained in inventory.
- Rejected a non-GitHub host, traversal root and nonexistent repository. A third project request returned 429. With the worker offline, Chromium saw no New project option and disabled fork and redeploy controls. Verified reconnection after launch.
- Operator CLI deployed the static and database examples. The operator dashboard retained a missing-directory failure with checkout logs until explicit deletion.
- The three 1440×900 screenshots are local, gitignored files under `design-shots/public-new-{dialog,deploying,live}.png`. Python detection and the 30-minute expiry boundary were tested offline. No live Python deployment or full expiry wait was performed.

## Earlier shared guestbook verification, December 14, 2026

- Forked production into `demo-test` through the public queue. The database and clean web provisioning stage took 7.0 s. The guestbook passed local HTTP 2xx readiness at 9.6 s and returned public HTTPS 200.
- Inserted a preview-only note through Data and found it in the app and preview SELECT. The ordered production result stayed identical (three rows). UPDATE, DELETE, BANNER, redeploy, masked state and oversized POST rejection also passed.
- Forked from a preview and pr-1. A fourth fork returned 429 with a slot estimate. After freeing a slot the hourly IP limit returned 429. Deleted all three test environments and checked all six IDs against Archil inventory.
- Production and pr-1 deletion returned 403. With the worker stopped, the public dashboard became read-only, a fork returned 503 and production SELECT still worked. Verified reconnect and duplicate-worker rejection.
- Exercised the public assets and API in Chromium via a local fetch proxy with SSE disabled. Checked the offline and online controls, forked a preview (11.2 s), inserted data, edited BANNER, redeployed and deleted it. No demo environments remained.
- Offline tests cover permissions, SQL policy, reservations, state redaction and the expiry boundary with a simulated clock. The full 30-minute wait was not part of the live run.
