import { describe, expect, it } from "vitest";
import { MOCK_MESH_APIS } from "../test/fixtures/meshApis";
import { meshOverviewDetailModel } from "./meshOverview";

describe("mesh overview detail data", () => {
  it("uses existing discovery groups, labels, scope, and versions for curated mesh", () => {
    const model = meshOverviewDetailModel("istio", MOCK_MESH_APIS);

    expect(model.label).toBe("Istio");
    expect(model.state).toBe("installed");
    expect(model.markers).toContainEqual({ label: "Istio", marker: "istio.io (Marker)" });
    expect(model.apiGroups).toContain("networking.istio.io/v1");
    expect(model.sections.map((section) => section.title)).toEqual([
      "Traffic", "Routes", "Security", "Telemetry", "Extensions", "Control plane",
    ]);
    const destinationRule = model.sections.flatMap((section) => section.rows)
      .find((row) => row.crd.kind === "DestinationRule");
    expect(destinationRule?.label).toBe("DestinationRule");
    expect(destinationRule?.crd.scope).toBe("Namespaced");
    expect(destinationRule?.crd.read_version).toBe("v1");
  });

  it("keeps generic mesh sections and versions discovered", () => {
    const model = meshOverviewDetailModel("other", MOCK_MESH_APIS);

    expect(model.state).toBe("installed");
    expect(model.noneLabel).toBe("None found");
    expect(model.sections.map((section) => section.title)).toEqual(["Consul", "AWS Lattice"]);
    expect(model.apiGroups).toEqual([
      "consul.hashicorp.com/v1alpha1",
      "application-networking.k8s.aws/v1alpha1",
    ]);
    expect(model.markers.map((marker) => marker.label)).toEqual([
      "Consul", "Kuma / Kong Mesh", "AWS Lattice",
    ]);
  });

  it("keeps a mesh-specific discovery error local and distinguishes absent APIs", () => {
    const rows = MOCK_MESH_APIS.map((row) => row.mesh === "linkerd"
      ? { ...row, state: "unknown" as const, message: "forbidden" }
      : row);
    const unknown = meshOverviewDetailModel("linkerd", rows);
    expect(unknown.state).toBe("unknown");
    expect(unknown.failures).toEqual([{ label: "Linkerd", message: "forbidden" }]);
    expect(unknown.sections).toEqual([]);

    const absentRows = MOCK_MESH_APIS.map((row) => row.mesh === "cilium"
      ? { ...row, state: "absent" as const }
      : row);
    const absent = meshOverviewDetailModel("cilium", absentRows);
    expect(absent.state).toBe("absent");
    expect(absent.noneLabel).toBe("Not installed");
    expect(absent.sections).toEqual([]);
  });

  it("shows empty inventory when no generic mesh API is found", () => {
    const rows = MOCK_MESH_APIS.map((row) => row.first_class
      ? row
      : { ...row, state: "absent" as const, groups: [] });
    const model = meshOverviewDetailModel("other", rows);
    expect(model.state).toBe("absent");
    expect(model.noneLabel).toBe("None found");
    expect(model.apiGroups).toEqual([]);
    expect(model.sections).toEqual([]);
  });
});
