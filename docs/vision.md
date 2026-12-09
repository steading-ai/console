# Vision

## The problem

The software factory runs, and its operator cannot see it. [skift](https://github.com/steading-ai/skift) holds the plan and [mill](https://github.com/steading-ai/mill) does the work, and between them they record every fact worth knowing: which node is claimed, which step is running, what the reviewer said, what each attempt cost. Every one of those facts reaches a person through a terminal, one command at a time.

The failure is concrete. `mill status` lists runs and `mill inspect` lists steps, but neither shows the loop: an implementer's commit, the reviewer's verdict, the revise, the second attempt, the check that finally passed. `mill logs` follows one attempt of one step and exits when it ends, so watching a run means re-running it. A gate that needs a human is a row in `skift ready`, and nothing tells the human it is there. Cost is a table with no time axis. And none of it can be shown to someone else: a coworker watching a terminal sees commands, not a factory. The CLI is a good instrument and a bad window.

The previous attempt at a window, a fixtures-only prototype, was built before the services existed and could not be used for anything. It taught what the screens might look like and nothing about whether they were true.

## The thesis

The record is already complete. skift's graph and event stream and mill's ledger between them hold every state a screen would show, and each serves them over its own Connect contract with identity resolved by the transport. A console that stores nothing of its own, reads both services directly, and renders their facts as the loop they describe is enough to make the factory visible, and enough to make it operable, because the same contracts carry the verbs: hold, unhold, cancel, rerun, resume, complete a gate.

The run is the product. Read top to bottom, one run is the whole argument for the factory: the node, the plan, the commit, the verdict, the revise, the check, the merge, and the price of each. A person who watches one run understands what the factory is. A person who is paged when a run needs them, and can answer from a phone, trusts it.

## What the console is

The console is [Steading](https://stead.ing/)'s web UI: one web application, served from one small binary, that shows every service in the factory in one place and lets the operator act on what it shows. It answers four questions:

1. What is the factory doing right now, and what did it just finish?
2. What needs me, and what happens when I answer?
3. What did this run do, round by round, and what did each round cost?
4. What is this project's shape: what is ready, blocked, held, done, and what has the whole thing cost against what was scoped?

It is a client. It holds no database, no credentials beyond the transport's, and no truth the services do not hold. Every screen is an address, so a notification, a chat message, or a coworker's link lands on the same page the operator would have navigated to.

The console is built for one operator on a tailnet first and for a single-user laptop second, and the same artifact serves both. It is shaped to become the surface a hosted offering ships, one installation per customer, without the console learning anything about billing or accounts on the way.

## What the console is not

- **Not a store.** Nothing is persisted here: not read state, not saved views, not a cache that outlives a page. A fact shown on a screen is a fact one of the services returned, or a derivation the domain model names.
- **Not a second door.** The browser talks to each service through that service's own contract with that service's own identity resolution. The console never proxies as itself on a network where it would become the principal.
- **Not a workflow editor.** Workflows are mill's YAML in mill's store; the console renders them and never authors them.
- **Not a chat surface.** Conversation with the factory is [thicket](https://github.com/steading-ai/thicket)'s. A panel that lends page context to a thicket agent is reserved, and it is thicket on the other end.
- **Not a diff viewer, a forge, or a log store.** Commits link to the forge. Logs and transcripts are mill's record, streamed; the console renders and never retains them.
- **Not a scheduler or a policy.** Readiness, holds, and gates are skift's. The console shows the derived state and offers the verbs; it never computes an eligibility of its own.
- **Not a login page.** Identity is the transport's: a tailnet node or a unix peer. Stronger authentication is the services' third identity rung, and the console inherits it when it lands.

## The end state

An operator opens one page and sees the factory: which workers hold which nodes, which runs are in flight and on what step, what the day has cost. The inbox lists the gates and the parked runs that need a person, newest first, and answering one from a phone restarts the work behind it. A run page tells the story of one node's delivery as rounds, with the reviewer's findings beside the attempt they caused, the tokens beside the time, and the transcript of any session one click away. A project page shows epics as swimlanes of readiness, and a burndown of spend against scope that separates the trend from the plan.

A coworker sent a link to a run understands the factory before anyone explains it. The same console, wrapped as a desktop app on a laptop, shows one user their own factory over a unix socket, with a tray that says when it needs them.

## How to stay honest

- If a screen needs a fact neither service holds, the fact is filed against the service that should hold it. The console does not grow a table.
- If a screen would be wrong for a second between an action and the stream confirming it, show the wait. Optimistic state that the services can contradict is a lie with good latency.
- Every number carries its derivation, or a link to where it came from. A cost with no rate table behind it and a percentage with no numerator are decoration.
- Build the run page first and make it true against a real run. Then let use decide the rest.
