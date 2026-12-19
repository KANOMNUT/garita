import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import type { ResourceType } from "../types/k8s";
import { meshSections } from "../utils/mesh";
import { Sidebar } from "./Sidebar";

vi.mock("../hooks/useResources", async () => {
  const { MOCK_MESH_APIS } = await import("../test/fixtures/meshApis");
  return {
    useAppUpdate: () => ({ state: { s: "unavailable" }, dismissed: null, dismiss: vi.fn() }),
    useMeshApis: () => ({ data: MOCK_MESH_APIS, isError: false }),
  };
});

vi.mock("../utils/clusterIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/clusterIdentity")>();
  return {
    ...actual,
    useClusterIdentity: () => ({ color: "identity-blue", label: "Fixture", readOnly: false, typedConfirm: false, bulkLimit: null }),
  };
});

const props = {
  active: "crd-instances" as ResourceType,
  setActive: vi.fn(),
  currentContext: "",
  onOpenSwitcher: vi.fn(),
  onOpenMesh: vi.fn(),
  onPickMeshKind: vi.fn(),
};

async function sidebar(page: "overview" | "istio" | "linkerd" | "cilium" | "other", kind?: string) {
  const { MOCK_MESH_APIS } = await import("../test/fixtures/meshApis");
  const crd = page === "overview"
    ? null
    : meshSections(page, MOCK_MESH_APIS).flatMap((section) => section.rows).find((row) => row.crd.kind === kind)?.crd ?? null;
  return renderToStaticMarkup(
    <Sidebar {...props} meshActive={page} shownCrd={crd} />,
  );
}

describe("Sidebar mesh kind navigation", () => {
  it("nests Istio kind groups directly under Istio and selects the shown resource", async () => {
    const html = await sidebar("istio", "DestinationRule");
    expect(html.indexOf(">Istio</span>")).toBeLessThan(html.indexOf(">Traffic</span>"));
    expect(html.indexOf(">Traffic</span>")).toBeLessThan(html.indexOf(">Linkerd</span>"));
    expect(html).toContain(">VirtualService</span>");
    expect(html).toContain(">DestinationRule</span>");
    expect(html).toContain('aria-current="page"');
    expect(html).toContain('aria-expanded="true"');
  });

  it("places another mesh's groups under Linkerd and keeps duplicate route kinds distinct", async () => {
    const html = await sidebar("linkerd", "HTTPRoute");
    expect(html.indexOf(">Linkerd</span>")).toBeLessThan(html.indexOf(">Policy</span>"));
    expect(html.indexOf(">Policy</span>")).toBeLessThan(html.indexOf(">Cilium</span>"));
    expect(html).toContain(">HTTPRoute (Gateway API)</span>");
    expect(html).toContain(">Linkerd HTTPRoute</span>");
  });

  it("shows Cilium and discovered Other meshes beneath their active pages", async () => {
    const cilium = await sidebar("cilium", "CiliumEnvoyConfig");
    expect(cilium.indexOf(">Cilium</span>")).toBeLessThan(cilium.indexOf(">Envoy config</span>"));
    expect(cilium.indexOf(">Envoy config</span>")).toBeLessThan(cilium.indexOf(">Other meshes</span>"));
    expect(cilium).not.toContain(">CiliumNetworkPolicy</span>");
    const ciliumPolicy = await sidebar("cilium", "CiliumNetworkPolicy");
    expect(ciliumPolicy).toContain(">CiliumNetworkPolicy</span>");

    const other = await sidebar("other", "ServiceIntentions");
    expect(other.indexOf(">Other meshes</span>")).toBeLessThan(other.indexOf(">Consul</span>"));
    expect(other).toContain(">AWS Lattice</span>");
    expect(other.indexOf(">Consul</span>")).toBeLessThan(other.indexOf(">Config &amp; Storage</span>"));
  });

  it("counts the mesh pages, not their kind groups, when the section is folded", async () => {
    vi.stubGlobal("localStorage", { getItem: (key: string) => (key === "sidebar-folded" ? '["Service mesh"]' : null), setItem: vi.fn() });
    try {
      for (const html of [await sidebar("overview"), await sidebar("istio", "DestinationRule")]) {
        expect(html).toContain("Service mesh</span><span aria-hidden=\"true\" class=\"mono text-[10.5px] font-normal tracking-normal\">5</span>");
        expect(html).not.toContain(">Traffic</span>");
      }
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("shows no kind groups on the Overview page", async () => {
    const html = await sidebar("overview");
    expect(html).toContain(">Overview</span>");
    expect(html).not.toContain(">Traffic</span>");
    expect(html).not.toContain(">Policy</span>");
  });
});
