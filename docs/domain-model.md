# Domain model

What the console shows, where each fact comes from, what it computes, and what it deliberately does not have. The console owns no entity. Every noun below is skift's or mill's, read over that service's Connect contract, and the only things the console adds are the derivations in the sections marked as such. Field names are the proto names of `skift.v1` and `mill.v1`; where this document and a proto disagree, the proto is right and this document is wrong.

The record is split by design: skift is the authority on nodes, leases, and gates; mill's ledger is the authority on runs and what happened inside them. The console joins them on the node, and never asserts a fact about one from the other.

## Sources

| Service | Owns | Read through | Changes arrive by |
|---|---|---|---|
| skift | projects, nodes, edges, leases, holds, results, artifacts, comments, usage and estimates, events | `GraphService`, `WorkService` | `EventService.WatchEvents` |
| mill | workflows, runs, step runs, evidence, sessions, workspaces, usage, health | `StoreService` | `StoreService.WatchRuns`, `StoreService.Logs` |

Not everything named in this document is on the wire today. The console's design filed what it needs against each service, and this document is written for the contracts as they will be when those land: skift's `WhoAmI`, `SpendSeries`, artifact bytes, rollup counts, and dollars on its totals; mill's tailnet transport, `WatchRuns`, `Logs`, `ListRuns`, cost buckets with dollars, and credential health. Until a given one lands, the screen that needs it shows what the wire has, tokens where dollars are named, and says so.

Four of mill's filed facts feed the runs index, its history, the workflows page and the workers page: `WatchRuns` carries a cursor and a bounded replay window, the ledger's change stream. `ListRuns` carries filters, a window, and keyset paging, for ended runs. `Cost` carries a window bucketed by day, with per-step outcome counts. `ModelTotals.usd` carries a dollar figure beside the token counts it already has, from mill's own rate table.

The console holds one principal per service, resolved by the transport (`docs/adrs/001-the-browser-talks-to-each-service.md`). What that principal may do is the service's policy: skift's Rego, mill's role table. The console asks `WhoAmI` on each (mill has it; skift's is filed) and shows or hides verbs accordingly; it never decides authorization itself. A verb the service refuses anyway is shown refused, with the service's message.

## Stored

Facts the services hold and the console renders as returned.

### Project

A skift `Project`: `slug`, `title`, `priority`, `archived_at`, `hold`, `vcs_url`, `node_counter`. The slug is the first half of every key. `vcs_url` is where commits link.

### Node

A skift `Node`: `number`, `reference`, `kind`, `title`, `body`, `status` (open, done, dropped), `priority`, `assignee_kind`, `assignee`, `labels`, `parent_id`, `hold`, and the derived flags skift computes and the console trusts: `blocked`, `ready`, `claimed`, `held`, `human_touched`. `GetNode` adds `edges`, `result`, `lease`, `artifacts`, `comments`, `estimate`, and `usage` (a `Rollup` of actual and estimate totals by model).

The **key** is `reference`: `slug#number`, the string a person copies and every other surface prints. The console never constructs it from parts.

An **epic** is not a kind. It is any node with children, and the console treats a node as an epic wherever it has them. `kind` is free text skift never interprets; the console groups and iconifies by it and adds no meaning.

A **gate** is a node whose `assignee_kind` is `user`. Only a person completes one, and dropping it does not unblock what waits on it. A gate is how a run asks for a decision.

### Edge

A skift `Edge` of `kind` `blocks`, `from` one node `to` another. From a node's edges the console shows two lists, *blocked by* and *blocking*, and never computes readiness from them: `ready` is skift's.

### Run

A mill `Run`: `id`, `node_id`, `node_ref`, `generation`, `workflow_id`, `status`, `parked_reason`, `gate_node_id`, `worker_ref`, `lease_id`, `branch`, `tier`, `cancel_requested`, `created_at`, `updated_at`, `ended_at`. `node_ref` is the same key as skift's `reference`, and it is the join.

`status` is one of selecting, running, waiting, parked, done, failed, abandoned. A waiting run names the gate it waits on in `gate_node_id`. A parked run names why in `parked_reason`: retries, budget, denied, timeout, refused. `generation` counts runs of one node; a rerun is a new run with the next generation, and the ledger keeps every one.

### Step run

A mill `StepRun`: `id`, `run_id`, `step_name`, `attempt`, `kind` (skill, check, gate, preparatory), `status` (running, closed, failed, aborted, superseded), `session_id`, `worker_ref`, `feedback_from`, `auto_approved`, `base_commit`, `exit`, `started_at`, `ended_at`. `Inspect` returns each as a `StepRunDetail` with its `evidence`, `session`, `totals` by model, `gateway_totals`, and `heartbeats`.

`attempt` counts tries of one step within one run. `feedback_from` is the id of the step run whose verdict caused this attempt, and it is the edge the feedback loop is drawn from. `superseded` marks an attempt a later revise replaced.

### Evidence

What closed a step run, one `Evidence` per step run: `kind` and a value that matches it. A `commit` for a skill step that committed; an `exit` for a check; a `verdict` with `decision` and `findings` for a review; a `url`, a `status`, a `structured` document, an `artifact`, or a `gate` naming a skift gate node. `verified_by` and `verified_at` say who checked it and when. `output` is the check's captured output.

### Session

A mill `Session`: `run_id`, `name`, `id`, `harness`, `adapter_ref`, `worker_ref`, `started_at`, `last_turn_at`. A session is the model conversation a skill step ran in. The ledger holds its identity and nothing of its content; the content is the step's event record (below).

### Workflow

A mill `Workflow`: `name`, `version`, `scope`, `project`, `steps`, `source`, `status`. The stepper on a run page is the workflow's `steps` in order, coloured by the run's step runs.

### Usage and cost

Tokens by model. skift holds a `Usage` per lease with `input_tokens`, `output_tokens`, `cache_read_tokens`, `cache_write_tokens`, and a `kind` of actual or estimate with a `basis`. Mill holds a `Usage` per step run with the same counts and a `source`. Both roll up as `ModelTotals`. Today every one of these carries counts and never currency; both protos say a rate table is applied by whoever wants money. **The console is not whoever.** Dollars are computed by the service that holds the tokens, from its rate table, and the console shows the figure it is handed and the rate beside it; the fields that carry them are filed against both services. The console holds no rate table, and until the fields land it shows tokens and labels them as tokens.

### Worker

Not an entity in either service. `worker_ref` is a string on every run, step run, lease, and event, naming the mill process that made it. The console groups by it. A worker page is the runs and heartbeats carrying one `worker_ref`, and nothing more is known about a worker than what it wrote.

`human_touched` is shown on the node page and on board cards as a mark that a person has edited the node, because it is the one fact that separates a plan a human shaped from one agents wrote alone.

A **lane** holds the runs whose `worker_ref` is this worker's and whose `status` is `running` or `selecting`. A waiting or parked run has released its lease and is in no lane. An idle worker cannot be shown until mill serves a worker fact: the console has no roster to fall back on.

### Health

Mill's `HealthResponse`: `version`, `database`, `migration_version`, `migration_wanted`, `detail`. skift's is a GET at its health path. The console shows both on the home page. A credential-expiry field on mill's health is filed with the first epic and shown when it lands.

## Derived

Quantities the console computes on every render from the stored facts above, never persisted, never sent back. Each names its inputs so a reader can check it.

### Attention

The inbox. An attention item is one of:

| Item | Derived from | Cleared when |
|---|---|---|
| **Gate** | a skift node with `assignee_kind = user` that is `ready` | the node leaves the ready set: completed, dropped, held, or blocked |
| **Parked run** | a mill run with `status = parked` | the run is rerun, resumed, or abandoned |
| **Failed run** | a mill run with `status = failed` whose `generation` is the highest for its `node_ref`, on a node that is still `open` | a later generation exists, the run is abandoned, or the node closes |
| **Undecodable workflow** | a finding in `StatusResponse.findings` | the finding is absent from the next `Status` |

A waiting run is not an item of its own: its gate is, and the item links to the run. Items sort gates first, then parked, then failed, then findings, each by age oldest first, because an old gate is blocking more than a new one. There is no read state (principle 1); an item leaves the inbox when the fact behind it changes.

### Round

The unit of a run's story. Within one run, order every step run by `started_at`. A step run whose `feedback_from` is set **opens a new round**. Round 1 is every step run before the first such opening. A round contains its opening step run and every later step run up to the next opening. The step run named by `feedback_from` is the round's **cause**, and it is shown at the head of the round it caused, beside its verdict.

A retry is not a round. Three failed attempts of one step with no verdict between them are one round with three attempts, because nothing judged them; a round is opened only by feedback. The paper test in `docs/paper-test/` holds both shapes.

The **live round** is the last one. Every step run in an earlier round is expected to be `superseded`, `closed`, or `failed`; a `running` step run in a non-live round is a fact worth showing loudly, because the ledger does not expect it.

### Explanation

The sentence `mill explain` prints for a run, "waiting on …", reproduced so the console and the CLI agree. Mill's five cases, from `Run.status`, `RunSummary.current_step`, the workflow step's `evidence` and `retries`, and the latest attempt's `status`: waiting → a human to answer gate `<reference>`; parked → a human to answer park gate `<reference>`; selecting → a workflow to be selected; running, with the current step's latest attempt running → step `<name>` to produce `<evidence>` evidence; running, otherwise → a worker to claim the node and resume at step `<name>`. The gate's `reference` and `title` come from skift's `GetNode`. The console adds two more, for the cases mill's own sentence leaves as "the run has ended": failed, at the highest generation on a node that is still open (§Attention's rule, not restated here) → a person to rerun or abandon it; ended otherwise → nothing.

The **need** an index sorts a run by is the console's own bucket, not mill's sentence: person, stalled, moving, ended, in that order, oldest first within each.

### Outcome

For an ended run, what it came to: the step it stopped at and the attempts it used, for a run that `failed` or was `abandoned`; the rounds it took, for one that is `done`. From its step runs ordered by `started_at` and §Round.

### Waterfall

For one run, each step run as a bar from `started_at` to `ended_at` (or now, while running), grouped by round, with its `totals` as tokens by model and its cost as the service reports it. The run's duration is `created_at` to `ended_at`. Gaps between bars are time the run spent outside any step: waiting on a gate, selecting, or between attempts.

### Workflow position

For a run, the workflow's `steps` in order, each marked by the status of its latest attempt in the live round: not started, running, closed, failed, or waiting (a gate step whose `Evidence.gate` names an open node). This is the stepper.

### Progress

For an epic, the count of descendants with `status = done` over the count of descendants with `status` other than `dropped`. Shown as a fraction with both numbers, never as a bare percentage. Descendant counts come from skift's subtree rollup once it carries them (filed); until then from `ListNodes` filtered by `parent`, applied recursively and capped at the page ceiling, with the fraction marked partial when the cap is hit.

### Spend and forecast

For a project or epic, over a window:

- **Actual** is the sum of `Rollup.actual` over its nodes, from skift's usage, bucketed by day once skift and mill serve time buckets.
- **Scoped** is the sum of `Rollup.estimate` over open nodes: what the plan says remains.
- **Trend** is actual spend per completed node, times the count of open nodes: what remains at the rate so far.

The burndown draws actual against time, with scoped and trend as the two forecasts of what is left. They differ when estimates are wrong, and the gap is the number a planner wants.

### Lineage

For a node, its runs by `generation` ascending: a rerun is a new run on the same node, and the ledger keeps every one. Delivered when the latest generation is `done`. Time and tokens are summed across every generation, because a rerun's cost is the node's, not the generation that finally closed it.

### Funnel

For a workflow version, over a window: per step, the runs that reached it, died at it (their last step run is this step, and the run `failed` or was `abandoned`), retried it (more than one attempt), and the rounds its verdicts opened. From `Cost`'s per-step counts (filed in mill), never computed from `Inspect` per run: reached, died, retried and revises need every step run in the window, which is what `Cost` by step already walks in one pass.

### Utilisation

For the home page: live runs by worker, step runs started in the window, tokens in the window by model, and the same figures for the previous window. All from `Status`, `Cost`, and `ListRuns` (filed in mill).

### Addresses

Every subject has exactly one canonical path, and the path carries everything the screen needs:

| Subject | Path |
|---|---|
| Home | `/` |
| Inbox | `/inbox` |
| Projects | `/projects` |
| Project | `/projects/{slug}` with `?view=epics\|board\|graph` |
| Node | `/projects/{slug}/nodes/{number}` |
| Runs | `/runs` with `?project=&status=&worker=&node=&need=&unit=usd\|tokens` |
| Run history | `/runs/history` with `?since=&day=&group=day\|node&limit=&unit=usd\|tokens` and the same filters |
| Run | `/runs/{id}` |
| Step run | `/runs/{id}/steps/{step_run_id}` with `?tab=transcript\|evidence\|cost` |
| Workers | `/workers` and `/workers/{worker_ref}` with `?unit=usd\|tokens` |
| Workflows | `/workflows` with `?since=&unit=usd\|tokens` |
| Settings | `/settings` |

A key typed into the command palette resolves `slug#number` to the node's path. A run id resolves to the run's path.

## Consistency

The console subscribes before it reads. For each service it opens the watch stream, takes the opening position, then fetches the lists it shows. Anything that changes during the fetch arrives as an event, and the console refetches what the event names. Fetch first and watch from now, and the gap between them is lost.

Mill's `Logs` is a separate stream, cursored by `Cursor{step_run_id, seq}`: `after` resumes it, `before` pages backward from it. A step's stream ends with `attempt_ended`; a run's ends with `RunEnd`. One that ends without either is resumed from the last `seq` the console holds. The two reconnection rules differ because the cursors do: a ledger has many concurrent writers and its cursor can expire, so resync is a refetch; `Logs`'s cursor is per-step and per-`seq`, so resync is a replay from the last `seq` held.

An action is a request. Between sending it and the stream confirming its effect, the screen shows the wait and not the guessed result (principle 6).

## Deliberately absent

- **Organization.** Every fact is already scoped by the services. The console renders no `org_id` and offers no switcher.
- **Read and unread.** The inbox is a live derivation. An item leaves when its cause does.
- **Saved views.** A view is a URL. Saving one is a bookmark.
- **Users.** The console knows the principal each service resolved it to, through `WhoAmI`, and nothing else about people.
- **A rate table.** Dollars are the services' to compute.
- **Transcript content.** Step events are streamed and rendered, never stored here. The harness's own transcript is mill's twin, kept opaque.
- **Diffs.** A commit is a link to `vcs_url`.
- **Notifications.** They belong to the tray app on the laptop and to thicket on the tailnet; the console offers the addresses they land on.
