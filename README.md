# console

The monolithic web UI of [Steading](https://stead.ing/)'s suite: one web application that shows every service in the factory in one place and lets the operator act on what it shows. [The web UI](https://github.com/steading-ai/wiki/blob/main/pages/web-ui.md) on Steading's wiki says what it is for and where it is going.

> [!NOTE]
> The binary and its Go module are named `steading`, as is the name the UI shows by default, and Steading is the name of the whole suite. The web UI needs a rebrand that keeps its most successful parts.

[skift](https://github.com/steading-ai/skift) holds the plan and [mill](https://github.com/steading-ai/mill) does the work. Between them they record every fact worth knowing about a run, and every one of those facts reaches a person through a terminal, one command at a time. The console reads both services directly, stores nothing of its own, and renders their facts as the loop they describe: the node, the plan, the commit, the verdict, the revise, the check, the merge, and what each cost.

Design first, code second. Read [docs/vision.md](docs/vision.md), then [docs/core-principles.md](docs/core-principles.md), [docs/domain-model.md](docs/domain-model.md), and [docs/architecture.md](docs/architecture.md). Decisions are in [docs/adrs/](docs/adrs/); milestones in [docs/roadmap.md](docs/roadmap.md).

## Status

The console is dormant: it is built, and nobody is working on it. It didn't reach the full vision in [docs/vision.md](docs/vision.md), and whether to archive it is undecided. The wiki's [web UI status](https://github.com/steading-ai/wiki/blob/main/pages/web-ui.md#status) says where it stands.

`cmd/steading` builds and serves the bundle, in local mode over a reverse proxy to mill's and skift's unix sockets and in tailnet mode as a tsnet node; see [docs/adrs/002-one-artifact-two-deployments.md](docs/adrs/002-one-artifact-two-deployments.md).

## The paper test

The domain model's two central derivations, what needs a person and how a run splits into rounds, computed over a hand-written workload in the real field names of both contracts:

```sh
python3 docs/paper-test/derive.py docs/paper-test/workload.json
```

[docs/paper-test/README.md](docs/paper-test/README.md) says what the output should show and why.

## Developing

`mise install` puts every tool the build will use on `PATH`.

```sh
mise install
make build   # builds web/dist, then ./steading, which embeds it
make check   # build, lint, test, and the browser suite: go, web, and e2e
```

`make version` prints what `steading version` will report: the tag on a
clean tagged checkout, and otherwise the nearest tag carrying a development
marker such as `+dev.3.1a2b3c4.dirty`.

`make package PACKAGE_ARCHES=<arches> DESTDIR=<dir>` cross-compiles
`steading` for each of `PACKAGE_ARCHES` (default `arm64 amd64`) and builds
an rpm per architecture into `DESTDIR` (default `dist`). Each package
carries the binary, `contrib/systemd/steading.service`, and the
`packaging/sysusers.d/` fragment that creates the `steading` system user.

`make check` and `make e2e` also assume `podman` on `PATH` — not a mise-pinned
tool. `skift` and `mill` are PATH-first too, at the commits pinned in
[web/e2e/versions.json](web/e2e/versions.json) (each with the version string that commit stamps): if a matching pair isn't
already on `PATH`, `make services` builds them from sibling `../skift` and
`../mill` checkouts (`SKIFT_DIR`/`MILL_DIR` to point elsewhere), and CI pulls
the images those commits published to GHCR instead. The browser suite
([docs/adrs/006-real-services-under-every-test.md](docs/adrs/006-real-services-under-every-test.md))
starts a real PostgreSQL container, `skift serve`, and `mill serve`, drives one
node of a scripted workflow to `done` at zero model cost, and only then
starts `./steading` and runs Playwright against it — every run is isolated,
so parallel `make e2e` invocations never share a database or a socket.
Playwright needs its browser downloaded once:

```sh
pnpm --dir web exec playwright install chromium
make e2e     # the browser suite alone
```

To run it in local mode, point it at a running [skift](https://github.com/steading-ai/skift) and [mill](https://github.com/steading-ai/mill), each listening on its own unix socket:

```sh
skift serve --socket /tmp/skift.sock &
mill serve --socket /tmp/mill.sock &

./steading --mode local --listen 127.0.0.1:8080 \
  --mill-socket /tmp/mill.sock --skift-socket /tmp/skift.sock
```

`/config.json` now reports `services.mill` and `services.skift` as same-origin paths, and a request to either is reverse-proxied to the matching socket:

```sh
curl -X POST http://127.0.0.1:8080/mill/mill.v1.StoreService/Health
```

Tailnet mode drops the proxy — `/mill/*` and `/skift/*` are not routed — and serves `/config.json` with the two services' tailnet hostnames instead:

```sh
./steading --mode tailnet --hostname steading --tsnet-dir /var/lib/steading/tsnet \
  --mill-hostname mill.your-tailnet.ts.net --skift-hostname skift.your-tailnet.ts.net
```

### Generated clients

`web/src/gen` is generated from one pinned commit of each upstream's proto
files — see [docs/adrs/003](docs/adrs/003-generated-clients-from-pinned-upstream-protos.md).
Nothing in it is hand-edited; nothing outside it restates a wire message.
mill's pin is a `git_repo` ref in `buf.gen.yaml`; skift's is the
`github.com/steading-ai/skift` require in `go.mod`, the same pin mill
carries, and `gen-protos` reads its `proto/` directory out of the module
cache (`tools.go` keeps the module in the graph, since no Go code here
imports it).

```sh
make gen-protos    # regenerate web/src/gen from the two pinned commits
make bump-protos   # move both pins to their upstream's current default-branch
                    # head, regenerate, and print what changed on the wire
```

Both need GitHub read access to `steading-ai/mill` and `steading-ai/skift` —
`buf.gen.yaml`'s input fetches over HTTPS, `go mod download` fetches skift
with `GOPRIVATE=github.com/steading-ai` when the pin moves, and `bump-protos`
resolves mill's head with `git ls-remote` and skift's with `go get`. `make
check` runs `gen-protos` and fails if the result doesn't match the committed
`web/src/gen`, so a bump that regenerated locally but was never committed
fails the build.

## Contributing

[Contributing](https://github.com/steading-ai/wiki/blob/main/pages/contributing.md) on Steading's wiki says where to talk, how to find work, and how to send it; [governance](https://github.com/steading-ai/wiki/blob/main/pages/governance.md) says how changes merge.

## License

The console is released under the [ISC license](LICENSE.md).
