# Build, test, and lint for steading.
#
# Tools come from mise.toml. Run `mise install` once; the shims put every
# tool used below on PATH. go:embed needs web/dist to exist before any Go
# command — build, vet, lint, test — will even compile, so web-dist is a
# prerequisite of all of them, not just of the binary.

MODULE := github.com/ivy/steading
BINARY := steading
E2E_BIN := $(CURDIR)/.e2e-bin
# Workers for project-graph.spec.ts in `make e2e` (console#139).
E2E_GRAPH_WORKERS ?= 2
SKIFT_DIR ?= ../skift
MILL_DIR ?= ../mill

# Version is the tag when the tree is exactly at a v-prefixed tag and clean,
# and otherwise the nearest tag carrying a development marker: the commits
# since it, the commit, and .dirty for local changes, as build metadata so
# the string stays semver-shaped. Without a tag the nearest is 0.0.0, and
# without git at all the marker is all there is.
#
#   v0.1.0, clean          0.1.0
#   3 commits past v0.1.0  0.1.0+dev.3.1a2b3c4
#   the same, edited       0.1.0+dev.3.1a2b3c4.dirty
GIT_DESCRIBE := $(shell git describe --tags --match 'v*' --long --dirty 2>/dev/null || \
  { git rev-parse --verify -q HEAD >/dev/null 2>&1 && \
    echo "v0.0.0-$$(git rev-list --count HEAD)-g$$(git rev-parse --short HEAD)$$(git diff-index --quiet HEAD -- || echo -dirty)"; })
VERSION      ?= $(if $(GIT_DESCRIBE),$(shell echo '$(GIT_DESCRIBE)' | sed -E \
  's/^v//; s/-0-g[0-9a-f]+$$//; s/-([0-9]+)-g([0-9a-f]+)$$/+dev.\1.\2/; s/-([0-9]+)-g([0-9a-f]+)-dirty$$/+dev.\1.\2.dirty/'),0.0.0+dev.unknown)

LDFLAGS := -X $(MODULE)/internal/version.version=$(VERSION)

# skift's proto sources, from the module go.mod pins (see buf.gen.yaml).
# Resolved lazily so that `make build` never touches the module cache.

.PHONY: all build web-dist version lint typecheck-ts test services e2e check package clean gen-protos check-protos bump-protos

all: build

# The bundle, then the binary that embeds it.
build: web-dist
	go build -trimpath -ldflags "$(LDFLAGS)" -o $(BINARY) ./cmd/steading

# The version the next build would carry, as steading version will report it.
version:
	@echo $(VERSION)

# The Vite build. Everything else that touches Go code depends on this
# existing, because cmd/steading embeds it.
web-dist:
	pnpm --dir web install --frozen-lockfile --prefer-offline
	pnpm --dir web run build

# Regenerates web/src/gen from the two pins: mill's git_repo input in
# buf.gen.yaml, and skift's proto directory in the module go.mod pins (a
# command-line input replaces buf.gen.yaml's inputs, hence two runs; the
# module directory is looked up in the same line, after the download, because
# make expands a whole recipe before running its first line). Needs
# GitHub read access to steading-ai/mill, and skift in the module cache
# (`go mod download` fetches it; GOPRIVATE=github.com/steading-ai when the
# pin moves, so the checksum lookup skips the public sumdb). protoc-gen-es
# comes from web/node_modules, which web-dist installs.
gen-protos:
	go mod download github.com/steading-ai/skift
	PATH="$(CURDIR)/web/node_modules/.bin:$$PATH" buf generate
	PATH="$(CURDIR)/web/node_modules/.bin:$$PATH" buf generate "$$(go list -m -f '{{.Dir}}' github.com/steading-ai/skift)/proto"

# Fails if the committed web/src/gen is not what the pinned inputs produce —
# catches a pin bump that regenerated locally but was never committed.
check-protos: gen-protos
	git diff --exit-code web/src/gen

# Moves both pins to each upstream's current default-branch head,
# regenerates, and reports what moved. See hack/bump-protos.sh.
bump-protos:
	hack/bump-protos.sh

# go vet catches what golangci-lint's analyzers do not overlap with; gofmt
# and goimports are enforced through golangci-lint's formatters.
lint: web-dist check-protos
	go vet ./...
	golangci-lint run ./...
	$(MAKE) --no-print-directory typecheck-ts

# The bundle's own type check; web/src has no Go dependency, but the console
# is part of what a change here must not break.
typecheck-ts:
	pnpm --dir web exec tsc -b --noEmit

# Every spec: Vitest for web/src, Ginkgo (through go test) for the binary.
test: web-dist
	go test ./...
	pnpm --dir web test

# Builds skift and mill from sibling checkouts into .e2e-bin, for `make e2e`
# when neither is already on PATH (steading#6's local-dev provisioning
# path; CI takes a different one — see .github/workflows/check.yml). The
# versions actually built are whatever SKIFT_DIR/MILL_DIR have checked
# out, not the pin in web/e2e/versions.json: keeping a sibling checkout at
# the pinned commit is on the developer, the same as any other dependency.
services:
	@mkdir -p $(E2E_BIN)
	@test -d "$(SKIFT_DIR)" || { echo "services: $(SKIFT_DIR) not found — checkout github.com/steading-ai/skift as a sibling of this repo, or set SKIFT_DIR" >&2; exit 1; }
	@test -d "$(MILL_DIR)" || { echo "services: $(MILL_DIR) not found — checkout github.com/steading-ai/mill as a sibling of this repo, or set MILL_DIR" >&2; exit 1; }
	cd "$(SKIFT_DIR)" && go build -trimpath -o $(E2E_BIN)/skift ./cmd/skift
	cd "$(MILL_DIR)" && go build -trimpath -o $(E2E_BIN)/mill ./cmd/mill

# The browser suite: a real postgres, skift and mill of its own, a
# scripted run driven to done, and the built binary — against the binary
# build, not web-dist, since it drives cmd/steading itself.
# docs/adrs/006-real-services-under-every-test.md. skift and mill are
# PATH-first, at the versions pinned in web/e2e/versions.json: `make
# services` above or CI's GHCR pull (check.yml) puts them on PATH ahead of
# this when neither is there already, and services.ts only ever looks on
# PATH, so nothing downstream needs to know which of the two provided them.
# e2e/services.test.ts runs first: it proves the suite cleans up after
# itself (console#137), against the same real services.
#
# Then two Playwright runs (console#139): project-graph.spec.ts on
# E2E_GRAPH_WORKERS workers, then every other spec on one. Both always run,
# and the target fails if either did; one invocation with a project
# dependency would skip every serial spec after any graph failure. Each
# run starts its own services, about 25s. Playwright answers Ctrl-C by
# exiting 130 rather than dying of the signal, so the trap is what stops
# the serial run from starting after one. Playwright is run through its own
# node_modules/.bin launcher, which execs node, not through `pnpm exec`:
# on Ctrl-C pnpm exits at once and the runner dies before its teardown,
# leaving its container and temp directory for the next run's sweep.
e2e: build
	@PATH="$(E2E_BIN):$$PATH" sh -c 'command -v skift >/dev/null && command -v mill >/dev/null' || { \
		echo "e2e: skift and/or mill not on PATH. Run 'make services' (sibling ../skift, ../mill checkouts), or install the versions pinned in web/e2e/versions.json." >&2; \
		exit 1; \
	}
	PATH="$(E2E_BIN):$$PATH" pnpm --dir web exec vitest run --config e2e/vitest.config.ts
	# Each Playwright run keeps its services' logs here (services.ts's reap,
	# console#146); a fresh e2e starts with none of an earlier one's.
	rm -rf web/test-results/service-logs
	trap 'exit 130' INT TERM; rc=0; \
	(cd web && PATH="$(E2E_BIN):$$PATH" STEADING_E2E_GRAPH_WORKERS="$(E2E_GRAPH_WORKERS)" ./node_modules/.bin/playwright test --project graph) || rc=1; \
	(cd web && PATH="$(E2E_BIN):$$PATH" ./node_modules/.bin/playwright test --project serial) || rc=1; \
	exit $$rc

# The gate before a commit, and what CI runs.
check: build lint test e2e

# The rpm, for each architecture in PACKAGE_ARCHES: a cross-compiled
# steading and the unit and account fragments under contrib/ and
# packaging/, assembled by nfpm from packaging/nfpm.yaml. Output lands in
# DESTDIR.
PACKAGE_ARCHES ?= arm64 amd64
DESTDIR ?= dist

package: web-dist $(foreach arch,$(PACKAGE_ARCHES),dist/steading-linux-$(arch))
	mkdir -p $(DESTDIR)
	for arch in $(PACKAGE_ARCHES); do \
	  GOARCH=$$arch VERSION=$(VERSION) nfpm package --config packaging/nfpm.yaml --packager rpm --target $(DESTDIR)/ || exit 1; \
	done

dist/steading-linux-%: FORCE
	CGO_ENABLED=0 GOOS=linux GOARCH=$* go build -trimpath -ldflags "$(LDFLAGS)" -o $@ ./cmd/steading

FORCE:

clean:
	rm -f $(BINARY)
	rm -rf web/dist dist
