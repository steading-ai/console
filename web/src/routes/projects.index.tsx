import { createFileRoute, Link } from "@tanstack/react-router";
import { useProjects } from "@/services/skift/graph";

export const Route = createFileRoute("/projects/")({ component: ProjectsPage });

// Every project the caller may read, each leading to its graph.
function ProjectsPage() {
  const { data, error } = useProjects();
  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="border-b border-border px-4 pt-3 pb-2 md:px-5">
        <h1 className="text-lg font-semibold">Projects</h1>
      </div>
      <div className="p-4 md:px-5">
        {/* A list already read stays up through a failed refresh. */}
        {!data ? (
          <p className="text-sm text-faint">{error ? `skift could not be read: ${error.message}` : "Loading…"}</p>
        ) : (
          <ul className="flex max-w-2xl flex-col gap-2">
            {data.projects.map((p) => (
              <li key={p.id}>
                <Link
                  to="/projects/$slug"
                  params={{ slug: p.slug }}
                  className="flex items-baseline gap-3 rounded-md border border-border bg-surface px-3 py-2 hover:border-border-strong"
                >
                  <span className="mono text-accent">{p.slug}</span>
                  <span className="text-sm text-text">{p.title}</span>
                  <span className="mono ml-auto text-[11px] text-faint">{String(Number(p.nodeCounter) - 1)} nodes filed</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </div>
    </div>
  );
}
