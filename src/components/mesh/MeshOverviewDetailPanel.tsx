import { ArrowUpRight, Boxes, X } from "lucide-react";
import { useResizablePanel } from "../../hooks/useResizablePanel";
import type { CRD, MeshApis } from "../../types/k8s";
import type { MeshKindsPage } from "../../utils/resourceQueryKey";
import { meshOverviewDetailModel } from "../../utils/meshOverview";
import { BUTTON, FOCUS, StatusChip, Verbatim } from "./MeshParts";

export function MeshOverviewDetailPanel({ page, rows, onClose, onOpenPage, onOpenKind }: {
  page: MeshKindsPage;
  rows: MeshApis[];
  onClose: () => void;
  onOpenPage: (page: MeshKindsPage) => void;
  onOpenKind: (page: MeshKindsPage, crd: CRD) => void;
}) {
  const { width, startResize } = useResizablePanel("detail-panel-width");
  const model = meshOverviewDetailModel(page, rows);

  return (
    <aside
      id="mesh-overview-detail"
      aria-label={`${model.label} details`}
      className="slide-in relative flex min-h-0 min-w-0 shrink-0 flex-col border-l border-edge bg-panel/95"
      style={{ width: `${width}px`, maxWidth: "55vw" }}
    >
      <div
        onMouseDown={startResize}
        className="group absolute inset-y-0 left-0 z-20 w-1.5 cursor-col-resize transition-colors hover:bg-accent/30"
      >
        <div className="absolute inset-y-0 left-0 w-px bg-edge transition-colors group-hover:bg-accent/60" />
      </div>

      <div className="flex shrink-0 items-start gap-3 border-b border-edge px-4 py-3 pl-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <Boxes size={13} aria-hidden className="text-mute" />
            <h3 className="text-[13px] font-semibold text-ink">{model.label}</h3>
            <StatusChip state={model.state} none={model.noneLabel} />
          </div>
          <p className="mt-1 text-[11.5px] text-mute">
            APIs found describes discovery only. It does not show whether a control plane is running.
          </p>
        </div>
        <button
          type="button"
          onClick={onClose}
          aria-label={`Close ${model.label} details`}
          title="Close (Esc)"
          className={`-mr-1 flex size-7 shrink-0 items-center justify-center rounded-md text-mute hover:bg-surface-tint/6 hover:text-ink ${FOCUS}`}
        >
          <X size={14} aria-hidden />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <button type="button" onClick={() => onOpenPage(page)} className={`${BUTTON} inline-flex items-center gap-1.5`}>
          Open {model.label} page <ArrowUpRight size={13} aria-hidden />
        </button>

        <section aria-labelledby="mesh-detail-markers">
          <h4 id="mesh-detail-markers" className="text-[10.5px] font-medium uppercase tracking-wider text-mute">Identified by</h4>
          {model.markers.length ? (
            <ul className="mt-2 flex flex-col gap-1.5">
              {model.markers.map((item) => (
                <li key={`${item.label}:${item.marker}`} className="flex min-w-0 flex-col gap-0.5 text-[11.5px]">
                  {model.page === "other" && <span className="text-mute">{item.label}</span>}
                  <code className="mono break-all text-ink">{item.marker}</code>
                </li>
              ))}
            </ul>
          ) : <p className="mt-2 text-[11.5px] text-mute">No marker was returned by discovery.</p>}
        </section>

        {model.failures.map((failure) => (
          <div key={failure.label} role="alert" className="rounded-md bg-warn/10 p-2.5 text-[11.5px] text-ink ring-1 ring-warn/30">
            <p>Couldn&apos;t check for {failure.label} APIs.</p>
            {failure.message && <Verbatim text={failure.message} />}
          </div>
        ))}

        <section aria-labelledby="mesh-detail-api-groups">
          <h4 id="mesh-detail-api-groups" className="text-[10.5px] font-medium uppercase tracking-wider text-mute">Discovered API groups and versions</h4>
          {model.apiGroups.length ? (
            <ul className="mt-2 flex flex-col gap-1">
              {model.apiGroups.map((group) => <li key={group} className="mono break-all text-[11.5px] text-ink">{group}</li>)}
            </ul>
          ) : <p className="mt-2 text-[11.5px] text-mute">No API groups found.</p>}
        </section>

        <section aria-labelledby="mesh-detail-kinds">
          <h4 id="mesh-detail-kinds" className="text-[10.5px] font-medium uppercase tracking-wider text-mute">Discovered resource kinds</h4>
          {model.sections.length ? (
            <div className="mt-2 flex flex-col gap-3">
              {model.sections.map((section) => (
                <section key={section.title} aria-label={`${section.title} resource kinds`}>
                  <h5 className="mb-1 text-[11.5px] font-medium text-ink">{section.title}</h5>
                  {section.note && <p className="mb-1 text-[10.5px] text-mute">{section.note}</p>}
                  <ul className="flex flex-col gap-1">
                    {section.rows.map(({ label, crd }) => (
                      <li key={crd.name} className="flex min-w-0 items-center gap-2 rounded-md bg-surface-tint/4 px-2 py-1.5">
                        <div className="min-w-0 flex-1">
                          <p className="break-words text-[11.5px] text-ink">{label}</p>
                          <p className="mono break-all text-[10.5px] text-mute">
                            {crd.scope === "Cluster" ? "Cluster-scoped" : "Namespaced"} · {crd.read_version}
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => onOpenKind(page, crd)}
                          aria-label={`View ${label} objects`}
                          className={`h-7 shrink-0 rounded-md px-2 text-[11px] text-accent hover:bg-accent/8 hover:text-ink ${FOCUS}`}
                        >
                          View objects
                        </button>
                      </li>
                    ))}
                  </ul>
                </section>
              ))}
            </div>
          ) : (
            <p className="mt-2 text-[11.5px] text-mute">No discovered resource kinds.</p>
          )}
        </section>
      </div>
    </aside>
  );
}
