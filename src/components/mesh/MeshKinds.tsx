import type { CRD } from "../../types/k8s";
import type { MeshSection } from "../../utils/mesh";

/** Which kind is on screen, with its notes, above the list. Kinds are picked in the Sidebar. */
export function MeshKinds({ sections, crd }: {
  sections: MeshSection[];
  crd: CRD | null;
}) {
  for (const section of sections) {
    const row = section.rows.find((r) => r.crd.name === crd?.name);
    if (!row) continue;
    return (
      <div className="flex flex-col gap-1.5" aria-live="polite">
        <p className="text-[11.5px] text-mute">{section.title} · {row.label}</p>
        {[section.note, row.note].map((note) => note && <p key={note} className="text-[11.5px] text-mute">{note}</p>)}
      </div>
    );
  }
  return null;
}
