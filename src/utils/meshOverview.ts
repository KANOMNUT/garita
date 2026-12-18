import type { MeshApis, PresenceState } from "../types/k8s";
import { genericState, markerText, meshSections, type MeshSection } from "./mesh";
import { MESH_PAGES, type MeshKindsPage } from "./resourceQueryKey";

export interface MeshOverviewDetailModel {
  page: MeshKindsPage;
  label: string;
  state: PresenceState;
  noneLabel: string;
  markers: { label: string; marker: string }[];
  apiGroups: string[];
  failures: { label: string; message: string }[];
  sections: MeshSection[];
}

/** Build detail metadata only from the existing discovery result. */
export function meshOverviewDetailModel(
  page: MeshKindsPage,
  rows: readonly MeshApis[],
): MeshOverviewDetailModel {
  const discoveryRows = page === "other"
    ? rows.filter((row) => !row.first_class)
    : rows.filter((row) => row.mesh === page);
  const installedRows = discoveryRows.filter((row) => row.state === "installed");
  const apiGroups = [...new Set(installedRows.flatMap((row) =>
    row.groups.map((group) => `${group.group}/${group.preferred_version}`),
  ))];

  return {
    page,
    label: MESH_PAGES[page].label,
    state: page === "other" ? genericState(rows) : discoveryRows[0]?.state ?? "unknown",
    noneLabel: page === "other" ? "None found" : "Not installed",
    markers: discoveryRows.map((row) => ({ label: row.label, marker: markerText(row) })),
    apiGroups,
    failures: discoveryRows
      .filter((row) => row.state === "unknown")
      .map((row) => ({ label: row.label, message: row.message })),
    sections: meshSections(page, rows),
  };
}
