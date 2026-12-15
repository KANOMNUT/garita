import { useId, useState } from "react";
import { AlertCircle, ChevronDown, ChevronRight, PackageX, ShieldOff } from "lucide-react";
import type { PresenceState } from "../../types/k8s";

// Pieces the service mesh pages share (v2.5.0, docs/ux/27-service-mesh-nav.md section 5). Presentation only: the
// rules (which kinds, which words, what counts as enrolled) live in utils/mesh.ts.

/** A focus ring of at least 3:1 in both themes (ui.md G6). */
export const FOCUS = "outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70";

/** Shown on the Overview and on every mesh page, in every state: discovery proves an API is served, nothing more. */
export const MESH_INTRO = "Garita reads which APIs this cluster serves. It can't tell whether a mesh control plane is running.";

export const SECTION_LABEL = "text-[10.5px] font-semibold tracking-[0.08em] uppercase text-mute";
export const CARD = "rounded-lg bg-card/70 ring-1 ring-edge";
export const BUTTON = `h-8 px-4 rounded-md bg-accent/15 ring-1 ring-accent/30 text-accent text-[12px] hover:bg-accent/25 ${FOCUS}`;
export const BUTTON_QUIET = `h-8 px-4 rounded-md bg-card/80 ring-1 ring-edge text-mute text-[12px] hover:text-ink ${FOCUS}`;

/**
 * The detection state as words plus a tint (never colour alone). "APIs found" is neutral blue, never the ok colour:
 * the ok colour would read as a verdict on the control plane, which discovery cannot give.
 */
export function StatusChip({ state, none = "Not installed" }: { state: PresenceState; none?: string }) {
  const cls = state === "installed"
    ? "bg-status-info/10 ring-status-info/30 text-ink"
    : state === "unknown" ? "bg-warn/10 ring-warn/30 text-ink" : "bg-surface-tint/4 ring-edge text-mute";
  const text = state === "installed" ? "APIs found" : state === "unknown" ? "Unknown" : none;
  return <span className={`inline-flex items-center px-2 py-0.5 rounded-md text-[11px] mono font-medium ring-1 shrink-0 ${cls}`}>{text}</span>;
}

/** A served API group and version, as a quiet chip. */
export function GroupChip({ children }: { children: string }) {
  return <span className="inline-flex items-center px-2 py-0.5 rounded-md text-[11px] mono bg-surface-tint/4 ring-1 ring-edge text-mute break-all">{children}</span>;
}

/** A native disclosure button: `aria-expanded`, chevron hidden from assistive tech. The caller renders the region it controls. */
export function Disclosure({ open, onToggle, controls, children, className = "" }: {
  open: boolean; onToggle: () => void; controls?: string; children: React.ReactNode; className?: string;
}) {
  return (
    <button
      type="button"
      aria-expanded={open}
      aria-controls={controls}
      onClick={onToggle}
      className={`inline-flex items-center gap-1.5 text-[11.5px] text-mute hover:text-ink rounded-sm ${FOCUS} ${className}`}
    >
      {open ? <ChevronDown size={12} aria-hidden /> : <ChevronRight size={12} aria-hidden />}
      {children}
    </button>
  );
}

/** Loading rows. The page's one polite status line says what is being checked; this block only holds the place. */
export function MeshSkeleton({ rows, height = "h-9" }: { rows: number; height?: string }) {
  return (
    // aria-busy belongs here, not on the page root: the root holds the polite status line, and a busy region may hold its announcements.
    <div className="flex flex-col gap-2" aria-hidden aria-busy>
      {Array.from({ length: rows }).map((_, i) => <div key={i} className={`${height} rounded-lg bg-surface-tint/4 motion-safe:animate-pulse`} />)}
    </div>
  );
}

/** A centred state card: an icon, one sentence, optional body and buttons. Never icon-only. */
export function StateCard({ icon, title, body, children, tone }: {
  icon: React.ReactNode; title: string; body?: React.ReactNode; children?: React.ReactNode; tone?: "error";
}) {
  return (
    <div role={tone === "error" ? "alert" : undefined} className={`${CARD} flex flex-col items-center gap-3 text-center px-6 py-12`}>
      <div className={tone === "error" ? "text-bad" : "text-mute"} aria-hidden>{icon}</div>
      <p className="text-[13px] text-ink">{title}</p>
      {body && <div className="text-[11.5px] text-mute max-w-lg whitespace-pre-wrap break-words flex flex-col gap-1.5">{body}</div>}
      {children && <div className="flex items-center gap-2 flex-wrap justify-center">{children}</div>}
    </div>
  );
}

/** The verbatim error of a failed check, as a quiet monospace line. */
export function Verbatim({ text }: { text: string }) {
  return <span className="mono text-[11px] text-mute whitespace-pre-wrap break-words">{text}</span>;
}

/** Discovery failed (for one mesh, or the whole query): never "Not installed". The message is verbatim, with Retry. */
export function CheckFailed({ title, message, onRetry }: { title: string; message: string; onRetry: () => void }) {
  return (
    <StateCard tone="error" icon={<AlertCircle size={32} />} title={title} body={message ? <Verbatim text={message} /> : undefined}>
      <button type="button" onClick={onRetry} className={BUTTON}>Retry</button>
    </StateCard>
  );
}

/** The API is not served: what was looked for, and the way to the CRDs page. */
export function NotInstalled({ title, body, children }: { title: string; body: React.ReactNode; children?: React.ReactNode }) {
  return <StateCard icon={<PackageX size={32} />} title={title} body={body}>{children}</StateCard>;
}

/** A read the account may not make: no Retry, because a 403 repeats. */
export function NoAccess({ title, body }: { title: string; body: string }) {
  return <StateCard icon={<ShieldOff size={32} />} title={title} body={body} />;
}

/** A card section with a heading, for the Namespaces and Mesh routes cards. */
export function CardSection({ title, children }: { title: string; children: React.ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className={`${CARD} p-3 flex flex-col gap-2`}>
      <h3 id={id} className={SECTION_LABEL}>{title}</h3>
      {children}
    </section>
  );
}

/** Open or closed state for a disclosure, with a stable region id. */
export function useDisclosure(initial = false): { open: boolean; toggle: () => void; id: string } {
  const [open, setOpen] = useState(initial);
  const id = useId();
  return { open, toggle: () => setOpen((v) => !v), id };
}
