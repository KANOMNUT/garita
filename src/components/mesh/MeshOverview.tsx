import { Fragment, useMemo } from "react";
import { ArrowUpRight } from "lucide-react";
import type { MeshApis, PresenceState } from "../../types/k8s";
import type { MeshKindOrigin } from "../../utils/resourceQueryKey";
import { enrollment, genericState, groupSummary, lookedForLine, markerText, zeroMeshesFound } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { useNamespaceRows } from "../../hooks/useResources";
import { BUTTON, CARD, Disclosure, FOCUS, StatusChip, Verbatim, useDisclosure } from "./MeshParts";
import { routeCountError, useMeshRouteCount } from "./MeshRoutesCard";

interface OverviewRow {
  key: string;
  label: string;
  /** The mesh page this row opens; the Mesh routes row opens Networking → HTTPRoutes instead. */
  page?: MeshKindOrigin;
  routes?: boolean;
  state: PresenceState;
  none: string;
  groups: React.ReactNode;
  /** A line under the row, across all columns. */
  sub?: string;
  namespaces: React.ReactNode;
  /** Plain text the TopBar filter matches besides the label. */
  text: string;
}

const CILIUM_SUB = "Cilium serves these APIs on every cluster that uses it as the network plugin, whether or not mesh features are on.";
const ROUTES_SUB = "Gateway API routes whose parent is a Service (the GAMMA pattern).";

function Bar() {
  return <span aria-hidden className="inline-block h-3 w-16 rounded-sm bg-surface-tint/4 motion-safe:animate-pulse align-middle" />;
}

/** The "API groups found" cell: the first two `group/version`, then "+n" (all of them in the tooltip). */
function Found({ row }: { row: Pick<MeshApis, "groups"> }) {
  const s = groupSummary(row);
  return (
    <span className="mono text-[11px] text-mute" title={s.all}>
      {s.shown.join("  ")}{s.more > 0 && <span> +{s.more}</span>}
    </span>
  );
}

/** One row of the first table: Istio, Linkerd, Cilium (each its own table row), Mesh routes (GAMMA), and every generic mesh as one row. */
function overviewRows(rows: MeshApis[]): Omit<OverviewRow, "namespaces">[] {
  const byMesh = (m: string) => rows.find((r) => r.mesh === m);
  const out: Omit<OverviewRow, "namespaces">[] = [];
  const cell = (r: MeshApis | undefined, fallback: string): React.ReactNode => {
    if (!r) return <Verbatim text="No result for this mesh." />;
    if (r.state === "installed") return <Found row={r} />;
    if (r.state === "unknown") return <Verbatim text={r.message} />;
    return <span className="text-[11.5px] text-mute">{fallback}</span>;
  };
  for (const m of ["istio", "linkerd", "cilium"] as const) {
    const r = byMesh(m);
    out.push({
      key: m, label: r?.label ?? m, page: m, state: r?.state ?? "unknown", none: "Not installed",
      groups: cell(r, r ? `Looked for ${markerText(r)}` : ""),
      sub: m === "cilium" && r?.state === "installed" ? CILIUM_SUB : undefined,
      text: r ? `${r.label} ${r.groups.map((g) => g.group).join(" ")}` : m,
    });
  }
  const g = byMesh("gamma");
  out.push({
    key: "gamma", label: g?.label ?? "Mesh routes", routes: true, state: g?.state ?? "unknown", none: "Not installed",
    groups: cell(g, g ? `Looked for ${markerText(g)}` : ""), sub: ROUTES_SUB, text: `${g?.label ?? "Mesh routes"} gamma`,
  });
  const generic = rows.filter((r) => !r.first_class);
  const state = genericState(rows);
  out.push({
    key: "other", label: "Other meshes", page: "other", state, none: "None found",
    groups: state === "installed"
      ? <Found row={{ groups: generic.flatMap((r) => r.groups) }} />
      : state === "unknown"
        ? <Verbatim text={generic.filter((r) => r.state === "unknown").map((r) => `${r.label}: ${r.message}`).join("\n")} />
        : <span className="text-[11.5px] text-mute">Looked for {generic.map((r) => r.label).join(", ")}</span>,
    text: `Other meshes ${generic.map((r) => r.label).join(" ")}`,
  });
  return out;
}

/**
 * The Overview: one table with a row per mesh the Sidebar names (plus Mesh routes), a status chip each, the API groups found,
 * and the namespaces enrolled. Reads the one detection query's rows, the one namespaces query and the HTTPRoutes list;
 * it never claims a mesh is up (the intro says so).
 */
export function MeshOverview({ context, rows, search, onOpenPage, onOpenRoutes, onOpenCrds }: {
  context: string;
  rows: MeshApis[];
  search: string;
  onOpenPage: (page: MeshKindOrigin) => void;
  onOpenRoutes: () => void;
  onOpenCrds: (search?: string) => void;
}) {
  const looks = useDisclosure();
  const ns = useNamespaceRows(context);
  const routes = useMeshRouteCount(context, rows.find((r) => r.mesh === "gamma")?.state);
  const nsMessage = ns.error ? ((ns.error as any)?.message ?? String(ns.error)) : "";
  const enrolled = useMemo(
    () => (ns.data ? { istio: enrollment(ns.data, "istio"), linkerd: enrollment(ns.data, "linkerd") } : null),
    [ns.data],
  );
  const list = useMemo(() => overviewRows(rows), [rows]);
  const q = search.trim().toLowerCase();
  const shown = q ? list.filter((r) => `${r.label} ${r.text}`.toLowerCase().includes(q)) : list;

  const nsCell = (r: Omit<OverviewRow, "namespaces">): React.ReactNode => {
    if (r.state !== "installed") return <span className="text-mute">-</span>;
    if (r.key === "cilium") return <span className="text-mute">Not applicable</span>;
    if (r.key === "istio" || r.key === "linkerd") {
      if (enrolled) return `${enrolled[r.key].enrolled} of ${enrolled[r.key].total}`;
      if (!ns.isError) return <Bar />;
      return isForbidden(nsMessage) ? "No access" : "Couldn't load";
    }
    if (r.key === "gamma") {
      if (routes.count !== null) return routes.count === 1 ? "1 mesh route" : `${routes.count} mesh routes`;
      if (!routes.q.isError) return <Bar />;
      return routeCountError(routes.q).forbidden ? "No access" : "Couldn't load";
    }
    return <span className="text-mute">-</span>;
  };

  return (
    <>
      <div className="flex flex-col items-end gap-2">
        <Disclosure open={looks.open} onToggle={looks.toggle} controls={looks.id}>What Garita looks for</Disclosure>
        {looks.open && (
          <div id={looks.id} className={`${CARD} self-stretch p-3 flex flex-col gap-1.5 text-[11.5px] text-mute`}>
            <ul className="flex flex-col gap-1">
              {rows.map((r) => <li key={r.mesh}>{lookedForLine(r)}</li>)}
            </ul>
            <p>
              Managed offerings that serve these APIs (for example the AKS Istio add-on or Google Cloud Service Mesh) appear under Istio.
              Settings that live outside Kubernetes aren't visible here.
            </p>
            <p>
              A mesh that isn't listed can be browsed on the CRDs page.{" "}
              <button type="button" onClick={() => onOpenCrds()} className={`text-accent hover:underline rounded-xs ${FOCUS}`}>Open CRDs</button>
            </p>
          </div>
        )}
      </div>

      {shown.length === 0 ? (
        <p className="text-[12px] text-mute px-1">No meshes match "{search}".</p>
      ) : (
        <div className={`${CARD} overflow-x-auto`}>
          <table className="w-full text-[12px]">
            <caption className="sr-only">Service meshes, the APIs this cluster serves for each, and the namespaces enrolled</caption>
            <thead>
              <tr className="text-left text-mute text-[10.5px] uppercase tracking-wider border-b border-edge">
                <th scope="col" className="px-3 py-2 font-medium">Mesh</th>
                <th scope="col" className="px-3 py-2 font-medium">Status</th>
                <th scope="col" className="px-3 py-2 font-medium">API groups found</th>
                <th scope="col" className="px-3 py-2 font-medium">Namespaces</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <Fragment key={r.key}>
                  <tr className={`align-top ${r.sub ? "" : "border-b border-edge-raw/70"}`}>
                    <th scope="row" className="px-3 py-2 text-left font-normal">
                      <button
                        type="button"
                        onClick={() => (r.routes ? onOpenRoutes() : onOpenPage(r.page!))}
                        className={`inline-flex items-center gap-1 text-[12.5px] text-accent hover:underline rounded-xs ${FOCUS}`}
                      >
                        {r.label}
                        {r.routes && (
                          <>
                            <ArrowUpRight size={12} aria-hidden />
                            <span className="sr-only">, opens HTTPRoutes</span>
                          </>
                        )}
                      </button>
                    </th>
                    <td className="px-3 py-2"><StatusChip state={r.state} none={r.none} /></td>
                    <td className="px-3 py-2 min-w-0 break-words">{r.groups}</td>
                    <td className="px-3 py-2 text-[12px] text-ink whitespace-nowrap">{nsCell(r)}</td>
                  </tr>
                  {r.sub && (
                    <tr className="border-b border-edge-raw/70">
                      <td colSpan={4} className="px-3 pb-2 text-[11.5px] text-mute">{r.sub}</td>
                    </tr>
                  )}
                </Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {zeroMeshesFound(rows) && (
        <div className="rounded-md bg-status-info/10 ring-1 ring-status-info/30 p-2.5 text-[12px] text-ink flex items-center gap-3">
          <p className="flex-1">
            No mesh APIs found. Garita looks for the API groups under "What Garita looks for". A mesh that isn't on that list can still be browsed on the CRDs page.
          </p>
          <button type="button" onClick={() => onOpenCrds()} className={`${BUTTON} shrink-0`}>Open CRDs</button>
        </div>
      )}
    </>
  );
}
