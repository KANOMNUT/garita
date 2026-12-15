// Service mesh helpers (v2.5.0). Pure and React-free, so the node test environment covers them.
// The contract is `list_mesh_apis` (docs/impl/service-mesh-tasks.md A.3, K0.1): one MeshApis row per known mesh, absent
// ones included. Discovery proves an API is served, never that a control plane runs, so nothing here says "running".

import type { CRD, HttpRouteInfo, MeshApis, MeshGroup, MeshResource, NamespaceRow, PresenceState } from "../types/k8s";

/** The meshes with a curated page. Every other table row is generic and goes on the Other meshes page. */
export type CuratedMesh = "istio" | "linkerd" | "cilium";

/**
 * The CRD an objects list of a mesh kind reads. `list_mesh_apis` already resolved the version (the preferred one when it
 * serves the kind, else the first that does), so the CRD carries it as its only version and as `read_version`. Built from
 * discovery, never from `list_crds` (namespace-scoped users cannot call that).
 */
export function meshCrd(g: MeshGroup, r: MeshResource): CRD {
  return {
    name: `${r.plural}.${g.group}`,
    group: g.group,
    kind: r.kind,
    plural: r.plural,
    scope: r.namespaced ? "Namespaced" : "Cluster",
    versions: r.version,
    read_version: r.version,
    established: true,
    age: "",
  };
}

// ─── Display labels ──────────────────────────────────────────────────────────

// Istio has its own Gateway and Linkerd its own HTTPRoute. A delete confirm that reads "Delete Gateway foo" is
// ambiguous, so every place that names a kind (kind row, list title, row trash, panel header, delete confirm) goes
// through this one helper. Everything else is the kind itself.
const KIND_LABELS: Record<string, string> = {
  "networking.istio.io/Gateway": "Istio Gateway",
  "policy.linkerd.io/HTTPRoute": "Linkerd HTTPRoute",
  "gateway.networking.k8s.io/HTTPRoute": "HTTPRoute (Gateway API)",
  // Both meshes ship an AuthorizationPolicy: on a cluster with both, "Delete AuthorizationPolicy foo" would be ambiguous.
  "security.istio.io/AuthorizationPolicy": "Istio AuthorizationPolicy",
  "policy.linkerd.io/AuthorizationPolicy": "Linkerd AuthorizationPolicy",
};
export function meshKindLabel(group: string, kind: string): string {
  return KIND_LABELS[`${group}/${kind}`] ?? kind;
}

const KIND_NOTES: Record<string, string> = {
  "networking.istio.io/Gateway": "Istio's own Gateway kind. Not the Gateway API Gateways in Networking.",
  "policy.linkerd.io/HTTPRoute": "Linkerd's own route kind. Gateway API HTTPRoutes are listed under Routes.",
};
export function meshKindNote(group: string, kind: string): string | undefined {
  return KIND_NOTES[`${group}/${kind}`];
}

// ─── Curated kinds ───────────────────────────────────────────────────────────

export interface MeshKindRef {
  group: string;
  kind: string;
  /** A Gateway API route kind that has its own view: the row opens Networking → HTTPRoutes (Mesh routes), not an objects list. */
  link?: true;
}
export interface MeshKindSection { title: string; kinds: MeshKindRef[] }
export interface MeshKindTable {
  sections: MeshKindSection[];
  /** Kinds the cluster serves from the mesh's own groups but the table does not name go under "More kinds". False: curated only (Cilium). */
  more: boolean;
}

const NET = "networking.istio.io";
const GW = "gateway.networking.k8s.io";

/**
 * The curated kind lists (A.3, T3-7). Data, not logic: a kind shows only when the cluster serves it, so a wrong or old
 * entry is harmless, and a served kind that is not named here is appended under "More kinds".
 */
export const MESH_KINDS: Record<CuratedMesh, MeshKindTable> = {
  istio: {
    more: true,
    sections: [
      { title: "Traffic", kinds: ["VirtualService", "DestinationRule", "Gateway", "ServiceEntry", "Sidecar", "WorkloadEntry", "WorkloadGroup"].map((kind) => ({ group: NET, kind })) },
      { title: "Security", kinds: ["PeerAuthentication", "AuthorizationPolicy", "RequestAuthentication"].map((kind) => ({ group: "security.istio.io", kind })) },
      { title: "Telemetry", kinds: [{ group: "telemetry.istio.io", kind: "Telemetry" }] },
      { title: "Extensions", kinds: [{ group: "extensions.istio.io", kind: "WasmPlugin" }, { group: NET, kind: "EnvoyFilter" }, { group: NET, kind: "ProxyConfig" }] },
      { title: "Control plane", kinds: ["Istio", "IstioRevision", "IstioRevisionTag", "IstioCNI", "ZTunnel"].map((kind) => ({ group: "sailoperator.io", kind })) },
    ],
  },
  linkerd: {
    more: true,
    sections: [
      { title: "Policy", kinds: ["Server", "ServerAuthorization", "AuthorizationPolicy", "MeshTLSAuthentication", "NetworkAuthentication"].map((kind) => ({ group: "policy.linkerd.io", kind })) },
      { title: "Routes", kinds: [{ group: GW, kind: "HTTPRoute", link: true }, { group: GW, kind: "GRPCRoute" }, { group: "policy.linkerd.io", kind: "HTTPRoute" }] },
      { title: "Workloads", kinds: [{ group: "workload.linkerd.io", kind: "ExternalWorkload" }] },
    ],
  },
  cilium: {
    more: false,
    sections: [
      { title: "Envoy config", kinds: ["CiliumEnvoyConfig", "CiliumClusterwideEnvoyConfig"].map((kind) => ({ group: "cilium.io", kind })) },
      { title: "Policies", kinds: ["CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"].map((kind) => ({ group: "cilium.io", kind })) },
      { title: "Mesh routes", kinds: [{ group: GW, kind: "HTTPRoute", link: true }, { group: GW, kind: "GRPCRoute" }] },
    ],
  },
};

export interface MeshKindRow {
  /** `group/kind`: unique on a page (Linkerd and Gateway API both have an HTTPRoute). */
  key: string;
  label: string;
  note: string | undefined;
  group: string;
  /** `group/version`, as shown. */
  groupVersion: string;
  scope: "Namespaced" | "Cluster";
  link: boolean;
  /** What the objects list opens. */
  crd: CRD;
}
export interface MeshSection { title: string; rows: MeshKindRow[] }

function kindRow(g: MeshGroup, r: MeshResource, link: boolean): MeshKindRow {
  return {
    key: `${g.group}/${r.kind}`,
    label: meshKindLabel(g.group, r.kind),
    note: meshKindNote(g.group, r.kind),
    group: g.group,
    groupVersion: `${g.group}/${r.version}`,
    scope: r.namespaced ? "Namespaced" : "Cluster",
    link,
    crd: meshCrd(g, r),
  };
}

function findResource(groups: readonly MeshGroup[], group: string, kind: string): { g: MeshGroup; r: MeshResource } | null {
  for (const g of groups) {
    if (g.group !== group) continue;
    const r = g.resources.find((x) => x.kind === kind);
    if (r) return { g, r };
  }
  return null;
}

export const MORE_KINDS_TITLE = "More kinds from these API groups";

/**
 * The kind rows of a curated mesh page, in the mesh's own groupings. A curated kind the cluster does not serve has no
 * row (A.2: an unserved curated kind is a guess about the mesh version, and a wrong guess is a dead row). The Gateway API
 * kinds in the Routes groups come from the `gamma` row, since `gateway.networking.k8s.io` is not one of the mesh's own groups.
 */
export function meshSections(mesh: CuratedMesh, rows: readonly MeshApis[]): MeshSection[] {
  const own = rows.find((r) => r.mesh === mesh)?.groups ?? [];
  const pool = [...own, ...(rows.find((r) => r.mesh === "gamma")?.groups ?? [])];
  const table = MESH_KINDS[mesh];
  const named = new Set<string>();
  const out: MeshSection[] = [];
  for (const s of table.sections) {
    const rs: MeshKindRow[] = [];
    for (const k of s.kinds) {
      const hit = findResource(pool, k.group, k.kind);
      if (!hit) continue;
      named.add(`${k.group}/${k.kind}`);
      rs.push(kindRow(hit.g, hit.r, !!k.link));
    }
    if (rs.length) out.push({ title: s.title, rows: rs });
  }
  if (table.more) {
    const rest = own.flatMap((g) => g.resources.filter((r) => !named.has(`${g.group}/${r.kind}`)).map((r) => kindRow(g, r, false)));
    if (rest.length) out.push({ title: MORE_KINDS_TITLE, rows: rest });
  }
  return out;
}

export interface OtherMesh { mesh: string; label: string; groups: MeshGroup[]; rows: MeshKindRow[] }

/** The generic meshes the cluster serves, each with its kinds in API group then kind order (no curated groupings). */
export function otherMeshes(rows: readonly MeshApis[]): OtherMesh[] {
  return rows
    .filter((r) => !r.first_class && r.state === "installed")
    .map((r) => ({
      mesh: r.mesh,
      label: r.label,
      groups: r.groups,
      rows: r.groups.flatMap((g) => g.resources.map((x) => kindRow(g, x, false))),
    }));
}

/** Filters the kind rows of a page by kind label or API group (the TopBar search on a mesh page). Empty sections drop out. */
export function filterSections<S extends { rows: { label: string; group: string }[] }>(sections: readonly S[], search: string): S[] {
  const q = search.trim().toLowerCase();
  if (!q) return [...sections];
  return sections
    .map((s) => ({ ...s, rows: s.rows.filter((r) => r.label.toLowerCase().includes(q) || r.group.toLowerCase().includes(q)) }))
    .filter((s) => s.rows.length > 0);
}

// ─── Row words and states ────────────────────────────────────────────────────

/**
 * The status word at the right of a Sidebar row, over the rows that row stands for (one for Istio, Linkerd and Cilium; every
 * generic row for Other meshes). null = nothing to say: no data yet (no flash) or the APIs were found.
 */
export function meshRowWord(rows: readonly MeshApis[]): string | null {
  if (rows.length === 0) return null;
  if (rows.some((r) => r.state === "installed")) return null;
  if (rows.some((r) => r.state === "unknown")) return "Unknown";
  return rows.every((r) => !r.first_class) ? "None found" : "Not installed";
}

/** `meshRowWord` for a Sidebar row: a failed detection query is Unknown on every row (UX 10). */
export function meshSidebarWord(page: CuratedMesh | "other", data: readonly MeshApis[] | undefined, failed: boolean): string | null {
  if (failed) return "Unknown";
  if (!data) return null;
  return meshRowWord(page === "other" ? data.filter((r) => !r.first_class) : data.filter((r) => r.mesh === page));
}

/** The state of the generic meshes (Consul, Kuma, Lattice) taken together: found if any is, else unknown if any failed, else absent. */
export function genericState(rows: readonly MeshApis[]): PresenceState {
  const generic = rows.filter((r) => !r.first_class);
  return generic.some((r) => r.state === "installed") ? "installed" : generic.some((r) => r.state === "unknown") ? "unknown" : "absent";
}

/**
 * When the group list itself could not be read, the backend answers Ok with every row `unknown` and the same message (A.3), so
 * "every row unknown" is the whole-query failure: one card with Retry, not one error per row. Returns the message, or null when
 * at least one row has an answer (a per-mesh failure stays on its own row).
 */
export function allUnknown(rows: readonly MeshApis[]): string | null {
  return rows.length > 0 && rows.every((r) => r.state === "unknown") ? (rows.find((r) => r.message)?.message ?? "") : null;
}

/** True when discovery worked and no mesh row (Mesh routes, the Gateway API, aside) is served: the Overview's info strip. */
export function zeroMeshesFound(rows: readonly MeshApis[]): boolean {
  const meshes = rows.filter((r) => r.mesh !== "gamma");
  return meshes.length > 0 && meshes.every((r) => r.state === "absent");
}

/** `group/version` of every group a row found, in the order the backend sent them (by group). */
export function groupVersions(row: Pick<MeshApis, "groups">): string[] {
  return row.groups.map((g) => `${g.group}/${g.preferred_version}`);
}

/** The Overview's "API groups found" cell: the first `max` groups, how many more, and every group for the tooltip. */
export function groupSummary(row: Pick<MeshApis, "groups">, max = 2): { shown: string[]; more: number; all: string } {
  const all = groupVersions(row);
  return { shown: all.slice(0, max), more: Math.max(0, all.length - max), all: all.join(", ") };
}

/** What discovery looked for in one row: "networking.istio.io (VirtualService)", or just the group for a generic row. */
export function markerText(row: MeshApis): string {
  return row.marker_kind ? `${row.marker_group} (${row.marker_kind})` : row.marker_group;
}

/** One line of "What Garita looks for": the label, every matched API group and the marker. */
export function lookedForLine(row: MeshApis): string {
  return `${row.label}: ${row.looked_for.join(", ")}. Counts as found when ${markerText(row)} is served.`;
}

// ─── Namespace enrollment ────────────────────────────────────────────────────

export type EnrollmentMesh = "istio" | "linkerd";
/** on: counted; off: listed as "Injection off" and not counted; other: listed as written, not counted (a Linkerd value it does not know). */
export interface EnrollmentRow { namespace: string; items: string[]; state: "on" | "off" | "other" }
export interface Enrollment { rows: EnrollmentRow[]; enrolled: number; total: number }

/**
 * Which namespaces carry a mesh's enrollment marks. Labels and annotations only: Garita cannot tell whether pods were
 * actually injected. Istio reads three labels; Garita does not resolve which one wins and prints them as written.
 * Linkerd reads the `linkerd.io/inject` annotation (an annotation, not a label). Cilium has no per-namespace enrollment.
 */
export function enrollment(namespaces: readonly NamespaceRow[], mesh: EnrollmentMesh): Enrollment {
  const rows: EnrollmentRow[] = [];
  for (const ns of namespaces) {
    const items: string[] = [];
    let on = false;
    let off = false;
    if (mesh === "istio") {
      const inj = ns.labels["istio-injection"];
      if (inj === "enabled") { items.push("istio-injection=enabled"); on = true; }
      else if (inj === "disabled") { items.push("istio-injection=disabled"); off = true; }
      const rev = ns.labels["istio.io/rev"];
      if (rev) { items.push(`istio.io/rev=${rev}`); on = true; }
      if (ns.labels["istio.io/dataplane-mode"] === "ambient") { items.push("istio.io/dataplane-mode=ambient"); on = true; }
    } else {
      const v = ns.annotations?.["linkerd.io/inject"];
      if (v !== undefined) {
        items.push(`linkerd.io/inject: ${v}`);
        if (v === "enabled" || v === "ingress") on = true;
        else if (v === "disabled") off = true;
      }
    }
    // A row with items and neither flag is a Linkerd value Garita does not know: listed as written, not counted.
    if (items.length) rows.push({ namespace: ns.name, items, state: on ? "on" : off ? "off" : "other" });
  }
  rows.sort((a, b) => a.namespace.localeCompare(b.namespace));
  return { rows, enrolled: rows.filter((r) => r.state === "on").length, total: namespaces.length };
}

// ─── Mesh routes (GAMMA) ─────────────────────────────────────────────────────

export type RouteFilter = "all" | "ingress" | "mesh";

/** A Gateway API route whose parent is a Service (the GAMMA pattern). `parent_refs` are `Kind/name`; the backend defaults a missing kind to Gateway. */
export function isMeshRoute(r: Pick<HttpRouteInfo, "parent_refs">): boolean {
  return r.parent_refs.some((p) => p.startsWith("Service/"));
}

/** A route with a Gateway parent. A route with both kinds of parent is in both groups. */
export function isIngressRoute(r: Pick<HttpRouteInfo, "parent_refs">): boolean {
  return r.parent_refs.some((p) => p.startsWith("Gateway/"));
}

export function filterRoutes<T extends Pick<HttpRouteInfo, "parent_refs">>(routes: readonly T[], f: RouteFilter): T[] {
  if (f === "mesh") return routes.filter(isMeshRoute);
  if (f === "ingress") return routes.filter(isIngressRoute);
  return [...routes];
}
