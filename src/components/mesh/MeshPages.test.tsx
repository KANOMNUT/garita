import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MOCK_MESH_APIS, MOCK_MESH_NAMESPACES, MOCK_MESH_ROUTES } from "../../test/fixtures/meshApis";
import { meshSections } from "../../utils/mesh";
import { MeshOverview } from "./MeshOverview";
import { MeshKindPage } from "./MeshKindPage";

vi.mock("../../hooks/useResources", () => ({
  useNamespaceRows: () => ({ data: MOCK_MESH_NAMESPACES, error: null, isError: false, refetch: vi.fn() }),
  useHttpRoutes: () => ({ data: MOCK_MESH_ROUTES, error: null, isError: false, refetch: vi.fn() }),
}));

vi.mock("../../utils/clusterIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../utils/clusterIdentity")>();
  return {
    ...actual,
    useClusterIdentity: () => ({ color: "identity-blue", label: "Fixture", readOnly: false, typedConfirm: false, bulkLimit: null }),
  };
});

describe("service mesh pages with mock discovery and resources", () => {
  it("renders overview cards, mesh rows, enrollment counts, and mesh route count", () => {
    const html = renderToStaticMarkup(
      <MeshOverview
        context="fixture"
        rows={MOCK_MESH_APIS}
        search=""
        onOpenRoutes={vi.fn()}
        onOpenCrds={vi.fn()}
        selectedMesh={null}
        onSelectMesh={vi.fn()}
      />,
    );

    expect(html).toContain("Curated meshes found");
    expect(html).toContain("Browse mesh resources");
    expect(html).toContain("Details for Istio");
    expect(html).toContain("Mesh routes: open HTTPRoutes filtered to mesh routes");
    expect(html).toContain("Istio");
    expect(html).toContain("Linkerd");
    expect(html).toContain("Cilium");
    expect(html).toContain("Other meshes");
    expect(html).toContain("1 mesh route");
  });

  it.each([
    ["istio", "DestinationRule", "Traffic"],
    ["linkerd", "Server", "Policy"],
    ["cilium", "CiliumEnvoyConfig", "Envoy config"],
    ["other", "ServiceIntentions", "Consul"],
  ] as const)("renders %s summary and resource-list frame from mock data", (page, kind, sectionLabel) => {
    const crd = meshSections(page, MOCK_MESH_APIS).flatMap((section) => section.rows).find((row) => row.crd.kind === kind)?.crd;
    expect(crd).toBeDefined();
    const html = renderToStaticMarkup(
      <MeshKindPage
        context="fixture"
        page={page}
        rows={MOCK_MESH_APIS}
        crd={crd!}
        visible
        onPickKind={vi.fn()}
        onNewRoute={vi.fn()}
        onOpenOverview={vi.fn()}
        onOpenCrds={vi.fn()}
        onRetry={vi.fn()}
      >
        <div>Mock {kind} objects</div>
      </MeshKindPage>,
    );

    expect(html).toContain(sectionLabel);
    expect(html).toContain(`Mock ${kind} objects`);
    expect(html).toContain("API groups");
    if (page === "istio" || page === "linkerd") expect(html).toContain("Namespaces enrolled");
    if (page === "cilium") expect(html).toContain("Cilium serves these APIs");
  });
});
