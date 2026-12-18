import { useMemo } from "react";
import { Boxes, Layers } from "lucide-react";
import type { CRD, MeshApis } from "../../types/k8s";
import type { MeshKindsPage } from "../../utils/resourceQueryKey";
import { GATEWAY_HTTPROUTE_CRD, groupSummary, markerText, meshSections } from "../../utils/mesh";
import { MetricCard } from "../ClusterOverview";
import { MeshEnrollment } from "./MeshEnrollment";
import { MeshKinds } from "./MeshKinds";
import { BUTTON, BUTTON_QUIET, CheckFailed, NotInstalled } from "./MeshParts";
import { MeshRoutesCard } from "./MeshRoutesCard";

const CILIUM_CAVEAT =
  "Cilium serves these APIs on every cluster that uses it as the network plugin, whether or not mesh features are on. "
  + "Whether they are on depends on Helm settings (for example kubeProxyReplacement and gatewayAPI.enabled) that Garita can't read.";

/** "a, b and c": the names come from the detection rows, so adding a mesh to the table updates the copy. */
function names(labels: string[]): string {
  if (labels.length <= 1) return labels.join("");
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The API groups card: the count, the first two groups, every group in the tooltip. */
function GroupsCard({ groups }: { groups: Pick<MeshApis, "groups"> }) {
  const s = groupSummary(groups);
  return (
    <MetricCard
      icon={<Layers size={13} />}
      label="API groups"
      value={String(groups.groups.length)}
      unit="found"
      sub={(
        <span className="mono text-mute break-all" title={s.all}>
          {s.shown.join("  ")}{s.more > 0 && <span> +{s.more}</span>}
        </span>
      )}
    />
  );
}

/**
 * The page of one mesh (Istio, Linkerd, Cilium, Other meshes): its state cards, or the summary strip, the note on the shown kind and the
 * objects list (`children`, built by the host: the table of the shown kind, the same view and panel as on the CRDs page).
 * The heading, the status chip and the intro line are the dispatcher's (`MeshView`). Every state keeps a home here: a mesh that
 * could not be checked, one that is not installed, and (Other meshes) none found or some failed.
 */
export function MeshKindPage({ context, page, rows, crd, visible, onPickKind, onNewRoute, onOpenOverview, onOpenCrds, onRetry, children }: {
  context: string;
  page: MeshKindsPage;
  rows: MeshApis[];
  /** The CRD whose objects are on screen (the host's `shownCrd`). */
  crd: CRD | null;
  /** False while the page sits behind another view: the strip then adds no request. */
  visible: boolean;
  onPickKind: (crd: CRD) => void;
  onNewRoute: (routesCrd: CRD) => void;
  onOpenOverview: () => void;
  onOpenCrds: () => void;
  onRetry: () => void;
  children?: React.ReactNode;
}) {
  const sections = useMemo(() => meshSections(page, rows), [page, rows]);
  const routesCrd = useMemo(
    () => sections.flatMap((s) => s.rows).find((r) => r.crd.name === GATEWAY_HTTPROUTE_CRD)?.crd,
    [sections],
  );
  const gatewayApi = rows.find((r) => r.mesh === "gamma")?.state;

  if (page === "other") {
    const generic = rows.filter((r) => !r.first_class);
    const found = generic.filter((r) => r.state === "installed");
    const unknown = generic.filter((r) => r.state === "unknown");
    if (found.length === 0) {
      if (unknown.length > 0) {
        return (
          <>
            {unknown.map((r) => <CheckFailed key={r.mesh} title={`Couldn't check for ${r.label} APIs.`} message={r.message} onRetry={onRetry} />)}
          </>
        );
      }
      return (
        <NotInstalled
          title="No other meshes found."
          body={(
            <>
              <p>Garita looks for {names(generic.map((r) => r.label))}.</p>
              <p>A mesh that isn't listed can be browsed on the CRDs page.</p>
            </>
          )}
        >
          <button type="button" onClick={onOpenCrds} className={BUTTON}>Open CRDs</button>
        </NotInstalled>
      );
    }
    const allGroups = { groups: found.flatMap((r) => r.groups) };
    return (
      <>
        {unknown.length > 0 && (
          <div role="alert" className="rounded-md bg-warn/10 ring-1 ring-warn/30 p-2.5 text-[12px] text-ink flex items-start gap-3">
            <div className="flex-1 flex flex-col gap-1">
              {unknown.map((r) => (
                <p key={r.mesh}>Couldn't check for {r.label} APIs. <span className="mono text-[11px] text-mute whitespace-pre-wrap break-words">{r.message}</span></p>
              ))}
            </div>
            <button type="button" onClick={onRetry} className={`${BUTTON_QUIET} shrink-0`}>Retry</button>
          </div>
        )}
        <div className="relative grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
          <MetricCard
            icon={<Boxes size={13} />}
            label="Meshes found"
            value={String(found.length)}
            unit={`/ ${generic.length}`}
            sub={<span className="text-mute">{found.map((r) => r.label).join(", ")}</span>}
          />
          <GroupsCard groups={allGroups} />
        </div>
        <MeshKinds sections={sections} crd={crd} />
        <div className="flex-1 min-h-[220px] min-w-0 flex flex-col">{children}</div>
      </>
    );
  }

  const row = rows.find((r) => r.mesh === page);
  const label = row?.label ?? page;
  if (!row || row.state === "unknown") {
    return <CheckFailed title={`Couldn't check for ${label} APIs.`} message={row ? row.message : "The detection result has no row for this mesh."} onRetry={onRetry} />;
  }
  if (row.state === "absent") {
    const cilium = page === "cilium";
    return (
      <NotInstalled
        title={cilium ? "Cilium's mesh APIs aren't served on this cluster." : `${label} isn't installed on this cluster.`}
        body={(
          <>
            <p>
              {cilium
                ? `Garita looked for ${row.marker_kind ?? row.marker_group}. Cilium may still run as the network plugin.`
                : `Garita looked for ${markerText(row)} and this cluster doesn't serve it. It can't see whether a control plane is installed.`}
            </p>
            <p>A mesh that uses other API groups can be browsed on the CRDs page.</p>
          </>
        )}
      >
        <button type="button" onClick={onOpenCrds} className={BUTTON}>Open CRDs</button>
        <button type="button" onClick={onOpenOverview} className={BUTTON_QUIET}>Back to overview</button>
      </NotInstalled>
    );
  }

  return (
    <>
      {page === "cilium" && (
        <p className="rounded-md bg-status-info/10 ring-1 ring-status-info/30 p-2.5 text-[12px] text-ink">{CILIUM_CAVEAT}</p>
      )}
      <div className="relative grid min-w-0 gap-3 grid-cols-[repeat(auto-fit,minmax(200px,1fr))]">
        <GroupsCard groups={row} />
        {page === "cilium" ? (
          <MetricCard icon={<Boxes size={13} />} label="Namespaces enrolled" value="–" unit="" sub={<span className="text-mute">Cilium has no per-namespace enrollment.</span>} />
        ) : (
          <MeshEnrollment context={context} mesh={page} />
        )}
        <MeshRoutesCard context={context} gatewayApi={gatewayApi} visible={visible} routesCrd={routesCrd} onShow={onPickKind} onNewRoute={onNewRoute} />
      </div>
      <MeshKinds sections={sections} crd={crd} />
      <div className="flex-1 min-h-[220px] min-w-0 flex flex-col">{children}</div>
    </>
  );
}
