import { useEffect, useRef, useState } from "react";
import type { CRD } from "../../types/k8s";
import { useMeshApis } from "../../hooks/useResources";
import { allUnknown, genericState, groupVersions, type CuratedMesh } from "../../utils/mesh";
import { MESH_PAGES, type MeshKindOrigin, type MeshPage } from "../../utils/resourceQueryKey";
import { MeshKindPage } from "./MeshKindPage";
import { MeshOtherPage } from "./MeshOtherPage";
import { MeshOverview } from "./MeshOverview";
import { CheckFailed, GroupChip, MESH_INTRO, MeshSkeleton, StatusChip } from "./MeshParts";

/** What the page's polite status line says while detection loads, and once after a refresh changed a state. */
const CHECKING = "Checking which mesh APIs this cluster serves…";
const UPDATED = "Mesh detection updated.";

const CURATED: readonly MeshPage[] = ["istio", "linkerd", "cilium"];

/**
 * The service mesh pages (v2.5.0): the Overview and one page each for Istio, Linkerd, Cilium and Other meshes. They are an
 * app view (`mainView === "mesh"` plus a page), mounted only while selected and keyed on the context by the host, so a
 * context switch re-detects and closes every disclosure. Nothing here follows the namespace picker.
 *
 * The page frame is shared: heading, status chip and groups, the intro line (present in every state), then the page.
 * Detection is the one `useMeshApis` query; the kind lists, the panel and the delete confirm are the v2.4.1 machinery.
 */
export function MeshView({ context, page, search, focusKey, onFocused, onOpenPage, onOpenKind, onOpenRoutes, onNewRoute, onOpenCrds, onOpenResource }: {
  context: string;
  page: MeshPage;
  /** The TopBar search: filters the kind rows ("Filter kinds…") or the Overview's meshes ("Filter meshes…"). */
  search: string;
  /** `crd.name` of the kind row to move focus to after Back from its list; consumed once via `onFocused`. */
  focusKey: string | null;
  onFocused: () => void;
  onOpenPage: (page: MeshPage) => void;
  onOpenKind: (page: MeshKindOrigin, crd: CRD) => void;
  /** Networking → HTTPRoutes with Mesh routes pressed. */
  onOpenRoutes: () => void;
  /** "New mesh route…" on the Mesh routes card: the HTTPRoute creator with Service (mesh) preselected. */
  onNewRoute: () => void;
  /** The CRDs page, optionally with the search prefilled. */
  onOpenCrds: (search?: string) => void;
  /** A Networking view (Gateways, HTTPRoutes). */
  onOpenResource: (view: "gw" | "httproute") => void;
}) {
  const q = useMeshApis(context);
  const rows = q.data;
  const rootRef = useRef<HTMLDivElement>(null);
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

  // Back from a kind list: focus the kind row that opened it, else the page heading. Once the rows exist; then it is spent.
  useEffect(() => {
    if (!focusKey || !rows) return;
    const el = Array.from(rootRef.current?.querySelectorAll<HTMLElement>("[data-kind-key]") ?? []).find((e) => e.dataset.kindKey === focusKey);
    if (el) { el.focus(); el.scrollIntoView({ block: "nearest" }); }
    else rootRef.current?.querySelector<HTMLElement>("h2")?.focus();
    onFocused();
  }, [focusKey, !!rows]); // eslint-disable-line react-hooks/exhaustive-deps

  const curated = CURATED.includes(page) ? (page as CuratedMesh) : null;
  const row = curated ? rows?.find((r) => r.mesh === curated) : undefined;
  const title = page === "overview" ? "Service mesh" : MESH_PAGES[page].label;
  const chip = rows && (row ? { state: row.state, none: "Not installed" } : page === "other" ? { state: genericState(rows), none: "None found" } : null);

  let body: React.ReactNode;
  if (failure !== null) {
    body = <CheckFailed title="Couldn't check for service meshes." message={failure} onRetry={retry} />;
  } else if (!rows) {
    body = <MeshSkeleton rows={page === "overview" ? 5 : 6} />;
  } else if (page === "overview") {
    body = <MeshOverview context={context} rows={rows} search={search} onOpenPage={onOpenPage} onOpenRoutes={onOpenRoutes} onOpenCrds={onOpenCrds} />;
  } else if (curated) {
    body = (
      <MeshKindPage context={context} mesh={curated} row={row} rows={rows} search={search}
        onOpenKind={onOpenKind} onOpenRoutes={onOpenRoutes} onNewRoute={onNewRoute} onOpenOverview={() => onOpenPage("overview")} onOpenCrds={onOpenCrds} onRetry={retry} />
    );
  } else {
    body = (
      <MeshOtherPage rows={rows} search={search} focusKey={focusKey} onOpenKind={(crd) => onOpenKind("other", crd)} onOpenRoutes={onOpenRoutes}
        onOpenCrds={onOpenCrds} onOpenNetworking={onOpenResource} onRetry={retry} />
    );
  }

  return (
    <div ref={rootRef} className="flex-1 min-h-0 min-w-0 overflow-auto p-4 flex flex-col gap-3">
      <p role="status" className="sr-only">{loading ? CHECKING : updated ? UPDATED : ""}</p>
      <div className="flex flex-col gap-1.5">
        <div className="flex flex-wrap items-center gap-2">
          <h2 tabIndex={-1} className="text-[14px] font-semibold tracking-tight outline-hidden">{title}</h2>
          {chip && <StatusChip state={chip.state} none={chip.none} />}
          {row?.state === "installed" && groupVersions(row).map((g) => <GroupChip key={g}>{g}</GroupChip>)}
        </div>
        <p className="text-[11.5px] text-mute">{MESH_INTRO}</p>
      </div>
      {body}
    </div>
  );
}
