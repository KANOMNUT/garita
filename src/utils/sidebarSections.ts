// Foldable Sidebar sections (v2.6.0, docs/impl/service-mesh-tasks.md K2.6). Pure and React-free, so the node test
// environment covers them. The folded sections are remembered on this computer in localStorage["sidebar-folded"], a
// JSON array of section names; the pattern is `loadCrdGrouping` / `saveCrdGrouping` in `crds.ts`.

/** Every Sidebar section, in the order the Sidebar draws them. A name stored by another version that is not here is dropped. */
export const SIDEBAR_SECTIONS = [
  "Health", "Workloads", "Networking", "Service mesh", "Config & Storage", "Access Control", "Cluster", "Helm", "GitOps",
] as const;
export type SidebarSectionName = (typeof SIDEBAR_SECTIONS)[number];

const FOLDED_KEY = "sidebar-folded";

/**
 * The folded sections, in Sidebar order. A missing, corrupt or blocked store reads as [] (every section open: the first-run
 * state), and so does a value that is not an array; unknown names and repeats are dropped.
 */
export function loadFolded(): SidebarSectionName[] {
  try {
    const raw = localStorage.getItem(FOLDED_KEY);
    const stored: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(stored) ? SIDEBAR_SECTIONS.filter((n) => stored.includes(n)) : [];
  } catch {
    return [];
  }
}

/** Remembers the folded sections. A failed write is ignored: the choice still holds for the session (it lives in state). */
export function saveFolded(folded: readonly SidebarSectionName[]): void {
  try {
    localStorage.setItem(FOLDED_KEY, JSON.stringify(folded));
  } catch {
    // blocked or full: nothing to do
  }
}

/** `folded` with `name` folded when it was open, and open when it was folded. */
export function toggleFolded(folded: readonly SidebarSectionName[], name: SidebarSectionName): SidebarSectionName[] {
  return folded.includes(name) ? folded.filter((n) => n !== name) : [...folded, name];
}

/** "7 items", "1 item": what a folded section's header says after its name (the visible digits are `aria-hidden`). */
export function itemsText(count: number): string {
  return `${count} ${count === 1 ? "item" : "items"}`;
}
