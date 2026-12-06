---
status: accepted
date: 2026-12-05
---

# Stack: React, Vite, Tailwind, shadcn on Base UI, TanStack Router and Query, Connect-ES, React Flow, Playwright, and a Go binary

## Context and Problem Statement

A greenfield web console consuming two Connect contracts, built largely by agents, served from a small binary, and tested against real services. Which libraries form the foundation, and where does one layer suffice?

## Decision Drivers

- Generated clients and typed routes carry most of the correctness; the fewer layers between a proto and a screen the better
- Every screen is an address (principle 2), so routing types matter more than routing speed
- The graph view is the one component with no cheap substitute
- Agents building this need one obvious way to do each thing, and a component library with committed source they can read
- Nothing in the stack may depend on an environment-specific build (principle 8)

## Considered Options

1. The table below
2. The same with React Aria as the primitive layer beneath shadcn
3. A Next.js application served by its own node process
4. The previous prototype's stack carried forward: Radix, React Router, Zustand, framer-motion

## Decision Outcome

Chosen option: **the table**, because each row is the layer that owns one concern and no row duplicates another.

| Concern | Choice |
|---|---|
| UI | React 19, TypeScript, strict |
| Build | Vite |
| Styling | Tailwind CSS v4, tokens in `@theme` |
| Components | shadcn/ui on Base UI, source committed under `web/src/components/ui` |
| Icons | lucide-react, plus four hand-drawn step-kind glyphs |
| Routing | TanStack Router, file-based, typed search params |
| Server state | TanStack Query through Connect-Query; Connect-ES clients generated per ADR-003 |
| Graph | `@xyflow/react` with elkjs layout |
| Motion | `motion`, only for layout transitions the eye needs; CSS for hover and state |
| Forms | none until a client-only form exists; then React Hook Form with Zod for that form alone |
| Unit tests | Vitest, for derivations in `web/src/domain` |
| Browser tests | Playwright, against real services (ADR-006) |
| Server | Go, `embed`, tsnet, `net/http`; the same lint and hook tooling as dagger and mill |
| Tool versions | mise |
| Hooks | hk |

Two rows carry decisions rather than taste:

- **Derivations live in one package.** Attention, rounds, waterfall, position, progress, and spend are pure functions over generated types in `web/src/domain`, unit-tested against hand-written workloads. Screens call them and never recompute them. This is where `docs/domain-model.md` §Derived becomes code.
- **State that is not server state is URL state, except per-device view preferences.** Filters, tabs, selection, and the palette are search parameters or route segments: anything a link must reproduce. How this device prefers to see things (the rails' collapse, the theme, panel widths and collapsed sections, canvas display settings) is per-device preference in browser local storage, read and written through one hook, `usePref` in `web/src/components/ui/prefs.ts`. A preference never holds a fact from a service or a copy of one, never changes *what* a screen shows (only how it is laid out), and is always safe to lose: clearing storage resets to defaults and nothing else.

### Consequences

- **Good**: One primitive layer, one router, one cache. An agent reading a screen finds the same three imports every time.
- **Good**: The graph view reuses what the prototype proved about layout without carrying its code.
- **Bad**: Base UI is younger than Radix, and shadcn's Base UI variant is newer than its Radix one. If a primitive is missing, the fix is a component in the committed source, not a second library.
- **Neutral**: Zod and React Hook Form are named so the first client-only form does not relitigate them, and absent so nothing mirrors a proto in the meantime.

## Rejected Options

### React Aria beneath shadcn

- **Good**: Accessibility depth.
- **Bad**: Three overlapping primitive layers. Base UI is already the accessible layer shadcn sits on.

### Next.js

- **Good**: Conventions, server components.
- **Bad**: A node process on the tailnet and on the laptop, for a console with no server-side rendering need and a Go binary already required for tsnet and the socket proxy.

### The prototype's stack

- **Good**: Known, and its tokens survive.
- **Bad**: Zustand held server state because there was no server; React Router's untyped routes are wrong for a console whose every screen is an address; Radix is the layer shadcn has moved beneath. The prototype's charter said to throw the code away, and this does.

## More Information

Revisit the graph layout engine if elkjs proves too slow for a thousand-node project; dagre is the fallback the prototype used.

Revised 2026-12-05: the URL-state rule's exception widened from "the sidebar's collapse and the theme ... and nothing else" to per-device view preferences in general, with the limits above. The original restriction kept the console stateless for simplicity early on and was not a hard requirement (Ivy); the project graph's side panel width and collapse, its collapsible sections, and the canvas display settings are the same kind of preference as the sidebar's collapse. Filters stay URL state.
