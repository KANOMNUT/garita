import { describe, expect, it } from "vitest";
import {
  MESH_KINDS, MORE_KINDS_TITLE, allUnknown, enrollment, genericState, filterRoutes, filterSections, groupSummary, isIngressRoute, isMeshRoute,
  lookedForLine, markerText, meshCrd, meshKindLabel, meshKindNote, meshRowWord, meshSections, meshSidebarWord, otherMeshes, zeroMeshesFound,
} from "./mesh";
import { crdInstancesReason, crdKubectlNoun, crdReadVersion, crdRef } from "./crds";
import type { MeshApis, MeshGroup, MeshResource, NamespaceRow } from "../types/k8s";

const res = (kind: string, over: Partial<MeshResource> = {}): MeshResource => ({
  kind, plural: `${kind.toLowerCase()}s`, version: "v1", namespaced: true, ...over,
});
const grp = (group: string, kinds: (string | MeshResource)[], preferred = "v1"): MeshGroup => ({
  group, preferred_version: preferred, resources: kinds.map((k) => (typeof k === "string" ? res(k) : k)),
});
const row = (mesh: string, over: Partial<MeshApis> = {}): MeshApis => ({
  mesh, label: mesh, first_class: ["istio", "linkerd", "cilium", "gamma"].includes(mesh), looked_for: [`${mesh}.io`],
  marker_group: `${mesh}.io`, marker_kind: "Marker", state: "absent", message: "", groups: [], ...over,
});
const ns = (name: string, over: Partial<NamespaceRow> = {}): NamespaceRow => ({
  name, phase: "Active", age: "1d", labels: {}, annotations: {}, deletion_timestamp: null, conditions: [], finalizers: [], ...over,
});

describe("meshCrd", () => {
  const g = grp("networking.istio.io", ["VirtualService"], "v1");
  it("builds a CRD that the objects list can read at the discovered version", () => {
    const crd = meshCrd(g, res("VirtualService", { plural: "virtualservices", version: "v1beta1" }));
    expect(crd).toMatchObject({
      name: "virtualservices.networking.istio.io", group: "networking.istio.io", kind: "VirtualService",
      plural: "virtualservices", scope: "Namespaced", versions: "v1beta1", read_version: "v1beta1", established: true, age: "",
    });
    expect(crdReadVersion(crd)).toBe("v1beta1");
    expect(crdInstancesReason(crd)).toBeUndefined();
    expect(crdRef(crd)).toEqual({ group: "networking.istio.io", version: "v1beta1", kind: "VirtualService", plural: "virtualservices", scope: "Namespaced" });
  });
  it("is Cluster scoped for a non-namespaced resource and keeps the kubectl noun", () => {
    const crd = meshCrd(grp("cilium.io", []), res("CiliumClusterwideNetworkPolicy", { plural: "ciliumclusterwidenetworkpolicies", namespaced: false }));
    expect(crd.scope).toBe("Cluster");
    expect(crdKubectlNoun(crd)).toBe("ciliumclusterwidenetworkpolicies.cilium.io");
  });
});

describe("meshKindLabel", () => {
  it("separates Istio's Gateway and Linkerd's HTTPRoute from the Gateway API kinds", () => {
    expect(meshKindLabel("networking.istio.io", "Gateway")).toBe("Istio Gateway");
    expect(meshKindLabel("policy.linkerd.io", "HTTPRoute")).toBe("Linkerd HTTPRoute");
    expect(meshKindLabel("gateway.networking.k8s.io", "HTTPRoute")).toBe("HTTPRoute (Gateway API)");
    expect(meshKindLabel("security.istio.io", "AuthorizationPolicy")).toBe("Istio AuthorizationPolicy");
    expect(meshKindLabel("policy.linkerd.io", "AuthorizationPolicy")).toBe("Linkerd AuthorizationPolicy");
  });
  it("leaves the Gateway API Gateway and every other kind alone", () => {
    expect(meshKindLabel("gateway.networking.k8s.io", "Gateway")).toBe("Gateway");
    expect(meshKindLabel("networking.istio.io", "VirtualService")).toBe("VirtualService");
  });
  it("has a note only where two kinds share a name", () => {
    expect(meshKindNote("networking.istio.io", "Gateway")).toMatch(/Not the Gateway API Gateways/);
    expect(meshKindNote("policy.linkerd.io", "HTTPRoute")).toMatch(/Gateway API HTTPRoutes/);
    expect(meshKindNote("networking.istio.io", "VirtualService")).toBeUndefined();
  });
});

describe("MESH_KINDS", () => {
  it("names every curated kind once per group, and only Cilium is curated only", () => {
    for (const t of Object.values(MESH_KINDS)) {
      const keys = t.sections.flatMap((s) => s.kinds.map((k) => `${k.group}/${k.kind}`));
      expect(new Set(keys).size).toBe(keys.length);
    }
    expect(MESH_KINDS.cilium.more).toBe(false);
    expect(MESH_KINDS.istio.more).toBe(true);
    expect(MESH_KINDS.linkerd.more).toBe(true);
  });
});

describe("meshSections", () => {
  const istio = row("istio", {
    state: "installed",
    groups: [
      grp("networking.istio.io", ["DestinationRule", "VirtualService", "Gateway", "Frobnicator"]),
      grp("security.istio.io", ["PeerAuthentication"]),
    ],
  });

  it("groups served curated kinds in the mesh's order and omits the ones the cluster does not serve", () => {
    const s = meshSections("istio", [istio]);
    expect(s.map((x) => x.title)).toEqual(["Traffic", "Security", "More kinds from these API groups"]);
    // curated order, not the order discovery sent
    expect(s[0].rows.map((r) => r.label)).toEqual(["VirtualService", "DestinationRule", "Istio Gateway"]);
    expect(s[1].rows.map((r) => r.label)).toEqual(["PeerAuthentication"]);
  });
  it("appends a served kind the table does not name under More kinds, and never a curated one twice", () => {
    const more = meshSections("istio", [istio]).find((x) => x.title === MORE_KINDS_TITLE)!;
    expect(more.rows.map((r) => r.key)).toEqual(["networking.istio.io/Frobnicator"]);
  });
  it("opens each row with the CRD discovery resolved", () => {
    const vs = meshSections("istio", [istio])[0].rows[0];
    expect(vs.crd.name).toBe("virtualservices.networking.istio.io");
    expect(vs.groupVersion).toBe("networking.istio.io/v1");
    expect(vs.scope).toBe("Namespaced");
    expect(vs.link).toBe(false);
    expect(meshSections("istio", [istio])[0].rows[2].note).toMatch(/Not the Gateway API Gateways/);
  });
  it("returns nothing for a mesh with no served kinds or no row", () => {
    expect(meshSections("istio", [row("istio")])).toEqual([]);
    expect(meshSections("istio", [])).toEqual([]);
  });
  it("takes the Gateway API route kinds of the Linkerd page from the gamma row and tells the two HTTPRoutes apart", () => {
    const linkerd = row("linkerd", {
      state: "installed",
      groups: [grp("policy.linkerd.io", ["Server", "HTTPRoute"]), grp("linkerd.io", ["ServiceProfile"])],
    });
    const gamma = row("gamma", { state: "installed", groups: [grp("gateway.networking.k8s.io", ["HTTPRoute", "GRPCRoute", "Gateway"])] });
    const s = meshSections("linkerd", [linkerd, gamma]);
    const routes = s.find((x) => x.title === "Routes")!;
    expect(routes.rows.map((r) => [r.label, r.link])).toEqual([
      ["HTTPRoute (Gateway API)", true],
      ["GRPCRoute", false],
      ["Linkerd HTTPRoute", false],
    ]);
    // ServiceProfile is served from a linkerd group but not curated; the Gateway API Gateway is not a Linkerd kind
    expect(s.find((x) => x.title === MORE_KINDS_TITLE)!.rows.map((r) => r.key)).toEqual(["linkerd.io/ServiceProfile"]);
    expect(s.flatMap((x) => x.rows).some((r) => r.key === "gateway.networking.k8s.io/Gateway")).toBe(false);
  });
  it("leaves the Gateway API route rows out when the Gateway API is not served", () => {
    const linkerd = row("linkerd", { state: "installed", groups: [grp("policy.linkerd.io", ["Server"])] });
    const s = meshSections("linkerd", [linkerd, row("gamma")]);
    expect(s.map((x) => x.title)).toEqual(["Policy"]);
  });
  it("shows curated kinds only on the Cilium page", () => {
    const cilium = row("cilium", {
      state: "installed",
      groups: [grp("cilium.io", ["CiliumEnvoyConfig", "CiliumNode", "CiliumNetworkPolicy"], "v2")],
    });
    const s = meshSections("cilium", [cilium]);
    expect(s.map((x) => x.title)).toEqual(["Envoy config", "Policies"]);
    expect(s.flatMap((x) => x.rows).some((r) => r.label === "CiliumNode")).toBe(false);
  });
});

describe("otherMeshes", () => {
  it("lists only the generic rows that are served, with their kinds in group then kind order", () => {
    const rows = [
      row("istio", { state: "installed", groups: [grp("networking.istio.io", ["VirtualService"])] }),
      row("consul", { state: "installed", groups: [grp("consul.hashicorp.com", ["ServiceIntentions", "ProxyDefaults"], "v1alpha1")] }),
      row("kuma"),
      row("aws-lattice", { state: "unknown", message: "boom" }),
    ];
    const o = otherMeshes(rows);
    expect(o.map((m) => m.mesh)).toEqual(["consul"]);
    expect(o[0].rows.map((r) => r.label)).toEqual(["ServiceIntentions", "ProxyDefaults"]);
  });
});

describe("filterSections", () => {
  const sections = [
    { title: "A", rows: [{ label: "VirtualService", group: "networking.istio.io" }, { label: "PeerAuthentication", group: "security.istio.io" }] },
    { title: "B", rows: [{ label: "Telemetry", group: "telemetry.istio.io" }] },
  ];
  it("matches the kind label or the API group, case-insensitively, and drops empty sections", () => {
    expect(filterSections(sections, "virtual").map((s) => s.title)).toEqual(["A"]);
    expect(filterSections(sections, "SECURITY.istio")[0].rows).toHaveLength(1);
    expect(filterSections(sections, "zzz")).toEqual([]);
  });
  it("returns everything for a blank search", () => {
    expect(filterSections(sections, "  ")).toHaveLength(2);
  });
});

describe("meshRowWord", () => {
  it("says nothing without data or when the APIs are found", () => {
    expect(meshRowWord([])).toBeNull();
    expect(meshRowWord([row("istio", { state: "installed" })])).toBeNull();
  });
  it("says Not installed for an absent first-class row and Unknown for a failed one", () => {
    expect(meshRowWord([row("istio")])).toBe("Not installed");
    expect(meshRowWord([row("istio", { state: "unknown", message: "x" })])).toBe("Unknown");
  });
  it("covers Other meshes: found anywhere is silent, unknown beats none, else None found", () => {
    const [c, k, a] = [row("consul"), row("kuma"), row("aws-lattice")];
    expect(meshRowWord([c, k, a])).toBe("None found");
    expect(meshRowWord([c, { ...k, state: "unknown" }, a])).toBe("Unknown");
    expect(meshRowWord([c, { ...k, state: "installed" }, a])).toBeNull();
    expect(meshRowWord([{ ...c, state: "unknown" }, { ...k, state: "installed" }])).toBeNull();
  });
});

describe("meshSidebarWord", () => {
  const data = [row("istio", { state: "installed" }), row("linkerd"), row("cilium", { state: "unknown" }), row("gamma"), row("consul"), row("kuma")];
  it("reads each Sidebar row from its own rows", () => {
    expect(meshSidebarWord("istio", data, false)).toBeNull();
    expect(meshSidebarWord("linkerd", data, false)).toBe("Not installed");
    expect(meshSidebarWord("cilium", data, false)).toBe("Unknown");
    expect(meshSidebarWord("other", data, false)).toBe("None found");
  });
  it("shows nothing while loading and Unknown on every row when the whole query failed", () => {
    expect(meshSidebarWord("istio", undefined, false)).toBeNull();
    expect(meshSidebarWord("other", undefined, true)).toBe("Unknown");
    expect(meshSidebarWord("istio", data, true)).toBe("Unknown");
  });
});

describe("genericState", () => {
  it("ignores the first-class rows: found beats unknown beats absent", () => {
    const istio = row("istio", { state: "installed" });
    expect(genericState([istio, row("consul"), row("kuma")])).toBe("absent");
    expect(genericState([istio, row("consul", { state: "unknown" }), row("kuma")])).toBe("unknown");
    expect(genericState([istio, row("consul", { state: "unknown" }), row("kuma", { state: "installed" })])).toBe("installed");
    expect(genericState([])).toBe("absent");
  });
});

describe("allUnknown", () => {
  const down = (mesh: string) => row(mesh, { state: "unknown", message: "connection refused" });
  it("is the shared message when every row failed, so the page shows one card", () => {
    expect(allUnknown([down("istio"), down("linkerd"), down("consul")])).toBe("connection refused");
    expect(allUnknown([row("istio", { state: "unknown" }), down("kuma")])).toBe("connection refused");
    expect(allUnknown([row("istio", { state: "unknown" })])).toBe("");
  });
  it("is null when any row has an answer, or there are no rows", () => {
    expect(allUnknown([down("istio"), row("linkerd")])).toBeNull();
    expect(allUnknown([down("istio"), row("linkerd", { state: "installed" })])).toBeNull();
    expect(allUnknown([])).toBeNull();
  });
});

describe("zeroMeshesFound", () => {
  it("is true only when every mesh row but gamma is absent", () => {
    expect(zeroMeshesFound([row("istio"), row("consul"), row("gamma", { state: "installed" })])).toBe(true);
    expect(zeroMeshesFound([row("istio", { state: "installed" }), row("consul")])).toBe(false);
    expect(zeroMeshesFound([row("istio"), row("consul", { state: "unknown" })])).toBe(false);
    expect(zeroMeshesFound([])).toBe(false);
  });
});

describe("groupSummary and lookedForLine", () => {
  const r = row("istio", {
    state: "installed",
    groups: [grp("networking.istio.io", [], "v1"), grp("security.istio.io", [], "v1"), grp("telemetry.istio.io", [], "v1alpha1")],
  });
  it("shows two groups then a count, and lists all of them for the tooltip", () => {
    const s = groupSummary(r);
    expect(s.shown).toEqual(["networking.istio.io/v1", "security.istio.io/v1"]);
    expect(s.more).toBe(1);
    expect(s.all).toBe("networking.istio.io/v1, security.istio.io/v1, telemetry.istio.io/v1alpha1");
    expect(groupSummary(row("kuma")).more).toBe(0);
  });
  it("names the marker with its kind, or only the group for a generic row", () => {
    expect(markerText(row("istio", { marker_group: "networking.istio.io", marker_kind: "VirtualService" }))).toBe("networking.istio.io (VirtualService)");
    expect(markerText(row("kuma", { marker_group: "kuma.io", marker_kind: null }))).toBe("kuma.io");
    expect(lookedForLine(row("istio", { label: "Istio", looked_for: ["istio.io", "sailoperator.io"], marker_group: "networking.istio.io", marker_kind: "VirtualService" })))
      .toBe("Istio: istio.io, sailoperator.io. Counts as found when networking.istio.io (VirtualService) is served.");
  });
});

describe("enrollment", () => {
  it("counts Istio namespaces by label, as written, and lists injection-off without counting it", () => {
    const e = enrollment([
      ns("b", { labels: { "istio-injection": "enabled" } }),
      ns("a", { labels: { "istio.io/rev": "asm-1-22" } }),
      ns("c", { labels: { "istio.io/dataplane-mode": "ambient" } }),
      ns("d", { labels: { "istio-injection": "disabled" } }),
      ns("e", { labels: { "istio.io/dataplane-mode": "none", "istio.io/rev": "" } }),
      ns("f"),
    ], "istio");
    expect(e.total).toBe(6);
    expect(e.enrolled).toBe(3);
    expect(e.rows.map((r) => [r.namespace, r.state, r.items])).toEqual([
      ["a", "on", ["istio.io/rev=asm-1-22"]],
      ["b", "on", ["istio-injection=enabled"]],
      ["c", "on", ["istio.io/dataplane-mode=ambient"]],
      ["d", "off", ["istio-injection=disabled"]],
    ]);
  });
  it("does not resolve which Istio label wins: any positive label counts, and both are shown", () => {
    const e = enrollment([ns("x", { labels: { "istio-injection": "disabled", "istio.io/rev": "canary" } })], "istio");
    expect(e.rows[0]).toEqual({ namespace: "x", items: ["istio-injection=disabled", "istio.io/rev=canary"], state: "on" });
  });
  it("reads Linkerd from the annotation, not the labels", () => {
    const e = enrollment([
      ns("a", { annotations: { "linkerd.io/inject": "enabled" } }),
      ns("b", { annotations: { "linkerd.io/inject": "ingress" } }),
      ns("c", { annotations: { "linkerd.io/inject": "disabled" } }),
      ns("d", { annotations: { "linkerd.io/inject": "maybe" } }),
      ns("e", { labels: { "linkerd.io/inject": "enabled" } }),
    ], "linkerd");
    expect(e.enrolled).toBe(2);
    expect(e.rows.map((r) => [r.namespace, r.state, r.items[0]])).toEqual([
      ["a", "on", "linkerd.io/inject: enabled"],
      ["b", "on", "linkerd.io/inject: ingress"],
      ["c", "off", "linkerd.io/inject: disabled"],
      ["d", "other", "linkerd.io/inject: maybe"],
    ]);
  });
  it("is empty for no namespaces", () => {
    expect(enrollment([], "istio")).toEqual({ rows: [], enrolled: 0, total: 0 });
  });
});

describe("mesh routes", () => {
  const svc = { parent_refs: ["Service/reviews"] };
  const gw = { parent_refs: ["Gateway/edge"] };
  const both = { parent_refs: ["Gateway/edge", "Service/reviews"] };
  const none = { parent_refs: [] as string[] };
  it("tells a Service parent from a Gateway parent", () => {
    expect(isMeshRoute(svc)).toBe(true);
    expect(isMeshRoute(gw)).toBe(false);
    expect(isIngressRoute(gw)).toBe(true);
    expect(isIngressRoute(svc)).toBe(false);
    expect(isMeshRoute(none) || isIngressRoute(none)).toBe(false);
  });
  it("counts a route with both parents in both groups", () => {
    const all = [svc, gw, both, none];
    expect(filterRoutes(all, "mesh")).toEqual([svc, both]);
    expect(filterRoutes(all, "ingress")).toEqual([gw, both]);
    expect(filterRoutes(all, "all")).toEqual(all);
  });
});
