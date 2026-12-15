import { useMemo } from "react";
import type { CRD, MeshApis } from "../../types/k8s";
import type { MeshKindOrigin } from "../../utils/resourceQueryKey";
import { filterSections, markerText, meshSections, type CuratedMesh } from "../../utils/mesh";
import { MeshEnrollment } from "./MeshEnrollment";
import { KindSections } from "./MeshKinds";
import { BUTTON, BUTTON_QUIET, CheckFailed, FOCUS, NotInstalled } from "./MeshParts";
import { MeshRoutesCard } from "./MeshRoutesCard";

const CILIUM_CAVEAT =
  "Cilium serves these APIs on every cluster that uses it as the network plugin, whether or not mesh features are on. "
  + "Whether they are on depends on Helm settings (for example kubeProxyReplacement and gatewayAPI.enabled) that Garita can't read.";

/**
 * The page of one curated mesh (Istio, Linkerd, Cilium): its state, its namespaces, its kinds in the mesh's own groupings, and
 * the mesh routes card. Header (title, status chip, groups) and the intro line are the dispatcher's.
 */
export function MeshKindPage({ context, mesh, row, rows, search, onOpenKind, onOpenRoutes, onNewRoute, onOpenOverview, onOpenCrds, onRetry }: {
  context: string;
  mesh: CuratedMesh;
  /** This mesh's detection row; undefined only if the backend sent none. */
  row: MeshApis | undefined;
  rows: MeshApis[];
  search: string;
  onOpenKind: (page: MeshKindOrigin, crd: CRD) => void;
  onOpenRoutes: () => void;
  onNewRoute: () => void;
  onOpenOverview: () => void;
  onOpenCrds: (search?: string) => void;
  onRetry: () => void;
}) {
  const sections = useMemo(() => filterSections(meshSections(mesh, rows), search), [mesh, rows, search]);
  const label = row?.label ?? mesh;

  if (!row || row.state === "unknown") {
    return <CheckFailed title={`Couldn't check for ${label} APIs.`} message={row ? row.message : "The detection result has no row for this mesh."} onRetry={onRetry} />;
  }
  if (row.state === "absent") {
    const cilium = mesh === "cilium";
    return (
      <NotInstalled
        title={cilium ? "Cilium's mesh APIs aren't served on this cluster." : `${label} isn't installed on this cluster.`}
        body={(
          <>
            <p>
              {cilium
                ? `Garita looked for ${row.marker_kind ?? row.marker_group}. Cilium may still run as the network plugin.`
                : `Garita looked for ${markerText(row)} and this cluster doesn't serve it. It can't see whether a control plane is installed.`}
            </p>
            <p>A mesh that uses other API groups can be browsed on the CRDs page.</p>
          </>
        )}
      >
        <button type="button" onClick={() => onOpenCrds()} className={BUTTON}>Open CRDs</button>
        <button type="button" onClick={onOpenOverview} className={BUTTON_QUIET}>Back to overview</button>
      </NotInstalled>
    );
  }

  const open = (crd: CRD) => onOpenKind(mesh, crd);
  return (
    <>
      {mesh === "cilium" && (
        <p className="rounded-md bg-status-info/10 ring-1 ring-status-info/30 p-2.5 text-[12px] text-ink">{CILIUM_CAVEAT}</p>
      )}
      {mesh === "cilium"
        ? <p className="text-[12px] text-mute px-1">Cilium has no per-namespace enrollment.</p>
        : <MeshEnrollment context={context} mesh={mesh} />}
      <KindSections sections={sections} search={search} onOpenKind={open} onOpenRoutes={onOpenRoutes} />
      {mesh === "cilium" && (
        <p className="text-[12px] text-mute px-1">
          Other Cilium kinds, such as CiliumNode, are on the CRDs page.{" "}
          <button type="button" onClick={() => onOpenCrds("cilium.io")} className={`text-accent hover:underline rounded-xs ${FOCUS}`}>Open CRDs</button>
        </p>
      )}
      <MeshRoutesCard context={context} gatewayApi={rows.find((r) => r.mesh === "gamma")?.state} onOpenRoutes={onOpenRoutes} onNewRoute={onNewRoute} />
    </>
  );
}
