# Core Principles

Decision filters for the console. Each one can be violated, and violating it should feel wrong.

## 1. The console stores nothing

The services are the truth. skift holds the graph, mill holds the ledger, and the console holds a page's worth of what they returned plus the derivations `docs/domain-model.md` names. Nothing is written anywhere the services cannot see. If a screen needs a fact that neither service holds, the fact is filed against the service that should hold it.

**Says no to**: A database, a KV store, or a server-side session. Read and unread state. Saved views on the server. Comments or annotations of the console's own. A cache that survives a reload and could disagree with the stream.

## 2. Every screen is an address

The URL is the state. A project, an epic, a node, a run, a step, a filter, a selected tab: each is a path or a search parameter, typed, and enough on its own to rebuild the screen. A notification, a chat message, or a coworker's link lands where the operator would have navigated to.

**Says no to**: A side panel that shows detail the URL does not name. A drawer whose contents depend on how it was opened. Component state that a reload loses and a link cannot carry.

## 3. The services' contracts are the model

Types come from the protos, generated, pinned to a commit of each upstream. The console restates nothing: no hand-written interfaces mirroring a message, no enum tables, no validation schema that duplicates a field the proto already constrains. Where the console needs a shape the wire does not carry, the domain model names it as a derivation and says which fields it is computed from.

**Says no to**: A Zod schema for a request message. A `Run` type written by hand. A client-side rate table. A mapping layer between generated types and "domain" types.

## 4. Identity is the transport's

The browser reaches each service directly, and each service resolves the caller by the transport it arrived on: a tailnet node, or a unix peer through the local binary that is the same user. The console never holds a credential, never mints one, and never sits where it would become the principal on someone else's behalf.

**Says no to**: A login page. A token in local storage. A reverse proxy on the tailnet that dials the services' unix sockets. A "steading" service account that acts for the operator.

## 5. Show the loop

The run is the product, and every screen exists to answer what happened, what it cost, and what it needs. A round is the unit of the story: an attempt, the verdict that judged it, and the attempt the verdict caused. Time, tokens, and dollars sit beside each other. A number without a derivation, and a status without the fact that produced it, are decoration.

**Says no to**: A vanity dashboard. A percentage with no numerator shown. A cost with no rate behind it. A "healthy" badge that summarizes a fact the reader cannot open.

## 6. Derived state is shown, never faked

Ready, blocked, held, claimed, and progress are skift's derivations; the console renders them and offers the verbs that change their inputs. A column a card cannot be dragged into is the honest column. An action is a request, and the screen shows the wait until the stream confirms it.

**Says no to**: A kanban that lets a card move between derived states. Optimistic updates the services can contradict. A local "in progress" flag that the ledger does not hold.

## 7. Real services under every test

The browser suite drives the real console against real `skift serve` and `mill serve` processes on real PostgreSQL, seeded through their own APIs, with mill's scripted harness standing in for a model. No wire is mocked and no response is a fixture file. A test that passes against a fake proves the fake.

**Says no to**: A mock service worker. A recorded-response fixture. A test-only code path in the console. A shared test database between parallel checkouts.

## 8. One artifact, two deployments

The same bundle and the same binary serve the tailnet and the laptop. Which one is a flag at start, and the bundle learns where the services are from a runtime document the binary serves, never from a build. Anything that would fork the artifact by environment is a bug in the boundary.

**Says no to**: A base URL baked at build time. An environment-specific bundle. A feature that works only over the tailnet or only on the laptop, unless the platform itself is the reason.

## 9. Fit for one operator, shaped for an installation per customer

One organization, one operator, one tailnet today. The console shows no organization and asks for none, and every fact it renders is already scoped by the services it reads. A hosted offering is an installation per customer behind a router, and the console does not learn about billing, accounts, or tenancy on the way there.

**Says no to**: An organization switcher. A user table. Billing in the console. Any feature two customers would want to differ on.

## 10. Live first

Every screen reflects the services' current state without a reload. A change in either service reaches every open page through the watch streams, or the poll behind the same hook until a stream exists. The moment a watch goes stale is shown, and a fact the console stopped watching is never shown as current.

**Says no to**: A refresh button or a pull-to-refresh. A page that fetches once on mount. A chart or a count that is a snapshot of when the page opened. A stale indicator that is not shown. A poll owned by a screen rather than by the service module.
