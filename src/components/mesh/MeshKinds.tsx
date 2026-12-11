import { useId } from "react";
import { ArrowUpRight, ChevronRight } from "lucide-react";
import type { CRD } from "../../types/k8s";
import type { MeshKindRow, MeshSection } from "../../utils/mesh";
import { CARD, FOCUS, SECTION_LABEL } from "./MeshParts";

/**
 * One kind of a mesh page. A button across the row, so its name is its visible text: the label, the `group/version` the
 * list will read, and the scope. A Gateway API route row is a link to Networking → HTTPRoutes (Mesh routes) instead.
 * There is no disabled state: a kind the cluster does not serve has no row at all (docs/impl/service-mesh-tasks.md A.2).
 * `data-kind-key` is how Back finds the row again.
 */
function KindRow({ row, onOpenKind, onOpenRoutes }: {
  row: MeshKindRow;
  onOpenKind: (crd: CRD) => void;
  onOpenRoutes: () => void;
}) {
  const noteId = useId();
  return (
    <li>
      <button
        type="button"
        data-kind-key={row.crd.name}
        aria-describedby={row.note ? noteId : undefined}
        onClick={() => (row.link ? onOpenRoutes() : onOpenKind(row.crd))}
        className={`w-full h-8 px-3 flex items-center gap-3 text-left hover:bg-surface-tint/4 ${FOCUS} focus-visible:ring-inset`}
      >
        <span className="text-[12.5px] text-ink shrink-0">{row.label}</span>
        <span className="mono text-[11px] text-mute truncate flex-1 min-w-0" title={row.groupVersion}>{row.groupVersion}</span>
        <span className="text-[10.5px] text-mute shrink-0">{row.scope}</span>
        {row.link ? <ArrowUpRight size={13} aria-hidden className="text-mute shrink-0" /> : <ChevronRight size={13} aria-hidden className="text-mute shrink-0" />}
        {row.link && <span className="sr-only">, opens HTTPRoutes</span>}
      </button>
      {row.note && <p id={noteId} className="px-3 pb-1.5 text-[11px] text-mute">{row.note}</p>}
    </li>
  );
}

function KindSection({ section, onOpenKind, onOpenRoutes }: {
  section: MeshSection;
  onOpenKind: (crd: CRD) => void;
  onOpenRoutes: () => void;
}) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-1.5">
      <h3 id={id} className={SECTION_LABEL}>{section.title}</h3>
      <ul className={`${CARD} overflow-hidden divide-y divide-edge-raw/70`}>
        {section.rows.map((r) => <KindRow key={r.key} row={r} onOpenKind={onOpenKind} onOpenRoutes={onOpenRoutes} />)}
      </ul>
    </section>
  );
}

/** The kind sections of a page, or the sentence that nothing matches the TopBar filter. */
export function KindSections({ sections, search, onOpenKind, onOpenRoutes }: {
  sections: MeshSection[];
  search: string;
  onOpenKind: (crd: CRD) => void;
  onOpenRoutes: () => void;
}) {
  if (sections.length === 0) {
    return search.trim() ? <p className="text-[12px] text-mute px-1">No kinds match "{search}".</p> : null;
  }
  return (
    <>
      {sections.map((s) => <KindSection key={s.title} section={s} onOpenKind={onOpenKind} onOpenRoutes={onOpenRoutes} />)}
    </>
  );
}
