import { useMemo, useRef, useState } from "react";
import { FolderTree } from "lucide-react";
import { useNamespaceRows } from "../../hooks/useResources";
import { enrollment, type EnrollmentMesh } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { MetricCard } from "../ClusterOverview";
import { Popover } from "../Popover";
import { FOCUS } from "./MeshParts";

// Rows shown before "Show {n} more" (the Observability dialog's pattern); the table scrolls inside max-h-72.
const SHOWN_ROWS = 8;

const NOUN: Record<EnrollmentMesh, string> = { istio: "Istio enrollment labels", linkerd: "the linkerd.io/inject annotation" };
// What the summary counts, and what the list adds. The list also holds namespaces that turn injection off (and, for Linkerd, another
// value), so the sentence says what the count is and the second one says the list is wider.
const COUNTED: Record<EnrollmentMesh, string> = {
  istio: "a label that turns on Istio injection",
  linkerd: "the linkerd.io/inject annotation set to enabled or ingress",
};
const LISTED_TOO: Record<EnrollmentMesh, string> = {
  istio: "Namespaces with injection turned off are listed too.",
  linkerd: "Namespaces with injection turned off, or another value, are listed too.",
};

/**
 * The "Namespaces enrolled" card of a mesh page's summary strip: `{enrolled} / {total}` and a button that opens the list in a
 * popover spanning the strip (the strip is `relative`; the card itself is not, so the panel is not cut in a narrow pane).
 * Labels only: Garita can't tell whether pods were actually injected. It reads the one namespaces query, so it adds no
 * request. Cilium has no per-namespace enrollment and the page shows a sentence instead.
 */
export function MeshEnrollment({ context, mesh }: { context: string; mesh: EnrollmentMesh }) {
  const q = useNamespaceRows(context);
  const [open, setOpen] = useState(false);
  const [all, setAll] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const e = useMemo(() => (q.data ? enrollment(q.data, mesh) : null), [q.data, mesh]);
  const message = q.error ? ((q.error as any)?.message ?? String(q.error)) : "";

  if (!e) {
    return (
      <MetricCard
        icon={<FolderTree size={13} />}
        label="Namespaces enrolled"
        value="–"
        unit=""
        sub={!q.isError ? (
          <span className="text-mute">Reading namespaces…</span>
        ) : isForbidden(message) ? (
          <span className="text-mute">You don't have access to list namespaces.</span>
        ) : (
          <span role="alert" className="flex flex-col items-start gap-1 text-mute">
            <span>Couldn't load namespaces.</span>
            <button type="button" onClick={() => void q.refetch()} className={`rounded-sm text-accent hover:underline ${FOCUS}`}>Retry</button>
          </span>
        )}
      />
    );
  }
  const shown = all ? e.rows : e.rows.slice(0, SHOWN_ROWS);
  return (
    <>
      <MetricCard
        icon={<FolderTree size={13} />}
        label="Namespaces enrolled"
        value={String(e.enrolled)}
        unit={`/ ${e.total}`}
        sub={
          <span className="flex flex-col items-start gap-0.5 text-mute">
            <span>in all namespaces</span>
            {e.rows.length > 0 && (
              <button
                ref={triggerRef}
                type="button"
                aria-expanded={open}
                aria-haspopup="dialog"
                onClick={() => setOpen((v) => !v)}
                className={`rounded-sm text-accent hover:underline ${FOCUS}`}
              >
                Show namespaces ({e.rows.length})
              </button>
            )}
          </span>
        }
      />
      <Popover open={open && e.rows.length > 0} onClose={() => setOpen(false)} triggerRef={triggerRef} label="Namespaces with mesh enrollment marks" className="left-0 right-0 top-full mt-1 p-3 flex flex-col gap-2">
        <p className="text-[12px] text-ink">
          {e.enrolled} of {e.total} {e.total === 1 ? "namespace carries" : "namespaces carry"} {COUNTED[mesh]}.
          {e.rows.length > e.enrolled && <span className="text-mute"> {LISTED_TOO[mesh]}</span>}
        </p>
        <div className="max-h-72 overflow-y-auto rounded-md ring-1 ring-edge">
          <table className="w-full text-[12px]">
            <caption className="sr-only">Namespaces with {NOUN[mesh]}</caption>
            <thead>
              <tr className="text-left text-mute text-[10.5px] uppercase tracking-wider border-b border-edge">
                <th scope="col" className="px-3 py-1.5 font-medium">Namespace</th>
                <th scope="col" className="px-3 py-1.5 font-medium">{mesh === "istio" ? "Labels" : "Annotation"}</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => (
                <tr key={r.namespace} className="border-b border-edge-raw/70 last:border-b-0 align-top">
                  <th scope="row" className="px-3 py-1.5 text-left font-normal mono text-[11.5px] text-ink break-all">{r.namespace}</th>
                  <td className="px-3 py-1.5 mono text-[11px] text-mute break-all">
                    {r.items.join(", ")}
                    {r.state === "off" && <span className="ml-2 font-sans text-[10.5px] text-ink">Injection off</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!all && e.rows.length > SHOWN_ROWS && (
            <button type="button" onClick={() => setAll(true)} className={`w-full px-3 py-1.5 text-left text-[11.5px] text-mute hover:text-ink ${FOCUS}`}>
              Show {e.rows.length - SHOWN_ROWS} more
            </button>
          )}
        </div>
        {mesh === "istio" && (
          <p className="text-[11.5px] text-mute">
            About these labels: labels only, Garita can't tell whether pods were actually injected. On the AKS Istio add-on, <span className="mono">istio-injection=enabled</span> makes
            injection skip the namespace; the add-on uses <span className="mono">istio.io/rev</span>.
          </p>
        )}
      </Popover>
    </>
  );
}
