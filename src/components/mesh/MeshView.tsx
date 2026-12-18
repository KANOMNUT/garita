import { useEffect, useRef, useState } from "react";
import type { CRD } from "../../types/k8s";
import { useMeshApis } from "../../hooks/useResources";
import { allUnknown, genericState } from "../../utils/mesh";
import { MESH_PAGES, type MeshKindsPage, type MeshPage } from "../../utils/resourceQueryKey";
import { MeshKindPage } from "./MeshKindPage";
import { MeshOverview } from "./MeshOverview";
import { MeshOverviewDetailPanel } from "./MeshOverviewDetailPanel";
import { CheckFailed, MESH_INTRO, MeshSkeleton, StatusChip } from "./MeshParts";

/** What the page's polite status line says while detection loads, and once after a refresh changed a state. */
const CHECKING = "Checking which mesh APIs this cluster serves…";
const UPDATED = "Mesh detection updated.";

/**
 * The service mesh pages. The Overview is an app view (`mainView === "mesh"`); the four kind pages (Istio, Linkerd, Cilium,
 * Other meshes) are a frame around the objects list the host passes as `children` (`mainView === "resources"`, the
 * `crd-instances` view), so the table, its panel, the creator and the picker are the ones the CRDs page uses. The host keys
 * each mount on the context, so a switch re-detects and closes the strip's popover.
 *
 * The page frame is shared: heading, status chip, the intro line (present in every state), then the page. Detection is the
 * one `useMeshApis` query (the Sidebar's too: no extra request).
 */
export function MeshView({ context, page, search = "", crd = null, visible = true, onOpenPage, onPickKind, onNewRoute, onOpenRoutes, onOpenCrds,
  selectedOverviewMesh = null, onSelectOverviewMesh, onCloseOverviewDetail, onOpenKind, children,
}: {
  context: string;
  page: MeshPage;
  /** The TopBar search: filters the Overview's meshes ("Filter meshes…"). On a kind page it filters the objects, in the host's list. */
  search?: string;
  /** The CRD whose objects are on screen (the host's `shownCrd`), kind pages only. */
  crd?: CRD | null;
  /** False while a kind page sits behind another view: nothing in the strip then adds a request. */
  visible?: boolean;
  onOpenPage: (page: MeshPage) => void;
  /** Kind pages: Show on the Mesh routes card. */
  onPickKind?: (crd: CRD) => void;
  /** Kind pages: New mesh route… on the Mesh routes card. */
  onNewRoute?: (routesCrd: CRD) => void;
  /** The Overview's Mesh routes row: Networking → HTTPRoutes with the mesh filter. */
  onOpenRoutes?: () => void;
  /** The CRDs page: the "not installed" cards, and the Overview's lists of what Garita looks for. */
  onOpenCrds: () => void;
  /** The Overview's selected mesh row. */
  selectedOverviewMesh?: MeshKindsPage | null;
  onSelectOverviewMesh?: (page: MeshKindsPage, opener: HTMLButtonElement) => void;
  onCloseOverviewDetail?: () => void;
  onOpenKind?: (page: MeshKindsPage, crd: CRD) => void;
  /** The objects list, built by the host (kind pages). */
  children?: React.ReactNode;
}) {
  const q = useMeshApis(context);
  const rows = q.data;
  const retry = () => { void q.refetch(); };
  // The whole check failed: the query itself (the client could not be built), or every row unknown (the group list could not be read).
  const failure = !rows && q.isError ? ((q.error as any)?.message ?? String(q.error)) : rows ? allUnknown(rows) : null;
  const loading = !rows && !q.isError;

  // The status line: loading says what is checked; afterwards only a changed state is announced (a refresh that finds the same
  // answer says nothing, and "Istio: APIs found." is never read out).
  const summary = rows ? rows.map((r) => `${r.mesh}:${r.state}`).join(",") : "";
  const seen = useRef("");
  const [updated, setUpdated] = useState(false);
  useEffect(() => {
    if (!summary) return;
    if (seen.current && summary !== seen.current) setUpdated(true);
    seen.current = summary;
  }, [summary]);

  const kindPage: MeshKindsPage | null = page === "overview" ? null : page;
  const row = kindPage && kindPage !== "other" ? rows?.find((r) => r.mesh === kindPage) : undefined;
  const title = page === "overview" ? "Service mesh" : MESH_PAGES[page].label;
  const chip = rows && (row ? { state: row.state, none: "Not installed" } : page === "other" ? { state: genericState(rows), none: "None found" } : null);

  let body: React.ReactNode;
  if (failure !== null) {
    body = <CheckFailed title="Couldn't check for service meshes." message={failure} onRetry={retry} />;
  } else if (!rows) {
    body = <MeshSkeleton rows={page === "overview" ? 5 : 6} />;
  } else if (!kindPage) {
    body = <MeshOverview
      context={context}
      rows={rows}
      search={search}
      onOpenRoutes={onOpenRoutes ?? (() => {})}
      onOpenCrds={onOpenCrds}
      selectedMesh={selectedOverviewMesh}
      onSelectMesh={onSelectOverviewMesh ?? (() => {})}
    />;
  } else {
    body = (
      <MeshKindPage context={context} page={kindPage} rows={rows} crd={crd} visible={visible}
        onPickKind={onPickKind ?? (() => {})} onNewRoute={onNewRoute ?? (() => {})} onOpenOverview={() => onOpenPage("overview")} onOpenCrds={onOpenCrds} onRetry={retry}>
        {children}
      </MeshKindPage>
    );
  }

  // A kind page sits in the list pane, which already pads; it scrolls itself only when the window is too low for the table's minimum height.
  return (
    <div className="flex flex-1 min-h-0 min-w-0">
      <div className={`flex-1 min-h-0 min-w-0 overflow-auto flex flex-col gap-3 ${kindPage ? "ml-4" : "p-4"}`}>
        <p role="status" className="sr-only">{loading ? CHECKING : updated ? UPDATED : ""}</p>
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="text-[14px] font-semibold tracking-tight">{title}</h2>
            {chip && <StatusChip state={chip.state} none={chip.none} />}
          </div>
          <p className="text-[11.5px] text-mute">{MESH_INTRO}</p>
        </div>
        {body}
      </div>
      {!kindPage && selectedOverviewMesh && rows && (
        <MeshOverviewDetailPanel
          page={selectedOverviewMesh}
          rows={rows}
          onClose={onCloseOverviewDetail ?? (() => {})}
          onOpenPage={onOpenPage}
          onOpenKind={onOpenKind ?? ((mesh, selectedCrd) => { onOpenPage(mesh); onPickKind?.(selectedCrd); })}
        />
      )}
      {!kindPage && (!selectedOverviewMesh || !rows) && <div id="mesh-overview-detail" hidden />}
    </div>
  );
}
