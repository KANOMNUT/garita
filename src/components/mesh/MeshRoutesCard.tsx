import { Plus, Route } from "lucide-react";
import type { CRD, PresenceState } from "../../types/k8s";
import { useHttpRoutes } from "../../hooks/useResources";
import { isMeshRoute } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { useClusterIdentity } from "../../utils/clusterIdentity";
import { disabledAttrs, READ_ONLY_REASON_SHORT } from "../../utils/guardrails";
import { MetricCard } from "../ClusterOverview";
import { FOCUS } from "./MeshParts";

/**
 * The number of mesh routes in the cluster: Gateway API HTTPRoutes whose parent is a Service (the GAMMA pattern). It reads
 * the HTTPRoutes list across all namespaces (the same query the HTTPRoutes view uses), so the TopBar refresh keeps it current.
 * `visible` false (a kind page behind the Overview) turns the query off, so a hidden page adds no request.
 */
export function useMeshRouteCount(context: string, gatewayApi?: PresenceState, visible = true) {
  // A cluster that does not serve the Gateway API has no HTTPRoutes to list: the query is skipped. (`useHttpRoutes` is
  // disabled for an empty context, which is how it is turned off without a parameter of its own.)
  const q = useHttpRoutes(gatewayApi === "absent" || !visible ? "" : context, "all");
  return { q, count: q.data ? q.data.filter(isMeshRoute).length : null };
}

/** What a failed count says: a 403 is "no access" with no Retry, anything else is the message with Retry. */
export function routeCountError(q: { error: Error | null }): { forbidden: boolean; message: string } {
  const message = q.error ? ((q.error as any)?.message ?? String(q.error)) : "";
  return { forbidden: isForbidden(message), message };
}

/**
 * The Mesh routes card of a mesh page's summary strip. Per-mesh attribution is a named skip (the controller names are not
 * verified), so the card says the cluster-wide count and that Garita can't tell which mesh handles them. Show and
 * New mesh route… exist only when the page has the Gateway API HTTPRoute kind (`routesCrd`); both stay on the page.
 */
export function MeshRoutesCard({ context, gatewayApi, visible, routesCrd, onShow, onNewRoute }: {
  context: string;
  /** The detection state of the Gateway API row ("gamma"). Absent: nothing is listed and no route can be created. */
  gatewayApi?: PresenceState;
  visible?: boolean;
  /** The CRD of the page's HTTPRoute kind, or undefined when the page has none. */
  routesCrd?: CRD;
  /** Show: picks the HTTPRoute kind. */
  onShow?: (crd: CRD) => void;
  /** New mesh route…: the HTTPRoute creator with Service (mesh) preselected. */
  onNewRoute?: (crd: CRD) => void;
}) {
  const { q, count } = useMeshRouteCount(context, gatewayApi, visible);
  const identity = useClusterIdentity(context);
  const newReason = identity.readOnly ? READ_ONLY_REASON_SHORT : undefined;
  const err = routeCountError(q);
  let sub: React.ReactNode;
  if (gatewayApi === "absent") {
    sub = <span className="text-mute">The Gateway API isn't served by this cluster, so there are no mesh routes.</span>;
  } else if (count === null) {
    sub = !q.isError ? (
      <span className="text-mute">Counting mesh routes…</span>
    ) : err.forbidden ? (
      <span className="text-mute">You don't have access to list HTTPRoutes in this cluster.</span>
    ) : (
      <span role="alert" className="flex flex-col items-start gap-1 text-mute">
        <span>Couldn't count mesh routes.</span>
        <span className="mono text-[11px] whitespace-pre-wrap break-words">{err.message}</span>
        <button type="button" onClick={() => void q.refetch()} className={`rounded-sm text-accent hover:underline ${FOCUS}`}>Retry</button>
      </span>
    );
  } else {
    sub = (
      <span className="flex flex-col items-start gap-1 text-mute">
        <span>{count === 1 ? "Route with a Service parent." : "Routes with a Service parent."} Garita can't tell which mesh handles {count === 1 ? "it" : "them"}.</span>
        {routesCrd && (
          <span className="flex flex-wrap items-center gap-2">
            <button type="button" onClick={() => onShow?.(routesCrd)} className={`rounded-sm text-accent hover:underline ${FOCUS}`}>Show</button>
            <button
              type="button"
              onClick={() => { if (newReason) return; onNewRoute?.(routesCrd); }}
              {...disabledAttrs(newReason)}
              className={`inline-flex items-center gap-1 rounded-sm text-accent hover:underline ${FOCUS} ${newReason ? "opacity-50 cursor-not-allowed" : ""}`}
            >
              <Plus size={12} aria-hidden /> New mesh route…
            </button>
            {newReason && <span>{newReason}</span>}
          </span>
        )}
      </span>
    );
  }
  return (
    <MetricCard
      icon={<Route size={13} />}
      label="Mesh routes"
      value={count === null ? "–" : String(count)}
      unit={count === null ? "" : "in all namespaces"}
      sub={sub}
    />
  );
}
