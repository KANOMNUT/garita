import { useMemo } from "react";
import type { CRD, MeshApis } from "../../types/k8s";
import { filterSections, otherMeshes, type OtherMesh } from "../../utils/mesh";
import { KindSections } from "./MeshKinds";
import { BUTTON, CARD, CheckFailed, Disclosure, GroupChip, NotInstalled, StatusChip, useDisclosure } from "./MeshParts";

/** "a, b and c": the names come from the detection rows, so adding a mesh to the table updates the copy. */
function names(labels: string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** One found mesh: a disclosure with its name, chip, groups and kind count, then its kinds in API group then kind order. */
function OtherSection({ mesh, defaultOpen, search, onOpenKind, onOpenRoutes, onOpenNetworking }: {
  mesh: OtherMesh;
  defaultOpen: boolean;
  search: string;
  onOpenKind: (crd: CRD) => void;
  onOpenRoutes: () => void;
  onOpenNetworking: (view: "gw" | "httproute") => void;
}) {
  const d = useDisclosure(defaultOpen);
  const sections = useMemo(() => filterSections([{ title: "Kinds", rows: mesh.rows }], search), [mesh, search]);
  // A search that matches nothing in this mesh leaves it out, like an empty section on a curated page.
  if (search.trim() && sections.length === 0) return null;
  return (
    <section aria-label={mesh.label} className={`${CARD} p-3 flex flex-col gap-2`}>
      <div className="flex flex-wrap items-center gap-2">
        <Disclosure open={d.open} onToggle={d.toggle} controls={d.id} className="text-[13px] font-semibold text-ink">{mesh.label}</Disclosure>
        <StatusChip state="installed" />
        {mesh.groups.map((g) => <GroupChip key={g.group}>{`${g.group}/${g.preferred_version}`}</GroupChip>)}
        <span className="text-[11.5px] text-mute">{mesh.rows.length} {mesh.rows.length === 1 ? "kind" : "kinds"}</span>
      </div>
      {d.open && (
        <div id={d.id} className="flex flex-col gap-2">
          {mesh.mesh === "aws-lattice" && (
            <p className="text-[11.5px] text-mute">
              Its Gateways and HTTPRoutes are in Networking:{" "}
              <button type="button" onClick={() => onOpenNetworking("gw")} className="text-accent hover:underline rounded-xs outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70">Gateways</button>
              {" and "}
              <button type="button" onClick={() => onOpenNetworking("httproute")} className="text-accent hover:underline rounded-xs outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70">HTTPRoutes</button>.
            </p>
          )}
          <KindSections sections={sections} search={search} onOpenKind={onOpenKind} onOpenRoutes={onOpenRoutes} />
        </div>
      )}
    </section>
  );
}

/**
 * Every generic mesh the cluster serves (Consul, Kuma / Kong Mesh, the AWS Gateway API Controller), in plain API group order:
 * the generic fallback, with no curated groupings. Detection failures are listed, never read as "none found".
 */
export function MeshOtherPage({ rows, search, focusKey, onOpenKind, onOpenRoutes, onOpenCrds, onOpenNetworking, onRetry }: {
  rows: MeshApis[];
  search: string;
  /** `crd.name` Back should refocus: the section that holds it starts open, so the row is in the DOM when the page looks for it. */
  focusKey: string | null;
  onOpenKind: (crd: CRD) => void;
  onOpenRoutes: () => void;
  onOpenCrds: (search?: string) => void;
  onOpenNetworking: (view: "gw" | "httproute") => void;
  onRetry: () => void;
}) {
  const found = useMemo(() => otherMeshes(rows), [rows]);
  const generic = rows.filter((r) => !r.first_class);
  const unknown = generic.filter((r) => r.state === "unknown");
  return (
    <>
      {unknown.map((r) => (
        <CheckFailed key={r.mesh} title={`Couldn't check for ${r.label} APIs.`} message={r.message} onRetry={onRetry} />
      ))}
      {found.map((m) => (
        <OtherSection key={m.mesh} mesh={m} defaultOpen={found.length === 1 || m.rows.some((r) => r.crd.name === focusKey)} search={search}
          onOpenKind={onOpenKind} onOpenRoutes={onOpenRoutes} onOpenNetworking={onOpenNetworking} />
      ))}
      {found.length === 0 && unknown.length === 0 && (
        <NotInstalled
          title="No other meshes found."
          body={(
            <>
              <p>Garita looks for {names(generic.map((r) => r.label))}.</p>
              <p>A mesh that isn't listed can be browsed on the CRDs page.</p>
            </>
          )}
        >
          <button type="button" onClick={() => onOpenCrds()} className={BUTTON}>Open CRDs</button>
        </NotInstalled>
      )}
    </>
  );
}
