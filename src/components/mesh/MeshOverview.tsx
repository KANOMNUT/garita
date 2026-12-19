import { Fragment, useMemo } from "react";
import { ArrowUpRight, Boxes, ChevronRight, Layers, Network, Server } from "lucide-react";
import type { MeshApis, PresenceState } from "../../types/k8s";
import type { MeshKindsPage } from "../../utils/resourceQueryKey";
import { enrollment, genericState, groupSummary, lookedForLine, markerText, zeroMeshesFound } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { useNamespaceRows } from "../../hooks/useResources";
import { MetricCard } from "../ClusterOverview";
import { BUTTON, CARD, Disclosure, FOCUS, StatusChip, Verbatim, useDisclosure } from "./MeshParts";
import { routeCountError, useMeshRouteCount } from "./MeshRoutesCard";

interface OverviewRow {
  key: string;
  label: string;
  /** The mesh page this row opens; the Mesh routes row opens Networking → HTTPRoutes instead. */
  page?: MeshKindsPage;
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
export function MeshOverview({ context, rows, search, onOpenRoutes, onOpenCrds, selectedMesh, onSelectMesh }: {
  context: string;
  rows: MeshApis[];
  search: string;
  onOpenRoutes: () => void;
  onOpenCrds: (search?: string) => void;
  selectedMesh: MeshKindsPage | null;
  onSelectMesh: (page: MeshKindsPage, opener: HTMLButtonElement) => void;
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
  const installed = rows.filter((r) => ["istio", "linkerd", "cilium"].includes(r.mesh) && r.state === "installed").length;
  const apiGroups = new Set(rows.filter((r) => r.state === "installed").flatMap((r) => r.groups.map((g) => g.group))).size;
  // Only meshes that are found, like the table: labels left over from a removed mesh enroll nothing.
  const found = (mesh: "istio" | "linkerd") => rows.some((r) => r.mesh === mesh && r.state === "installed");
  const enrolledCount = enrolled ? (["istio", "linkerd"] as const).reduce((n, m) => n + (found(m) ? enrolled[m].enrolled : 0), 0) : null;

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
      <div className="relative grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
        <MetricCard icon={<Boxes size={13} />} label="Curated meshes found" value={String(installed)} unit="of 3" sub={<span className="text-mute">Istio, Linkerd and Cilium</span>} />
        <MetricCard icon={<Layers size={13} />} label="API groups" value={String(apiGroups)} unit="found" sub={<span className="text-mute">Across detected mesh APIs</span>} />
        <MetricCard
          icon={<Server size={13} />} label="Enrollments" value={enrolledCount === null ? "–" : String(enrolledCount)} unit="namespace counts"
          sub={<span className="text-mute">{ns.isError ? (isForbidden(nsMessage) ? "No access" : "Couldn't load") : "Istio and Linkerd; totals may overlap"}</span>}
        />
        <MetricCard
          icon={<Network size={13} />} label="Mesh routes" value={routes.count === null ? "–" : String(routes.count)} unit={routes.count === 1 ? "route" : "routes"}
          sub={<span className="text-mute">{routes.count === null && routes.q.isError ? (routeCountError(routes.q).forbidden ? "No access" : "Couldn't load") : "Service-parent HTTPRoutes"}</span>}
        />
      </div>
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div>
          <h3 className="text-[13px] font-semibold text-ink">Browse mesh resources</h3>
          <p className="mt-0.5 text-[12px] text-mute">Choose a mesh to view its resource kinds.</p>
        </div>
        <Disclosure open={looks.open} onToggle={looks.toggle} controls={looks.id}>What Garita looks for</Disclosure>
        {looks.open && (
          <div id={looks.id} className={`${CARD} w-full p-3 flex flex-col gap-1.5 text-[11.5px] text-mute`}>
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
          <table className="w-full border-separate border-spacing-0 text-[12px]">
            <caption className="sr-only">Service meshes, the APIs this cluster serves for each, and the namespaces enrolled</caption>
            <thead>
              <tr className="bg-surface-sunken/70 text-left text-mute text-[10.5px] uppercase tracking-wider">
                <th scope="col" className="border-b border-edge px-3 py-2.5 font-medium">Mesh</th>
                <th scope="col" className="border-b border-edge px-3 py-2.5 font-medium">Status</th>
                <th scope="col" className="border-b border-edge px-3 py-2.5 font-medium">API groups found</th>
                <th scope="col" className="border-b border-edge px-3 py-2.5 font-medium">Namespaces</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r, index) => {
                const selected = !!r.page && selectedMesh === r.page;
                return (
                <Fragment key={r.key}>
                  <tr className={`align-middle ${index % 2 === 0 ? "bg-surface-tint/3" : "bg-transparent"} hover:bg-surface-tint/8`}>
                    <th scope="row" className="px-2 py-1.5 text-left font-normal">
                      <button
                        type="button"
                        onClick={(event) => {
                          if (r.routes) { onOpenRoutes(); return; }
                          event.currentTarget.focus();
                          onSelectMesh(r.page!, event.currentTarget);
                        }}
                        aria-label={r.routes ? "Mesh routes: open HTTPRoutes filtered to mesh routes" : `Details for ${r.label}`}
                        aria-controls={r.routes ? undefined : "mesh-overview-detail"}
                        aria-current={selected ? "true" : undefined}
                        className={`group flex min-h-9 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-[12.5px] ${selected ? "bg-accent/12 text-ink ring-1 ring-accent/30" : "text-accent hover:bg-accent/8 hover:text-ink"} ${FOCUS}`}
                      >
                        {r.label}
                        {r.routes
                          ? <ArrowUpRight size={13} aria-hidden className="shrink-0 text-mute group-hover:text-accent" />
                          : <ChevronRight size={14} aria-hidden className="shrink-0 text-mute group-hover:text-accent" />}
                      </button>
                    </th>
                    <td className="px-3 py-2"><StatusChip state={r.state} none={r.none} /></td>
                    <td className="px-3 py-2 min-w-0 break-words">{r.groups}</td>
                    <td className="px-3 py-2 text-[12px] text-ink whitespace-nowrap tabular-nums">{nsCell(r)}</td>
                  </tr>
                  {r.sub && (
                    <tr className={`${index % 2 === 0 ? "bg-surface-tint/3" : "bg-transparent"} border-b border-edge-raw/70`}>
                      <td colSpan={4} className="px-3 pb-2 text-[11.5px] text-mute">{r.sub}</td>
                    </tr>
                  )}
                </Fragment>
                );
              })}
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
