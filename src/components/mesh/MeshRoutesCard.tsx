import { ArrowUpRight } from "lucide-react";
import { useHttpRoutes } from "../../hooks/useResources";
import { isMeshRoute } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { BUTTON, CardSection, FOCUS } from "./MeshParts";

/**
 * The number of mesh routes in the cluster: Gateway API HTTPRoutes whose parent is a Service (the GAMMA pattern). It reads
 * the HTTPRoutes list across all namespaces (the same query the HTTPRoutes view uses), so the TopBar refresh keeps it current.
 */
export function useMeshRouteCount(context: string) {
  const q = useHttpRoutes(context, "all");
  return { q, count: q.data ? q.data.filter(isMeshRoute).length : null };
}

/** What a failed count says: a 403 is "no access" with no Retry, anything else is the message with Retry. */
export function routeCountError(q: { error: Error | null }): { forbidden: boolean; message: string } {
  const message = q.error ? ((q.error as any)?.message ?? String(q.error)) : "";
  return { forbidden: isForbidden(message), message };
}

/**
 * The Mesh routes card on a mesh page. Per-mesh attribution is a named skip (the controller names are not verified),
 * so the sentence says the cluster-wide count and that Garita can't tell which mesh handles them.
 */
export function MeshRoutesCard({ context, onOpenRoutes }: { context: string; onOpenRoutes: () => void }) {
  const { q, count } = useMeshRouteCount(context);
  const err = routeCountError(q);
  let body: React.ReactNode;
  if (count === null) {
    body = !q.isError ? (
      <p className="text-[12px] text-mute">Counting mesh routes…</p>
    ) : err.forbidden ? (
      <p className="text-[12px] text-mute">You don't have access to list HTTPRoutes in this cluster.</p>
    ) : (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-[12px] text-ink">Couldn't count mesh routes.</p>
        <p className="mono text-[11px] text-mute whitespace-pre-wrap break-words">{err.message}</p>
        <button type="button" onClick={() => void q.refetch()} className={BUTTON}>Retry</button>
      </div>
    );
  } else {
    body = (
      <div className="flex items-center gap-3">
        <p className="flex-1 text-[12px] text-ink">
          {count === 1 ? "1 route in this cluster has a Service parent." : `${count} routes in this cluster have a Service parent.`}{" "}
          <span className="text-mute">Garita can't tell which mesh handles {count === 1 ? "it" : "them"}.</span>
        </p>
        <button type="button" onClick={onOpenRoutes} className={`inline-flex items-center gap-1.5 shrink-0 h-8 px-3 rounded-md ring-1 ring-edge text-[12px] text-mute hover:text-ink ${FOCUS}`}>
          Open in HTTPRoutes <ArrowUpRight size={12} aria-hidden />
        </button>
      </div>
    );
  }
  return <CardSection title="Mesh routes">{body}</CardSection>;
}
