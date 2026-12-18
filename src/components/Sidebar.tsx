import { useMemo, useState, useEffect, useId, memo, Children, isValidElement } from "react";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { getVersion } from "@tauri-apps/api/app";
import markSvg from "../assets/garita-mark.svg?raw";
import {
  Boxes, Layers, Package, List, Clock, Briefcase,
  Network, Globe, FileCode, Lock, Database, Server, Activity,
  ChevronsUpDown, ChevronRight, TrendingUp, Puzzle,
  Shield, ShieldCheck, GitBranch, Anchor, ShieldAlert, FolderGit2, FolderTree,
  Waypoints, Split, Copy, Webhook, Camera, Settings, History, HeartPulse, Gauge, Search, Archive, FileWarning,
  LayoutGrid, Sailboat, Link2, Hexagon, Blocks,
} from "lucide-react";
import type { CRD, ResourceType } from "../types/k8s";
import { HEALTH_PAGES, MESH_PAGES, type HealthPage, type MeshKindsPage, type MeshPage } from "../utils/resourceQueryKey";
import { meshSections, meshSidebarWord } from "../utils/mesh";
import { SIDEBAR_SECTIONS, itemsText, loadFolded, saveFolded, toggleFolded, type SidebarSectionName } from "../utils/sidebarSections";
import { useClusterIdentity, CLUSTER_COLOR_CLASSES } from "../utils/clusterIdentity";
import { useAppUpdate, useMeshApis } from "../hooks/useResources";
import { noticeLabel } from "../utils/updateState";
import { ReadOnlyChip } from "./ReadOnlyBadge";
import { PRODUCT_NAME } from "../brand";

interface NavItemProps {
  icon: React.ReactNode;
  label: string;
  active: boolean;
  onClick: () => void;
  /** A short status word at the right (the service mesh rows: "Not installed"). It sits inside the button, so it is part of the accessible name. */
  trailing?: string | null;
}

const NavItem = memo(function NavItem({ icon, label, active, onClick, trailing }: NavItemProps) {
  return (
    <button
      onClick={onClick}
      aria-current={active ? "page" : undefined}
      className={`group flex items-center gap-2.5 mx-2 px-2 h-7 rounded-md text-[12.5px] transition-colors
        ${active
          ? "bg-accent/12 text-ink ring-1 ring-accent/25"
          : "text-mute hover:bg-surface-tint/4 hover:text-ink"
        }`}
    >
      <span className={active ? "text-accent" : "text-mute group-hover:text-ink"}>
        {icon}
      </span>
      <span className="flex-1 text-left truncate">{label}</span>
      {trailing && <span className="text-[10.5px] text-mute shrink-0 ml-2">{trailing}</span>}
    </button>
  );
});

/**
 * A foldable section (K2.6). The header is a button: `aria-expanded`, a chevron, the label, and when folded the item count
 * (the digits are `aria-hidden`, the words after the name are `sr-only`: "Networking, 7 items"). The count is the section's own
 * rows, never a written number and never the kind groups under a mesh row. A folded section still shows the row of the page
 * the user is on, so the palette and the command line can open a page in a folded section, and nothing unfolds by itself.
 */
const SidebarSection = memo(function SidebarSection({ label, open, onToggle, children }: {
  label: SidebarSectionName;
  open: boolean;
  onToggle: (label: SidebarSectionName) => void;
  children: React.ReactNode;
}) {
  const id = useId();
  const items = Children.toArray(children);
  const shown = open ? items : items.filter((c) => isValidElement<NavItemProps>(c) && c.props.active);
  const count = items.filter((c) => isValidElement(c) && c.type === NavItem).length;
  return (
    <div className="mt-4">
      <div className="px-2 mb-1.5">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => onToggle(label)}
          className="w-full px-1 h-7 flex items-center gap-2 rounded-sm text-left text-[10.5px] font-semibold tracking-[0.08em] uppercase text-mute hover:text-ink hover:bg-surface-tint/4 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
        >
          <span aria-hidden className="grid size-4 shrink-0 place-items-center rounded-sm bg-surface-tint/8 ring-1 ring-edge">
            <ChevronRight size={11} className={`transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          </span>
          <span className="flex-1">{label}</span>
          {!open && (
            <>
              <span aria-hidden className="mono text-[10.5px] font-normal tracking-normal">{count}</span>
              <span className="sr-only">, {itemsText(count)}</span>
            </>
          )}
        </button>
      </div>
      <div id={id} className="flex flex-col">{shown}</div>
    </div>
  );
});

interface SidebarProps {
  active: ResourceType;
  setActive: (v: ResourceType) => void;
  currentContext: string;
  onOpenSwitcher: () => void;
  /** F6: the gear in the footer opens Settings (a main view, not a resource). */
  onOpenSettings?: () => void;
  /** v2.1.0: the update notice opens Settings → Updates and focuses its primary action. */
  onOpenUpdates?: () => void;
  settingsActive?: boolean;
  /** #31: the Journal entry beside Settings. */
  onOpenJournal?: () => void;
  /** #32: "Who can…" under Access Control. */
  onOpenWhoCan?: () => void;
  whoCanActive?: boolean;
  journalActive?: boolean;
  /** HEALTH section: the active page (its own state, since `active` is a ResourceType) and the opener. No count badges. */
  healthActive?: HealthPage | null;
  onOpenHealth?: (page: HealthPage) => void;
  /** SERVICE MESH section (v2.5.0): the lit page (its own state, since `active` is a ResourceType) and the opener. Rendered when the host passes the opener. */
  meshActive?: MeshPage | null;
  onOpenMesh?: (page: MeshPage) => void;
  shownCrd?: CRD | null;
  onPickMeshKind?: (crd: CRD) => void;
}

export function Sidebar({
  active, setActive, currentContext, onOpenSwitcher,
  onOpenSettings, onOpenUpdates, settingsActive, onOpenJournal, journalActive, onOpenWhoCan, whoCanActive, healthActive, onOpenHealth, meshActive, onOpenMesh, shownCrd, onPickMeshKind,
}: SidebarProps) {
  const [appVersion, setAppVersion] = useState("");
  const upd = useAppUpdate();
  const notice = noticeLabel(upd.state, upd.dismissed);
  const noticeVersion = "version" in upd.state ? upd.state.version : null;
  const identity = useClusterIdentity(currentContext);
  // The one detection query behind the mesh rows' status words (cached 5 min, no interval, no useCRDs here).
  const mesh = useMeshApis(currentContext);
  // The folded sections: state read once from storage (a lazy initialiser, not an external store: parsing storage in a snapshot
  // would give a new array per call and re-render for ever). The click saves; no effect.
  const [folded, setFolded] = useState(loadFolded);
  const [meshGroupOpen, setMeshGroupOpen] = useState<Record<string, boolean>>({});
  const setFoldedAndSave = (next: SidebarSectionName[]) => { setFolded(next); saveFolded(next); };
  const toggle = (name: SidebarSectionName) => setFoldedAndSave(toggleFolded(folded, name));
  const isOpen = (name: SidebarSectionName) => !folded.includes(name);
  // "Collapse all" until every section the Sidebar draws is folded; a section it does not draw (no opener) cannot keep the label stuck.
  const drawn = SIDEBAR_SECTIONS.filter((n) => (n !== "Health" || !!onOpenHealth) && (n !== "Service mesh" || !!onOpenMesh));
  const anyOpen = drawn.some(isOpen);
  const meshKindSections = meshActive && meshActive !== "overview" && onPickMeshKind
    ? meshSections(meshActive as MeshKindsPage, mesh.data ?? [])
    : [];
  const renderMeshKindNavigation = (page: MeshKindsPage) => meshActive === page && meshKindSections.map((section) => {
    const key = `${page}:${section.title}`;
    const selected = section.rows.some((row) => row.crd.name === shownCrd?.name);
    const open = meshGroupOpen[key] ?? selected;
    const controlId = `mesh-kinds-${key.replace(/[^a-z0-9]+/gi, "-")}`;
    const visibleRows = open ? section.rows : section.rows.filter((row) => row.crd.name === shownCrd?.name);
    return (
      <div key={key} className="mt-1 ml-3 border-l border-edge pl-1">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={controlId}
          onClick={() => setMeshGroupOpen((current) => ({ ...current, [key]: !open }))}
          className="w-full h-7 px-2 flex items-center gap-2 rounded-sm text-left text-[11px] font-semibold text-mute hover:text-ink hover:bg-surface-tint/4 outline-hidden focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/70"
        >
          <ChevronRight size={12} aria-hidden className={`shrink-0 transition-transform motion-reduce:transition-none ${open ? "rotate-90" : ""}`} />
          <span className="truncate">{section.title}</span>
        </button>
        <div id={controlId} className="flex flex-col">
          {visibleRows.map((row) => (
            <NavItem key={row.crd.name} icon={<span className="block size-1.5 rounded-full bg-current" />} label={row.label} active={row.crd.name === shownCrd?.name}
              // Picking a kind closes the panel: the shown kind does nothing, or a second click would drop unsaved YAML.
              onClick={() => { if (row.crd.name !== shownCrd?.name) onPickMeshKind?.(row.crd); }} />
          ))}
        </div>
      </div>
    );
  });
  useEffect(() => { getVersion().then(setAppVersion).catch(() => {}); }, []);

  const initials = useMemo(() => {
    const parts = currentContext.split("-");
    return parts.slice(0, 2).map((p) => p[0]?.toUpperCase() ?? "").join("");
  }, [currentContext]);

  return (
    <aside className="w-[280px] shrink-0 bg-panel/80 border-r border-edge flex flex-col">
      {/* product mark */}
      <div
        className="h-[80px] pl-4 pr-3 flex items-end pb-4 gap-2 border-b border-edge cursor-default select-none"
        onMouseDown={(e) => {
          if (!(e.target as HTMLElement).closest("button, input, a")) {
            e.preventDefault();
            void getCurrentWindow().startDragging();
          }
        }}
        onDoubleClick={(e) => {
          if (!(e.target as HTMLElement).closest("button, input, a")) {
            void getCurrentWindow().toggleMaximize();
          }
        }}
      >
        <div className="flex-1" />
        <span aria-hidden className="pointer-events-none shrink-0 w-[19px] h-[22px] text-ink [&>svg]:w-full [&>svg]:h-full" dangerouslySetInnerHTML={{ __html: markSvg }} />
        <span title={PRODUCT_NAME} className="min-w-0 truncate text-[16px] font-semibold tracking-tight pointer-events-none">{PRODUCT_NAME}</span>
        {appVersion && (
          <span className="mono text-[12px] text-dim pointer-events-none">v{appVersion}</span>
        )}
      </div>

      {/* v2.1.0 update notice (docs/ux/05 §9.5): its own row, outside the drag region above. Calm: no ring, badge or pulse. */}
      {notice && (
        <div className="mx-2 mt-2 flex items-center gap-1 text-[11.5px]">
          <button
            type="button" onClick={onOpenUpdates}
            className="flex-1 min-w-0 h-6 px-2 rounded-sm text-left truncate text-mute hover:text-ink focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            <span aria-hidden className="text-status-progress mr-1.5">↻</span>{notice}
          </button>
          {upd.state.s !== "ready" && noticeVersion && (
            <button
              type="button" onClick={() => upd.dismiss(noticeVersion)} aria-label={`Dismiss update notice for ${noticeVersion}`}
              className="shrink-0 h-6 w-6 rounded-sm text-mute hover:text-ink focus-visible:outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70"
            >
              <span aria-hidden>✕</span>
            </button>
          )}
        </div>
      )}

      {/* context switcher */}
      <button
        onClick={onOpenSwitcher}
        className="mx-2 mt-2 group flex items-center gap-2.5 px-2.5 h-[42px] rounded-lg bg-card/70 ring-1 ring-edge hover:ring-edge2 transition"
      >
        <span className={`h-7 w-7 rounded-md ring-1 flex items-center justify-center text-[10px] font-bold mono ${
          currentContext ? `${CLUSTER_COLOR_CLASSES[identity.color].chipBg} ${CLUSTER_COLOR_CLASSES[identity.color].chipRing} ${CLUSTER_COLOR_CLASSES[identity.color].text}` : "bg-linear-to-br from-accent/30 to-purple/20 ring-accent/30 text-accent"
        }`}>
          {initials || "K8"}
        </span>
        <span className="flex-1 text-left min-w-0">
          <span className="block text-[12px] font-medium leading-tight truncate">
            {currentContext || "No context"}
          </span>
          <span className="block text-[10.5px] text-dim mono truncate">
            {identity.readOnly && currentContext ? <ReadOnlyChip className="px-1! py-0! ring-0! bg-transparent!" /> : currentContext ? "kubeconfig" : "—"}
          </span>
        </span>
        <ChevronsUpDown size={14} className="text-mute" />
      </button>

      <div className="flex-1 overflow-y-auto pb-3">
        <div className="px-3 pt-2 flex justify-end">
          <button
            type="button"
            onClick={() => setFoldedAndSave(anyOpen ? [...SIDEBAR_SECTIONS] : [])}
            aria-label={anyOpen ? "Collapse all sections" : "Expand all sections"}
            className="h-6 px-1.5 rounded-sm text-[10.5px] text-mute hover:text-ink outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70"
          >
            {anyOpen ? "Collapse all" : "Expand all"}
          </button>
        </div>
        {onOpenHealth && (
          <SidebarSection label="Health" open={isOpen("Health")} onToggle={toggle}>
            <NavItem icon={<HeartPulse size={15} />} label={HEALTH_PAGES.problems.label} active={healthActive === "problems"} onClick={() => onOpenHealth("problems")} />
            <NavItem icon={<Gauge size={15} />} label={HEALTH_PAGES.capacity.label} active={healthActive === "capacity"} onClick={() => onOpenHealth("capacity")} />
            <NavItem icon={<Archive size={15} />} label={HEALTH_PAGES.unused.label} active={healthActive === "unused"} onClick={() => onOpenHealth("unused")} />
            <NavItem icon={<FileWarning size={15} />} label={HEALTH_PAGES.deprecations.label} active={healthActive === "deprecations"} onClick={() => onOpenHealth("deprecations")} />
            <NavItem icon={<Network size={15} />} label={HEALTH_PAGES.map.label} active={healthActive === "map"} onClick={() => onOpenHealth("map")} />
          </SidebarSection>
        )}

        <SidebarSection label="Workloads" open={isOpen("Workloads")} onToggle={toggle}>
          <NavItem icon={<Boxes size={15} />}      label="Pods"                active={active === "pods"}   onClick={() => setActive("pods")} />
          <NavItem icon={<Layers size={15} />}     label="Deployments"         active={active === "deploy"} onClick={() => setActive("deploy")} />
          <NavItem icon={<Package size={15} />}    label="StatefulSets"        active={active === "sts"}    onClick={() => setActive("sts")} />
          <NavItem icon={<List size={15} />}       label="DaemonSets"          active={active === "ds"}     onClick={() => setActive("ds")} />
          <NavItem icon={<Briefcase size={15} />}  label="Jobs"                active={active === "jobs"}   onClick={() => setActive("jobs")} />
          <NavItem icon={<Clock size={15} />}      label="CronJobs"            active={active === "cron"}   onClick={() => setActive("cron")} />
          <NavItem icon={<TrendingUp size={15} />} label="HPAs"                active={active === "hpa"}    onClick={() => setActive("hpa")} />
          <NavItem icon={<ShieldAlert size={15} />}label="PodDisruptionBudgets"active={active === "pdb"}    onClick={() => setActive("pdb")} />
          <NavItem icon={<Copy size={15} />}       label="ReplicaSets"         active={active === "rs"}     onClick={() => setActive("rs")} />
        </SidebarSection>

        <SidebarSection label="Networking" open={isOpen("Networking")} onToggle={toggle}>
          <NavItem icon={<Network size={15} />}  label="Services"         active={active === "svc"}       onClick={() => setActive("svc")} />
          <NavItem icon={<Globe size={15} />}    label="Ingresses"        active={active === "ing"}       onClick={() => setActive("ing")} />
          <NavItem icon={<Shield size={15} />}   label="Network Policies" active={active === "netpol"}    onClick={() => setActive("netpol")} />
          <NavItem icon={<Globe size={15} />}    label="Gateways"         active={active === "gw"}        onClick={() => setActive("gw")} />
          <NavItem icon={<Globe size={15} />}    label="HTTPRoutes"       active={active === "httproute"} onClick={() => setActive("httproute")} />
          <NavItem icon={<Waypoints size={15} />}label="Endpoints"        active={active === "ep"}        onClick={() => setActive("ep")} />
          <NavItem icon={<Split size={15} />}    label="EndpointSlices"   active={active === "eps"}       onClick={() => setActive("eps")} />
        </SidebarSection>

        {onOpenMesh && (
          <SidebarSection label="Service mesh" open={isOpen("Service mesh")} onToggle={toggle}>
            <NavItem icon={<LayoutGrid size={15} />} label={MESH_PAGES.overview.label} active={meshActive === "overview"} onClick={() => onOpenMesh("overview")} />
            <NavItem icon={<Sailboat size={15} />}   label={MESH_PAGES.istio.label}   active={meshActive === "istio"}   onClick={() => onOpenMesh("istio")}   trailing={meshSidebarWord("istio", mesh.data, mesh.isError)} />
            {renderMeshKindNavigation("istio")}
            <NavItem icon={<Link2 size={15} />}      label={MESH_PAGES.linkerd.label} active={meshActive === "linkerd"} onClick={() => onOpenMesh("linkerd")} trailing={meshSidebarWord("linkerd", mesh.data, mesh.isError)} />
            {renderMeshKindNavigation("linkerd")}
            <NavItem icon={<Hexagon size={15} />}    label={MESH_PAGES.cilium.label}  active={meshActive === "cilium"}  onClick={() => onOpenMesh("cilium")}  trailing={meshSidebarWord("cilium", mesh.data, mesh.isError)} />
            {renderMeshKindNavigation("cilium")}
            <NavItem icon={<Blocks size={15} />}     label={MESH_PAGES.other.label}   active={meshActive === "other"}   onClick={() => onOpenMesh("other")}   trailing={meshSidebarWord("other", mesh.data, mesh.isError)} />
            {renderMeshKindNavigation("other")}
          </SidebarSection>
        )}

        <SidebarSection label="Config & Storage" open={isOpen("Config & Storage")} onToggle={toggle}>
          <NavItem icon={<FileCode size={15} />}    label="ConfigMaps"      active={active === "cm"}   onClick={() => setActive("cm")} />
          <NavItem icon={<Lock size={15} />}        label="Secrets"         active={active === "sec"}  onClick={() => setActive("sec")} />
          <NavItem icon={<Database size={15} />}    label="PVCs"            active={active === "pvc"}  onClick={() => setActive("pvc")} />
          <NavItem icon={<Database size={15} />}    label="PVs"             active={active === "pv"}   onClick={() => setActive("pv")} />
          <NavItem icon={<Database size={15} />}    label="Storage Classes" active={active === "sc"}   onClick={() => setActive("sc")} />
          <NavItem icon={<ShieldCheck size={15} />} label="Certificates"    active={active === "cert"} onClick={() => setActive("cert")} />
          <NavItem icon={<Database size={15} />}    label="Resource Quotas" active={active === "rq"}   onClick={() => setActive("rq")} />
          <NavItem icon={<Database size={15} />}    label="Limit Ranges"    active={active === "lr"}   onClick={() => setActive("lr")} />
          <NavItem icon={<Camera size={15} />}      label="Volume Snapshots" active={active === "vs"}  onClick={() => setActive("vs")} />
        </SidebarSection>

        <SidebarSection label="Access Control" open={isOpen("Access Control")} onToggle={toggle}>
          <NavItem icon={<ShieldCheck size={15} />} label="Service Accounts"     active={active === "sa"}         onClick={() => setActive("sa")} />
          <NavItem icon={<Lock size={15} />}        label="Roles"                active={active === "roles"}      onClick={() => setActive("roles")} />
          <NavItem icon={<Lock size={15} />}        label="Cluster Roles"        active={active === "croles"}     onClick={() => setActive("croles")} />
          <NavItem icon={<GitBranch size={15} />}   label="Role Bindings"        active={active === "rbindings"}  onClick={() => setActive("rbindings")} />
          <NavItem icon={<GitBranch size={15} />}   label="Cluster Role Bindings"active={active === "crbindings"} onClick={() => setActive("crbindings")} />
          {onOpenWhoCan && <NavItem icon={<Search size={15} />} label="Who can…" active={!!whoCanActive} onClick={onOpenWhoCan} />}
        </SidebarSection>

        <SidebarSection label="Cluster" open={isOpen("Cluster")} onToggle={toggle}>
          <NavItem icon={<FolderTree size={15} />} label="Namespaces"     active={active === "ns"}     onClick={() => setActive("ns")} />
          <NavItem icon={<Server size={15} />}   label="Nodes"            active={active === "nodes"}  onClick={() => setActive("nodes")} />
          <NavItem icon={<Activity size={15} />} label="Events"           active={active === "events"} onClick={() => setActive("events")} />
          <NavItem icon={<Puzzle size={15} />}   label="CRDs"             active={active === "crd" || (active === "crd-instances" && !meshActive)} onClick={() => setActive("crd")} />
          <NavItem icon={<List size={15} />}     label="Priority Classes" active={active === "pc"}     onClick={() => setActive("pc")} />
          <NavItem icon={<Webhook size={15} />}  label="Mutating Webhooks"   active={active === "mwc"} onClick={() => setActive("mwc")} />
          <NavItem icon={<Webhook size={15} />}  label="Validating Webhooks" active={active === "vwc"} onClick={() => setActive("vwc")} />
        </SidebarSection>

        <SidebarSection label="Helm" open={isOpen("Helm")} onToggle={toggle}>
          <NavItem icon={<Anchor size={15} />} label="Releases" active={active === "helm"} onClick={() => setActive("helm")} />
        </SidebarSection>

        <SidebarSection label="GitOps" open={isOpen("GitOps")} onToggle={toggle}>
          <NavItem icon={<GitBranch size={15} />} label="ArgoCD Apps"         active={active === "argocd"}       onClick={() => setActive("argocd")} />
          <NavItem icon={<Boxes size={15} />}     label="ApplicationSets"     active={active === "argo-appsets"} onClick={() => setActive("argo-appsets")} />
          <NavItem icon={<FolderGit2 size={15} />}label="Projects"            active={active === "argo-projects"}onClick={() => setActive("argo-projects")} />
          <NavItem icon={<GitBranch size={15} />} label="Repositories"        active={active === "argo-repos"}   onClick={() => setActive("argo-repos")} />
          <NavItem icon={<GitBranch size={15} />} label="Flux Kustomizations" active={active === "flux-ks"}      onClick={() => setActive("flux-ks")} />
          <NavItem icon={<GitBranch size={15} />} label="Flux HelmReleases"   active={active === "flux-hr"}      onClick={() => setActive("flux-hr")} />
        </SidebarSection>

      </div>

      {/* footer: always visible, below the scrolling nav */}
      <div className="shrink-0 border-t border-edge px-2 py-2 flex items-center">
        <button
          type="button"
          onClick={onOpenSettings}
          aria-label="Settings"
          aria-current={settingsActive ? "page" : undefined}
          title="Settings (⌘,)"
          className={`flex items-center gap-2 h-7 px-2 rounded-md text-[12.5px] transition-colors ${settingsActive ? "bg-accent/12 text-ink ring-1 ring-accent/25" : "text-mute hover:bg-surface-tint/4 hover:text-ink"}`}
        >
          <Settings size={14} /> Settings
        </button>
        {onOpenJournal && (
          <button
            type="button"
            onClick={onOpenJournal}
            aria-current={journalActive ? "page" : undefined}
            title="Journal: actions performed from this app"
            className={`flex items-center gap-2 h-7 px-2 rounded-md text-[12.5px] transition-colors ${journalActive ? "bg-accent/12 text-ink ring-1 ring-accent/25" : "text-mute hover:bg-surface-tint/4 hover:text-ink"}`}
          >
            <History size={14} /> Journal
          </button>
        )}
      </div>
    </aside>
  );
}
