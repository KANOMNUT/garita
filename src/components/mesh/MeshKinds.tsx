import type { CRD } from "../../types/k8s";
import type { MeshSection } from "../../utils/mesh";
import { FOCUS } from "./MeshParts";

/** One tab button. The open one is `aria-current` and does nothing on click (the panel tab-strip pattern, not an ARIA tablist). */
function Tab({ on, onClick, children }: { on: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-current={on ? "true" : undefined}
      onClick={() => { if (!on) onClick(); }}
      className={`h-7 px-2.5 rounded-md text-[12px] whitespace-nowrap ring-1 ${FOCUS} ${
        on ? "bg-surface-tint/8 text-ink ring-edge-strong" : "text-mute ring-edge hover:text-ink hover:bg-surface-tint/4"
      }`}
    >
      {children}
    </button>
  );
}

/**
 * The kind tabs of a mesh page, in two rows: the sections, then the kinds of the open section. There is no state of its own:
 * the open section is the one that holds `crd` and the open kind is `crd`. A section button picks its first kind. Both rows
 * wrap, because Istio can serve about 20 kinds and the list pane is about 490 px wide at 1280 px with the panel open.
 * The note under them is the open kind's (and the section's, for a mesh that has one).
 */
export function MeshKinds({ sections, crd, onPick }: {
  sections: MeshSection[];
  crd: CRD | null;
  onPick: (crd: CRD) => void;
}) {
  const open = sections.find((s) => s.rows.some((r) => r.crd.name === crd?.name));
  const row = open?.rows.find((r) => r.crd.name === crd?.name);
  const notes = [open?.note, row?.note].filter((n): n is string => !!n);
  return (
    <div className="flex flex-col gap-1.5">
      <div role="group" aria-label="Kind groups" className="flex flex-wrap gap-1">
        {sections.map((s) => (
          <Tab key={s.title} on={s === open} onClick={() => onPick(s.rows[0].crd)}>{s.title}</Tab>
        ))}
      </div>
      {open && (
        <div role="group" aria-label={`${open.title} kinds`} className="flex flex-wrap gap-1">
          {open.rows.map((r) => (
            <Tab key={r.crd.name} on={r.crd.name === crd?.name} onClick={() => onPick(r.crd)}>{r.label}</Tab>
          ))}
        </div>
      )}
      {notes.map((n) => <p key={n} className="text-[11.5px] text-mute">{n}</p>)}
    </div>
  );
}
