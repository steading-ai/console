# AGENTS.md

## What this repo is

The console is [Steading](https://stead.ing/)'s monolithic web UI: one web application, served from one small Go binary, that reads [skift](https://github.com/steading-ai/skift) and [mill](https://github.com/steading-ai/mill) directly over their Connect contracts and renders their facts as the loop they describe. It stores nothing. Every screen is an address.

The console is dormant, and whether to archive it is undecided. Steading's wiki owns its status and direction, in [the web UI](https://github.com/steading-ai/wiki/blob/main/pages/web-ui.md), and the facts that hold across the suite, such as its [principles](https://github.com/steading-ai/wiki/blob/main/pages/principles.md) and how to [contribute](https://github.com/steading-ai/wiki/blob/main/pages/contributing.md).

- **Design is frontloaded and authoritative.** `docs/` settles the decisions; code follows it, not the other way round. When a screen needs a fact neither service holds, the fact is filed against the service, and the console does not grow a table.
- **The services' contracts are the model.** Types are generated from pinned upstream protos into `web/src/gen`. Nothing restates a message by hand.
- **Success** is the operator watching a run advance on the tailnet and completing a gate from a phone.

## If you were dispatched to work a node

Your work order arrived with you: the node's body plus the results of the nodes that block it. It names the documents that govern it. Read them before writing code; they are the authority when they disagree with existing code.

Your contract is the node's **Acceptance criteria** and **Scenarios**. Every criterion must hold, and every scenario must exist as an executable test whose assertions match its Then clauses: a Vitest spec for a derivation, a Playwright spec for a screen, a Ginkgo spec for the binary. A reviewer checks exactly this and nothing else.

**Do not modify** `docs/adrs/` except by adding an ADR a work order names, `docs/paper-test/` except to extend the workload, or `buf.gen.yaml`'s pins except in a node that says to bump them. Do not commit; the harness owns history.

## Repo map

```
docs/            vision, principles, domain model, architecture, ADRs, roadmap, the paper test
web/             the console: Vite, React, TanStack Router and Query, Connect-ES clients
  src/routes/    one file per address in docs/domain-model.md §Addresses
  src/domain/    the derivations: pure functions over generated types, tested against the paper test
  src/services/  one module per service: transport, client, watch hook, invalidation rules
  src/gen/       generated from the pinned protos; committed; never edited
  e2e/           Playwright against real skift serve and mill serve
cmd/steading/    the binary: embeds web/dist, serves it in tailnet or local mode
```

## How things are decided

| Question | Answer lives in |
|---|---|
| What is this and what is it not | `docs/vision.md` |
| Is this feature allowed | `docs/core-principles.md` — each principle says what it refuses |
| What does a screen show and where does each fact come from | `docs/domain-model.md` |
| How do the pieces fit, which mode does what | `docs/architecture.md` |
| Why this library, this transport, this test shape | `docs/adrs/` |
| What is deliberately later | `docs/roadmap.md` |

## Rules that catch agents

- **Subscribe before you fetch.** The watch hook opens the stream and takes its position before the first query. Fetch first and the gap is lost. `docs/adrs/004`.
- **No optimistic state.** A verb is a mutation; the screen shows the wait until the stream confirms it.
- **State is the URL.** Filters, tabs, selection: search params. Not component state, not a store.
- **No rate table.** Dollars are the services'. Show the figure and the rate they hand you.
- **No fakes under the browser suite.** It runs against real services with mill's scripted harness. A mocked transport is allowed in exactly one place: the unit test of the watch hook's state machine.
- **If a field is missing, bump the pin.** `make bump-protos` prints what moved. Do not hand-write the field.

## Tooling

Versions are pinned in `mise.toml`. `mise install` once; `make check` is what CI runs; `hk install` wires the pre-commit checks.
