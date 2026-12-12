import { Link, useParams } from "@tanstack/react-router";
import { useProjects } from "@/services/skift/graph";
import { plainClick } from "./NavItem";

// The Projects nav item's flyout: every project, each a link to its graph.
// The project open now is listed dimmed and is not a link. It reads the
// list /projects and the header's switcher share, and keeps it live only
// while it is shown.
export function ProjectsMore({ onDone }: { onDone: () => void }) {
  const { slug } = useParams({ strict: false });
  const { data, error } = useProjects();
  // A list already read stays up through a failed refresh.
  if (!data) return <p className="px-2 py-1.5 text-faint">{error ? `skift could not be read: ${error.message}` : "Loading…"}</p>;
  if (!data.projects.length) return <p className="px-2 py-1.5 text-faint">No projects</p>;
  const row = "flex min-w-0 items-baseline gap-2 rounded-sm px-2 py-1.5";
  const label = (p: { slug: string; title: string }) => (
    <>
      <span title={p.slug} className="mono max-w-full shrink-0 truncate text-accent">{p.slug}</span>
      <span className="min-w-0 truncate text-muted">{p.title}</span>
    </>
  );
  return (
    <ul className="flex flex-col">
      {data.projects.map((p) => (
        <li key={p.id}>
          {p.slug === slug ? (
            <span aria-current="page" className={`${row} opacity-50`}>{label(p)}</span>
          ) : (
            <Link
              to="/projects/$slug"
              params={{ slug: p.slug }}
              search={{}}
              onClick={(e) => plainClick(e) && onDone()}
              className={`${row} hover:bg-surface-2 focus-visible:bg-surface-2 focus-visible:outline-none`}
            >
              {label(p)}
            </Link>
          )}
        </li>
      ))}
    </ul>
  );
}
