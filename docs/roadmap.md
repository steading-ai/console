# Roadmap

Milestones toward the [vision](vision.md), in dependency order rather than on a calendar. Each one is defined by what becomes possible, not by a date.

The rule that keeps this honest: **nothing moves to the next milestone until the current one is used daily.** The console exists to make the factory visible and operable; a milestone that is not in use has not made anything visible.

## M0 — The doors

The two services can be read by a browser. skift's JSON wire is canonical, its lists page by keyset with a ceiling, it admits one origin and serves artifact bytes. Mill serves a tsnet node with a role per device, keeps the activity record of each step (`mill#13`–`#17`), streams its ledger from a cursor, lists runs in pages, buckets cost over time, and can produce a run for no tokens with its scripted harness. Mill depends on skift's module instead of a copy of its protos.

None of this is the console's code. It is filed against skift and mill and it is the precondition for every screen.

**Done when** `curl` from the laptop over the tailnet reads both services with canonical JSON, and a scripted run's step events replay from any sequence.

## M1 — The skeleton

One bundle, one binary in two modes, generated clients from pinned protos, the derivations tested against the paper test, the shell, and the browser suite against real services. Then the run page, the step page, and the inbox, in that order, because the run is the product and the gate is the demo.

Home, projects with the readiness board, the node page, the runs index, and the workers list follow from the same clients and the same shell. The runs index, its history, the workflows page and the workers page are live from the first poll, no reload and no refresh control (principle 10).

**Done when** the operator opens the console on the tailnet, watches a run advance without a reload, reads a run as rounds with the reviewer's findings beside the attempt they caused, follows a running step, and completes a gate from a phone that restarts the run behind it.

## M2 — The picture

The graph view on `?view=graph`. The burndown from `SpendSeries` and cost buckets, drawing actual against scoped and trend. The mill watch hook swapped from polling to `WatchRuns` if it was not already. Phone width for the run page. Session transcripts rendered as turns with tool cards once the sidecar reports them.

**Done when** a coworker sent a link to a project page understands what the factory is doing without anyone explaining it.

## M3 — The laptop

Local mode wrapped as a desktop app: Electron on macOS first, Linux second, started at login, with a tray showing live runs and the credential state, and notifications from `WatchRuns` and `WatchEvents` that deep-link to the run or gate they name. The two services run as the user on unix sockets; nothing in the bundle changes.

**Done when** a single user installs the factory on a laptop and is told, from the tray, when it needs them.

## M4 — The assistant

The reserved drawer filled by an A2A client to a thicket agent, sent the page's subject as context, able to read and operate both services through their MCP servers with the operator's identity. `/config.json` gains `services.thicket`.

**Done when** the operator asks "why is this run parked" in the drawer and the answer names the step, the reason, and the verb that fixes it.

## Deferred, with a home

Everything raised while designing the console and deliberately not built yet. Each names the milestone it belongs to, or the repository whose decision it is.

| Deferred | Where it lives | Why not now |
|---|---|---|
| The log backend: where step event records live once a file per attempt is not enough | `mill#16` | The record's contract exists first so a backend has something to satisfy |
| A transcript viewer with turns and tool cards, like a chat | M2 | The sidecar reports events, not turns; the tab is the same and gains a renderer |
| The cost rethink: rates in one place, tiers, budgets | skift and mill, after M1 | `Cost`'s `rate` field and `SpendSeries` are the seams; the model is not settled |
| Removing `org_id` for a per-installation model | skift, an ADR when a second installation exists | The column is what skift's tenancy scoping rests on; the console never renders it |
| MCP over HTTP for skift and mill | skift and mill, after M0 | Same transport and identity as the console; nothing in the console depends on it |
| A diff viewer | never in the console | Commits link to the forge |
| Mill's outdated docs | mill, its own epic | The mill epic amends one sentence it contradicts and no more |
| Read state on the inbox | never | An item leaves when its cause does; read state needs a store |
| Cost-weighted progress | M2 | Needs estimates on every node, which the backlog does not have yet |
| Keyset paging for `Search` | skift, if rank becomes stable | Rank changes as content changes; offsets with a cap are honest |
| A TypeScript workflow for mill, so the factory builds its console | mill, before M1's page nodes are dispatched unattended | The steading nodes are written to be worked either way |
| The tray and notification-center app | M3 | Local mode is the whole backend; the tray subscribes to the same streams |
| The assistant panel | M4 | The drawer slot and the config entry are reserved |
| Binary transport per service | if payload size is measured to matter | JSON is chosen for visibility; the switch is one transport option |
| Phone width for every screen | M2 | Inbox and gate first; the run page next |
| A second person, OIDC, roles beyond one operator | the services' third identity rung | The console inherits it |

## From the outside review, not applied

A context-free review of these documents on 2026-09-13 confirmed eight facts, all applied, and raised ten opinions. The ones declined or deferred, with where they go:

| Opinion | Decision |
|---|---|
| The security measures ADR-001 calls load-bearing are not built, and v1 targets the tailnet | Accepted as sequencing: the architecture's security table now marks them filed, and tailnet mode waits for both services to enforce them. Local mode is the interim. M0 |
| Recursive `ListNodes` for progress has no fan-out ceiling | Capped at the page ceiling and marked partial until skift's rollup counts land. M0 |
| `Logs` is a hard cross-repo dependency for the v1 demo | True, and tracked: `mill#14` blocks the step page by edge |
| Degraded state with one service down is asserted, not specified | Deferred to M1's run-page node: the page renders what it has and names the service it could not reach; the rule is one sentence there, not a section here |
| No volume story for `ListNodes`, `Status`, `Cost` on a thousand-node project | `ListNodes` pages by keyset after M0; `Status` stays the operator's summary and the console uses `ListRuns`; `Cost` is bucketed. Volume beyond that is M2's problem when a project that size exists |
| `human_touched` was listed and unused | Applied: shown on the node page and board cards |
| Two reconnection protocols for two streams | Applied as an explanation: they differ because the cursors do |
| The home page has the thinnest domain-model backing | Accepted; the home page is M1's last page for that reason, and its utilisation section grows when a week of real use says what belongs there |
| ADR-005's graph-engine fallback reads more urgent than the deferred feature | Left; the sentence is one line and the feature is M2 |
| Identity changing mid-session has no described UX | Deferred to M1's clients node: a refused call shows the service's message and the page offers a reload; nothing more until it happens |
