import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { MOCK_MESH_RESOURCE_DETAILS } from "../test/fixtures/meshApis";
import { meshSections } from "../utils/mesh";
import { MOCK_MESH_APIS } from "../test/fixtures/meshApis";
import { CustomResourcePanel } from "./CustomResourcePanel";

vi.mock("../hooks/useResources", () => ({
  useCustomResource: (_context: string, crd: { name: string }) => ({
    data: MOCK_MESH_RESOURCE_DETAILS[crd.name],
    error: null,
    isError: false,
    isLoading: false,
    refetch: vi.fn(),
  }),
  useCustomResourcePermissions: () => ({ canDelete: true, canUpdate: true, canCreate: true, canPatch: true }),
  useCustomResourceYaml: () => ({ data: "apiVersion: fixture/v1\nkind: Example\n", error: null, isError: false, isLoading: false, refetch: vi.fn() }),
  useCustomResourceYamlNeat: () => ({ data: { yaml: "apiVersion: fixture/v1\nkind: Example\n", hidden: [] }, error: null, isError: false, isLoading: false }),
  useResourceEvents: () => ({ data: [], error: null, isError: false, isLoading: false, refetch: vi.fn() }),
}));

vi.mock("../utils/clusterIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../utils/clusterIdentity")>();
  return {
    ...actual,
    useClusterIdentity: () => ({ color: "identity-blue", label: "Fixture", readOnly: false, typedConfirm: false, bulkLimit: null }),
  };
});

vi.mock("./edit/ResourceEditor", () => ({ ResourceEditor: () => null }));

function renderFixture(mesh: "istio" | "linkerd", kind: string) {
  const crd = meshSections(mesh, MOCK_MESH_APIS).flatMap((section) => section.rows).find((row) => row.crd.kind === kind)?.crd;
  if (!crd) throw new Error(`Missing fixture CRD for ${mesh}/${kind}`);
  const detail = MOCK_MESH_RESOURCE_DETAILS[crd.name];
  if (!detail) throw new Error(`Missing fixture object for ${crd.name}`);
  return renderToStaticMarkup(
    <CustomResourcePanel
      context="fixture"
      crd={crd}
      item={{ name: detail.name, namespace: detail.namespace, age: detail.age }}
      onClose={vi.fn()}
      onRequestDelete={vi.fn()}
    />,
  );
}

describe("shared custom resource detail panel with mesh objects", () => {
  it("renders Istio DestinationRule identity, metadata, and guided-edit control", () => {
    const html = renderFixture("istio", "DestinationRule");
    expect(html).toContain("DestinationRule");
    expect(html).toContain("reviews-policy");
    expect(html).toContain("networking.istio.io/v1");
    expect(html).toContain("payments");
    expect(html).toContain("Service/reviews");
    expect(html).toContain('aria-label="Edit DestinationRule reviews-policy with a form"');
    expect(html).toContain('aria-label="Delete DestinationRule reviews-policy"');
    expect(html).toContain('aria-label="DestinationRule sections"');
    expect(html).toContain("reviews.payments.svc.cluster.local");
    expect(html).toContain("LEAST_REQUEST");
    expect(html).toContain("Outlier detection");
  });

  it("renders the VirtualService routing configuration in Overview", () => {
    const html = renderFixture("istio", "VirtualService");
    expect(html).toContain("Configuration");
    expect(html).toContain("reviews.example.test");
    expect(html).toContain("mesh-uat/public");
    expect(html).toContain("HTTP 1 · TLS 0 · TCP 0 (1 total)");
    expect(html).toContain("reviews.payments.svc.cluster.local");
    expect(html).toContain("configured weight 80");
    expect(html).toContain("Saved settings only; this does not show live traffic or effective policy.");
  });

  it("renders the Istio Gateway selectors and server settings in Overview", () => {
    const html = renderFixture("istio", "Gateway");
    expect(html).toContain("istio=ingressgateway");
    expect(html).toContain("Ports, protocols, and hosts");
    expect(html).toContain("Server 1: https / 443 / HTTPS · *.example.test");
  });

  it("renders Linkerd Server status and finalizer metadata in the same panel", () => {
    const html = renderFixture("linkerd", "Server");
    expect(html).toContain("Server");
    expect(html).toContain("payments-api");
    expect(html).toContain("policy.linkerd.io/v1beta3");
    expect(html).toContain("Ready");
    expect(html).toContain("policy.linkerd.io/finalizer");
    expect(html).toContain('aria-label="Server sections"');
  });
});
