import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MOCK_MESH_APIS } from "../../test/fixtures/meshApis";
import { MESH_PAGES, type MeshKindsPage } from "../../utils/resourceQueryKey";
import { MeshOverviewDetailPanel } from "./MeshOverviewDetailPanel";

describe("MeshOverviewDetailPanel", () => {
  it("renders discovery inventory and existing navigation actions without object specs", () => {
    const html = renderToStaticMarkup(
      <MeshOverviewDetailPanel
        page="istio"
        rows={MOCK_MESH_APIS}
        onClose={vi.fn()}
        onOpenPage={vi.fn()}
        onOpenKind={vi.fn()}
      />,
    );

    expect(html).toContain('aria-label="Istio details"');
    expect(html).toContain("APIs found");
    expect(html).toContain("Open Istio page");
    expect(html).toContain("networking.istio.io/v1");
    expect(html).toContain("DestinationRule");
    expect(html).toContain("Namespaced");
    expect(html).toContain("View objects");
    expect(html).not.toContain("spec:");
    expect(html).not.toContain("Review &amp; save");
  });

  it.each(["istio", "linkerd", "cilium", "other"] as const)("renders %s detail pane from discovered mesh data", (page: MeshKindsPage) => {
    const html = renderToStaticMarkup(
      <MeshOverviewDetailPanel
        page={page}
        rows={MOCK_MESH_APIS}
        onClose={vi.fn()}
        onOpenPage={vi.fn()}
        onOpenKind={vi.fn()}
      />,
    );
    const label = MESH_PAGES[page].label;
    expect(html).toContain(`aria-label="${label} details"`);
    expect(html).toContain(`Open ${label} page`);
    expect(html).toContain("Discovered resource kinds");
  });

  it("renders cluster scope from discovery and keeps other mesh errors visible", () => {
    const cilium = renderToStaticMarkup(
      <MeshOverviewDetailPanel
        page="cilium"
        rows={MOCK_MESH_APIS}
        onClose={vi.fn()}
        onOpenPage={vi.fn()}
        onOpenKind={vi.fn()}
      />,
    );
    expect(cilium).toContain("Cluster-scoped");
    expect(cilium).toContain("cilium.io/v2");

    const rows = MOCK_MESH_APIS.map((row) => row.mesh === "kuma"
      ? { ...row, state: "unknown" as const, message: "discovery denied" }
      : row);
    const other = renderToStaticMarkup(
      <MeshOverviewDetailPanel
        page="other"
        rows={rows}
        onClose={vi.fn()}
        onOpenPage={vi.fn()}
        onOpenKind={vi.fn()}
      />,
    );
    expect(other).toContain("APIs found");
    expect(other).toContain("Couldn&#x27;t check for Kuma / Kong Mesh APIs.");
    expect(other).toContain("discovery denied");
    expect(other).toContain("Consul");
  });
});
