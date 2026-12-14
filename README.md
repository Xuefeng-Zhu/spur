# Spur

Spur is a Railway-style PaaS built on Archil. Deploy a web app and PostgreSQL from the CLI, manage both from a service canvas, and fork the whole environment into a writable preview with real data.

## Live demo

[Open Spur](https://4400-agrhlpa45f275dcilyh2k6fsuq.prod-aws-us-east-1-green.archil.app) and choose **production → Fork environment**. Enter a name and Spur adds the `demo-` prefix. Our public `demo-test` run reached HTTP readiness in **9.6 seconds**.

1. Open **postgres → Data** in your preview. Run the default SELECT to see inherited notes.
2. Choose **Use sample INSERT** and **Run query**. Open **web → Open** to see the new note. Check production Data to verify isolation.
3. Edit **web → Variables → BANNER**, redeploy the guestbook, then choose **Delete environment**.

Use synthetic data only. Previews are shared publicly and anyone can edit or delete them. There are three slots, three forks per IP per hour and a 30-minute lifetime. The dashboard protects production and pr-1 from writes. Their separate guestbook forms still accept notes.

The local worker forks Postgres and deploys the trusted guestbook to a clean web sandbox so the dashboard service and relay credentials stay out of previews. If the worker disconnects, the dashboard switches to read-only access to production and pr-1. See [operations and verification](STATUS.md).

## Why Archil

Each service runs in its own persistent sandbox. A sandbox fork snapshots the running machine's memory and branches its root disk copy-on-write. PostgreSQL already stores its data and WAL on that disk, so a preview starts with the source data without a dump and restore. Spur forks the app and database in parallel, then reconnects the preview app to its own database. [Archil sandbox forks](https://docs.archil.com/compute/sandboxes/introduction#forking-a-sandbox)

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

Use Node.js 22 or newer and `tar`. Supply `ARCHIL_API_KEY` through your shell environment or secret manager. In the provided proxy/CA workspace, the key is injected on the wire. Run `source devenv.sh` before every Node.js invocation there and keep the preinstalled patched SDK.

On a fresh checkout:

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

- Archil Free allows five concurrent sandboxes. A web service and Postgres take two slots per environment. A fork needs room for both preview sandboxes. [Archil pricing and limits](https://archil.com/pricing)
- Deploys and forks are triggered manually. Git webhooks and automatic pull request previews are pending.
- The full operator dashboard and SQL endpoint bind to loopback by default and are for a trusted local operator. Spur stores control-plane state on disk and has no dashboard authentication.
