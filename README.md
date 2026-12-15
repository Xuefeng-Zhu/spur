# Spur

Spur is a Railway-style PaaS built on Archil. Deploy a web app and PostgreSQL from the CLI, manage both from a service canvas, and fork the whole environment into a writable preview with real data.

**Live demo:** https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app  
**Demo videos:** [Full walkthrough (2:56)](https://youtu.be/nbCjVGj4DvU) · [Intro (2:02)](https://youtu.be/LYEbTlHJF2g)  
**Built for** the Archil Holiday Hackathon ([post](https://x.com/frankzhu94/status/2132609387714035735)) #ArchilHolidayHack

## New project from GitHub

Open the [public dashboard](https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app). Choose **guestbook → New project** in the top bar. On an empty local dashboard, select **New project** directly.

1. Keep the prefilled [Spur repository](https://github.com/Xuefeng-Zhu/spur), root directory `examples/guestbook` and **Add PostgreSQL** enabled. Leave the branch blank for the repository default. For a static example, use [MDN’s beginner site](https://github.com/mdn/beginner-html-site-styled), clear the root directory and turn PostgreSQL off.
2. Choose **Deploy project**. Watch service provisioning, checkout and build logs below the canvas. **Open app** appears after the public HTTPS root returns 2xx. A failed build keeps the project and log tail available for inspection.
3. Sign a guestbook note, choose **Fork environment**, and open the preview. Your note travels with the database. Sign a second note and verify that only the preview shows it.
4. Select **web** to inspect deployments, runtime logs and variables. Try changing `BANNER`, then redeploy. Select **postgres → Data** to query notes. **Delete environment** removes the preview. **Delete project** on the project's production canvas removes the whole project including any remaining previews.

GitHub deployments use a shallow clone in a fresh app sandbox on creation and fork. A redeploy fetches the branch again. A `web:` command in `Procfile` overrides the detected start command.

| Files in the selected directory | Build and start |
| --- | --- |
| `package.json` | `npm ci` with a lockfile, otherwise `npm install`. Run the optional build script, then `npm start` or Node with the package entry point. |
| `requirements.txt` or `pyproject.toml` | Install with pip in a virtual environment. Run `app.py` or `main.py`, or use Uvicorn for a detected FastAPI or Starlette app. Include the server in your dependencies. |
| `index.html` | Serve the selected directory with Python's HTTP server. |

Listen on all interfaces on `PORT` (8080). With PostgreSQL enabled, `DATABASE_URL` connects through a loopback TLS tunnel. Use a relative directory such as `apps/web`, or leave it blank for the repository root. Only public HTTPS GitHub URLs in owner/repository form are supported. Checkout has a 200 MB repository limit and a 60-second clone timeout. The build has four minutes and HTTPS readiness has three minutes.

### Link a branch

On the production canvas of a deployed repository, choose **Link GitHub**. Spur watches the branch selected at creation, resolving an empty branch to the repository default. Click the linked indicator to disconnect. In the demo only the creating browser can change the link, using a project-scoped cookie. Visitor links use polling and expire with the project. The shared guestbook shows read-only link status.

- A push deploys the exact commit into fresh compute. Spur keeps the previous app available while building, then switches the dashboard link after a public HTTPS 2xx and removes the old instance. **Each release has a new URL.** Existing bookmarks do not follow the switch.
- Opening or reopening a PR against the branch creates `pr-N`. Choose it in the environment switcher to see its title and GitHub link. The app runs the head SHA against a writable copy of production Postgres. Synchronizing updates the app and preserves preview data. Closing deletes the managed preview. A manually created environment with the same name is left alone.
- **Only link trusted repositories with disposable data.** PR code, including contributions from forks, can read copied data and app variables. Disconnecting stops reconciliation and leaves existing previews for manual cleanup or demo expiry.
- The relay worker polls public GitHub REST endpoints about every 45–55 seconds between jobs. The local dashboard polls its own non-relay projects. Both use ETags and back off near the anonymous quota or on throttling. Long jobs and rate limits delay updates. A partial PR list never triggers deletion.

For faster updates on an operator project, linking also generates a per-project `webhookSecret` in the private, gitignored `.spur/state.json`. Configure GitHub to send push and pull request events as `application/json` to `https://<your-ingress>/api/github/webhook` with that secret. Expose only this path through your HTTPS ingress. Keep the unauthenticated operator dashboard private. Spur verifies `X-Hub-Signature-256` over the exact request bytes and queues matching changes. Unlinking discards the secret. Spur makes no writes to GitHub.

### Dockerfile support

Detection checks the selected GitHub directory for `Dockerfile` first, then a Procfile web command, then Node, Python or static files. Try [Google Cloud's Node samples](https://github.com/GoogleCloudPlatform/nodejs-docs-samples) with root `run/helloworld` and PostgreSQL off.

Spur replays a single stage on an [Archil public OCI image](https://docs.archil.com/compute/sandboxes/images) from `FROM`. It transfers the selected directory, runs shell or JSON `RUN`, plain-path `COPY` (including simple stars), literal `WORKDIR` and unquoted `ENV KEY=value` in order, and starts the final shell or JSON `CMD` as a service. The last single TCP `EXPOSE` sets the service port and injected `PORT`, defaulting to 8080. Spur variables take priority. Images need a working shell and standard file tools. Postgres also needs socat or an apt/apk installation path.

This subset has no Docker daemon, layer cache, base entrypoint, build arguments, multi-stage builds, COPY flags, BuildKit mounts, variable substitution in paths or .dockerignore filtering. Keep sensitive files out of the entire context. Unsupported instructions fail the build. Include an explicit CMD.

### Deployments and rollback

Open **web → Deployments** for the newest 20 attempts, including time, trigger, Git SHA and subject when available, and duration. **Rollback** on an earlier success restores that app and its saved variables as another deployment. PostgreSQL stays live and retains subsequent writes. Review schema compatibility before rolling back.

Spur stops the built sandbox before wiring database credentials, retaining its disk checkpoint. Each release cold-boots a [writable fork](https://docs.archil.com/api-reference/sandboxes/fork-sandbox) of that checkpoint and checks HTTP readiness. Rollback reuses the saved disk without a build. SHA-only records can be rebuilt. Old records with neither checkpoint nor SHA cannot be restored. Allow one additional running slot during replacement and storage for retained disks. Deleting an environment removes its release sandboxes and checkpoints.

### Public demo limits

Use sample data only. Anyone can inspect logs, edit variables, fork or delete a visitor project. Never enter secrets. Visitor projects and guestbook previews use `demo-*` names and share eight service slots, including automatic PR previews. Each web service and database uses one slot. The demo accepts two project submissions and three forks per IP per hour. Projects expire after 30 minutes, including their forks. Guestbook previews expire independently after 30 minutes. The original guestbook production and pr-1 are protected from dashboard changes. Their guestbook forms still accept notes.

The local relay worker keeps Archil credentials off the public dashboard and out of app sandboxes. If the worker disconnects, only the two protected environments remain visible in read-only mode. See [operations and verification](STATUS.md).

## Spur QA: parallel test scenarios on forks

Open an environment and choose **QA → Run QA**. Watch forks appear on the service canvas. Each card shows steps, expectations, timing, a screenshot and logs. Opening or syncing a linked PR runs QA after a successful preview deployment. The deployment and PR preview display the verdict. Spur’s GitHub integration has read-only access.

```sh
source devenv.sh
export PATH="$PWD/bin:$PATH"
export SPUR_PROJECT=my-project
spur qa pr-42 --scenarios 3
spur qa pr-42 --no-llm
```

The CLI exits nonzero on failure. The operator endpoint accepts `POST /api/projects/:project/envs/:env/qa` with optional JSON `{"scenarios":3,"llm":false}`. The scenario limit is 1–6, default 4. A QA-enabled public server accepts an empty object on visitor-owned `demo-*` and managed `pr-*` previews only, with three requests per IP per hour and up to three scenarios per manual run. See [deployment status](STATUS.md) for the hosted version.

Spur reads the home page with GET, extracts links and form fields, and queries the PostgreSQL schema in a read-only transaction. It sends those descriptions, service names, detected runtime and a README excerpt to Mistral’s `zai-glm-5-3-flash` through the workspace proxy. No API key is configured in Spur. The planner keeps two or more valid scenarios and fills gaps with built-in tests. Otherwise it retries up to twice with the previous error. The QA tab shows the planner log and any fallback reason. Built-in smoke tests then check HTTP, form submissions and row growth where applicable. They assume the submitted value appears on the page and count rows in notes or the first discovered table.

Each scenario gets a separate `qa-<run>-<n>` environment. Archil branches Postgres memory and disk copy-on-write. Spur starts the app from its checkpoint before database wiring when available, rotates the fork’s database credentials and connects to the new database. Tests support same-origin HTTP GETs, Chromium navigation and form submission, and table counts or deletes on the fork. **External services configured by app code or variables are not cloned.** Use trusted apps, test credentials and synthetic data. Screenshots and logs can include application data.

Up to three scenarios run concurrently. Spur divides free slots by services per environment and queues the rest. A web app with PostgreSQL needs six free slots for three simultaneous forks. Each worker removes its fork before taking more work. Private state retains ten runs per environment. The public relay sends the latest run.

- Set `SPUR_QA_AUTO=0` to disable automatic PR checks or `SPUR_QA_LLM=0` to disable model calls.
- Set `SPUR_QA_HINTS=1` to send failed test details and a short log excerpt to Mistral for one suggested cause. Hints are off by default. Spur never pushes fixes.
- QA needs Playwright Chromium. The configured workspace uses `/workspace/work/pw-browsers`. On a fresh machine, run `npx playwright-core install --with-deps chromium` after installing dependencies.

**Measured guestbook run** · Three Mistral scenarios ran in parallel in **36.2 s** including planning and cleanup. Home returned 200, a submitted note increased the count from 1 to 2, and a separate fork deleted its only row and verified zero. The source rows were identical before and after. Chromium on a temporary public dashboard measured **56.9 s** from click to verdict, including **50.9 s** in the engine.

## Why Archil

Each service runs in its own persistent sandbox. A sandbox fork snapshots the running machine's memory and branches its root disk copy-on-write. PostgreSQL already stores its data and WAL on that disk, so a preview starts with the source data without a dump and restore. For GitHub projects, Spur forks the database and connects a clean app build to the preview database. [Archil sandbox forks](https://docs.archil.com/compute/sandboxes/introduction#forking-a-sandbox)

Archil gives each exposed service a TLS endpoint. The web app gets a shareable HTTPS URL. Inside its sandbox, the app talks to Postgres over a loopback tunnel that connects to the database's TLS endpoint on port 443. Postgres requires password authentication. [Archil sandbox ports](https://docs.archil.com/compute/sandboxes/introduction#hosting-network-services)

## Architecture

```text
     spur CLI                 React dashboard
         |                     | HTTP + SSE
         |                 Express :4400
         |                     |
         +------> Spur engine <+
                    |       |
          local state       Archil SDK
                            |
          +-----------------+---------------------------+
          | production                                  |
          | [web sandbox] ------ TLS -----> [Postgres]   |
          +------|------------------------------|-------+
                 | disk + memory fork           | fork
          +------v------------------------------v-------+
          | pr-1                                        |
          | [web sandbox] ------ TLS -----> [Postgres]   |
          +---------------------------------------------+
```

## Quickstart

Use Node.js 22.19 or newer and `tar`. Supply `ARCHIL_API_KEY` through your shell environment or secret manager. In the provided proxy/CA workspace, the key is injected on the wire. Run `source devenv.sh` before every Node.js invocation there and keep the preinstalled patched SDK.

In the configured workspace use the existing dependencies.

```sh
source devenv.sh
export PATH="$PWD/bin:$PATH"
export SPUR_SANDBOX_LIMIT=20  # use your account limit
npm test
npm --prefix web run build
node src/server.js
```

Alternatively, deploy from the CLI in a shell with the same configuration.

```sh
spur init --repo https://github.com/Xuefeng-Zhu/spur --root examples/guestbook --postgres
spur init --repo https://github.com/mdn/beginner-html-site-styled
spur envs
```

Use `--branch <name>` to select a branch. Each init creates a new project and prints its ID with the deployment logs. Set `SPUR_PROJECT` to the ID before running project-specific commands.

On a fresh checkout without the preinstalled SDK, you can also deploy local source.

```bash
npm install
npm --prefix web install
(cd web && npx vite build)
export PATH="$PWD/bin:$PATH"
spur up examples/guestbook
node src/server.js
```

Open the dashboard at [localhost:4400](http://localhost:4400). For another Node app, run `spur up /path/to/app`. Spur installs dependencies, runs the package's optional `build` script, and starts the app with `npm start` or the `start` command from `spur.json`. Listen on `PORT` and read `DATABASE_URL` for Postgres.

```bash
spur envs
spur fork production pr-1
spur logs pr-1 web
spur sql pr-1 'SELECT count(*) FROM notes;'
spur down pr-1
```

`spur down` deletes the named preview and its sandboxes. It protects `production`.

| Variable | Default and purpose |
| --- | --- |
| `ARCHIL_API_KEY` | Archil credential for direct API access |
| `SPUR_PROJECT` | App directory name for `up`. Select a project ID for other commands when there are multiple projects. |
| `SPUR_ENV` | `production`. Target environment for `up`. |
| `SPUR_DATA_DIR` | `.spur` in the current directory. Use the same absolute path for the CLI and dashboard if starting them from different directories. |
| `SPUR_SANDBOX_LIMIT` | `5`. Set it to your Archil account's concurrency limit. |
| `PORT` | `4400` for the dashboard server. |

## Measured on the guestbook

| Operation | Time |
| --- | ---: |
| Initial web deploy | 11.9 s |
| PostgreSQL sandbox fork | 5.4 s |
| Web sandbox fork | 7.3 s |
| Preview environment live, including rewiring | **9.4 s** |

The two sandbox forks run concurrently. The preview inherited existing notes, and notes written to the preview stayed out of production.

## Limitations

- The default local concurrency limit is five. A web service and Postgres take two slots per environment. A fork needs room for all preview sandboxes. [Archil pricing and limits](https://archil.com/pricing)
- The full operator dashboard and SQL endpoint bind to loopback by default and are for a trusted local operator. Spur stores control-plane state on disk and has no dashboard authentication.
