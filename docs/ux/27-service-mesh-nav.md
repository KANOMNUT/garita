# 27. Service mesh: Sidebar section, pages, navigation and guided forms

**Status:** DRAFT for T3 (tech-lead) to fold into `docs/impl/service-mesh-tasks.md` and freeze. **Author:** senior UX specialist (task U1). **Date:** 2026-12-10.
**Inputs:** `docs/impl/service-mesh-tasks.md` sections 0 to 4 (the brief), `docs/claude/ui.md`, `docs/claude/writes.md`, and the code the brief names (`Sidebar.tsx`, `App.tsx`, `ResourceViews.tsx` `CRDInstanceView`, `ViewState.tsx`, `viewState.ts`, `crds.ts`, `TopBar.tsx`, `ResourceCreator.tsx`, `create/forms/networking.tsx`, `edit/registry.ts`).

**User answers, all resolved (2026-12-10).** The brief's section 8 questions are closed; this document carries no open question.

**Navigation update (2026-12-16):** Implement option 2 from `docs/ux/service-mesh-page-options.html`. On a mesh kind page, discovered kinds now appear in the Service mesh Sidebar under their existing `meshSections` groups. Each group folds independently; the group containing the shown kind opens by default, and a folded group keeps its active kind visible. This replaces the earlier decision to omit per-kind Sidebar rows and the in-page kind tabs. The mesh pages, CRD list, selection origin, and detail panel contracts remain in force.

**Overview detail pane (2026-12-16, `docs/plan-service-mesh-overview-detail-pane.md`).** Selecting Istio, Linkerd, Cilium or Other meshes opens a resizable detail pane beside the Overview. The selected row stays visibly selected and exposes `aria-current`, `aria-expanded` and `aria-controls`. The pane uses cached `MeshApis` plus `meshSections` only: API state, marker group and kind, discovered API groups and versions, and grouped resource kinds with discovered scope and version. Each kind's **View objects** action opens the existing mesh page and kind list; the existing object flow still opens `CustomResourcePanel`. **Open {mesh} page** opens the mesh page without selecting a kind. The **Mesh routes** row keeps direct navigation to filtered HTTPRoutes. Close and Escape restore focus to the row that opened the pane. Leaving Overview or changing context clears selection. This first slice has no object counts or resource summaries, performs no per-kind requests, and renders no object YAML or specs.

**Object configuration summary follow-up (2026-12-16).** In the existing `CustomResourcePanel` object's Overview tab, show concise, backend-built configuration fields for supported group/version/kind combinations: Istio `VirtualService`, `DestinationRule`, `Gateway`, `AuthorizationPolicy` and `PeerAuthentication`, plus Gateway API `Gateway` and `HTTPRoute`. This is separate from the inventory-only mesh Overview pane above. The summary uses an allowlist; unknown kinds and versions stay metadata-only. It never sends the full spec, and labels values as saved configuration rather than live traffic or effective policy.

| ID | Answer | Where it lands here |
|---|---|---|
| RESOLVED Q1 | App Mesh, OpenShift Service Mesh 2.x and Open Service Mesh are cut. No row, no note. Their APIs stay reachable on the CRDs page. | "Other meshes" lists Consul, Kuma / Kong Mesh and AWS Lattice only (section 6.5). |
| RESOLVED Q2 | "Help to add edit form cover a part of service mesh." Yes: an HTTPRoute edit form, scoped to the mesh part. Everything else stays YAML. | Section 9.4. The `writes.md` skip "HTTPRoute has no edit form" is **reopened for this scope only**; T3 freezes the scope. |
| RESOLVED Q3 | AuthorizationPolicy forms are P2b; YAML only until then. | Section 9.6 (one short note). P2 has four create forms and four edit forms. |
| RESOLVED Q4 | Accepted: the known-mesh table under Service mesh; a mesh that is not in the table is reached through the CRDs page. | Section 6.1 and 6.5. No variant for a user-defined API group. |

---

## 1. The design in one page

**Minimal version.** One new Sidebar section, two page types, one navigation flag.

1. Sidebar section **Service mesh** after Networking: **Overview**, **Istio**, **Linkerd**, **Cilium**, **Other meshes**. All five rows are always enabled. A mesh that is absent shows a short status word at the right of its row, and its page says why.
2. The Overview and the five pages are **one app view**, `mainView === "mesh"` plus a `meshPage` value, built like the Health pages. They are not `ResourceType` members.
3. Opening a kind from a mesh page reuses the v2.4.1 objects list (`crd-instances`) and the custom resource panel unchanged, with one new piece of state, the **origin** (`crdOrigin`), that decides which Sidebar row is lit and where Back goes.
4. P1 adds no write path. P2 adds four create forms and four edit forms, and the narrow HTTPRoute edit form.

**What the minimal version skips** (each named so nobody assumes it): object counts per kind; a namespace picker on mesh pages; traffic metrics, a control-plane health card and a sidecar badge per pod (the brief's skips stand); a per-mesh filter of routes unless T3 ships `controllerName`; GRPCRoute as a Networking kind; AuthorizationPolicy forms (P2b); cross-namespace parent Services in the HTTPRoute form; a user-defined API group; a per-mesh palette entry for each kind. The 2026-12-16 navigation update above supersedes the earlier exclusion of Sidebar kind rows.

---

## 2. Findings by priority

### Critical

**C1. The objects list lies about where it came from (Nielsen 1, visibility of status; 3, user control).** Today `crd-instances` lights the CRDs row (`active === "crd" || active === "crd-instances"`) and its button says **All CRDs**. Reached from the Istio page, the user would see the CRDs row lit and a Back that leaves the mesh. Fix: the origin flag (section 4). Exactly one Sidebar row is lit at any time.

**C2. An absent mesh must not be a dead end or a hover-only message (Nielsen 1 and 9; WCAG 2.1.1, 4.1.2).** A visibly disabled row has no page, so its reason lives in a tooltip, the same trap as the v2.4.0 namespace trash. Decision: absent rows stay **enabled**, show a status word in the row (visible text, so it is also in the accessible name), and open a page that says what was looked for (section 3.3). This is an override of the brief's option (b); the reason is in section 13.

**C3. Name collisions can make a user delete the wrong object (Nielsen 2, match with the real world; 5, error prevention).** Istio's `Gateway` is not the Gateway API `Gateway` in Networking, and Linkerd has two `HTTPRoute` kinds. A delete confirm that reads "Delete Gateway foo" is ambiguous. Fix: one display-label helper used in every place a kind name appears (section 8.3).

**C4. "Found" must never read as "running" (Nielsen 2, plus the repo's copy rule).** Discovery proves an API is served. AKS keeps the Istio CRDs after the add-on is disabled; every Cilium CNI cluster serves `cilium.io`. Fix: the permanent line "Garita can't tell whether a control plane is running." on the Overview and each mesh page, status chips that are neutral blue and say "APIs found" (never green), and the Cilium caveat (section 6.4).

**C5. Guided edit that rewrites a whole list must say so (Nielsen 5, trust).** `spec.http`, `spec.rules` and `spec.subsets` are arrays; RFC 7386 replaces them whole. The form clones the live array and changes only its own fields, and the form says that unmodelled fields are kept, and the diff shows the whole array (section 9.1).

### Significant

**S1. Five rows on a cluster with no mesh are noise.** Accepted cost, with a mitigation: three rows (Istio, Linkerd, Cilium) show a quiet "Not installed" word, so the user sees at a glance there is nothing there, and the section is one heading plus five 28 px rows. The one-row alternative was rejected (section 3.2). Cost to name: the Sidebar now mounts the detection query on every cluster at startup (5 min `staleTime`, no interval).

**S2. Mesh pages are not scoped by the namespace picker.** Nothing on them depends on it (kinds are cluster-wide facts; enrollment is cluster-wide). The picker is hidden on the Overview and the five pages, as on Node capacity. It returns, with its previous value, on the objects list.

**S3. Today's New on an objects list is a trap (pre-existing, found while checking the creator).** `ResourceCreator` is keyed by the active `ResourceType`. For `crd-instances` there is no template and no form, so New opens a blank YAML editor, and its save goes through `create_resource_from_yaml`, which builds the plural with `kind_to_plural` (the brief's finding 1: `AuthorizationPolicy` becomes `authorizationpolicys`). This design does not fix that; it routes the mesh kinds that have forms around it (section 9.2) and asks T3 to decide what New does on a custom resource list without a form (section 12, T3-8).

**S4. The HTTPRoutes view needs a way to show only mesh routes.** A route list that mixes ingress and mesh routes hides the pattern (section 7).

**S5. `NavItem` has no `aria-current`.** Settings and Journal set it; Sidebar rows do not, so a screen reader cannot tell which row is the current page. Add `aria-current="page"` to the active `NavItem` (all rows, one line). Polish for old rows, required for the new ones.

### Polish

- P-a. Show the live share beside each backend weight ("about 90 %").
- P-b. Warn that renaming a DestinationRule subset leaves VirtualServices that name it behind.
- P-c. Back restores focus to the kind row that opened the list.
- P-d. Palette entries for the five pages.

---

## 3. Sidebar

### 3.1 Shape (final)

```
NETWORKING
  Services  Ingresses  Network Policies  Gateways  HTTPRoutes  Endpoints  EndpointSlices

SERVICE MESH                              (heading: 10 px uppercase, text-dim, the documented exception)
  [grid]    Overview
  [sail]    Istio                         Not installed        <- trailing word, only when the state is not "found"
  [link]    Linkerd                       Not installed
  [hex]     Cilium
  [blocks]  Other meshes                  None found

CONFIG & STORAGE
```

- Placement: after Networking, before Config & Storage (default of the brief; mesh work is adjacent to Services, Gateways and HTTPRoutes).
- Rows, labels and icons (`lucide-react` ^1.50; verify each name exports, fall back to `Network`): Overview `LayoutGrid`, Istio `Sailboat`, Linkerd `Link2`, Cilium `Hexagon`, Other meshes `Blocks`. Icon size 15, as every row.
- **GAMMA has no row.** Mesh routes live in Networking → HTTPRoutes; the Overview has a row that jumps there.
- The section is rendered when the host passes `onOpenMesh`, like Health (`onOpenHealth &&`).
- The `NavItem` gains two optional props: `trailing?: string` and `aria-current` on the active row.

### 3.2 Why a section, not one row

| | Section of five rows (chosen) | One "Service mesh" row with a page tab per mesh |
|---|---|---|
| Clicks to a mesh's kinds | 2 (row, kind) | 3 (row, tab, kind), unless the last tab is remembered |
| Sidebar says which mesh is open | yes, the row is lit | no, one row for all |
| Cost on a cluster with no mesh | 5 rows (140 px) | 1 row (28 px) |
| Matches the user's words ("new menu in the left sidebar") | yes | partly |
| Reverses v2.4.1 | no: the rows are fixed and curated (brief 2.1 rules 1 to 3 kept) | no |

The section wins on access and on "which mesh am I in". The 112 px of extra rows is accepted; the status word is what makes the empty case cheap to read.

### 3.3 Row states (text is part of the accessible name)

| Detection state | Trailing text | Row behaviour |
|---|---|---|
| Loading (no data yet) | none | Enabled. Neither state shown, so nothing flashes. |
| APIs found | none | Enabled. |
| Not installed (marker not served) | `Not installed` (Other meshes: `None found`) | Enabled. Opens the page, which says what was looked for. |
| Unknown (discovery failed for that mesh, or the whole query failed) | `Unknown` | Enabled. Opens the page with the verbatim message and Retry. |

- Trailing text: `text-[10.5px] text-mute shrink-0 ml-2`; the label keeps `flex-1 truncate`. At 280 px the longest pairing ("Other meshes" + "None found") fits with room.
- The text sits inside the button, so a screen reader reads "Istio, Not installed". WCAG 2.5.3 holds: the visible text is the name.
- **The `aria-disabled` rules of the brief (4.4, 4.10) apply to option (b) only.** These rows are not disabled, so there is no disabled-row requirement to meet. The disabled controls in this design are the kind rows, form buttons and write controls (section 11).
- **Accepted inconsistency.** The Gateways, ArgoCD and Flux rows have no trailing text; their pages show the not-installed card. Giving those rows the same word is a later, separate change.
- **Cost to name:** the Sidebar mounts `useMeshApis` on every cluster. Cache like `useApiPresence`: `staleTime` 5 min, no `refetchInterval`, refreshed by TopBar refresh and by a context switch. No `useCRDs` in the Sidebar.

### 3.4 Keyboard and palette

- Tab order is Sidebar order; Enter or Space activates; there is no roving key handler (as today).
- Palette (`CommandPalette.tsx`, section "Service mesh"): "Service mesh: Overview", "Service mesh: Istio", "Service mesh: Linkerd", "Service mesh: Cilium", "Service mesh: Other meshes". Keywords: `istio linkerd cilium envoy sidecar gamma consul kuma mesh`. They stay enabled in every state. No per-kind entries.

---

## 4. Navigation (brief 4.5)

### 4.1 The answer

The objects list stays one view, `activeResource === "crd-instances"`, with `crdTarget` as today. App state gains **`crdOrigin: MeshPage | null`**, the page the user came from. It is **set before** `activeResource` changes, exactly like `crdTarget` (the existing effect only keeps it).

| Question | Origin = a mesh page | Origin = null (CRDs page or CRD panel "Show instances") |
|---|---|---|
| Sidebar row lit | that mesh's row (Istio, Linkerd, Cilium, Other meshes). The CRDs row is **not** lit. | CRDs row (unchanged) |
| Back control text | the page name: `Istio`, `Linkerd`, `Cilium`, `Other meshes` (with the `ArrowLeft` icon, same style as **All CRDs**) | `All CRDs` (unchanged) |
| Back control accessible name | `Back to Istio` (contains the visible text, WCAG 2.5.3) | `All CRDs` (unchanged) |
| Back goes to | `mainView = "mesh"`, `meshPage = origin`, origin cleared on arrival | `activeResource = "crd"` (unchanged) |
| TopBar breadcrumb | `{context} / {namespace} / virtualservices` (the kind's lowercase plural, as every resource view) | `custom resources` (unchanged; this design does not touch it) |
| Namespace picker | `viewHidesNamespacePicker("crd-instances", namespaced)` unchanged | unchanged |
| Search placeholder | unchanged ("Search resources, names, labels…") | unchanged |
| Saved-search key | `crd-instances:<crd name>`, **shared by both origins on purpose** (same objects, same filter) | same |
| Panel | `CustomResourcePanel` unchanged | unchanged |
| Context switch | `crdTarget`, selection and delete target clear (today); **origin is kept**, so the no-target fallback names the mesh page | origin is null |

Where the Sidebar highlight is computed: `App.tsx` passes `meshActive={mainView === "mesh" ? meshPage : (mainView === "resources" && activeResource === "crd-instances" ? crdOrigin : null)}` and the CRDs row uses `active === "crd" || (active === "crd-instances" && !crdOrigin)`. **Exactly one row is lit.**

### 4.2 Wireframe: the objects list from a mesh page

```
 SERVICE MESH
   Overview
 > Istio            <- lit
   Linkerd  ...                 [ctx] / [all namespaces v] / virtualservices          [refresh] [search] [New]

 Istio VirtualService   [12 total]   networking.istio.io/v1   [< Istio]        [New VirtualService]  [cols]
 +---------------------------------------------------------------------------------------------------+
 | Name              Namespace     Hosts (if printer columns)        Age                       [bin] |
 | reviews           shop          reviews                           3d                        [bin] |
```

- The title uses the display label ("Istio VirtualService" only where the label override applies; for `VirtualService` it is just `VirtualService`). Count chip, `group/version` (mono, truncates) and the Back button keep the existing classes. The Back button keeps `whitespace-nowrap` and `focus-visible:ring-2 focus-visible:ring-accent/70`.
- `New {Kind}` appears only for the P2 kinds (section 9.2).

### 4.3 Fallback when the target is gone (after a context switch)

Today: "Pick a CRD on the CRDs page to see its objects." plus **Open CRDs**. With an origin:

- Copy: `Pick a kind on the {Istio} page to see its objects.` Button: `Open {Istio}` (same classes as **Open CRDs**). For Other meshes: `Pick a kind on the Other meshes page to see its objects.` / `Open Other meshes`.
- With origin null the existing copy stays.

### 4.4 Entry and exit rules (each is an acceptance check in section 14)

1. `openCrdInstances` (CRDs page Instances, CRD panel Show instances) sets `crdOrigin = null`.
2. A new `openMeshKind(page, crd)` sets `crdTarget`, then `crdOrigin = page`, then `setActiveResource("crd-instances")`.
3. `crdOrigin` clears when `activeResource` leaves `crd-instances` (the same effect that clears `crdTarget`, `App.tsx` near line 337) and when the user arrives on a mesh page by Back.
4. The Sidebar must not light CRDs on `crd-instances` with an origin (above).
5. `handleRefresh` returns early for any `mainView` other than resources today. It needs a `mesh` branch: invalidate `["mesh-apis", ctx]`, the namespaces key (enrollment), and the HTTPRoutes key (mesh route count). `activeQueryKey` needs the matching `mesh` branch (`["mesh-apis", ctx]`), or the Refresh spinner does nothing on mesh pages.
6. `setActiveResource` already resets `mainView` to `resources`; the mesh Sidebar rows call a new `openMesh(page)` that clears the search, sets `meshPage`, sets `mainView = "mesh"` and clears `crdOrigin`.
7. Esc: mesh pages register no layer. Esc keeps its layering rule (the topmost modal, popover or panel). It never leaves the page.
8. Focus: after Back, focus returns to the kind row that opened the list (`focusKind` handed to the page on mount); if that row no longer exists, to the page's `<h2>` (`tabIndex={-1}`).

### 4.5 Search on the mesh pages

The TopBar search stays visible (a dead input is a consistency fault). Placeholder: `Filter kinds…` on the five mesh pages (it filters kind rows by Kind and group, client side). With no match: `No kinds match "{search}".` On the Overview it filters the five mesh rows (`Filter meshes…`).

---

## 5. Page frame (all mesh pages)

- Container: the same scrolling main region as the Health pages. Page `<h2>` `text-[14px] font-semibold tracking-tight`.
- Cards: `rounded-lg bg-card/70 ring-1 ring-edge`. Section labels inside a page: `text-[10.5px] font-semibold tracking-[0.08em] uppercase text-mute` (never `dim`).
- **Status chip** (`px-2 py-0.5 rounded-md text-[11px] mono font-medium`), text always `text-ink`, meaning carried by the words, tint by role:
  - APIs found: `bg-status-info/10 ring-1 ring-status-info/30` (neutral blue; never `ok`, which would read as "healthy").
  - Not installed / None found: `bg-surface-tint/4 ring-1 ring-edge`, text `text-mute`.
  - Unknown: `bg-warn/10 ring-1 ring-warn/30`.
- Intro line under the title, `text-[11.5px] text-mute`: **"Garita reads which APIs this cluster serves. It can't tell whether a mesh control plane is running."** Present on the Overview and on every mesh page, in every state.
- Focus: every control `outline-hidden focus-visible:ring-2 focus-visible:ring-accent/70`. Text fields `ring-1 ring-mute/70`.
- A disclosure is a native `<button type="button" aria-expanded>` with a chevron `aria-hidden`.

---

## 6. Pages

### 6.1 Overview

```
 Service mesh
 Garita reads which APIs this cluster serves. It can't tell whether a mesh control plane is running.
                                                                   [ What Garita looks for  v ]

 +--------------------------------------------------------------------------------------------+
 | MESH            STATUS            API GROUPS FOUND                         NAMESPACES      |
 |--------------------------------------------------------------------------------------------|
 | Istio           [APIs found]      networking.istio.io/v1  security.istio.io/v1  +1          12 of 31        |
 | Linkerd         [Not installed]   looked for policy.linkerd.io                              -               |
 | Cilium          [APIs found]      cilium.io/v2                                              Not applicable  |
 |   Serves these APIs on every cluster that uses Cilium as its network plugin... (caveat)                      |
 | Mesh routes     [APIs found]      gateway.networking.k8s.io/v1                              7 mesh routes   |
 |   Gateway API routes whose parent is a Service (the GAMMA pattern).           [HTTPRoutes ^]                 |
 | Other meshes    [None found]      Consul, Kuma / Kong Mesh, AWS Lattice                     -               |
 +--------------------------------------------------------------------------------------------+
```

- A native `<table>`; the Mesh cell is `<th scope="row">` holding a button (Istio, Linkerd, Cilium, Other meshes open their page; **Mesh routes** opens Networking → HTTPRoutes with the mesh filter on, and carries an `ArrowUpRight` icon `aria-hidden` plus sr-only text ", opens HTTPRoutes").
- Columns: Mesh, Status (chip), API groups found (mono 11 px, up to 2 groups then `+n`; full list in `title` and in the mesh page), Namespaces.
- **Namespaces column.** Istio and Linkerd: `{n} of {total}` where `n` counts namespaces carrying an enrollment label or annotation (section 6.2); Cilium: `Not applicable` (Cilium has no per-namespace enrollment); Mesh routes: `{n} mesh routes` (HTTPRoutes with a Service parent, all namespaces); Other: `-`. While loading: a skeleton bar. 403 on namespaces: `No access`. Error: `Couldn't load` (the mesh page has Retry).
- **What Garita looks for** (disclosure, closed by default): the table is generated from the known-mesh data (section 6.5), one line per mesh: label, groups, marker. Footer lines: "Managed offerings that serve these APIs (for example the AKS Istio add-on or Google Cloud Service Mesh) appear under Istio. Settings that live outside Kubernetes aren't visible here." and "A mesh that isn't listed can be browsed on the CRDs page." with a text button **Open CRDs**.
- **Zero meshes found** (every first-class row and Other meshes absent; Mesh routes may still be found): below the table, an info strip `bg-status-info/10 ring-1 ring-status-info/30 rounded-md p-2.5 text-[12px]`: "No mesh APIs found. Garita looks for the API groups under 'What Garita looks for'. A mesh that isn't on that list can still be browsed on the CRDs page." plus **Open CRDs**. The table stays visible.
- **Several meshes found** (for example Cilium and Istio): no strip, no warning. Each row stands alone.
- Cilium row sub-line, always shown when the Cilium row is found: "Cilium serves these APIs on every cluster that uses it as the network plugin, whether or not mesh features are on."

### 6.2 Mesh page (Istio, Linkerd, Cilium)

```
 Istio  [APIs found]   networking.istio.io/v1   security.istio.io/v1   telemetry.istio.io/v1alpha1
 Garita reads which APIs this cluster serves. It can't tell whether a mesh control plane is running.

 NAMESPACES                                                              [ Show namespaces (12)  v ]
 12 of 31 namespaces carry Istio enrollment labels.

 TRAFFIC
 +----------------------------------------------------------------------------------------+
 | VirtualService         networking.istio.io/v1            Namespaced                   >  |
 | DestinationRule        networking.istio.io/v1            Namespaced                   >  |
 | Istio Gateway          networking.istio.io/v1            Namespaced                   >  |
 |   Istio's own Gateway kind. Not the Gateway API Gateways in Networking.                    |
 | ServiceEntry           ...                                                              |
 | WorkloadGroup          networking.istio.io               Not served by this cluster       |   <- disabled, reason inline
 SECURITY  (PeerAuthentication, AuthorizationPolicy, RequestAuthentication)
 TELEMETRY (Telemetry)   EXTENSIONS (WasmPlugin, EnvoyFilter, ProxyConfig)   CONTROL PLANE (IstioOperator, Istio, IstioRevision, ...)
 MORE KINDS FROM THESE API GROUPS   <- served, not in the curated list, appended

 MESH ROUTES
 7 routes in this cluster have a Service parent.                        [ Open in HTTPRoutes ^ ]
```

- **Header strip.** Title, status chip, then the groups served as mono chips `group/version` (`bg-surface-tint/4 ring-1 ring-edge text-mute`, wrap). With the per-mesh unknown or absent state the strip shows the chip only.
- **Kind groups** (curated data; the brief's groupings): Istio: Traffic, Security, Telemetry, Extensions, Control plane. Linkerd: Policy, Routes, Workloads. Cilium: Envoy config, Policies, Mesh routes. Kinds the cluster serves from the mesh's groups but the curated list does not name go to **More kinds from these API groups** (Cilium excepted: curated only; the sentence "Other Cilium kinds, such as CiliumNode, are on the CRDs page." with **Open CRDs** (search prefilled `cilium.io`) closes the Cilium page). The Linkerd `ServiceProfile` (legacy) lands in More kinds unless T3 curates it.
- **Kind row** (`<button type="button">`, full width, `h-8 px-3`, `hover:bg-surface-tint/4`, name = visible text): Kind label (`text-[12.5px] text-ink`, the display label, section 8.3), `group/version` (mono 11 px `text-mute`, truncates with `title`), scope word `Namespaced` or `Cluster` (`text-[10.5px] text-mute`), chevron `ChevronRight` `aria-hidden`. Click calls `openMeshKind`.
- **Kind row that is curated but not served:** the row stays in place, `aria-disabled="true"`, `aria-describedby` a visible sub-line (not a tooltip), classes `aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`, click does nothing. Sub-line: "Not served by this cluster." (This is the right words for the AKS add-on's blocked kinds.) If a kind is served but has no usable version: "No version of this CRD is served, so its objects can't be listed." (the `CRD_NO_SERVED_VERSION_REASON` text). If the CRD exists but is not established: "This CRD is not established yet, so its objects can't be listed." (`CRD_NOT_ESTABLISHED_REASON`).
- **Link rows to Gateway API kinds** (Linkerd Routes group; Cilium Mesh routes group): the HTTPRoute row is a link to Networking → HTTPRoutes (mesh filter on), with `ArrowUpRight`, and the label **HTTPRoute (Gateway API)**. GRPCRoute is a normal kind row (it opens the objects list). Linkerd's own kind is labelled **Linkerd HTTPRoute** with its group `policy.linkerd.io` and the note "Linkerd's own route kind. Gateway API HTTPRoutes are listed under Routes." Both are in the same group on the page, so a reader sees two different rows.
- **Namespaces card** (section 6.3), then the **Mesh routes** card: the count of routes with a Service parent (all namespaces) and **Open in HTTPRoutes**. If T3 ships `controllerName`, the sentence becomes "{n} routes accepted by Istio" for that mesh; otherwise it keeps "{n} routes in this cluster have a Service parent. Garita can't tell which mesh handles them." The card has **New mesh route…** (P2; section 9.2).
- **Cilium page differences.** A caveat strip under the header, always present when found: "Cilium serves these APIs on every cluster that uses it as the network plugin, whether or not mesh features are on. Whether they are on depends on Helm settings (for example kubeProxyReplacement and gatewayAPI.enabled) that Garita can't read." The Namespaces card is replaced by the sentence "Cilium has no per-namespace enrollment." No empty card.
- **Linkerd page.** Namespaces card reads the annotation (section 6.3).

### 6.3 Namespaces card (enrollment)

A disclosure. Closed: one summary line. Open: a table.

| Mesh | What counts as a row | Shown |
|---|---|---|
| Istio | any of `istio-injection=enabled`, `istio-injection=disabled`, `istio.io/rev=<rev>`, `istio.io/dataplane-mode=ambient` | Namespace, and the labels found, mono, as written (`istio.io/rev=asm-1-22`). Garita does not resolve which wins. |
| Linkerd | annotation `linkerd.io/inject` (any value: `enabled`, `ingress`, `disabled`) | Namespace, and `linkerd.io/inject: enabled` as written. Needs the annotation data ask (section 11, DA3). Without it the card reads "Linkerd enrolls namespaces with an annotation, which this view can't read yet." |
| Cilium | none | The sentence in 6.2, no card. |

- The count in the summary and on the Overview counts namespaces with a **positive** enrollment (`enabled`, `ingress`, a revision, `ambient`). `disabled` rows are listed, marked `Injection off`, and not counted.
- Rows: 8 shown, then **Show {n} more** (the `SHOWN_ROWS` pattern of the Observability dialog); the table scrolls inside `max-h-72 overflow-y-auto`.
- Note, in a muted disclosure **About these labels** under the Istio card: "Labels only. Garita can't tell whether pods were actually injected. On the AKS Istio add-on, `istio-injection=enabled` makes injection skip the namespace; the add-on uses `istio.io/rev`."
- States are in section 10.

### 6.4 The Cilium marker

The brief's marker is `ciliumenvoyconfigs`, not the whole `cilium.io` group. Whether that CRD is registered on every Cilium cluster or only when Envoy config, Ingress or Gateway API support is enabled is **unverified; T3 verifies it** (section 12, T3-6). The absent copy works either way (section 10): "Cilium's mesh-related APIs (CiliumEnvoyConfig) aren't served. Cilium may still run as the network plugin."

### 6.5 Other meshes page

- Content: one section per **found** mesh from the table rows Consul (`consul.hashicorp.com`), Kuma / Kong Mesh (`kuma.io`), AWS Gateway API Controller for VPC Lattice (`application-networking.k8s.aws`). RESOLVED Q1: no App Mesh, OSSM 2.x or Open Service Mesh row. Each section is a disclosure (title, status chip, groups, `{n} kinds`), **closed by default when more than one is found, open when exactly one**. Kind rows are the same row as on a mesh page, in API-group then kind order, no curated groups.
- The Lattice section adds one line: "Its Gateways and HTTPRoutes are in Networking." with links to those two views.
- **Empty (none found):** the `ViewState` card with `PackageX`: title "No other meshes found." body "Garita looks for Consul, Kuma / Kong Mesh and the AWS Gateway API Controller (VPC Lattice). A mesh that isn't listed can be browsed on the CRDs page." plus **Open CRDs**. (The names come from the table, so adding a row updates the copy.)
- RESOLVED Q4: there is no "add an API group" control.

---

## 7. HTTPRoutes view: the mesh filter

- A control above the table, in the title row's `extraLeft` slot: `role="group"` named `Route type`, three `aria-pressed` buttons (the Pods status filter pattern): **All routes**, **Ingress routes**, **Mesh routes**. Default All routes; not persisted. "Ingress routes" means a Gateway parent; "Mesh routes" means a Service parent. A route with both counts in both.
- Tooltip on Mesh routes: "Gateway API routes whose parent is a Service (the GAMMA pattern)."
- Empty under a filter: "No mesh routes found." body "No HTTPRoute in this namespace has a Service parent." (or "in any namespace" under All namespaces).
- The Overview's **Mesh routes** row opens this view with Mesh routes pressed. Pressing another option clears nothing else.
- Terminology: **mesh routes** everywhere (Overview, this filter, mesh pages, forms). "GAMMA" appears only in tooltips and help text.

---

## 8. Objects list and panel (changes only)

### 8.1 Columns, with and without printer columns

- **Without** (the fallback): Name, Namespace (omitted for a cluster-scoped kind), Age. No change.
- **With** (if T3's printer-column option holds): Name, Namespace, up to three kind columns, Age. The kind columns are mono, `truncate` with `title`, sortable by string, and appear in the existing show/hide menu (`storageKey` per kind). A list or map value shows its first item plus `+n`. Examples: VirtualService Gateways and Hosts; PeerAuthentication Mode; DestinationRule Host.
- Nothing in the navigation depends on this.

### 8.2 Empty state of a kind that has a form

"No {Kind} resources found" stays. For a kind with a P2 form the empty state adds a button **New {Kind}** (secondary look, same classes as **Retry**), disabled with its reason (section 11) under read-only or a denial.

### 8.3 Display labels (one helper, every place)

A helper `meshKindLabel(group, kind)` returns the label; its table is data. Initial rows:

| Group | Kind | Label |
|---|---|---|
| `networking.istio.io` | `Gateway` | `Istio Gateway` |
| `policy.linkerd.io` | `HTTPRoute` | `Linkerd HTTPRoute` |
| `gateway.networking.k8s.io` | `HTTPRoute` | `HTTPRoute (Gateway API)` (mesh pages only; Networking keeps `HTTPRoutes`) |

Everything else returns `kind`. **It must be used in:** the kind row; the objects list title and `deleteLabel` (row trash: `Delete Istio Gateway foo in namespace shop`); the `CustomResourcePanel` header and tab strip name (`Istio Gateway sections`); the `DeleteCustomResourceConfirm` title (`Delete Istio Gateway foo`) and its context lines; the Journal kind remains `<plural>.<group>` (already unambiguous). A confirm that reads "Delete Gateway foo" is the failure this prevents. Acceptance check 9.

### 8.4 Panel

`CustomResourcePanel` is unchanged in P1. In P2 the header gains the guided-edit pencil for kinds with a form (section 9.3).

---

## 9. P2 forms (guided create and edit)

### 9.1 Rules every form keeps (brief 4.8)

- **Create** shows YAML through the existing toggle (form to YAML only; no YAML back to the form). Primary reads **Create**.
- **Edit** is clone, mutate, `mergePatch`, `Patch::Merge`, previewed as a diff, with Dry run and **Save changes** (`ResourceEditor`). Nothing is re-serialised from form state.
- **Arrays are replaced whole.** The form clones the live array and changes only the fields it models; unmodelled fields of every element are kept. The form shows a fixed note above the first array: "Saving rewrites the whole {routes | rules | subsets} list. Fields this form doesn't show are kept as they are." The diff shows the whole array.
- **Immutable on edit** are shown disabled with a reason, never omitted: Name ("A name can't be changed after creation."), Namespace ("A namespace can't be changed after creation."). `apiVersion` is shown read-only as a chip, taken from discovery ("From this cluster's discovery").
- **Managed-by banner.** On edit, an object managed by ArgoCD or Flux shows the existing banner above the form: "{App} manages this {Kind}. A change here may be reverted at the next sync." It does not block saving.
- **Disabled, never hidden:** Create, New, the pencil and Save use `disabledAttrs(reason)`, `aria-disabled`, the reason as visible text (a line left of the buttons), and a click handler that bails out. Reason order: read-only ("Read-only mode."), then an explicit RBAC denial ("You don't have permission to create {plural} in namespace {ns}." / "… to update {plural} …"), then form validity (the first problem, one sentence). `crDeniedReason` gains `"create"` (data ask DA6).
- **Copy.** "Merge" in any dialog that shows a merge diff; never "Apply". A save error shows the server's message verbatim in the status slot (an Istio validating-webhook message is useful) and the dialog stays open.
- **Journal.** Every create and patch logs through `log_write`.
- **Fields the user can't resolve from the cluster** (Services, Gateways, DestinationRule subsets) use `SelectField allowCustom`. While loading: the field's loading state. If the list fails or is forbidden, the field becomes a plain text input with the hint "Couldn't list {Services}; type the name." The form never blocks on a list.
- **Namespace "All namespaces".** The form's Namespace defaults to the picker's namespace; with "all" it is empty and Create is disabled with "Pick a namespace." (the creator today falls back to `default`; mesh forms don't guess).

### 9.2 Entry points

| Where | Control | Behaviour |
|---|---|---|
| Objects list reached from a mesh page, for a kind with a form | **New {Kind}** button in the list's `extra` slot, and in the empty state | Opens the creator for that kind: `ResourceCreator` gets a new `customKind` prop (`<plural>.<group>`); `CREATE_FORM` stays keyed by `CreatableKind` for built-ins. |
| TopBar **New resource…** and `⌘N` on that list | Same action. The menu item reads **New {Kind}…** | Today New on `crd-instances` opens a blank YAML editor that saves through `create_resource_from_yaml` (S3). For a kind with a form this design replaces that with the form; for any other custom resource list it is **unchanged** and flagged to T3-8. `⌘N` stays inert in read-only mode and announces why (existing rule). |
| Mesh page, Mesh routes card | **New mesh route…** | Opens the existing HTTPRoute creator with **Attach to: Service (mesh)** preselected. |
| Networking → HTTPRoutes | existing New | The same form, Attach to defaults to Gateway. |

Esc closes only the topmost layer (the creator, then nothing).

### 9.3 Edit hosts (two, state both)

1. **HTTPRoute edit:** the existing `ResourceDetailPanel` pencil, through `EDIT_FORM` keyed by the `httproute` `ResourceType`. A new `HttpRouteEditForm` in `edit/forms/networking`.
2. **Istio kinds (VirtualService, DestinationRule, PeerAuthentication):** `CustomResourcePanel` gets a header pencil, **Edit with form**, `aria-label="Edit {label} {name} with a form"`, shown only for kinds with a form (as `ResourceDetailPanel` shows its pencil only for kinds with an edit form). It opens `ResourceEditor` with a form keyed by `<plural>.<group>` on the custom-resource path (brief section 5), reading the live object through the new raw JSON read. The YAML tab's own Edit and Review & save stay as they are.

### 9.4 HTTPRoute: create (extended) and edit (new, scoped)

#### Create: Attach to

Top of the Parent section: a two-option control **Attach to**: **Gateway (ingress)** and **Service (mesh)**, a `role="group"` of `aria-pressed` buttons, default Gateway, default Service when opened from a mesh entry. One route has one parent type; mixing is not offered (a mixed route means both ingress and mesh at once, which is not what the form is for; YAML covers it). Each type keeps its own parent rows in state, so switching back restores them; switching shows the line "Parents for {Gateway|Service} are kept if you switch back."

```
 Attach to   [ Gateway (ingress) ] [*Service (mesh)*]
 PARENT SERVICES                                         [+ add parent]
   Service [ reviews        v ]   Port [ 9080 ]    [x]
 HOSTNAMES  (optional; mesh implementations may ignore hostnames for a Service parent)
 RULES                                                   [+ add rule]
   Path type [PathPrefix v]  Path value [ / ]                                [x]
   BACKENDS                                             [+ add backend]
     Service [ reviews-v1 v ]  Port [ 9080 ]  Weight [ 90 ]  about 90 %     [x]
     Service [ reviews-v2 v ]  Port [ 9080 ]  Weight [ 10 ]  about 10 %     [x]
```

- Gateway parent: unchanged (Gateway select from `useGateways`, Section Name).
- **Service parent fields:** Service (required; select from `useServices(ns)`, `allowCustom`) and Port (optional; number 1 to 65535; hint "Attach to one port of the Service. Leave empty for all ports.").
- **Emitted YAML for a Service parent** (the serialiser today emits no `kind` or `group`; a Service parent needs both explicitly, because the defaults are Gateway API's):

```yaml
spec:
  parentRefs:
    - group: ""
      kind: Service
      name: reviews
      port: 9080
```

  `port` is omitted when empty. `sectionName` is never emitted for a Service parent. **T3 verifies against the Gateway API GAMMA documentation:** (a) that `port` is the right field for a Service parent and `sectionName` is not; (b) whether `hostnames` apply to a Service parent. Neither is asserted here. If (b) says hostnames are ignored, hide the Hostnames field in mesh mode instead of showing the hint.
- Backends: unchanged fields; each row gains the read-only share text "about 90 %" computed from the weights (weights are relative; blank counts as 1; shown only when two or more backends). Polish P-a.
- **Validation messages:** "Pick a Service to attach to." / "Port must be a number from 1 to 65535." / "Add at least one backend with a Service and a port." / "Weight must be a whole number of 0 or more." / "At least one backend needs a weight above 0." (shown when weights are set and all are 0).
- Cross-namespace parent Services (a `namespace` on the parentRef) are not offered: YAML.

#### Edit: a scoped form (RESOLVED Q2; reopens the `writes.md` skip for this scope only)

`writes.md` says HTTPRoute has no edit form ("nested list-of-list; YAML is better"). That skip is **reopened for the mesh-relevant part only**: the traffic split of a mesh route. T3 freezes the scope and changes `writes.md` in the same diff. The "no edit form without a create form" rule holds: the create form exists.

**Field set, with the reason for each:**

| Field | Editable? | Why |
|---|---|---|
| `spec.parentRefs[]` with `kind: Service`: `name`, `port` | yes | Re-point or re-port a mesh route without YAML; the two fields a mesh user changes. |
| `spec.parentRefs[]` with `kind: Gateway` (or the default kind) | read-only, kept | Ingress attachment is outside the mesh scope; shown as `Gateway/edge (section https)` so nothing looks missing. |
| a parentRef `namespace`, `group` | read-only, kept | Not modelled; kept by cloning. |
| `spec.rules[].backendRefs[]`: `name`, `port`, `weight` | yes | This is the canary and rollback step ("move 10 % to 50 %"), the reason the user asked. |
| add and remove a backend inside a rule | yes | Adding a canary version, or removing one after promotion. |
| a backendRef with a non-core `kind` or `group` (not a core Service) | read-only, kept | The form's selector offers Services; anything else would be mis-edited. Shown as `{Kind}/{name} ({group})`. |
| a rule with **no** backendRefs (filters only) | read-only summary | Nothing to edit here. |
| `spec.rules[].matches`, `filters`, `timeouts`, `sessionPersistence`, `spec.hostnames` | read-only summary with **Edit in YAML** | Nested and varied; YAML is better, as `writes.md` already says. Summarised in one line per rule, for example `Matches: PathPrefix /reviews. Filters: RequestHeaderModifier. Timeouts set.` |
| add or remove a **rule** | **no** | Not part of a weight change; keeps the array shape stable. |
| `metadata.name`, `metadata.namespace` | disabled with the reason | Immutable. |

**Mechanics.** The form clones `live`, and writes only `spec.rules[i].backendRefs[j]` (`name`, `port`, `weight`, and whole-element add or remove) and Service `spec.parentRefs[k]` (`name`, `port`). `spec.rules` is cloned from the server and **replaced whole**; `spec.parentRefs` too when a parent changes. The diff shows the whole array, and the fixed note of 9.1 says so.

```
 Edit HTTPRoute reviews                                     [apiVersion gateway.networking.k8s.io/v1]
 Name [reviews] (can't be changed)      Namespace [shop] (can't be changed)
 PARENTS
   Service  [ reviews v ]  Port [ 9080 ]
   Gateway/edge (section https)                      read-only, kept
 RULES   Saving rewrites the whole rules list. Fields this form doesn't show are kept as they are.
   Rule 1   Matches: PathPrefix /.  Filters: none.   Edit in YAML
     BACKENDS                                                     [+ add backend]
       Service [ reviews-v1 v ] Port [ 9080 ] Weight [ 90 ]  about 90 %     [x]
       Service [ reviews-v2 v ] Port [ 9080 ] Weight [ 10 ]  about 10 %     [x]
   A progressive-delivery controller, for example Flagger or Argo Rollouts, may change these weights again.
 HOSTNAMES  shop.example.com   Edit in YAML
```

- **The weights note** ("A progressive-delivery controller, for example Flagger or Argo Rollouts, may change these weights again.") shows under any backend list that has two or more backends. The managed-by banner covers ArgoCD and Flux only; Flagger and Argo Rollouts write exactly these fields, so the note is not redundant.
- **Pencil on a route with only Gateway parents:** disabled with the reason "This form edits mesh routes (Service parent). Use YAML for Gateway routes." (T3 decision T3-2: this is the default; the alternative is to enable the form with the Gateway parents read-only and nothing editable but backends.)
- **Validation** (same messages as create). Removing the last backend of a rule: "Each rule needs at least one backend. Use YAML to remove the rule."
- **States:** the live object loads through `get_resource_json` (skeleton, then form); load error: message plus Retry in the editor; the object was deleted meanwhile: "This HTTPRoute no longer exists."; patch conflict is not possible (merge patch, last write wins per field); dry-run result and save error in the status slot.

### 9.5 Istio forms (P2: VirtualService, DestinationRule, PeerAuthentication)

All three: Name, Namespace, Labels, then the fields below. Create form and edit form share the field components. `apiVersion` read-only from discovery. The field set targets the fields common to the versions served; if the served version is older (`v1beta1`), the YAML shown is still the version discovery reports.

**VirtualService** (`networking.istio.io`)

| Field | Create | Edit | Validation message |
|---|---|---|---|
| Hosts (string list, required) | yes | yes | "Add at least one host, for example reviews or *.example.com." |
| Gateways (string list, optional) | yes; hint "Empty means the mesh itself." | yes | none |
| HTTP routes (list) | yes | yes (clone, mutate, whole `spec.http`) | "Add at least one route." |
| Route: Match URI (type: prefix / exact / regex, value) | optional | yes | "Enter a path or leave the match empty." |
| Route: Destinations (list): Host (Service select, `allowCustom`), Subset (text, optional), Port (number, optional), Weight (number, optional) | yes | yes | "Weights must add up to 100 (now {n})." (only when two or more destinations); "Pick a destination host." |
| Delete a route | yes | yes | |

Not modelled (YAML): retries, timeout, fault injection, mirror, rewrite, header rules, `tcp` and `tls` sections, `exportTo`. On edit, a route or a spec that carries these shows the line "This {route | VirtualService} also has {retries, headers}. They are kept." per route, and a top line if `tcp` or `tls` exists: "This VirtualService also has tcp or tls routes. Edit them in YAML." Immutable: Name, Namespace.

**DestinationRule**

| Field | Create | Edit | Validation message |
|---|---|---|---|
| Host (required) | yes | yes | "Enter the host this rule applies to, for example reviews." |
| TLS mode (select): Default (inherit), `ISTIO_MUTUAL`, `DISABLE`, `SIMPLE`; `MUTUAL` is listed disabled as "MUTUAL (needs certificates; use YAML)" | yes | yes | |
| Load balancer (select, optional): `ROUND_ROBIN`, `LEAST_REQUEST`, `RANDOM`, `PASSTHROUGH` | yes | yes | |
| Subsets (list): Name, Labels (key/value) | yes | yes | "Subset names must be unique." / "Add at least one label to each subset." |

Each TLS option has a one-line gloss under the select: `ISTIO_MUTUAL` "Mesh mTLS with Istio-managed certificates.", `DISABLE` "No TLS to this host.", `SIMPLE` "TLS without a client certificate." Garita reads no Secret: `credentialName` and certificate fields are not modelled, and kept on edit. Polish P-b: editing an existing subset name shows "VirtualServices that use this subset keep the old name." Immutable: Name, Namespace.

**PeerAuthentication** (`security.istio.io`)

| Field | Create | Edit | Validation message |
|---|---|---|---|
| Scope (two radios): **Whole namespace** / **Workloads with these labels** | yes | yes | |
| Workload labels (key/value, when the second scope) | yes | yes | "Add at least one label." |
| mTLS mode (select): `UNSET`, `DISABLE`, `PERMISSIVE`, `STRICT` | yes, default `PERMISSIVE` | yes | |

- **Effect line**, live, under the scope (plain text, `text-[11.5px] text-mute`): "Applies to every workload in namespace {ns}." / "Applies to workloads in {ns} with labels {k=v}." In namespace `istio-system` with no labels: "In istio-system with no labels this may apply to the whole mesh, if istio-system is your mesh root namespace." (Garita can't read the mesh config; "may".)
- **`STRICT` note** (inline, `bg-warn/10 ring-1 ring-warn/30` strip, not a modal): "STRICT rejects plain-text traffic to these workloads. Clients outside the mesh will fail to connect."
- **Existing policy note** (read through the objects-list read hook, never blocks): when the namespace already has a namespace-wide PeerAuthentication, "This namespace already has a namespace-wide PeerAuthentication ({name}). Istio uses the oldest one." Not shown if the list fails.
- Edit: switching scope from labels to whole namespace removes `spec.selector`; the merge patch sends `null` for it (handled centrally by `mergePatch`), and the diff shows the removal. Immutable: Name, Namespace. Port-level mTLS is not modelled and kept.

### 9.6 P2b: AuthorizationPolicy (RESOLVED Q3)

YAML only until P2b. One note for later, because it is a real trap: an `ALLOW` policy with no rules denies every request to its workloads, while `rules: [{}]` allows all, and a `DENY` with no rules does nothing. The P2b form must say which one the user is about to create, in a line under the Action select, before Save is reachable. Linkerd authorization (three linked objects) and CiliumEnvoyConfig stay YAML, as the brief says.

### 9.7 Form states, every form

| State | Behaviour |
|---|---|
| Opening, lists loading | The Name and static fields are usable at once. Service, Gateway and Namespace selects show their loading state. |
| A list is empty | Select hint: "No {Services} in this namespace. Type a name." |
| A list failed or is forbidden | The field is a text input; hint "Couldn't list {Services}; type the name." |
| Kind not served (a form for a kind the cluster no longer serves) | New is disabled with "{Kind} isn't served by this cluster." |
| Invalid | Primary disabled (`aria-disabled`) with the first problem as visible text. |
| Saving | Primary reads **Creating…** / **Saving…**, disabled with `aria-disabled`, Esc does not close. |
| Server refuses | Message verbatim in the status slot (assertive live region); the dialog stays open; primary reads **Try again**. |
| Success (create) | The creator closes, the objects list for the kind is shown with its search set to the new name (`navigateSearchRef`). |
| Success (edit) | The editor closes; the panel refetches. |
| Read-only turned on while the form is open | Primary disabled with "Read-only mode."; the guardrail gate applies as for every write dialog (typed cluster label when the cluster has it on; `contextLabel` / `contextColor` on every `ConfirmModal`). |

---

## 10. State table (brief 4.7), with exact copy

`{M}` = Istio, Linkerd, Cilium or Other meshes. `{Kind}` = the display label.

| State | Where | Copy and behaviour |
|---|---|---|
| Detection loading | Sidebar | no trailing text, rows enabled |
| | Overview and mesh pages | Skeleton rows (5 on the Overview; 3 groups of 3 on a mesh page), `aria-busy="true"` on the region, and a `role="status"` line (sr-only): "Checking which mesh APIs this cluster serves…". Static intro line stays. |
| Detection unknown, one mesh | Sidebar | trailing `Unknown` |
| | Overview row | chip `Unknown`, and under it the message verbatim (`mono text-[11px] text-mute whitespace-pre-wrap break-words`) |
| | Mesh page | `ViewState`-style card: `AlertCircle` (`text-bad` as `ViewState` does), title "Couldn't check for {M} APIs.", body = the message verbatim, **Retry** |
| Detection failed (whole query) | Sidebar | all four meshes `Unknown` |
| | Overview and every page | title "Couldn't check for service meshes.", body = message, **Retry**; the intro line stays |
| Not installed, first-class | Mesh page | `PackageX`; title "{M} isn't installed on this cluster." body "Garita looked for {group} ({marker kind}) and this cluster doesn't serve it. It can't see whether a control plane is installed or running." second line "A mesh that uses other API groups can be browsed on the CRDs page." buttons **Open CRDs**, **Back to overview** |
| Not installed, Cilium | Cilium page | title "Cilium's mesh APIs aren't served on this cluster." body "Garita looked for CiliumEnvoyConfig. Cilium may still run as the network plugin." then the same two lines |
| None found, Other meshes | Other meshes page | section 6.5 |
| APIs found, no objects | Kind list | existing: "No {Kind} resources found"; a kind with a form adds **New {Kind}** |
| No access, list 403 | Kind list | existing `ViewState`: "You don't have access to {Kind}." body "Your account can't list this resource. Ask a cluster admin for the list permission." No Retry. |
| No access, enrollment | Namespaces card | "You don't have access to list namespaces." body "Enrollment is read from namespace labels." No Retry. The Overview cell reads `No access`. |
| Error, kind list | Kind list | existing: "Couldn't load {Kind}." + message + **Retry** |
| Error, enrollment or mesh route count | Card | "Couldn't load namespaces." / "Couldn't count mesh routes." + message + **Retry** |
| Kind not served / no version / not established | Kind row | inline sub-line (6.2): "Not served by this cluster." / "No version of this CRD is served, so its objects can't be listed." / "This CRD is not established yet, so its objects can't be listed." Row `aria-disabled`, focusable. |
| Read-only | Delete trash, New, pencil, Create, Save | disabled, reason "Read-only mode." (wins over RBAC) |
| RBAC denied | Edit, Review & save, Delete (P1); Create, New, form Save (P2) | "You don't have permission to {delete / update / create} {plural} in namespace {ns}." or "… in this cluster." (explicit `allowed: false` only; errors allow) |
| Zero meshes found | Overview | the info strip of 6.1 |
| Several meshes found | Overview | normal rows, no strip |
| Cilium found | Overview row, Cilium page | the caveats of 6.1 and 6.2 |
| Too much data | Enrollment | 8 rows then **Show {n} more**, scroll box; kind lists use the table's own scroll; Other meshes sections are closed when more than one |
| Context switch | everywhere | Selection, panel, delete target and any open form target clear (existing rules, plus: a creator or editor opened for the old context closes); the mesh page re-detects (skeleton); the enrollment disclosure closes; objects list without a target shows the origin-aware fallback (4.3). |
| Detection stale (a refetch is running) | Pages | the previous rows stay (no skeleton); TopBar refresh spins (`isFetching` through the `mesh` branch). |

---

## 11. Accessibility and visual rules

- **Disabled controls are focusable with a visible reason.** Kind rows that are not served, New, the pencil, Create and Save: `aria-disabled="true"` (never the `disabled` attribute), `disabledAttrs(reason)` for `title` and `aria-describedby`, and the reason also printed as visible text beside the control. Click handlers bail out. Look: `aria-disabled:opacity-50 aria-disabled:cursor-not-allowed`.
- **Sidebar rows** are `<button>`s with the status word inside, so the accessible name is "Istio, Not installed". Add `aria-current="page"` on the active row.
- **Pages:** the page `<h2>` is a landmark target (`tabIndex={-1}`, `data-panel-heading`); groups of kinds are `<section aria-labelledby>` with an `<h3>`; the Overview is a real `<table>` with `<th scope="col">` and `<th scope="row">`; disclosures are `aria-expanded` buttons.
- **Status is never colour only:** chips carry words; the tint is a second cue. `status-info` text is not used for text, `text-ink` is.
- **Live regions:** one polite `role="status"` per page for detection loading and result ("Istio: APIs found." is not announced; only a changed state after Refresh: "Mesh detection updated.").
- **Type floor** 10.5 px (the Sidebar heading is the documented 10 px exception); secondary text `text-mute`, never `dim`; focus rings `ring-accent/70`; fields `ring-1 ring-mute/70`. G2, G5 and G6 greps in `ui.md` stay clean for every new file; new mesh files are added to the G5 and G6 lists.
- **Both themes:** chip tints and strips are `/10` over `ring /30` of role tokens, the same pattern as existing chips; no colour literals; no `edge/N` (use `edge-raw` for a modifier).
- **Targets:** rows 28 px (Sidebar) and 32 px (kind rows); kind row buttons span the row.
- **Dialogs:** every `ConfirmModal` carries `contextLabel` and `contextColor`; Esc closes only the topmost layer; focus returns to the opener.

---

## 12. Data asks and decisions for T3

### Data asks (all additive; names to freeze)

| ID | Ask | Why |
|---|---|---|
| DA1 | `MeshApis` rows for **every** table row, including absent ones, carrying `label`, `first_class`, the groups looked for and the marker kind. | The absent copy ("Garita looked for networking.istio.io (VirtualService)") and the "What Garita looks for" list come from one table, not a copy in TypeScript. |
| DA2 | Each `MeshGroup` also carries the served versions (not only the preferred one) if T3 chooses the discovery-built objects target. | The objects list shows `group/version`; it must name the version it reads. |
| DA3 | `NamespaceRow.annotations`, or a narrow `mesh_injection` value, for `linkerd.io/inject`. | The Linkerd card. Fallback copy in 6.3 if declined. |
| DA4 | `HttpRouteInfo.controller_names` from `status.parents[].controllerName`. | The per-mesh route count. Fallback: all mesh routes with the "can't tell which mesh" sentence. |
| DA5 | Printer columns (Table `Accept` header). | Section 8.1. Fallback: Name, Namespace, Age. |
| DA6 | `crDeniedReason` verb union gains `"create"`; `useCustomResourcePermissions` asks `create`. | P2 Create and New. |
| DA7 | `meshKindLabel(group, kind)` and its table. | Section 8.3; one helper for the kind row, list title, `deleteLabel`, panel header and delete confirm. |
| DA8 | `MainView` gains `"mesh"`; `MeshPage = "overview" \| "istio" \| "linkerd" \| "cilium" \| "other"`; `crdOrigin`; `openMesh`, `openMeshKind`; `handleRefresh` and `activeQueryKey` branches; `NavItem` `trailing` and `aria-current`; `viewHidesNamespacePicker` unchanged. | Section 4. |
| DA9 | `list_http_routes` for all namespaces (count of mesh routes) is the existing list with `"all"`; no new command. If it does not accept `"all"`, a count-only read. | Overview and Mesh routes card. |
| DA10 | `ResourceCreator` accepts `customKind` (`<plural>.<group>`); a create command that resolves the plural from discovery (brief section 5). | Section 9.2. |

### T3 decisions

| ID | Decision | UX default |
|---|---|---|
| T3-1 | Freeze the HTTPRoute edit scope (9.4) and amend `writes.md`. | The table in 9.4. |
| T3-2 | Is the pencil offered on a route with only Gateway parents? | Disabled with "This form edits mesh routes (Service parent). Use YAML for Gateway routes." |
| T3-3 | Gateway API points to verify before the form is built: `port` vs `sectionName` for a Service parent; whether `hostnames` apply to a Service parent. | Section 9.4. |
| T3-4 | Objects-list target: discovery-built or CRD-built (brief 5, question 1). | UX is the same either way if the version shown is the version read. |
| T3-5 | Origin flag on `crd-instances` (this document) or a distinct view id. | Origin flag: it keeps the panel host rule, the saved-search key and the namespace-picker rule unchanged. |
| T3-6 | Is `ciliumenvoyconfigs` registered on every Cilium cluster, or only when Envoy config, Ingress or Gateway API is enabled? | Copy works either way (section 10). |
| T3-7 | Whether the curated kind lists in 6.2 (Istio, Linkerd, Cilium) are right and complete against current docs. They are data. | As listed in the brief 4.6 item 3; `ServiceProfile` in More kinds. |
| T3-8 | What New does on a custom resource list that has **no** form (today a blank YAML editor that saves through `kind_to_plural`). | Leave unchanged here; fix with brief finding 1. |
| T3-9 | The mesh root namespace (PeerAuthentication whole-mesh line) is assumed `istio-system` with "may". | Keep "may". |

---

## 13. Overrides of the brief

| Brief | This document | Why |
|---|---|---|
| 4.4: absent row (a) enabled with a not-installed page, or (b) visibly disabled. | **(a)**, plus a status word in the row. | A disabled row is a dead end, has no page to hold the reason, and a hover-only reason is the v2.4.0 failure. The word gives the at-a-glance information (b) wanted. |
| 4.4 / 4.10: `aria-disabled` rows with a reason. | Applies to kind rows, form and write controls, not to Sidebar rows. | The Sidebar rows are not disabled. |
| 4.7: kind entry "CRD not established or no served version". | A curated kind that discovery does not list shows "Not served by this cluster." as well. | Discovery lists only established CRDs; the missing kind is the news (AKS blocks several). |
| Mesh pages implied inside the namespace picker's scope. | Picker hidden on mesh pages. | Nothing on them follows it. |
| 3 / 4.8: HTTPRoute edit not implied. | Reopened for the mesh scope by RESOLVED Q2. | User decision. |
| P2: five forms. | Four create and four edit forms (VirtualService, DestinationRule, PeerAuthentication, HTTPRoute with a Service parent); AuthorizationPolicy is P2b. | RESOLVED Q3. |

Nothing in the brief was found wrong. One thing to confirm: the marker for Cilium (T3-6). One thing the brief does not say and this document decides: the Overview's "Mesh routes" row, which is not a Sidebar row.

---

## 14. Acceptance checks (a reviewer can run these)

Navigation
1. Open Istio, then a kind: the Istio row is lit, CRDs is not, and exactly one row is lit. Back reads `Istio` and returns to the Istio page; the kind row regains focus.
2. Open the same CRD from the CRDs page (Instances) and from a CRD panel (Show instances): the CRDs row is lit, Back reads `All CRDs`. The mesh row is not lit.
3. From a mesh objects list click a Sidebar row of another section: the origin clears; reopening a CRD from the CRDs page shows `All CRDs`.
4. Switch context on a mesh objects list: the panel and any delete confirm close; the content reads "Pick a kind on the Istio page to see its objects." with **Open Istio**.
5. On a mesh page, press TopBar refresh: the spinner runs and the rows re-check. `r` does the same.
6. The namespace picker is absent on every mesh page and present, with its old value, on a namespaced kind's list.
7. Saved search: save a filter on a CRD list opened from CRDs; the same CRD opened from a mesh page shows the same saved filter.

States
8. With no mesh installed: Overview lists five rows with "Not installed" or "None found"; the zero-mesh strip shows; each first-class page shows its not-installed card with what was looked for; none says "running" or "healthy" anywhere (grep the new files for those words: only the negated sentence "can't tell whether … is running" may match).
9. Create an Istio `Gateway` named `foo`: the list row, the trash label, the panel header and the delete confirm all read "Istio Gateway"; the Networking Gateways row is unchanged.
10. Linkerd page shows two different HTTPRoute rows: "Linkerd HTTPRoute (policy.linkerd.io)" opens the list; "HTTPRoute (Gateway API)" opens Networking with Mesh routes pressed.
11. Cilium found: the caveat strip is visible without hovering. Cilium absent: copy says Cilium may still run as the network plugin.
12. Discovery failure: rows read "Unknown", the page shows the verbatim message and Retry; it never reads "Not installed".
13. Read-only on: kind-row open still works; New, the pencil, delete trashes and Create are disabled with "Read-only mode."; reasons are visible without hover; Tab reaches every disabled control.
14. A kind the API does not serve (for example WorkloadGroup on a blocked cluster): the row is focusable, `aria-disabled`, shows "Not served by this cluster." and does nothing on click.

Forms
15. HTTPRoute create, Attach to Service: the YAML toggle shows `group: ""`, `kind: Service`, `name`, and `port` only when set; `sectionName` is absent.
16. HTTPRoute edit: change one weight; the diff shows the whole `spec.rules` array replaced and every unmodelled field (matches, filters, timeouts) identical; Save sends `Patch::Merge`. A rule with a filter keeps it.
17. HTTPRoute edit on a route with only Gateway parents: the pencil is disabled with the stated reason and is focusable.
18. VirtualService edit on an object with `retries` and `tcp`: both kept; the form says so; the diff shows only changed paths inside the whole `http` array.
19. PeerAuthentication with `STRICT`: the warning strip shows; switching scope to labels then back removes `spec.selector` through `null` in the diff.
20. Every dialog button says **Create**, **Save changes** or a similar verb; the word "Apply" appears in none of the mesh strings. `ConfirmModal` sites carry `contextLabel` and `contextColor`.
21. `grep -rn "Patch::Strategic" src-tauri/src` returns one hit. `writeBackstop.test.ts` lists every new write command.

---

## 15. Needs visual check (not decidable on paper)

1. The trailing status word against a long label at 280 px in both themes, with an accent set to each of the six (contrast of `text-mute` on `bg-accent/12` when the row is active).
2. The Overview table at the minimum window width: does the groups column truncate cleanly, and do the sub-lines (Cilium caveat, Mesh routes) wrap without breaking row alignment?
3. Status chips (`status-info` tint, warn tint, plain) in light and dark: the three must be told apart without colour (words carry it) and the info chip must not read as "ok".
4. The kind row with a long group name and the scope word at 480 px of content width (the panel open beside the list is not an issue here: mesh pages have no panel).
5. The HTTPRoute edit form's read-only summaries: does "Edit in YAML" read as a link to a place or as a dead label? It should open the panel's YAML tab (T3 to decide whether the editor can hand over).
6. The `Sailboat`, `Link2`, `Hexagon`, `Blocks`, `LayoutGrid` icons exist in the installed `lucide-react`, and read as distinct at 15 px.
7. The weight share text ("about 90 %") next to the weight field: crowding in the 24-wide weight cell.
8. Focus after Back lands on the kind row inside a long list (scroll position).
