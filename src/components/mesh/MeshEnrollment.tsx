import { useMemo, useState } from "react";
import { useNamespaceRows } from "../../hooks/useResources";
import { enrollment, type EnrollmentMesh } from "../../utils/mesh";
import { isForbidden } from "../../utils/viewState";
import { BUTTON, CardSection, Disclosure, FOCUS, useDisclosure } from "./MeshParts";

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
 * Which namespaces are enrolled in a mesh, read from namespace labels (Istio) or the `linkerd.io/inject` annotation
 * (Linkerd). Labels only: Garita can't tell whether pods were actually injected. It reads the one namespaces query, so
 * it adds no request. Cilium has no per-namespace enrollment and shows a sentence instead (the page does that).
 */
export function MeshEnrollment({ context, mesh }: { context: string; mesh: EnrollmentMesh }) {
  const q = useNamespaceRows(context);
  const list = useDisclosure();
  const about = useDisclosure();
  const [all, setAll] = useState(false);
  const e = useMemo(() => (q.data ? enrollment(q.data, mesh) : null), [q.data, mesh]);
  const message = q.error ? ((q.error as any)?.message ?? String(q.error)) : "";

  let body: React.ReactNode;
  if (!e) {
    body = !q.isError ? (
      <p className="text-[12px] text-mute">Reading namespaces…</p>
    ) : isForbidden(message) ? (
      <div className="flex flex-col gap-1">
        <p className="text-[12px] text-ink">You don't have access to list namespaces.</p>
        <p className="text-[11.5px] text-mute">Enrollment is read from namespace labels and annotations.</p>
      </div>
    ) : (
      <div role="alert" className="flex flex-col items-start gap-2">
        <p className="text-[12px] text-ink">Couldn't load namespaces.</p>
        <p className="mono text-[11px] text-mute whitespace-pre-wrap break-words">{message}</p>
        <button type="button" onClick={() => void q.refetch()} className={BUTTON}>Retry</button>
      </div>
    );
  } else {
    const shown = all ? e.rows : e.rows.slice(0, SHOWN_ROWS);
    body = (
      <>
        <div className="flex items-center gap-3">
          <p className="flex-1 text-[12px] text-ink">
            {e.enrolled} of {e.total} {e.total === 1 ? "namespace carries" : "namespaces carry"} {COUNTED[mesh]}.
            {e.rows.length > e.enrolled && <span className="text-mute"> {LISTED_TOO[mesh]}</span>}
          </p>
          {e.rows.length > 0 && (
            <Disclosure open={list.open} onToggle={list.toggle} controls={list.id}>Show namespaces ({e.rows.length})</Disclosure>
          )}
        </div>
        {list.open && e.rows.length > 0 && (
          <div id={list.id} className="max-h-72 overflow-y-auto rounded-md ring-1 ring-edge">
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
        )}
        {mesh === "istio" && (
          <>
            <Disclosure open={about.open} onToggle={about.toggle} controls={about.id} className="self-start">About these labels</Disclosure>
            {about.open && (
              <p id={about.id} className="text-[11.5px] text-mute">
                Labels only. Garita can't tell whether pods were actually injected. On the AKS Istio add-on, <span className="mono">istio-injection=enabled</span> makes
                injection skip the namespace; the add-on uses <span className="mono">istio.io/rev</span>.
              </p>
            )}
          </>
        )}
      </>
    );
  }
  return <CardSection title="Namespaces">{body}</CardSection>;
}
