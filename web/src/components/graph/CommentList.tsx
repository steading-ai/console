import { useCallback, useEffect, useMemo, useRef } from "react";
import { ChevronRight } from "lucide-react";
import type { Comment } from "@/gen/skift/v1/skift_pb";
import { Markdown } from "@/components/ui/Markdown";
import { readPref, usePref } from "@/components/ui/prefs";
import { cn } from "@/components/ui/cn";
import { exactTime, timeAgo, ulidMs } from "@/domain/time";
import { Principal } from "./attributes";
import { useFoldedBody } from "./collapse";
import { firstLine, foldComment } from "./comments";

// Which comments are folded (console#113): a per-device view preference
// (ADR-005), as section folds are, keyed by comment id. Ids are unique
// across projects, so one set serves every node. The set keeps the most
// recently folded ids only, so it can't grow without bound.
const KEY = "steading.graph.foldedComments";

function stored(): string[] {
  let storage: Storage | undefined;
  try {
    storage = globalThis.localStorage;
  } catch {
    storage = undefined;
  }
  return readPref<string[]>(storage, KEY, []).filter((x) => typeof x === "string");
}

function useFoldedComments() {
  const [raw, setIds] = usePref<string[]>(KEY, []);
  const ids = useMemo(() => new Set(raw.filter((x) => typeof x === "string")), [raw]);
  // Another tab folded or unfolded one: follow it.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key === KEY || e.key === null) setIds(stored());
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [setIds]);
  // Each change starts from the stored set: another tab may have changed it.
  const setFolded = useCallback(
    (id: string, fold: boolean) => setIds(() => (fold ? foldComment(stored(), id) : stored().filter((x) => x !== id))),
    [setIds],
  );
  return { isFolded: (id: string) => ids.has(id), setFolded };
}

// A node's comments, each with who wrote it, when, whether it was edited,
// and a fold of its own.
export function CommentList({ comments }: { comments: readonly Comment[] }) {
  const { isFolded, setFolded } = useFoldedComments();
  return (
    <ol data-testid="node-comments" className="flex flex-col gap-2">
      {comments.map((c) => (
        <CommentItem key={c.id} comment={c} folded={isFolded(c.id)} onFold={(fold) => setFolded(c.id, fold)} />
      ))}
    </ol>
  );
}

function CommentItem({ comment: c, folded, onFold }: { comment: Comment; folded: boolean; onFold: (fold: boolean) => void }) {
  // skift serves no time for a comment: when it was written is in its id,
  // a ULID the server assigns. Its revisions are only the bodies it had
  // before an edit, so an edited one is marked, but when and by whom the
  // current body replaced them isn't served (filed against skift).
  const created = ulidMs(c.id);
  const edited = c.revisions.length > 0;
  const bodyId = `comment-body-${c.id}`;
  const body = useRef<HTMLDivElement>(null);
  // Folded, the body stays findable (hidden "until-found"): the browser's
  // find-in-page, or a search opening the panel at it, unfolds it.
  useFoldedBody(body, folded, () => onFold(false));
  return (
    <li data-testid="comment" data-comment={c.id} data-folded={folded} className={cn("rounded-md border border-border px-2.5 py-1.5", c.resolvedAt && "opacity-70")}>
      <div className="flex flex-wrap items-center gap-x-1.5 text-[11px] text-faint">
        <button
          type="button"
          data-testid="comment-fold"
          aria-expanded={!folded}
          aria-controls={bodyId}
          aria-label={folded ? "Unfold comment" : "Fold comment"}
          onClick={() => onFold(!folded)}
          className="-ml-1 rounded p-0.5 hover:text-text"
        >
          <ChevronRight aria-hidden className={cn("size-3 transition-transform motion-reduce:transition-none", !folded && "rotate-90")} />
        </button>
        <Principal id={c.author} />
        {created > 0 && (
          <span data-testid="comment-created" title={exactTime(created)}>
            {timeAgo(created, Date.now())}
          </span>
        )}
        {edited && <span data-testid="comment-edited">· edited</span>}
        {c.resolvedAt && <span className="ml-auto text-state-done">resolved</span>}
      </div>
      {folded && (
        <p data-testid="comment-preview" className="mt-0.5 line-clamp-1 text-xs text-muted">
          {firstLine(c.body)}
        </p>
      )}
      <div ref={body} id={bodyId} data-testid="comment-body" className="mt-0.5 text-xs leading-relaxed text-text">
        <Markdown text={c.body} />
      </div>
    </li>
  );
}
