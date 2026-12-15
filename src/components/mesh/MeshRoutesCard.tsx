import { ArrowUpRight, Plus } from "lucide-react";
import { useHttpRoutes } from "../../hooks/useResources";
import { isMeshRoute } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { useClusterIdentity } from "../../utils/clusterIdentity";
import { disabledAttrs, READ_ONLY_REASON_SHORT } from "../../utils/guardrails";
import type { PresenceState } from "../../types/k8s";
import { BUTTON, CardSection, FOCUS } from "./MeshParts";

/**
 * The number of mesh routes in the cluster: Gateway API HTTPRoutes whose parent is a Service (the GAMMA pattern). It reads
 * the HTTPRoutes list across all namespaces (the same query the HTTPRoutes view uses), so the TopBar refresh keeps it current.
 */
export function useMeshRouteCount(context: string, gatewayApi?: PresenceState) {
  // A cluster that does not serve the Gateway API has no HTTPRoutes to list: the query is skipped. (`useHttpRoutes` is
  // disabled for an empty context, which is how it is turned off without a parameter of its own.)
  const q = useHttpRoutes(gatewayApi === "absent" ? "" : context, "all");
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
export function MeshRoutesCard({ context, gatewayApi, onOpenRoutes, onNewRoute }: {
  context: string;
  /** The detection state of the Gateway API row ("gamma"). Absent: nothing is listed and no route can be created. */
  gatewayApi?: PresenceState;
  onOpenRoutes: () => void;
  /** New mesh route…: the HTTPRoute creator with Service (mesh) preselected. */
  onNewRoute: () => void;
}) {
  const { q, count } = useMeshRouteCount(context, gatewayApi);
  const identity = useClusterIdentity(context);
  const newReason = identity.readOnly ? READ_ONLY_REASON_SHORT : undefined;
  const err = routeCountError(q);
  let body: React.ReactNode;
  if (gatewayApi === "absent") {
    body = <p className="text-[12px] text-mute">The Gateway API isn't served by this cluster, so there are no mesh routes.</p>;
  } else if (count === null) {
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
          {count === 0 ? (
            "No route in this cluster has a Service parent."
          ) : (
            <>
              {count === 1 ? "1 route in this cluster has a Service parent." : `${count} routes in this cluster have a Service parent.`}{" "}
              <span className="text-mute">Garita can't tell which mesh handles {count === 1 ? "it" : "them"}.</span>
            </>
          )}
        </p>
        <button type="button" onClick={onOpenRoutes} className={`inline-flex items-center gap-1.5 shrink-0 h-8 px-3 rounded-md ring-1 ring-edge text-[12px] text-mute hover:text-ink ${FOCUS}`}>
          Open in HTTPRoutes <ArrowUpRight size={12} aria-hidden />
        </button>
      </div>
    );
  }
  return (
    <CardSection title="Mesh routes">
      {body}
      {gatewayApi !== "absent" && (
        <div className="mt-2 flex items-center gap-2">
          <button
            type="button"
            onClick={() => { if (newReason) return; onNewRoute(); }}
            {...disabledAttrs(newReason)}
            className={`inline-flex items-center gap-1.5 h-8 px-3 rounded-md bg-accent/12 hover:bg-accent/20 text-accent ring-1 ring-accent/30 text-[12px] font-medium ${FOCUS} ${newReason ? "opacity-50 cursor-not-allowed" : ""}`}
          >
            <Plus size={12} aria-hidden /> New mesh route…
          </button>
          {newReason && <span className="text-[11.5px] text-mute">{newReason}</span>}
        </div>
      )}
    </CardSection>
  );
}
