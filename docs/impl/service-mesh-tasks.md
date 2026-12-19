# Service mesh support: plan and UX brief

**Status:** FROZEN 2026-12-10 (Addendum A). **Version:** v2.4.2 kube bump first; P1 + M1 + M2 v2.5.0; P2 v2.6.0 (A.7). **Branch:** `docs/k8s-1.36-1.38-and-mesh`. **Owner:** tech-lead.

**Flow (DRAFT-brief variant), done.** This file → U1 wrote `docs/ux/27-service-mesh-nav.md` → T3 reviewed it and froze the contract in Addendum A. **Precedence: K2.14 > the rest of Addendum K2 > Addendum K1 > Addendum K0 > Addendum A > sections 0 to 8 (the brief) > UX doc 27.** Section 5 is kept as history; A.3 replaces it.

---

## Addendum K2 (FROZEN 2026-12-15)

Redesign of the mesh pages and foldable Sidebar sections, written against `feat/v2.6.0` at `a54018f`. Task **F3** builds it; there is **no Rust work** and no new Tauri command. Line numbers are those of `a54018f`.

User request (verbatim, without its last sentence, which asks for the v2.6.0 bump and the release docs): "I need to re-design service mesh page to modern same as pods page, showing resources and detail in own page same as pod page not link to CRDs page and in left side bar I need a action group up each topic but I don't know wording give me ui for action for group topic."

### K2.1 User decisions (2026-12-15)

- **U-K2-1, Sidebar:** collapsible sections. A chevron header per topic ("▾ WORKLOADS" open, "▸ NETWORKING 7" folded, with its item count), remembered per section, and one small button at the top that reads "Collapse all" or "Expand all".
- **U-K2-2, mesh page:** a summary strip on top, kind tabs, one objects table for the selected kind, and the detail panel at the right on a row click. It never leaves the mesh page.
- **U-K2-3, namespace picker:** the mesh pages show and follow the TopBar namespace picker, like Pods. Cluster-scoped kinds ignore it.

No user call is open. K2.9 lists the details decided here with their defaults.

### K2.2 The design in short

**The four kind pages (Istio, Linkerd, Cilium, Other meshes) become a frame around the existing `crd-instances` view.** They are `mainView === "resources"`, `activeResource === "crd-instances"` plus `meshPage` (the former `crdOrigin`, renamed). The frame draws the title, the strip and the tabs; the table is today's `CRDInstanceView`, the panel is today's `CustomResourcePanel` in today's host. The Overview stays the one page of `mainView === "mesh"`.

Why this and not a second object list inside `mainView === "mesh"`: every rule the request needs is already keyed on `crd-instances` (panel host, creator, `⌘N`, picker, refresh, saved searches, permissions). The other way adds a `mainView === "mesh"` branch to each of them, and `openCreator` would also have to ignore the hidden `activeResource` (it opens the Helm install dialog when that is `helm`, `App.tsx:418`).

```
 [ctx] / [all namespaces v] / istio                              [refresh] [search] [saved] [New v]

 Istio  [APIs found]
 Garita reads which APIs this cluster serves. It can't tell whether a mesh control plane is running.
 +-- API GROUPS -------------+ +-- NAMESPACES ENROLLED --+ +-- MESH ROUTES -----------+
 | 3                         | | 12 / 31                 | | 7  in all namespaces     |
 | networking.istio.io/v1 +2 | | Show namespaces (14)    | | Show   New mesh route…   |
 +---------------------------+ +-------------------------+ +--------------------------+
 [ Traffic | Routes | Security | Telemetry | Extensions | Control plane | More kinds ]
   VirtualService   DestinationRule   Istio Gateway   ServiceEntry   Sidecar   …
 VirtualService  [12 total]  networking.istio.io/v1                        [New VirtualService]
 +----------------------------------------------------------------+ +-- detail panel --------+
 | Name            Namespace        Age                     [bin] | | VirtualService         |
```

### K2.3 State and data flow in `App.tsx` (frozen)

```ts
// The mesh kind page on screen. Non-null implies activeResource === "crd-instances" (the effect at :367 clears it with crdTarget).
const [meshPage, setMeshPage] = useState<MeshKindsPage | null>(null);
const { data: meshRows } = useMeshApis(currentContext);      // same query as the Sidebar: no extra request
const meshFirstCrd = useMemo(
  () => (meshPage ? meshSections(meshPage, meshRows ?? [])[0]?.rows[0]?.crd ?? null : null),
  [meshPage, meshRows],
);
const shownCrd = crdTarget ?? meshFirstCrd;                  // the CRD whose objects are on screen, from both entries
const meshRoutes = !!meshPage && shownCrd?.name === GATEWAY_HTTPROUTE_CRD;
const meshActive: MeshPage | null = mainView === "mesh" ? "overview"
  : mainView === "resources" && activeResource === "crd-instances" ? meshPage : null;
```

**`shownCrd` replaces every read of `crdTarget`** except its own definition: `App.tsx:730` to `:736`, `:1080` to `:1086`, `:1150`, `:1218`. It is derived, never set by an effect. On the CRDs-page route it equals `crdTarget`, so nothing changes there.

| Site (`a54018f`) | Change |
|---|---|
| `meshPage` `:197`, `crdOrigin` `:200`, `meshFocus` `:202` | One state remains, `meshPage` (above). `meshFocus` is deleted. |
| `openCrdInstances` `:241` | `setCrdOrigin(null)` becomes `setMeshPage(null)`. |
| `handleRefresh` `:312` | The `crd-instances` path also invalidates the three mesh keys (`MESH_QUERY_KEY`, `namespaces`, `httproutes`) when `meshPage` is set. The `mainView === "mesh"` branch stays for the Overview. One local helper for both. Add `meshPage` to the deps. |
| `activeQueryKey` `:344` | Before the `pods` case: `meshPage && !shownCrd` gives `[MESH_QUERY_KEY, ctx]` (a state card: Refresh re-checks and spins); `meshRoutes` gives `["httproutes", ctx]`. Otherwise unchanged (`crd-resources`). |
| `[namespace, activeResource]` effect `:360` | `setCrdOrigin(null)` becomes `setMeshPage(null)`. A namespace change still keeps `crdTarget` and `meshPage`, and closes the panel. |
| Context switch `:377` | Unchanged code. `crdTarget` clears, `meshPage` stays, so the page shows the first kind the new cluster serves. The "Pick a kind on the Istio page…" fallback (`:1096` to `:1103`) loses its mesh branch. |
| `openCreator` `:410` | `setCreatorParentKind(meshRoutes ? "Service" : undefined)`, and pin: `if (shownCrd) setCrdTarget(shownCrd)`. |
| `openMesh` `:452` | Two branches. **`"overview"`:** clear the search, `setMainView("mesh")`, and return (`setActiveResource` would set `mainView` back to `"resources"`). **A kind page:** when it is not the current `meshPage`, clear `selectedResource`, `selectedCr`, `crdTarget` and the search, then `setMeshPage(page)`; in both cases end this branch with `setActiveResource("crd-instances")`. Coming back to the same page keeps its tab and panel, as Pods does. |
| `openMeshKind` `:461` | Becomes `pickMeshKind(crd)`: clear `selectedResource`, `selectedCr` and the search, then `setCrdTarget(crd)`. |
| `backToMesh` `:470` | Deleted. |
| `openMeshRoutes` `:480` | Kept, used by the Overview only. |
| `openNewMeshRoute` `:485` | Becomes `(routesCrd) => { pickMeshKind(routesCrd); setCreatorParentKind("Service"); setCreatorOpen(true); }`. It no longer leaves the page or moves the picker. |
| `openCrdsPage` `:496` | Deleted; its callers use `() => setActiveResource("crd")` (the `cilium.io` prefill was its only argument). |
| Sidebar `:708` | `meshActive={meshActive}`. The CRDs row rule (`Sidebar.tsx:241`) is unchanged. |
| TopBar `:723` | `meshPage={meshActive}`; `crdNamespaced`, the saved-search key and label, and the New label read `shownCrd`; with `meshRoutes` the label is "New mesh route…". |
| `MeshView` mount `:780` | The Overview only. A second mount, for the kind pages, sits inside the resources container at `:1079` and takes the list as `children`. |
| List `:1079` | `meshRoutes` renders `HttpRouteView` with `routeFilter="mesh"` and no `onRouteFilter` (its filter group is already optional, `ResourceViews.tsx:2683`), selecting into `selectedResource` (`kind: "httproute"`). Otherwise `CRDInstanceView` with `key={shownCrd.name}` (a tab change resets sort and scroll) and `onBack` only when `meshPage` is null. One list expression, wrapped in `MeshView` when `meshPage` is set. |
| `onSelect` `:1085` | Also `setCrdTarget(shownCrd)` (the pin, below). The HTTPRoute tab needs no pin: it is never a page's first kind, so `pickMeshKind` has already set `crdTarget`. |
| Panel host `:1131`, `:1150` | Unchanged. `ResourceDetailPanel` already renders for any `selectedResource` outside the Pods view, so a mesh route opens its normal panel with the v2.6.0 edit form. The guard of `CustomResourcePanel` compares with `shownCrd`. |
| `ResourceCreator` `:1212` | `resourceType={creatorParentKind === "Service" ? "httproute" : activeResource}`; `crd` is `shownCrd` on `crd-instances`, and undefined when `creatorParentKind === "Service"`. |

**The pin, and why it exists.** `list_mesh_apis` answers Ok with a failed group left out, or with every row `unknown` and no groups (`resource-types.md`, `list_mesh_apis`). A refresh that hits such a moment would turn `meshFirstCrd` into null or into another kind, and the panel, with unsaved YAML, or the open creator would disappear. So opening a row or the creator writes `shownCrd` into `crdTarget`. The panel is hosted beside the frame, so it also survives while the frame shows "Couldn't check for Istio APIs."

**Every `setSelectedCr(null)` site after K2:** the `[namespace, activeResource]` effect, the context switch, Esc, the panel's `onClose` and `onNavigate`, the delete's `onDeleted`, `openMesh` (another page) and `pickMeshKind`. The last two are needed because a tab click and a move from the CRDs page to a mesh page change neither `namespace` nor `activeResource`.

### K2.4 `src/utils/mesh.ts` and `src/utils/resourceQueryKey.ts` (frozen)

```ts
// resourceQueryKey.ts
export type MeshKindsPage = Exclude<MeshPage, "overview">;                       // was MeshKindOrigin
export const MESH_PAGES: Record<MeshPage, { label: string; breadcrumb: string }>; // placeholder dropped; TopBar holds "Filter meshes…"

// mesh.ts
export const GATEWAY_HTTPROUTE_CRD = "httproutes.gateway.networking.k8s.io";
export interface MeshKindRow { label: string; note: string | undefined; crd: CRD }  // key = crd.name
export interface MeshSection { title: string; note?: string; rows: MeshKindRow[] }
export function meshSections(page: MeshKindsPage, rows: readonly MeshApis[]): MeshSection[];
```

- **`meshSections` returns `[]` unless the page's mesh is `installed`.** Today it lists kinds for an `absent` Cilium row too (`cilium.io` without `ciliumenvoyconfigs`); `shownCrd` would then name a kind behind a "not served" card.
- **`page === "other"`:** one section per found generic mesh, titled with its label, kinds in group then kind order. `otherMeshes` is folded into it.
- **Routes is a section on all three curated pages:** `{ title: "Routes", kinds: [Gateway API HTTPRoute, GRPCRoute] }`, after Traffic on Istio, after Policies on Cilium (renamed from "Mesh routes"); Linkerd keeps its three. They still come from the `gamma` row, so they are absent when the Gateway API is not served.
- **`link` and `more` are deleted.** Cilium's other kinds (CiliumNode and so on) go under "More kinds" like the other meshes, which removes a sentence and a link to the CRDs page. `MORE_KINDS_TITLE` becomes "More kinds" (it is a tab now). `MESH_KINDS` becomes `Record<CuratedMesh, MeshKindSection[]>`.
- **Notes** (one line under the tabs): the two in `KIND_NOTES`, plus `gateway.networking.k8s.io/HTTPRoute`: "HTTPRoutes with a Service parent, whichever mesh handles them. All HTTPRoutes are in Networking." The AWS Lattice section note: "Its Gateways and HTTPRoutes are in Networking." (text, no links).
- **Deleted:** `filterSections`, `otherMeshes`, and the `key`, `group`, `groupVersion`, `scope` and `link` fields of `MeshKindRow`.

### K2.5 Components (frozen)

```ts
// mesh/MeshView.tsx: heading, chip, intro line, status line, whole-query failure and skeleton, then the page
MeshView(p: {
  context: string; page: MeshPage;
  search?: string;                      // Overview only
  crd?: CRD | null;                     // shownCrd
  onOpenPage: (page: MeshPage) => void;
  onPickKind?: (crd: CRD) => void;
  onNewRoute?: (routesCrd: CRD) => void;
  onOpenRoutes?: () => void;            // Overview only
  onOpenCrds: () => void;
  children?: React.ReactNode;           // the objects list, built by App
})
```

- **States keep a home** (none may be lost with `MeshOtherPage`):

| State | Where |
|---|---|
| Detection loading | `MeshView`: skeleton and the polite status line |
| Whole query failed, or `allUnknown(rows)` | `MeshView`: one "Couldn't check for service meshes." card with Retry |
| Curated mesh `unknown` | `MeshKindPage`: `CheckFailed` with Retry |
| Curated mesh `absent` | `MeshKindPage`: `NotInstalled` with Open CRDs and Back to overview |
| Other meshes, none found | `MeshKindPage`: one `CheckFailed` per `unknown` generic row; with none `unknown`, today's "No other meshes found." card |
| Other meshes, some found and some `unknown` | One line above the tabs per failed mesh ("Couldn't check for {label} APIs." and the message), one Retry |
| Objects list: loading, 403, error, empty, no search hit | `GenericResourceTable`, unchanged |

- **`MeshKindPage.tsx`** handles all four kind pages: states, the Cilium caveat strip, the summary strip, the tabs, the note line, `children` in a `flex-1 min-h-[220px] flex flex-col` box. The page root scrolls only when the window is too low for that minimum.
- **`MeshKinds.tsx`** becomes the tabs: two rows, `role="group"` named "Kind groups" and "{Section} kinds", buttons with `aria-current="true"` on the open one (the panel tab-strip pattern; not an ARIA tablist, which would need arrow keys). The open section is the one that holds `crd.name`: no state of its own. A section button picks its first kind; the open section and the open kind do nothing. Both rows `flex-wrap`. Two rows and not one, because Istio can serve about 20 kinds and the list pane is about 490 px wide at 1280 px with the panel open.
- **Summary strip:** `MetricCard`, exported from `ClusterOverview.tsx` (no other change there; pass `text-mute` spans as `sub`, because its default sub colour is `dim`). The numbers are cluster-wide, as `ClusterOverview` is on Pods, and say "in all namespaces".
  - API groups: the count; `groupSummary` with all groups in the tooltip. Other meshes: "Meshes found" `{n} / {generic}` with the labels, then API groups; no other card.
  - Namespaces enrolled (`MeshEnrollment.tsx`): `{enrolled} / {total}` and a "Show namespaces ({rows})" button that opens today's table in a `Popover` (`left-0 right-0 top-full`; the strip is `relative`, so the popover spans it and is not cut in a narrow pane; `max-h-72` scroll inside), with the counting sentence and "About these labels" as plain text in it. Cilium: "Cilium has no per-namespace enrollment."
  - Mesh routes (`MeshRoutesCard.tsx`): the count, **Show** (picks the HTTPRoute tab) and **New mesh route…** (read-only reason as today). Both buttons exist only when the page has the HTTPRoute row. `useMeshRouteCount` and `routeCountError` stay for the Overview.
  - Loading shows "–" and what is being read; a 403 and an error keep today's sentences, with Retry on an error.
- **`CRDInstanceView`:** `origin` is deleted, `onBack` is optional and the "All CRDs" button shows only with it.
- **`TopBar.tsx`:** `meshPage?: MeshPage | null` with **no default** (today's default `"overview"` would name the mesh on every view). Breadcrumb from `meshPage` when set. The picker stays hidden for `mainView === "mesh"`; on a kind page `viewHidesNamespacePicker("crd-instances", …)` decides, unchanged: shown for a namespaced kind, hidden for a cluster-scoped kind and on a state card. Placeholder "Filter meshes…" for `mainView === "mesh"`, else the resource placeholder: the search filters objects.
- **Deleted:** `MeshOtherPage.tsx`, the kind rows, `data-kind-key`, `focusKey`, `onFocused`, the focus effect (`MeshView.tsx:64`), `GroupChip`, `CardSection`, `SECTION_LABEL`, `NoAccess` (already unused), and any other `MeshParts` export left without a reader.

**Exits that stay, each with a visible label:** "Open CRDs" on a card for a mesh that is not found, in the Overview's "What Garita looks for" and on its no-mesh strip (Garita knows no kind there); the Overview's Mesh routes row, which opens HTTPRoutes; "Managed by" and the links of the standard panels, as on Pods. **No control leads from a kind Garita knows to the CRDs page.**

### K2.6 Sidebar sections (frozen)

```ts
// src/utils/sidebarSections.ts (no React) + sidebarSections.test.ts
export const SIDEBAR_SECTIONS = ["Health", "Workloads", "Networking", "Service mesh", "Config & Storage",
  "Access Control", "Cluster", "Helm", "GitOps"] as const;
export type SidebarSectionName = (typeof SIDEBAR_SECTIONS)[number];
export function loadFolded(): SidebarSectionName[];   // localStorage["sidebar-folded"], a JSON array
export function saveFolded(folded: readonly SidebarSectionName[]): void;
```

- The app has no shared preference helper; the pattern is a load/save pair in try/catch, as `loadCrdGrouping` / `saveCrdGrouping` (`src/utils/crds.ts:37`). Unknown names are dropped; a missing, corrupt or blocked store reads as `[]` (all open, the first-run state). A failed write keeps the choice for the session.
- `Sidebar` holds `useState(loadFolded)`; the toggle sets the state and saves in the click handler. No effect, no store.
- `SidebarSection` gets `label: SidebarSectionName`, `open`, `onToggle`. The header is a `<button type="button" aria-expanded aria-controls>`: `ChevronRight` (turned when open, `aria-hidden`), the label, and when folded the count. The count is `Children.toArray(children).length`, never a written number. Accessible name: "Networking" open, "Networking, 7 items" folded (visible digits `aria-hidden`, the rest `sr-only`, as in the group header of `GenericResourceTable.tsx:429`). One item reads "1 item".
- **A folded section still shows the row of the page the user is on** (`items.filter((c) => isValidElement<NavItemProps>(c) && c.props.active)`). So the "exactly one row is lit" rule holds, the palette and the command line can open a page in a folded section, and nothing unfolds by itself.
- The header is a control now, so its text moves from `text-dim` at 10 px to `text-mute` at 10.5 px, with the `focus-visible:ring-2 ring-inset ring-accent/70` ring.
- The button at the top of the scrolling area reads **Collapse all** while any section is open and **Expand all** when all are folded; `aria-label` "Collapse all sections" / "Expand all sections".

### K2.7 Rest of U-K1-4, and the fixes of the K2 re-check

`58a77af` removed one line. Still to remove:
- `YamlSaveGate.tsx`: the `hasForm` and `onOpenForm` props, `dropped`, the `acknowledge` block (`:150`), the callout (`:215` to `:240`), the `dropped.length` conditions (`:102`, `:213`), the `AlertTriangle` and `PRODUCT_NAME` imports. Callers: `CustomResourcePanel.tsx:431`, `DetailPanel.tsx:1508`, `ResourceDetailPanel.tsx:3760`.
- `diffRows.ts`: the `"dropped"` member of `DiffState`, `DELETED`, `tokenizeAt`, `deleteAt`, `compactDeleted`, `getAtPath`, `removePaths`, `droppedRows`, `YamlSaveDiff`. `yamlSaveDiff(live, result)` returns a `DiffResult`.
- `diffRows.test.ts`: the `dropped by schema` block, except the "identical object has no differences" test and its `changeCountText` assertions, which stay.
- `DiffRows.tsx`: the `dropped` entry of the four maps and the branch at `:120`.
- `ConfirmModal.tsx`: `acknowledge` (`:97`, `:146`, `:168`, `:173`, `:179`, `:372`); `YamlSaveGate` was its only caller.
- Comments: `mergePreview.ts:17`, `types/k8s.ts` above `dropped_paths` ("always `[]` since v2.5.0").
- The `dropped_paths` field stays in Rust and in `types/k8s.ts`.

Fixes from the re-check of `99b2a9f` (no must-fix; report in `K2-tech-lead.md`):
- **S1** A delegate VirtualService has no hosts (Istio reference: "It must be empty for a delegate VirtualService."), but the edit form always requires one (`edit/forms/mesh.tsx:105`, `create/forms/mesh.tsx:354`), so it can never be saved. `seedVirtualService` gains `hostsOptional` (no live host); the form then neither blocks nor shows the message. Create is unchanged.
- **S2** A live subset may have no labels (the field is not required), but the form demands one (`create/meshEmit.ts:232`, `create/forms/mesh.tsx:267`). `DrSubset` gains `labelsOptional?: boolean`, set by the seed for such a row. New rows are unchanged.
- **N1** `edit/transforms.ts:742`: compare `wanted ?? []` with `el.match ?? []`, so a live `match: []` yields no patch from an untouched form.

### K2.8 Render-loop risks (vitest runs in node and cannot see one)

| New code | Why it cannot loop |
|---|---|
| `shownCrd` / `meshFirstCrd` | `useMemo` on `[meshPage, meshRows]`. Never an effect that sets `crdTarget`; never `meshRows ?? []` as a dependency (a new array each render). |
| `children` of `MeshView` | Built in render. Do not wrap `MeshView` in `memo` and do not key an effect on `children`. |
| Sidebar folding | `useState(loadFolded)`. Never `useSyncExternalStore` with a snapshot that parses storage: a new array per call re-renders for ever (the `useAppearance` rule in `ui.md`). |
| `MeshView` status effect (existing) | Keyed on the `summary` string. Two `MeshView`s can be mounted (the hidden kind page and the Overview); each has its own state. |

F3 opens every mesh page and folds a section in a running app once before it reports, or says that it could not. U31 repeats it.

### K2.9 Decided here (defaults), and skipped

| # | Decision | Reason |
|---|---|---|
| D1 | The Overview keeps the picker hidden. | It lists no objects and all its numbers are cluster-wide; a picker there would do nothing. |
| D2 | Mesh routes are a tab on the mesh page (the Networking view with the mesh filter), not a link. | U-K2-2, "never leaves the mesh page". It is the same component and panel, so Networking → HTTPRoutes is unchanged. |
| D3 | A tab change clears the search and closes the panel. | Every other kind change does. |
| D4 | Opening a page from the Sidebar shows its first kind; returning to the same page keeps its tab and panel. | As Pods; nothing is stored. Like every resource view, the hidden kind page stays mounted and keeps its 30 s poll behind the Overview, Health or Settings. |
| D5 | The saved-search key stays `crd-instances:<crd name>`, shared with the CRDs page. | Same objects, same filter. |
| D6 | The search set to the new name after a create from a form stays for every kind (`App.tsx:1220`). | Documented in `ui.md` and accepted in UX 30; it only lacks a CHANGELOG line. |
| D7 | The Overview gets the strip and the Pods card look in the last chunk, which may be cut. | The request is about the pages with objects. |
| D8 | On a state card (no kind shown) New and `⌘N` open the blank YAML editor, "New resource…". | What every list without a form does; no extra branch. Before K2 they were inert on mesh pages, and they stay inert on the Overview. |

**Skipped for v2.6.0, per-kind columns** (hosts, mTLS mode, subsets). `CRDResource` is `{ name, namespace, age }` by rule (`resource-types.md`, plan D2). Two ways to get one useful column:
- A curated `summary: String` filled in `list_crd_resources`, which already reads the whole objects: one pure function and its test in Rust (about 60 lines), one field, one column and a header map in TypeScript (about 15 lines), the doc rule, `cargo` gates and `make live`.
- Printer columns through the Table `Accept` header (A.2 DA5): larger, but it serves every CRD, with the columns the CRD author chose and no per-kind table.

Recommendation: skip now, then build printer columns as its own task. The detail panel shows one object's content today.

**Also skipped:** object counts on the tabs (one list call per kind), remembering the tab across restarts, arrow keys in the tabs, a sticky Collapse all, folding by right-click or Alt-click, setting the picker from the enrollment list.

### K2.10 Ownership, chunks and commits

**F3** (frontend-engineer) owns: `src/App.tsx`, `src/components/{Sidebar,TopBar,ClusterOverview,ResourceViews,YamlSaveGate,DiffRows,ConfirmModal,CustomResourcePanel,DetailPanel,ResourceDetailPanel}.tsx`, `src/components/mesh/**`, `src/components/create/{meshEmit.ts,meshEmit.test.ts,forms/mesh.tsx}`, `src/components/edit/{transforms.ts,transforms.test.ts,forms/mesh.tsx}`, `src/utils/{mesh,diffRows,sidebarSections}.ts` with their tests, `src/utils/{resourceQueryKey,mergePreview}.ts`, `src/types/k8s.ts` (one comment), `docs/claude/{ui,resource-types,key-files,writes}.md`. In `ResourceViews.tsx` it touches `CRDInstanceView` only; `ResourceDetailPanel.tsx` and `DetailPanel.tsx` only for K2.7. The main session owns `CHANGELOG.md`, `CLAUDE.md`, `README.md` and `docs/claude/open-items.md`.

One chunk per run; F3 stops and reports after each, and the main session commits.

| Chunk | Content | Commit |
|---|---|---|
| F3a | S1, S2, N1 with one test each; the `ui.md` permission lines (K2.11) | `fix(mesh): …` |
| F3b | K2.3, K2.4, K2.5 without the Overview change; `mesh.test.ts`; docs | `feat(mesh): …` |
| F3c | K2.6 with its test; docs | `feat(sidebar): …` |
| F3d | The K2.7 removals; docs | `refactor(yaml): …` |
| F3e | D7, the Overview look | `style(mesh): …` |

F3b and F3c share no file except `docs/claude/*`, and neither depends on the other. A tech-lead review follows F3b and F3c, then F3e. U31 runs after the last chunk. The release commit is last. M2b (Kubernetes 1.38) keeps its K1.8 condition.

**Gates, every chunk:** `npm run build`, `npx vitest run`, `node --experimental-strip-types scripts/check-emit.ts`; `ui.md` G1, G2, G4, G5 and G6 clean (`mesh/*.tsx` is in the G5 and G6 lists); no component calls `invoke`.
**F3b also:** `grep -rnE "crdOrigin|backToMesh|meshFocus|focusKey|MeshKindOrigin|filterSections|MeshOtherPage|data-kind-key" src docs/claude` returns nothing; `grep -n "crdTarget" src/App.tsx` shows only its state, its setters, comments and the `shownCrd` line; `grep -rniw "running\|healthy" src/components/mesh` matches only `MESH_INTRO`.
**F3d also:** `grep -rnE "acknowledge|onOpenForm|droppedRows|removePaths|getAtPath|\"dropped\"" src` matches only the `"dropped"` fixture in `meshEmit.test.ts`.
Run the searches above whose pattern holds a quote or `\|` with the Grep tool, not through `rtk grep` (CLAUDE.md, Team protocol).
**Before the release commit:** `cargo check` and `cargo test --lib` after the version bump; no Rust source changes in K2, so `make live` is not repeated.

**Hard rules:** no `ResourceType` is added, so the per-kind tables, `CLUSTER_SCOPED_KINDS` and `viewHidesNamespacePicker` are untouched. Writes keep `invokeWrite`, the PREVIEW-GATE and `contextLabel` / `contextColor`, because the hosts are the same. No security review: no command, capability, dependency or Secret path changes.

### K2.11 Docs and CHANGELOG

- `ui.md`: **Service mesh (v2.5.0)**: Sidebar, Pages, TopBar, "Origin of the objects list" (replaced by the K2.2 frame rule, the `shownCrd` rule and the pin), K1.5 create polish, Tests. **CRDs page:** the objects-list paragraph (no mesh Back) and the host rule. **RBAC hints:** it asks `delete`, `update`, `create` and `patch`. **Forms:** the pencil uses the `patch` check; a delegate VirtualService and a subset without labels can be saved. New section **Sidebar sections (v2.6.0)**. `ConfirmModal` props: remove `acknowledge`.
- `resource-types.md`: **Entry** and **Panel host rule** (`shownCrd`, the two new clearing sites, the HTTPRoute tab that uses `selectedResource`); Service mesh kinds (sections only for an installed mesh; Cilium has More kinds).
- `key-files.md`: the Sidebar, `mesh/` and `YamlSaveGate` rows; a `sidebarSections.ts` row.
- `writes.md`: the `dropped_paths` section keeps its first paragraph and loses the "unreachable acknowledgement" one (the last sentence, on unknown `metadata.*` fields, stays); "Custom resources" loses the `hasForm` / `onOpenForm` sentence.
- Main session: `open-items.md` (delete the "Save and drop N fields" row; the service mesh row: the new pages and the folded Sidebar by sight), `CLAUDE.md` (the doc-map row "the custom resource list's origin and Back" becomes "the kind tabs and the objects list in the page"; the v2.6.0 Testing lines), `README.md:99`.

CHANGELOG `[Unreleased]`:
- Added: "**Foldable sidebar sections.** Click a section's heading to fold it; a folded section shows how many items it holds and still shows the page you are on. **Collapse all** and **Expand all** are at the top. Garita remembers the folded sections on this computer."
- Added: "**New mesh route…** on a mesh page opens New HTTPRoute with **Service (mesh)** chosen. HTTPRoute backends show their share of the traffic next to the weight."
- Changed: "**The service mesh pages show their resources in place.** Istio, Linkerd, Cilium and Other meshes now work like the Pods page: a summary on top, a tab per kind, the objects of that kind in a table, and the details at the right when you click a row. They follow the namespace picker. Picking a kind no longer opens the CRDs page's list. Mesh routes are a tab too, and Cilium's other kinds are listed."
- Changed: "**The New menu names the kind** on a list with a guided form, and after you create an object with a form the list is filtered to its name."
- Fixed: nothing for S1, S2 and N1; those forms are new in this version.

### K2.12 UX doc 27 and earlier decisions this voids

- 4.1 (origin, Back, shared breadcrumb), 4.3, 4.4 rules 1 to 4, 6 and 8, 4.5 for the kind pages, 6.2 kind rows and link rows, 6.5 disclosures, finding S2 and the override "Picker hidden on mesh pages". K0.4 first bullet (breadcrumb) is reversed.
- A.2: "Namespace picker hidden on mesh pages" (now the Overview only), T3-5 (the origin flag is now the page), T3-7 for Cilium ("curated only"). "One home for routes" (brief 2.3) holds for the list itself; the mesh page shows the same view filtered.
- Section 14: checks 1, 3, 4, 6 and 10 are replaced by K2.13; 2, 5, 7 to 9, 11 to 13 stand; 14 was already void.

### K2.13 Acceptance checklist (U31)

Mesh pages
1. Click Istio: the Istio row alone is lit, the breadcrumb reads `istio`, the strip, the tabs and the VirtualService table show. Nothing says "custom resources" or "All CRDs".
2. Click a row: the panel opens at the right with the list still visible. Esc closes the panel, not the page. The YAML tab, the form pencil and delete work from there.
3. Pick another kind: the panel closes, the search clears, the table starts at the top. Go back: no old panel appears.
4. New {Kind} in the title row, the TopBar New entry and `⌘N` open the same form. On a kind without a form the TopBar says "New resource…".
5. Pick Routes, HTTPRoute: only routes with a Service parent, their normal panel and the mesh edit form. Show and New mesh route… on the card stay on the page; after a create the new route is in the table.
6. Change the namespace: the table follows, the strip does not. A cluster-scoped kind (Cilium, CiliumClusterwideNetworkPolicy) and the Overview show no picker.
7. Switch the context on a mesh page: the panel, the creator and any delete confirm close; the page shows the new cluster's first kind, or its "not installed" card. Then open Overview, Istio, Overview, Istio, by the Sidebar and by `⌘K`: each opens, one row is lit, and Istio comes back on the tab it was left on.
8. Refresh and `r`: detection, the strip and the table re-read. With a YAML edit open in the panel, a failed detection does not close it.
9. From the CRDs page, Instances: the CRDs row is lit, All CRDs goes back, and no mesh frame shows. Then Istio, then CRDs again: no left-over panel or kind.
10. Other meshes with two found meshes: one tab group each. One found and one failed: the found one works and the failure is a line with Retry.
11. No access to list a kind: the message is in the table; the other tabs still work.
12. 1024 x 640 and 1280 x 800, panel open and closed, both themes: the tabs wrap, no label is cut, the table keeps a usable height.

Sidebar
13. Fold and unfold by mouse, Enter and Space; the state survives a restart. The count equals the rows shown when open.
14. Fold the section of the open page: its row stays, lit. Open a page of a folded section from `⌘K`: its row appears there.
15. Collapse all, then Expand all; the label follows. After Collapse all, unfolding one section turns the button back to "Collapse all".
16. A screen reader says the section name, the count when folded, and expanded or collapsed. The heading passes AA in both themes.

YAML save
17. Review & save on a ConfigMap and on a custom resource: the diff, "No differences.", a rejected and an unavailable preview behave as before.
18. No page re-renders without end: open each mesh page and leave it for a minute with the developer tools open (no requests beyond the normal polls, no "Maximum update depth" error).

### K2.14 Amendments (user decisions, 2026-12-16 to 2026-12-19)

Built after the K2 freeze. Where this differs from K2.1 to K2.13, this wins.

1. **Kinds move from tabs to the Sidebar** (option 2 of `docs/ux/service-mesh-page-options.html`; plan `docs/plan-service-mesh-sidebar-kinds.md`). On a kind page the `meshSections` groups sit under the active mesh row, and each group folds. This voids the tabs of U-K2-2, the tab rows in the K2.2 sketch, the `MeshKinds` bullet of K2.5 (it now shows the open kind's name and notes) and the tab wording of checks 1, 5, 7 and 10 to 12 in K2.13. `shownCrd`, `pickMeshKind` and the pin are unchanged.
2. **Two rows are lit on a kind page**, the mesh row and the kind row. This replaces "exactly one row is lit" (K2.6, checks 1 and 7). The folded count stays the section's own rows, so Service mesh always says 5.
3. **Overview detail pane** (plan `docs/plan-service-mesh-overview-detail-pane.md`). A mesh row opens a pane beside the Overview instead of the mesh page; **Open {mesh} page** is in the pane. It reads the detection rows only.
4. **Configuration summary in the custom resource panel.** `get_custom_resource` gains `configuration_summary`, built in Rust. This voids "there is no Rust work", "No security review" and "`make live` is not repeated": it needed a security review of `mesh_configuration_summary`, the cargo gates and one `make live` run. All ran on 2026-12-18: no must-fix in the app, the should-fix findings on misleading policy summaries are fixed, and `make live` passed (30 + 1) on 55a623d, before those fixes. It was not repeated: the harness has no mesh CRDs, so the summary is always `null` there. The security re-check of those fixes (2026-12-19) accepted them with no must-fix; what it left open is in `open-items.md` (the mesh configuration summary and the rtk hook).
5. **F3b gate:** `grep -rniw "running\|healthy" src/components/mesh` now matches two lines, `MESH_INTRO` and the pane's sentence that says the same.
6. **Native `<select>` follows the theme** through a theme-scoped `color-scheme` (2026-12-18). This replaces the v1.4.2 rule that no `color-scheme` is set.
7. **M2b ran (2026-12-18).** Kubernetes 1.38 went GA on 2026-12-16, so the K1.8 condition was met. `covers_up_to` is `1.38`, with four new entries for `resource.k8s.io/v1beta1`. Evidence: the diff of `api/discovery/aggregated_v2.json` between the tags v1.37.0 and v1.38.0, and the API lifecycle functions in the source; the deprecation guide did not list this removal yet. The `omitPartiallySetCPUMemLimits` finding is in `open-items.md`.
8. **Release (2026-12-19).** The user asked for the merge to `main` and the tag `v2.6.0` without a Release run, because the GitHub Actions quota is out. The merge commit carries `[skip ci]`; the run is dispatched by hand later (`build-and-release.md`). The mesh forms have not been used against a real mesh cluster; that check stays open in `open-items.md` and `docs/ux/30-v2.6.0-acceptance.md`.

---

## Addendum K1 (2026-12-13)

Kickoff audit of the P2 parts (A.3 "P2", A.4 P2, A.5 waves 3 and 4, A.6 P2, A.8 P2, A.9; brief sections 3, 4.8, 5 "P2 writes (sketch)", 6; UX doc 27 section 9 and the form checks of section 14) against `feat/v2.6.0` at `d884ecd` (v2.5.0 `0b0d300` plus a docs-only merge). **This addendum wins over Addendum K0 and Addendum A.** Every P2 claim not named here was checked and holds. The claim table with file:line evidence is in `.claude/checkpoints/feat-v2.6.0/K1-tech-lead.md`.

### K1.1 Rust contract (frozen; R2)

Two new commands in `commands/crds.rs`, registered in `lib.rs` (the `crds::{…}` import and `generate_handler!`; `build.rs` declares no app manifest, so nothing else). Both take the eight flat fields of the v2.4.1 commands and call `cr_request` first, before `client_for_context`.

```rust
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, as the v2.4.1 six
pub async fn get_custom_resource_json(
    context: String, group: String, version: String, kind: String, plural: String,
    scope: String, namespace: String, name: String,
) -> Result<serde_json::Value, String>;

#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn patch_custom_resource(
    context: String, group: String, version: String, kind: String, plural: String,
    scope: String, namespace: String, name: String,
    patch: serde_json::Value, dry_run: Option<bool>,
) -> Result<String, String>;
```

- **`get_custom_resource_json`** returns the object **raw**, as `get_resource_json` does: `serde_json::to_value(&DynamicObject)`, no filtering, no status stripping, no neat. Errors: `Failed to connect: {e}`, `Failed to get {kind}: {e}` (**a 404 is an `Err`**, like `get_resource_json` and the YAML reads; `ResourceEditor` already shows `liveError`), `Failed to serialize {kind}: {e}`. No `log_read` (like `get_custom_resource`).
- **`patch_custom_resource`** sends `Patch::Merge(&patch)` with `PatchParams { dry_run: dry_run.unwrap_or(false), ..Default::default() }`. No field manager, no SSA, no strategic merge: `grep -rn "Patch::Strategic" src-tauri/src` stays one hit (`pods.rs:734`). Ok strings are `patch_resource`'s, because `ResourceEditor` treats a dry-run reply without "dry run" as a real write: `{kind}/{name} would be patched (dry run)` and `{kind}/{name} patched`. Error: `Failed to patch {kind}: {e}`.
- **Journal.** `log_write(&context, "patch", &cr_journal_kind(&plural, &group), &namespace, &name, Some(&patch), &result)` on **every attempt that is not a dry run, failures and `cr_request` refusals included** (the body runs in an `async` block, as `apply_custom_resource_yaml` does). A dry run is not logged (as `patch_resource`).
- **Tests.** `assert_six_refuse` covers all eight commands: both new ones refuse an empty group and `x/../../api` before connecting. No other unit test is needed (no new pure logic).
- **Parameters.** `dry_run` is `Option<bool>` (hard rule). `patch` is required (a new command with one caller).

| Rust param | JS arg | `get_custom_resource_json` | `patch_custom_resource` |
|---|---|---|---|
| `context: String` | `context` | yes | yes |
| `group: String` | `group` (from `crdRef(crd)`) | yes | yes |
| `version: String` | `version` (`crdRef` = `crdReadVersion(crd)`) | yes | yes |
| `kind: String` | `kind` | yes | yes |
| `plural: String` | `plural` | yes | yes |
| `scope: String` | `scope` (`"Namespaced"` / `"Cluster"`) | yes | yes |
| `namespace: String` | `namespace` (`""` for a cluster-scoped object) | yes | yes |
| `name: String` | `name` | yes | yes |
| `patch: serde_json::Value` | `patch` | no | yes |
| `dry_run: Option<bool>` | `dryRun` | no | yes |
| returns | | `serde_json::Value` (TS `Record<string, any>`) | `String` |

### K1.2 Frontend contract (frozen; F2)

- **Hooks** (`useResources.ts`):
  - `useCustomResourceJson(context: string, crd: CRD | null, namespace: string, name: string, enabled: boolean)`: key `["resource-json", "cr", context, crd?.name, crdReadVersion(crd), namespace, name]`, `invoke<Record<string, any>>("get_custom_resource_json", { context, ...crdRef(crd!), namespace, name })`, `enabled: enabled && !!context && !!crd && !!name`, `staleTime: 0`, `retry: false` (as `useResourceJson`).
  - `usePatchCustomResource()`: variables `{ context: string; crd: CRD; namespace: string; name: string; patch: Record<string, any>; dryRun?: boolean }`, `invokeWrite<string>("patch_custom_resource", { context, ...crdRef(crd), namespace, name, patch, dryRun })`. `onSuccess`: return on `dryRun`; else invalidate `["crd-resources", context]`, `["custom-resource", context]`, `["resource-yaml"]` and `["resource-json", "cr", context]`.
  - `useCustomResourcePermissions` returns `{ canDelete, canUpdate, canCreate }`: a third check, verb `create`, with the same namespace and fail-open rules. `crDeniedReason(verb: "delete" | "update" | "create", plural, namespace)`; `crds.test.ts` gains the `create` sentence.
- **`writeBackstop.test.ts` needs no edit** (A.3 and A.8 said "added to"): it has no command list; it matches every `invoke` / `invokeWrite` call by the `WRITE_VERBS` regex, which already holds `patch_`. The gate is that the test passes with `usePatchCustomResource` on `invokeWrite`; `get_custom_resource_json` is a read (`get_`) and stays on `invoke`.
- **`ResourceCreator` gets `crd?: CRD`, not `customKind?: string`** (A.3 and DA10 corrected): a `<plural>.<group>` string carries no version, and a mesh form must emit the `apiVersion` discovery reports. `App.tsx` passes `crd={activeResource === "crd-instances" ? crdTarget ?? undefined : undefined}`. With `crd` and a registered form: form mode, title `New {meshKindLabel(crd.group, crd.kind)}`. With `crd` and no form: today's blank YAML editor, unchanged. The reset effect also keys on `crd?.name`. With `crd`, an explicit `create` denial (`useCustomResourcePermissions(context, crd, namespace)`) disables Create and Dry run and prints `crDeniedReason("create", …)` as a visible line (TopBar New and `⌘N` bypass the list's New button).
- **Mesh create forms** take `MeshCreateFormProps extends CreateFormProps { apiVersion: string }` (`${crd.group}/${crdReadVersion(crd)}`), and their `namespace` is the picker's value with `"all"` mapped to `""` (UX 9.1 "Pick a namespace." is adopted for the three Istio forms only; the built-in forms keep the creator's `default` prefill). `CreateFormProps` itself gains one optional field, `parentKind?: "Gateway" | "Service"`, read only by `HttpRouteForm` (default `"Gateway"`); it exists for the K1.5 polish item "New mesh route…" and is not added if that item is cut.
- **Registries.** `MESH_CREATE_FORM: Record<string, (p: MeshCreateFormProps) => JSX.Element>` in `create/registry.ts` and `MESH_EDIT_FORM: Record<string, EditForm>` in `edit/registry.ts`, keyed by `crd.name`: `virtualservices.networking.istio.io`, `destinationrules.networking.istio.io`, `peerauthentications.security.istio.io`. Keyed by the CRD name, so the forms show from both origins (a mesh page and the CRDs page); no origin check. `EDIT_FORM.httproute = HttpRouteEditForm` (in `edit/forms/networking.tsx`, `NETWORKING_EDIT_FORMS`).
- **`ResourceEditor` gets `crd?: CRD`.** With it: `Form = MESH_EDIT_FORM[crd.name]`; `live` from `useCustomResourceJson`, the patch through `usePatchCustomResource`. Both read hooks are called every render with exclusive `enabled` flags, `useResourceJson(…, open && !crd)` and `useCustomResourceJson(…, open && !!crd)` (otherwise `get_resource_json` runs with `"crd-instances"`, which `gvk_for` refuses), and `live`, `liveError`, `liveFetching` come from the enabled one; `crd` picks the patch hook, as in `YamlSaveGate`; the kubectl equivalent is `patchEquiv({ …, kind: crdKubectlNoun(crd), … })`. `kubectlNoun` returns an unknown kind unchanged and the three P2 kinds are namespaced, so `patchEquiv`'s `-n` is right and `kubectlEquiv.ts` does not change (a cluster-scoped form would need a scope argument first). `resourceType` stays required; `CustomResourcePanel` passes `"crd-instances"`. The ignored-dry-run branch also invalidates the K1.2 custom resource keys.
- **Entry points.** `CRDInstanceView` gets `onCreate?: () => void`; when `MESH_CREATE_FORM[crd.name]` exists it renders **New {label}** in the title row (`extra` slot), with `disabledAttrs(reason)` and the reason as visible text: "Read-only mode.", then `crDeniedReason("create", crd.plural, namespace)` on an explicit denial. `App.tsx` wires it to `openCreator`. `CustomResourcePanel` gets the header pencil **Edit with form** (`aria-label="Edit {label} {name} with a form"`) only when `MESH_EDIT_FORM[crd.name]` exists; reason read-only, then the `update` denial; it opens `ResourceEditor` with `crd`. `ResourceDetailPanel`'s `editorReason` gains a third reason for `httproute` only, after read-only and RBAC: `!isMeshRoute(resource.item)` gives "This form edits mesh routes (Service parent). Use YAML for Gateway routes." (T3-2; the pencil already uses `disabledAttrs`).
- **React-free code.** `serialiseHttpRoute` and its emit helpers move out of `create/forms/networking.tsx` (a JSX file that `check-emit.ts` cannot import) into a new `src/components/create/meshEmit.ts`, beside the three Istio serialisers, with `meshEmit.test.ts`. The edit transforms (`buildHttpRouteNext`, `buildVirtualServiceNext`, `buildDestinationRuleNext`, `buildPeerAuthenticationNext`) go into `edit/transforms.ts`, tested in `transforms.test.ts`. `scripts/check-emit.ts` gains the Service-parent emit and the clone-survival assertions (A.8). **Before the move**, F2 adds a `check-emit.ts` case that pins today's Gateway-parent HTTPRoute output byte for byte (the `cm` / `sec` byte-identity case is the precedent); it stays green after the move and after Attach to is added.

### K1.3 Field paths and edit rules (frozen; F2)

Emitted and edited paths (Istio API reference; the version is whatever discovery reports):
- **VirtualService:** `spec.hosts[]`; `spec.gateways[]` (omitted when empty); `spec.http[]` with `match[].uri.{prefix | exact | regex}` (`match` omitted when empty), `route[].destination.host`, `route[].destination.subset` (omitted when blank), `route[].destination.port.number` (omitted when blank), `route[].weight` (omitted when blank). The weights line is the non-blocking hint of A.2.
- **DestinationRule:** `spec.host`; `spec.trafficPolicy.tls.mode`; `spec.trafficPolicy.loadBalancer.simple`; `spec.subsets[].{name, labels}`. "Default (inherit)" emits no `tls` on create.
- **PeerAuthentication:** `spec.selector.matchLabels` (whole-namespace scope: no `selector`); `spec.mtls.mode`.
- **HTTPRoute, Service parent:** `{ group: "", kind: Service, name, port }`, `port` only when set, never `sectionName`; no `hostnames` in Service mode (T3-3).

Edit rules, every form:
- Clone `live`, mutate only the modelled leaves. Arrays (`http`, `route`, `subsets`, `rules`, `backendRefs`, `parentRefs`) are cloned from `live`, their elements mutated in place, and replaced whole by the merge patch. The A.8 tests assert that the edited element's own unmodelled fields survive.
- A select set to Default, or a field set blank, deletes only its own leaf (`tls.mode`, `loadBalancer.simple`, `destination.subset`, `destination.port`, `weight`), never a parent object that holds unmodelled keys.
- A live value outside the form's options (TLS `MUTUAL`, a `consistentHash` load balancer, a match on headers) is kept and shown as read-only text, never rewritten.
- PeerAuthentication: switching scope from labels to whole namespace removes `spec.selector` (`null` in the patch, from `mergePatch`).

### K1.4 UX doc 27 parts that are void or amended (build and accept against this list)

1. **9.5 PeerAuthentication "Existing policy note": cut** (named skip). It needs each object's `spec.selector`, and `list_crd_resources` returns identity only (`CRDResource { name, namespace, age }`); building it costs one read per object on every form open.
2. **9.7 "Kind not served": void.** Unreachable: mesh kind rows exist only for served kinds (A.2), and the CRDs page disables Instances for an unserved CRD.
3. **9.1 and the 9.4 wireframe, Name and Namespace shown disabled on edit: void.** `writes.md` "Never add a field just to disable it"; the `ResourceEditor` header already shows `{namespace}/{name}`.
4. **9.1 managed-by banner copy: the existing banner stays** (`resolveManagedBy`, "Managed by {app} — changes will be reverted on the next sync."). One banner for every edit form.
5. **9.4 "Edit in YAML" (UX 15.5 decided):** static text "Edit in the YAML tab." No hand-over from the editor to the panel.
6. **9.4 and 9.7 host states:** the two hosts keep their existing states (the load error line, the spinner, the status slot with the server message verbatim, the 2 s close after success). No Retry in the editor, no "This HTTPRoute no longer exists." line, no "Creating…" / "Try again" labels. Validation messages show inline at their field; the frozen `onChange(yaml | next, valid)` contracts carry no message, so there is no host-level "first problem" line.
7. **9.1 "Disabled, never hidden" applies to the new controls**: New {Kind}, the panel's Edit with form, the HTTPRoute pencil reason and the creator's create-denial line. The hosts' Create, Dry run and Save changes keep their native `disabled` (a change there changes every kind; recorded for U30).
8. **9.5 DestinationRule `MUTUAL` "listed disabled": void.** `SelectField` has no per-option disabled state, and a primitive gets no per-kind branch. `MUTUAL` is not in the options; the hint says "MUTUAL needs certificates; use YAML." On edit, a live `MUTUAL` is kept (K1.3).
9. **9.1 and 9.7, a failed or forbidden list turns the field into a text input: void.** `SelectField allowCustom` (its "custom…" option) already lets the user type a name when the list is empty or failed. No new primitive behaviour.
10. **8.2, the second New button in the empty state: void.** The title-row button is on screen in every body state (`GenericResourceTable.tsx:315-363` renders the title row outside the body's state branch), so no second button and no new table prop.
11. **9.2, New on a custom resource list with no form:** unchanged (blank YAML through `create_resource_from_yaml`, which resolves the plural from discovery since v2.5.0).

### K1.5 Polish (built last, cuttable; user call U-K1-5)

P-a weight share text ("about 90 %"); P-b DestinationRule subset rename note; **New mesh route…** on the Mesh routes card plus Attach to defaulting to Service from a mesh entry (the only user of `CreateFormProps.parentKind`, K1.2); the TopBar menu label **New {Kind}…** on a list with a form (otherwise "New resource…" stays); after a create from a form, the objects list search set to the new name. A cut item is recorded here with the section 14 check it voids (none of checks 15 to 21 depends on these).

### K1.6 Ownership, order and gates (replaces A.5 rows R2 and F2)

- **R2** (rust-engineer) owns `src-tauri/src/commands/crds.rs`, `src-tauri/src/lib.rs`, `src-tauri/src/live/crds.rs`, `docs/claude/resource-types.md` (the Commands paragraph at line 176: the two new commands, `dry_run` their one optional parameter, and the Journal rule of `patch_custom_resource`), `docs/claude/diagnostics.md` (line 56, the payload per site: `patch_custom_resource` the merge patch) and `docs/claude/live-verification.md` (the `live/crds.rs` row). With U-K1-2 (b): also the replace guard in `crds.rs`. R2 does not edit `writes.md` or `key-files.md` (one owner per file per wave).
- **F2** (frontend-engineer) owns `src/components/create/**`, `src/components/edit/**`, `src/components/ResourceCreator.tsx`, `src/components/CustomResourcePanel.tsx`, `src/components/ResourceDetailPanel.tsx`, `src/components/ResourceViews.tsx` (`CRDInstanceView` only), `src/App.tsx`, `src/hooks/useResources.ts`, `src/utils/crds.ts` + `crds.test.ts`, `scripts/check-emit.ts`, all of `docs/claude/writes.md` and `docs/claude/key-files.md` (new files, and the two new command names in the `crds.rs` row; the Custom resources "Journal" line gains `patch_custom_resource`; with U-K1-2 (b), the `writes.md:239` sentence that says the route is open), and `docs/claude/ui.md`. The lines that describe R2's commands or guard are written only in an F2 commit after R2's commit, so each doc line ships with or after its behaviour. Polish adds `src/components/TopBar.tsx` and `src/components/mesh/MeshRoutesCard.tsx`. U-K1-3 (a) adds `src/utils/mesh.ts` + `mesh.test.ts`, `src/components/mesh/MeshView.tsx` and `MeshOverview.tsx`; U-K1-4 (a) adds `src/components/YamlSaveGate.tsx`, `src/components/DiffRows.tsx` and `src/utils/diffRows.ts` + `diffRows.test.ts` (the TS `YamlSavePreview.dropped_paths` field stays, the Rust IPC shape is frozen). Not `writeBackstop.test.ts` (K1.2), not `kubectlEquiv.ts`.
- **Main session** owns `CHANGELOG.md`, `CLAUDE.md` and `docs/claude/open-items.md` (edited in the commit of the behaviour it describes).
- **Order.** F2's code depends only on K1.1 and K1.2 and may start with R2. F2's HTTPRoute chunk calls no new command, so it and its doc edits may be committed before R2's. One-way: R2's commit before F2's commits that use or describe the two new commands (or the U-K1-2 guard) and before any end-to-end check of the Istio forms in the app. No Rust task waits for F2.
- **R2 gates:** `cargo check`, `cargo test --lib`, `cargo clippy` (MSVC recipe); `grep -rn "Patch::Strategic" src-tauri/src` one hit; `make live` (check `docker info` first). **What `make live` must prove** (`live/crds.rs`, the `Role` stand-in, its own namespace): (1) `get_custom_resource_json` returns the raw object: `apiVersion` `rbac.authorization.k8s.io/v1`, `kind` `Role`, `metadata.resourceVersion` and `metadata.managedFields` present, `rules[0].verbs` `["get"]`; (2) a dry-run `patch_custom_resource` returns a string with `(dry run)` and kubectl still shows `get`; (3) a real merge patch that sets one label and a new `rules` list returns `Role/garita-cr patched`, `rules` is replaced whole (`get list`), and a label set by kubectl before the patch survives (maps merge by key); then a patch with that new label set to `null` removes only that key; (4) on a missing name, `get_custom_resource_json` is an `Err` starting `Failed to get Role` and `patch_custom_resource` an `Err` starting `Failed to patch Role`.
- **F2 gates:** `npm run build`, `npx vitest run`, `node --experimental-strip-types scripts/check-emit.ts`; no component calls `invoke`; the word "Apply" in none of the new form strings (UX check 20); `ui.md` G1 to G6 clean for the new files.
- **Owed to a real cluster** (kind has neither Istio nor the Gateway API CRDs, and the harness writes no cluster-scoped object, T51-6): each Istio form's create and edit, including a validating-webhook refusal shown verbatim, and the HTTPRoute Service-parent create and edit. The main session adds them to the service mesh row of `open-items.md`.
- **Security review.** K0.6 waived the gate because v2.5.0 added no write command; P2 adds one, so a **security-engineer review runs after R2's commit** (in parallel with F2), scoped to the two commands (`cr_request` first, merge patch only, error and Journal text), `usePatchCustomResource` on `invokeWrite`, and the deps chore if it joins v2.6.0. Known and accepted: the webview can call `patch_custom_resource` on any custom resource, including an ArgoCD Application; that is a strict subset of what `apply_custom_resource_yaml` already allows, and the webview is not a security boundary.
- **No UX preflight before F2.** UX doc 27 section 9 was reviewed by T3 (A.2) and is amended here; U30 accepts against section 14 with A.2, K0.4 and K1.4 applied.

### K1.7 User calls opened by K1 (answers go in the ledger and, once decided, here)

Each has options in the K1 checkpoint report; the default is given here.
- **U-K1-1, Kubernetes 1.38 deprecations (M2b):** default (a), a conditional M2b task in v2.6.0 if 1.38 is GA (planned 2026-12-16) before the release commit, with the `omitPartiallySetCPUMemLimits` re-check.
- **U-K1-2, ArgoCD Application replace from the CRDs page (FB1-2):** P2 neither widens nor closes it. Default (b), close it now. R2: `preview_custom_resource_yaml` and `apply_custom_resource_yaml` return `Err("Unsupported resource type: applications.argoproj.io")` after `cr_request` and before connecting, keyed on group `argoproj.io` **and plural `applications`** (the plural is what reaches the URL; `kind` is never checked against it); the apply still logs the attempt; a unit test pins it. F2: when `crd.name === "applications.argoproj.io"`, the panel's YAML Edit, Review & save and `⌘S` are disabled with "ArgoCD Applications are edited from the ArgoCD view. A YAML replace would rewrite their sync operation and status." (after read-only and RBAC), so the gate's "Save without preview" path is never reached.
- **U-K1-3, U29 nits:** S1 to S3 are already fixed at `d884ecd`. Default (a): N4, N2 and N3 in F2's polish chunk; the main session logs N1 and N5 to N13 in `open-items.md`.
- **U-K1-4, the dead "Save and drop N fields" state:** default (a), F2 removes it in its own last commit (the IPC field `dropped_paths` stays).
- **U-K1-5, P2 polish (K1.5):** default (a), keep it and build it last.
- **U-K1-6, dependencies:** default (c), the deps chore runs on `main` now, apart from this branch: #27 and #18 together (each fails `tauri build` alone), licences, a security-engineer check of the updater bump; then `main` is merged into `feat/v2.6.0`. (c) needs the user to allow a second branch and pull request (the run rule pushes only this branch); without that, the default is (b), the same chore as a main-session commit on this branch after F2, inside the security review.
- **U-K1-7, `[skip ci]`:** the quota premise looks stale (the repo is public and Actions ran on 2026-12-13). Default (a), drop it for this run. The rule is the user's to change.

### K1.8 User decisions (2026-12-13)

- **U-K1-1:** (a). Conditional M2b: if Kubernetes 1.38 is GA before the v2.6.0 release commit, a rust-engineer task updates `src-tauri/data/deprecated-apis.json` (`covers_up_to` 1.38) and the `deprecations.rs` assertion and re-checks `omitPartiallySetCPUMemLimits` (finding only); the main session updates `open-items.md`.
- **U-K1-2:** (b). Close the CRDs-page ArgoCD Application replace in v2.6.0, as K1.7 describes: R2 refuses in both commands (group `argoproj.io`, plural `applications`) with a unit test; F2 disables the panel's YAML edit, Review & save and `⌘S` with the visible reason. Reads stay.
- **U-K1-3:** (a). N4, N2 and N3 in F2's polish chunk; the main session logs N1 and N5 to N13 in `open-items.md`.
- **U-K1-4:** (a). F2 removes the dead "Save and drop N fields" state in its own last commit; the `dropped_paths` IPC field stays.
- **U-K1-5:** (a). K1.5 polish kept, built last.
- **U-K1-6:** (b). The dependency update joins v2.6.0 as a commit on `feat/v2.6.0` after F2 (task D1): #27 (cargo) and #18 (npm) together so the Tauri crate and npm plugin versions match, `THIRD_PARTY_LICENSES` regenerated, the updater plugin bump inside the security-engineer review; #25 (actions) rebased onto the new base if it still applies. Not on `main` separately.
- **U-K1-7:** (b). Keep `[skip ci]` on every commit, the tagged release commit included; the Release run is dispatched by hand from the tag.

---

## Addendum K0 (2026-12-11)

Kickoff audit of A.3 to A.8 against `0b09b2e` (v2.4.2 merged: kube 5.3, k8s-openapi 0.29 `v1_37`) and the kube-client 5.3.0 source. **This addendum wins over Addendum A.** Every A.3 to A.8 claim not named here was checked and holds. The R-M corrections (M1, M2) are in `docs/impl/k8s-1.36-1.38-support.md` section 11, "K0 corrections".

### K0.1 Contract (A.3)

1. **`presence.rs` reuse needs a wider type.** `GroupLookup::Served` carries only plural names per version (`presence.rs:31-60`); a `MeshResource` also needs the kind and the scope. R1 widens it to `Served(Vec<(String, Vec<ServedResource>)>)` with `pub(crate) struct ServedResource { plural: String, kind: String, namespaced: bool }`, filled from `versioned_resources` (`ApiResource.plural`, `ApiResource.kind`, `ApiCapabilities.scope`). `presence_state` compares `plural`; the `served()` helper in `presence::tests` follows. `GroupLookup`, `ServedResource` and `lookup_from` become `pub(crate)`. Reason: one place keeps deciding `MissingApiGroup` (absent) versus any other error (unknown).
2. **Discovery call count.** "One `Client::list_api_groups()` call" is true only for the match step. Each `discovery::group` lists `/apis` again (kube-client 5.3 `discovery/oneshot.rs:40`), and `ApiGroup::query_apis` is `pub(crate)`, so the first list cannot be reused. Accepted, as `list_api_presence` already does; the 5 min `staleTime` bounds it. `Discovery::run` is not a substitute: one failed group fails the whole run, which breaks the per-row `unknown` rule. Subresources need no code: kube's parser leaves them out of `versioned_resources`.
3. **`NamespaceRow.annotations`, Rust side (frozen).** `pub annotations: BTreeMap<String, String>` beside `labels` in `namespaces.rs`: `metadata.annotations` minus `kubectl.kubernetes.io/last-applied-configuration`, `{}` when absent. The serialised-names test (`namespaces.rs:185`) gains `"annotations"`. The command is `list_namespace_rows` (`namespaces.rs:68`), not `list_namespaces` as A.3 says; no signature change. TS stays as A.3 (`annotations: Record<string, string>`). The enrollment card and the Overview read it through the existing `useNamespaceRows` (same `["namespaces", ctx]` key): no new query.
4. **`MESH_QUERY_KEY`** is the string `"mesh-apis"`, like the `HEALTH_QUERY_KEY` values; the query key is `[MESH_QUERY_KEY, ctx]`. `MainView` is in `src/utils/resourceQueryKey.ts:57`.
5. **Sidebar CRDs row.** The Sidebar has no `crdOrigin`, and `App.tsx:617` passes `active = ""` off the resources view. The rule is `active === "crd" || (active === "crd-instances" && !meshActive)`: `meshActive` already carries the origin on `crd-instances` (UX 4.1). No new prop.
6. **T3-8 create rule (frozen; "as apply_file.rs does" was ambiguous).** `create_resource_from_yaml` parses first (unchanged errors, before connecting), then connects and calls `discovery::pinned_kind` for the `ApiResource` and the scope. A discovery failure is `Err("Failed to discover {apiVersion} {kind}: {e}")`, the `apply_file.rs` text. The URL scope comes from `ApiCapabilities.scope`: cluster-scoped uses `Api::all_with` and ignores a `metadata.namespace` in the YAML (the Journal logs `""`); namespaced uses `Api::namespaced_with(metadata.namespace)`, and an empty `metadata.namespace` returns `Err("Missing required field: metadata.namespace")` before the POST. There is no fallback to the context's namespace (`apply_file::parse_doc` has one; create keeps its explicit rule). A missing `apiVersion` keeps today's `"v1"` default. Both changed cases failed at the server before, so nothing that worked changes; `writes.md` and the CHANGELOG Fixed line say so. That the API server accepts a cluster-scoped create whose body carries a `metadata.namespace` is expected, not observed: R1's live test (K0.3) proves it. If the server refuses it, create strips `metadata.namespace` from the body for a cluster-scoped kind, and the CHANGELOG line says that instead.

### K0.2 Gates (A.8)

- The plural gate is `grep -rn "kind_to_plural(" src-tauri/src` returns nothing (with the parenthesis). The comment mentions at `apply_file.rs:11` and `pods.rs:1540` are history and may stay; the bare-name grep would force edits outside R1's files.

### K0.3 Ownership and order (A.5, A.7)

- **F1 depends only on A.3 and this addendum, and shares no file with R-M or R1**, so it may start before R-M. R1 still runs after R-M is committed: both own `docs/claude/writes.md`, and two Rust tasks would share one compiling tree and one `target/`. One-way dependencies: R-M before R1; F1's end-to-end check after R1; no Rust task waits for F1.
- **R1** owns `presence.rs` for K0.1 item 1 (already in A.4). R1 also owns `src-tauri/src/live/create.rs` (new), `src-tauri/src/live/mod.rs` (`mod create;`) and `docs/claude/live-verification.md` (its row): create has no live coverage and K0.1 item 6 changes every create. The test is dry run only: a namespaced ConfigMap; a cluster-scoped kind with a stray `metadata.namespace`; a namespaced kind with no namespace gives the new error. R-M edits `live-verification.md` first (wave 0). R1's `docs/claude/resource-types.md` task includes rewriting the "Entry" paragraph (`resource-types.md:173`: the CRDs row active on both views, the single fallback sentence) from A.3 and UX 4.4, because F1's change makes it stale and R1 owns the file.
- **F1** also owns `src/utils/namespaces.test.ts`: its `row()` fixture builds a full `NamespaceRow`, and `npm run build` type-checks tests, so it needs `annotations: {}`.

### K0.4 UX doc 27 amendments

- 4.1, TopBar breadcrumb with a mesh origin: void. Both origins read `custom resources` (`kindToResourceType.ts:43`); A.3 gives the TopBar no CRD input. The acceptance does not check it.
- The rest of the frozen P1 scope stands. A polish item the user cuts is added here together with the section 14 check it voids.

### K0.5 Hard rules re-checked for P1

No `ResourceType` is added, so the five per-kind tables, `CLUSTER_SCOPED_KINDS` and `viewHidesNamespacePicker` are untouched; mesh pages hide the picker through `mainView`, as the app views do (`TopBar.tsx:75-76`). No write command is added; `create_resource_from_yaml` stays behind `invokeWrite` (`useResources.ts:1513`). Every mesh-kind read and write goes through the existing custom resource commands, so `cr_request` runs first, and no mesh group is empty. `Patch::Strategic` stays one hit (`pods.rs:736`). No Secret data: namespace annotations lose the last-applied annotation, and no mesh view reads a Secret. P1 adds no write UI, so no "Apply" string. A new command needs only `commands/mod.rs` and `lib.rs`: `build.rs` declares no app manifest.

### K0.6 Dependencies and security review

- v2.5.0 changes no dependency. `cargo deny check advisories` passes at `0b09b2e`. Dependabot #23 and #24 were closed as superseded on 2026-12-11. Their successor #27 fails `tauri build` until the npm plugin pins move with it ("Found version mismatched Tauri packages"); #25 changes workflows only. Neither lands before wave 0, and neither is in v2.5.0 unless the user says so (ledger).
- **No security-engineer gate for this diff:** it adds no write command, capability, credential path or Secret path, and no dependency. M1 changes how a replace is serialised, not who may do it, and the Secret YAML read stays the same command behind the same reveal. If a dependency PR (#27 bumps the updater plugin, a hard-rule area) or any `Cargo.lock` change joins the diff, a security-engineer reviews it before the release commit.

### K0.7 User decisions (v2.5.0 run, 2026-12-11 to 2026-12-13)

- **U-K1, 1.38 deprecations:** (a). v2.5.0 ships `covers_up_to = 1.37`. On 2026-12-13 the user chose to release before 1.38 GA (planned 2026-12-16), so M2b did not run; the 1.38 pass moves to the next release.
- **U-K2, Dependabot:** (a). No dependency PR in v2.5.0. After the release, one deps chore on `main`: #27 with the matching npm pins, `THIRD_PARTY_LICENSES` and a security-engineer check of the updater bump; #25 once its CI can run.
- **U-K4, P1 polish:** (a). The frozen P1 scope shipped, polish included.
- **FB1-2, ArgoCD Application replace from the CRDs page** (pre-existing since v2.4.1, found in review): documented only (`docs/claude/writes.md`, `docs/claude/open-items.md`). The YAML save and preview of the `argocd` / `application` kind tokens are refused since v2.5.0; the `ReplaceTarget::Custom` route stays open.
- **U29 S2, Mesh routes link:** option (a), the link opens HTTPRoutes at All namespaces (main-session default, UX-recommended).
- **Release commit:** carries `[skip ci]`, like every commit of the run.

---

## Addendum A (FROZEN 2026-12-10)

### A.1 User decisions folded in

All four brief questions are answered (ledger, 2026-12-10); section 8 is closed.
- **Q1:** App Mesh, OpenShift Service Mesh 2.x and Open Service Mesh are cut. No table row; their APIs stay reachable on the CRDs page.
- **Q2:** "help to add edit form cover a part of service mesh": the `writes.md` HTTPRoute edit-form skip is reopened **for the mesh scope only** (A.2, T3-1).
- **Q3:** AuthorizationPolicy forms are P2b; YAML only until then.
- **Q4:** "Every mesh" = the known-mesh table under Service mesh; unlisted meshes via the CRDs page.

### A.2 Verdicts on UX doc 27

**Overrides (UX section 13) and other UX choices.**

| Item | Verdict | Reason |
|---|---|---|
| Absent mesh rows enabled, with a trailing word (Not installed / Unknown / None found), instead of disabled | **Adopt** | The brief offered it as option (a). It matches the Gateways, ArgoCD and Flux rows (their page shows "Not installed"). The reason is visible text inside the button, so it is in the accessible name and needs no hover. The ledger's intent (never hidden, reason given) holds. |
| `aria-disabled` rules apply to kind rows and write controls, not Sidebar rows | **Adopt** | Follows from the row above. |
| Curated kinds that discovery does not list shown disabled, "Not served by this cluster." | **Reject** | Curated kinds the cluster does not serve are **omitted**. The AKS page says those custom resources are *blocked* (by the add-on), not that their CRDs are missing, so the row would not catch that case. An unserved curated kind is a guess about the mesh version; a wrong guess is a dead row on every cluster. With a discovery-built target (T3-4) the "no served version" and "not established" sub-lines are unreachable too, so kind rows have no disabled state at all. |
| Namespace picker hidden on mesh pages | **Adopt** | Nothing on those pages follows it; Node capacity is the precedent. |
| Overview "Mesh routes" row (not a Sidebar row); HTTPRoutes filter All / Ingress / Mesh routes | **Adopt** | One home for routes (brief 2.3). The filter is client-side on `parent_refs` (`Service/` prefix). |
| `aria-current="page"` on the active `NavItem` (every row) | **Adopt** | One line; screen readers need it. |
| Palette: five "Service mesh: …" entries; search reads "Filter kinds…" / "Filter meshes…" on mesh pages | **Adopt** | |
| VirtualService "Weights must add up to 100 (now {n})." as a blocking validation | **Change** | Non-blocking hint: "Istio expects weights that add up to 100 (now {n})." Garita must not encode a mesh's validation rule; the dry run shows the server's verdict. |
| Kind columns from printer columns (UX 8.1) | **Deferred** | DA5. |
| Per-mesh route count ("{n} routes accepted by Istio") | **Deferred** | DA4. The fallback sentence ships. |

**T3 decisions.**

| ID | Verdict |
|---|---|
| T3-1 | **Adopt** the UX 9.4 HTTPRoute edit field set as frozen: editable = Service parentRefs `name`, `port`; `rules[].backendRefs[]` `name`, `port`, `weight`, add and remove a backend; everything else read-only and kept by cloning. A blank weight omits the key. `writes.md` records the reopened skip for this scope only. |
| T3-2 | **Adopt**: on a route with only Gateway parents the pencil is disabled with "This form edits mesh routes (Service parent). Use YAML for Gateway routes." The user scoped the form to the mesh; a Gateway-route edit form is the skip that stays. |
| T3-3 | **Verified.** A Service parent uses `parentRef.port` (GEP-1294: "the `parentRef.port` field should be used"; "If `port` is set, the implementation MUST associate the route only with that port"); `sectionName` is never emitted for it. `group: ""` is required (ParentReference: when unspecified, `gateway.networking.k8s.io` is inferred; the core group must be set to `""`). Hostnames: "GAMMA implementations SHOULD NOT infer any functionality from the `hostnames` field" (GEP-1294), so **create hides Hostnames in mesh mode**; edit keeps existing hostnames as a read-only summary. |
| T3-4 | **Discovery-built target.** `list_crds` needs cluster-wide CRD list rights that namespace-scoped users lack. Each kind is read at the version `list_mesh_apis` reports for it: the group's preferred version if it serves the kind, else the first version that does (Istio `ProxyConfig` and `EnvoyFilter` are not in `v1`). The preferred version is kubectl's default. **Documented exception to v2.4.1's "one read version":** a CRD opened from a mesh page can read at another version than from the CRDs page (storage version); the list header already shows `group/version`. DA2 is replaced by `MeshResource.version`. |
| T3-5 | **Adopt** the `crdOrigin` flag on `crd-instances`: it keeps the panel host rule, the saved-search key and the picker rule unchanged. |
| T3-6 | Cilium marker stays `ciliumenvoyconfigs`. Whether that CRD is registered only with Cilium's Envoy features is **unverified** (Cilium docs do not say); the absent copy covers both cases, so no decision depends on it. |
| T3-7 | Curated lists frozen as TS data (A.3, `MESH_KINDS`); **only kinds the cluster serves are shown**, so a wrong or old curated entry is harmless. Kinds served from a mesh's groups but not curated go under "More kinds from these API groups" (Cilium: curated only). |
| T3-8 | **Fix the root in P1; delete `kind_to_plural`** (and its test in `utils.rs`). Call sites (`grep -rn kind_to_plural src-tauri/src`): `resource_create.rs:53` and `argocd.rs:305`. (1) `create_resource_from_yaml` resolves the `ApiResource` from discovery (`discovery::pinned_kind`, as `apply_file.rs` does): one lookup per create. New on any custom resource list then saves at the right plural, and P2 create forms reuse this command: **no `create_custom_resource`**. (2) `argocd.rs` `k8s_resource_health` fetches only a fixed set of ten built-in kinds (its `needs_fetch` match), all of which `kind_to_plural` already pluralised correctly, so it is **not a live bug**: give that match the literal plural of each kind and drop the call. No discovery request is added per resource. |
| T3-9 | **Adopt**: the PeerAuthentication whole-mesh line keeps "may". |

**Data asks.**

| ID | Verdict |
|---|---|
| DA1 | **Adopt**: the known-mesh table lives in Rust and every row is returned, absent ones included. |
| DA2 | **Replaced** by `MeshResource.version` (T3-4). |
| DA3 | **Adopt**: `NamespaceRow.annotations`, with `kubectl.kubernetes.io/last-applied-configuration` removed. |
| DA4 | **Deferred**: the `controllerName` value of each mesh is unverified. Add when asked, with verified names. |
| DA5 | **Deferred** (named skip): feasible on kube 0.95 (`Client::request` with the Table `Accept` header), but not needed to ship. Lists show Name, Namespace, Age. |
| DA6 | **Adopt** (P2): `useCustomResourcePermissions` asks `create`; `crDeniedReason` takes `"create"`. |
| DA7 | **Adopt**: `meshKindLabel(group, kind)` in `src/utils/mesh.ts`. |
| DA8 | **Adopt** as named in A.3. |
| DA9 | **Adopt**: `list_http_routes` already treats `"all"` as all namespaces (`gateway.rs`). No new command. |
| DA10 | **Adopt, modified**: `ResourceCreator` gets `customKind` (`<plural>.<group>`); the create command is the existing `create_resource_from_yaml` after T3-8. |

**UX doc 27 parts that are void or amended** (build and accept against this list, not the UX text):
- 6.2, the bullet "Kind row that is curated but not served": void. Unserved kinds are omitted.
- 10, the row "Kind not served / no version / not established": void.
- 14, check 14: void. Replacement check: a curated kind the cluster does not serve has no row; a served kind that is not curated appears under "More kinds from these API groups" (not on the Cilium page).
- 9.5, VirtualService weight row: the message is the non-blocking hint "Istio expects weights that add up to 100 (now {n})."
- 9.4, create: Hostnames is hidden in mesh mode (no hint line). Edit keeps hostnames as a read-only summary.
- 8.1, the "With" variant (printer columns): void (DA5).
- 6.2, Mesh routes card: only the fallback sentence ships ("{n} routes in this cluster have a Service parent. Garita can't tell which mesh handles them.") (DA4).
- 12: DA2, DA4 and DA5 as above.

### A.3 Frozen contract

**P1: one new read command.** `list_mesh_apis` in a new `src-tauri/src/commands/mesh.rs`, reusing `presence.rs`'s `GroupLookup` / `lookup_from` (made `pub(crate)`).

```rust
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshApis {
    pub mesh: String,               // table key: "istio" | "linkerd" | "cilium" | "gamma" | "consul" | "kuma" | "aws-lattice"
    pub label: String,              // "Istio", "Linkerd", "Cilium", "Mesh routes", "Consul", "Kuma / Kong Mesh", "AWS Gateway API Controller (VPC Lattice)"
    pub first_class: bool,          // true for istio, linkerd, cilium, gamma
    pub looked_for: Vec<String>,    // the table's match rules; a rule matches the group itself and its subdomains
    pub marker_group: String,
    pub marker_kind: Option<String>,// None for generic rows: any served resource in a matched group counts
    pub state: String,              // "installed" | "absent" | "unknown"
    pub message: String,            // "" unless state == "unknown" (verbatim discovery error)
    pub groups: Vec<MeshGroup>,     // matched groups that resolved, sorted by group; any state
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshGroup {
    pub group: String,
    pub preferred_version: String,
    pub resources: Vec<MeshResource>, // sorted by kind; subresources excluded
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshResource {
    pub kind: String,
    pub plural: String,
    pub version: String,            // preferred version if it serves the kind, else the first version that does
    pub namespaced: bool,
}
```

```ts
// src/types/k8s.ts
export interface MeshApis {
  mesh: string; label: string; first_class: boolean; looked_for: string[];
  marker_group: string; marker_kind: string | null;
  state: PresenceState; message: string; groups: MeshGroup[];
}
export interface MeshGroup { group: string; preferred_version: string; resources: MeshResource[] }
export interface MeshResource { kind: string; plural: string; version: string; namespaced: boolean }
// NamespaceRow gains:
//   annotations: Record<string, string>;  // metadata.annotations minus kubectl.kubernetes.io/last-applied-configuration
```

Known-mesh table (Rust data, returned in this order):

| `mesh` | `looked_for` | Marker (group, plural, kind) |
|---|---|---|
| `istio` | `istio.io`, `sailoperator.io` | `networking.istio.io`, `virtualservices`, `VirtualService` |
| `linkerd` | `linkerd.io` | `policy.linkerd.io`, `servers`, `Server` |
| `cilium` | `cilium.io` | `cilium.io`, `ciliumenvoyconfigs`, `CiliumEnvoyConfig` |
| `gamma` | `gateway.networking.k8s.io` | `gateway.networking.k8s.io`, `httproutes`, `HTTPRoute` |
| `consul` | `consul.hashicorp.com` | `consul.hashicorp.com`, any resource |
| `kuma` | `kuma.io` | `kuma.io`, any resource |
| `aws-lattice` | `application-networking.k8s.aws` | `application-networking.k8s.aws`, any resource |

Rules (pure functions, each with a test in `mesh::tests`):
- One `Client::list_api_groups()` call (exists in kube-client 0.95), then `discovery::group` per matched group, concurrently.
- `list_api_groups` fails: every row `unknown` with the message, `groups: []`. `Err` only when the client cannot be built.
- State: marker group `Missing` or marker plural not served = `absent`; marker group `Failed` = `unknown` with its message; marker served = `installed`. Generic rows: any matched group served = `installed`; none served and any `Failed` = `unknown`; else `absent`. A non-marker group that fails is left out of `groups`.
- `version` per resource: walk the versions preferred first; the first version that serves the plural wins.

| Rust param | JS arg | Command | Kind |
|---|---|---|---|
| `context: String` | `context` | `list_mesh_apis` | read |

Hook: `useMeshApis(context)` in `useResources.ts`, key `["mesh-apis", ctx]`, `staleTime` 5 min, no `refetchInterval`, `retry: false` (as `useApiPresence`).

**P1 changed, no signature change:** `create_resource_from_yaml` (discovery plural, one `pinned_kind` per create, T3-8); `list_namespaces` rows (`annotations`); `argocd.rs` `k8s_resource_health` (literal plurals for its ten fixed kinds; no discovery call added).

**P1 frontend names.**
- `MainView` gains `"mesh"`; `MeshPage = "overview" | "istio" | "linkerd" | "cilium" | "other"`; `MeshKindOrigin = Exclude<MeshPage, "overview">`; `MESH_QUERY_KEY` = `["mesh-apis", ctx]` (`resourceQueryKey.ts`).
- `App.tsx` state `meshPage: MeshPage`, `crdOrigin: MeshKindOrigin | null`; `openMesh(page)`, `openMeshKind(page, crd)`; `handleRefresh` and `activeQueryKey` gain the `mesh` branch (UX 4.4 rule 5). Entry and exit rules: UX 4.4 rules 1 to 8.
- `Sidebar`: `meshActive?: MeshPage | null`, `onOpenMesh?: (page: MeshPage) => void`; it calls `useMeshApis(currentContext)`. `NavItem` gains `trailing?: string` and sets `aria-current="page"` when active. CRDs row: `active === "crd" || (active === "crd-instances" && !crdOrigin)`.
- `src/utils/mesh.ts` (pure, `mesh.test.ts`): `meshCrd(g: MeshGroup, r: MeshResource): CRD` (`name` `<plural>.<group>`, `scope` `"Namespaced"` or `"Cluster"`, `versions` and `read_version` = `r.version`, `established: true`, `age: ""`); `meshKindLabel(group, kind)` (UX 8.3 table); `MESH_KINDS` (below); `meshRowWord(rows: MeshApis[]): string | null` over the rows a Sidebar row stands for (one row for Istio, Linkerd and Cilium; every `first_class: false` row for Other meshes): no data yet = `null`; any row `installed` = `null`; else any row `unknown` = `"Unknown"`; else `"Not installed"` (Other meshes: `"None found"`); `enrollment(rows, mesh)`; `isMeshRoute(r: HttpRouteInfo)`.
- `MESH_KINDS` (group sections; a kind shows only when served):
  - Istio. Traffic: VirtualService, DestinationRule, Gateway (label "Istio Gateway"), ServiceEntry, Sidecar, WorkloadEntry, WorkloadGroup (`networking.istio.io`). Security: PeerAuthentication, AuthorizationPolicy, RequestAuthentication (`security.istio.io`). Telemetry: Telemetry (`telemetry.istio.io`). Extensions: WasmPlugin (`extensions.istio.io`), EnvoyFilter, ProxyConfig (`networking.istio.io`). Control plane: Istio, IstioRevision, IstioRevisionTag, IstioCNI, ZTunnel (`sailoperator.io`).
  - Linkerd. Policy: Server, ServerAuthorization, AuthorizationPolicy, MeshTLSAuthentication, NetworkAuthentication (`policy.linkerd.io`). Routes: HTTPRoute (Gateway API; link to Networking), GRPCRoute (`gateway.networking.k8s.io`), HTTPRoute (`policy.linkerd.io`, label "Linkerd HTTPRoute"). Workloads: ExternalWorkload (`workload.linkerd.io`). ServiceProfile (`linkerd.io`) falls to More kinds.
  - Cilium (curated only). Envoy config: CiliumEnvoyConfig, CiliumClusterwideEnvoyConfig. Policies: CiliumNetworkPolicy, CiliumClusterwideNetworkPolicy (`cilium.io`). Mesh routes: HTTPRoute link, GRPCRoute.

**P2: two new commands** in `crds.rs`, both run `cr_request` first, like the v2.4.1 six.

| Rust param | JS arg | Command | Kind |
|---|---|---|---|
| `context: String`, `group: String`, `version: String`, `kind: String`, `plural: String`, `scope: String`, `namespace: String`, `name: String` | `context`, `group`, `version`, `kind`, `plural`, `scope`, `namespace`, `name` (spread from `crdRef(crd)`) | `get_custom_resource_json -> serde_json::Value` (raw object) | read |
| same, plus `patch: serde_json::Value`, `dry_run: Option<bool>` | same, plus `patch`, `dryRun` | `patch_custom_resource -> String` (`Patch::Merge`; `log_write` with `cr_journal_kind` on a real patch) | write |

- Hooks: `useCustomResourceJson`, `usePatchCustomResource` (`invokeWrite("patch_custom_resource")`, added to `writeBackstop.test.ts`). Create uses the existing create hook (`create_resource_from_yaml`).
- `ResourceCreator` prop `customKind?: string`; `ResourceEditor` prop `crd?: CRD` (selects the custom-resource read and patch hooks, as `YamlSaveGate` does); registries `MESH_CREATE_FORM` and `MESH_EDIT_FORM`, keyed `<plural>.<group>`; `EDIT_FORM.httproute = HttpRouteEditForm`.
- Serialisers and transforms are React-free with a `*.test.ts` beside them; the HTTPRoute Service-parent emit is tested for `group: ""`, `kind: Service`, `port` only when set, no `sectionName`, no `hostnames` in mesh mode.

### A.4 RUST-AFFECTING

- P1: new `commands/mesh.rs`; `presence.rs` (`GroupLookup`, `lookup_from` to `pub(crate)`); `namespaces.rs` (`annotations`, test of serialised names updated); `resource_create.rs` and `argocd.rs` (discovery plural); `utils.rs` (delete `kind_to_plural` and its test); `commands/mod.rs`, `lib.rs` (register `list_mesh_apis`).
- P2: `crds.rs` (`get_custom_resource_json`, `patch_custom_resource`, tests that both refuse an empty or path-steering group before connecting); `lib.rs`.

### A.5 Chunks and file ownership (one owner per file per wave)

| Wave | Task | Agent | Owns | Depends on |
|---|---|---|---|---|
| 1 | R1 | rust-engineer | the P1 files in A.4; `docs/claude/resource-types.md`; `docs/claude/writes.md` (create now resolves the plural from discovery) | none |
| 1 | F1 | frontend-engineer | `src/types/k8s.ts`, `src/hooks/useResources.ts`, `src/utils/mesh.ts` + test, `src/utils/resourceQueryKey.ts`, `src/components/Sidebar.tsx`, new `src/components/mesh/*`, `src/App.tsx`, `src/components/TopBar.tsx`, `src/components/ResourceViews.tsx` (CRDInstanceView origin, HTTPRoutes filter), `src/components/CustomResourcePanel.tsx`, `src/components/DeleteCustomResourceConfirm.tsx`, `src/components/CommandPalette.tsx`, `docs/claude/ui.md`, `docs/claude/key-files.md` (including the `mesh.rs` row, from A.4) | R1's contract only (A.3); the end-to-end check waits for R1 |
| 2 | review | tech-lead | its checkpoint | wave 1 |
| 3 | R2 | rust-engineer | `src-tauri/src/commands/crds.rs`, `lib.rs`, `docs/claude/resource-types.md` | v2.5.0 shipped |
| 3 | F2 | frontend-engineer | `src/components/create/**`, `src/components/edit/**`, `src/components/ResourceCreator.tsx`, `src/components/CustomResourcePanel.tsx`, `src/hooks/useResources.ts`, `src/utils/crds.ts` + test, `src/hooks/writeBackstop.test.ts`, `scripts/check-emit.ts`, `docs/claude/writes.md`, `docs/claude/ui.md` | R2's contract only |
| 4 | review | tech-lead | its checkpoint | wave 3 |

The main session owns `CHANGELOG.md` and `CLAUDE.md` in every wave. A UX acceptance (`docs/ux/29-v2.5.0-acceptance.md`, then `30-v2.6.0-acceptance.md`, UX doc 27 section 14 as the checklist; `28` is the v2.4.2 bump's) runs before each release commit.

### A.6 Doc tasks (same diff as the behaviour)

- `ui.md`: a "Service mesh (v2.5.0)" section (Sidebar rows and trailing words, `mainView` `mesh`, `crdOrigin` rules, states, picker hidden, HTTPRoutes route-type filter); the CRDs section notes the origin. P2: entry points of the forms and the custom resource panel pencil.
- `resource-types.md`: mesh kinds are objects of the `crd-instances` view, not `ResourceType`s; the discovery-built target and its read-version exception; `list_mesh_apis` rules; P2 the two new CR commands.
- `writes.md`: P1, `create_resource_from_yaml` resolves the plural from discovery. P2, the HTTPRoute skip reopened for the mesh scope (tier table and "No edit form" line), the custom-resource guided edit (clone, mutate, `mergePatch`, `patch_custom_resource`), the mesh forms.
- `key-files.md`: new files.
- `CLAUDE.md` (main session): doc-map row for service mesh; Testing lines for v2.5.0 and v2.6.0.
- `CHANGELOG.md` `[Unreleased]` (main session). P1 Added: the Service mesh section. P1 Fixed: New on a custom resource list (and the YAML create path) for kinds with an irregular plural (for example `AuthorizationPolicy`, `ServiceEntry`). The `argocd.rs` change is internal and gets no entry.

### A.7 Version

Sequence (user decisions 2026-12-10, `docs/impl/k8s-1.36-1.38-support.md` section 11):
1. **v2.4.2**: kube 5.3 / k8s-openapi 0.29 (`v1_37`) bump, MSRV 1.95, pod-level resources in Node capacity. No mesh work. Mesh tasks start from the committed v2.4.2 tree (one-way dependency).
2. **v2.5.0**: mesh P1 **plus** the K8s data-loss fix M1 and the deprecations table M2. Wave 0 is task **R-M** (M1 + M2, defined in that doc's section 11); A.5 waves 1 and 2 follow it, because R-M and R1 both own `docs/claude/writes.md`.
3. **v2.6.0**: mesh P2 (A.5 waves 3 and 4).

P1 ships before P2 because P2 needs P1's navigation and adds two write commands. The bump changes no field, command or parameter in A.3; implementation notes are in that doc's section 10.

### A.8 Gates (every wave)

- `cargo check` and `cargo test --lib` in `src-tauri` (MSVC recipe), `npm run build`, `npx vitest run`, `node --experimental-strip-types scripts/check-emit.ts`.
- P1: `grep -rn "kind_to_plural" src-tauri/src` returns nothing; `grep -rn "Patch::Strategic" src-tauri/src` returns one hit; no component calls `invoke`; the `ui.md` G2, G5 and G6 greps are clean for the new files (add them to the G5 and G6 lists); `grep -rniw "running\|healthy" src/components/mesh` matches only the negated intro sentence.
- P2: `writeBackstop.test.ts` lists `patch_custom_resource`; transform tests prove an unmodelled field of a cloned `rules` / `http` / `subsets` element survives; the Service-parent emit test above.
- Every doc claim grepped against the merged code.

### A.9 Named skips (unchanged unless the user reopens them)

Printer columns (DA5: feasible on kube 0.95, deferred to keep P1 small; "first-class" in this release = brief 4.6 items 1 to 5); per-mesh route attribution (DA4); traffic metrics; control-plane health card; per-pod sidecar badge; mesh rules in Problems; GAMMA edges in the resource map; GRPCRoute as a Networking kind; AuthorizationPolicy forms (P2b); Linkerd policy flow; `garita` command-line tokens; per-kind palette entries.

---

## 0. User decisions

| ID | Question | Answer (2026-12-09) | Status |
|---|---|---|---|
| D-U1 | Which meshes? | Istio, Linkerd, Cilium and GAMMA, and "make sure support every service mesh include cloud managed service mesh" (verbatim). | **DECIDED** |
| D-U2 | Read-only or writes? | "Guided forms too" (the largest option: lists, detail, YAML edit and delete, and guided create and edit forms for key mesh kinds). | **DECIDED** |

How this file reads them:
- **D-U1.** First-class views for the four named ones. A generic view (list, panel, YAML) for every other mesh in the known-mesh table (section 2.5). Cloud-managed meshes are covered through the API groups they serve in the cluster (section 2.6), so a managed Istio lands in the Istio view with no vendor code.
- **"Every service mesh", honestly.** Kubernetes has no marker that says "this API group belongs to a mesh". Detection is therefore a data table of known mesh API groups. A mesh in the table is found automatically; adding one is one table row. A mesh not in the table is still reachable through the CRDs page, as today, but the mesh section will not find it. Some offerings are cut or out of reach (section 2.7); the user decided those (A.1).
- **D-U2.** Phased: P1 read surfaces plus YAML edit and delete, P2 guided create and edit forms for a short named list (section 3). Every hard rule on writes still applies (section 6).

---

## 1. Minimal version first

**P1 adds no new resource kind.** The v2.4.1 machinery already lists the objects of any CRD and opens them in `CustomResourcePanel` (Overview, Summary, Events, YAML; YAML edit through Review & save; delete with a typed confirm; Journal; `can_i` hints; read-only reasons). The mesh section is a curated way into that machinery for a few API groups, plus what only a mesh view knows:

1. A Sidebar section "Service mesh" with fixed rows (section 4.4).
2. One discovery-backed detection query: which known mesh API groups the cluster serves, at which versions, with which resources.
3. A page per named mesh: its curated kinds, each opening the existing objects list and panel.
4. An "Other meshes" page: the same, for every other table row that is found, in plain API-group order (the generic fallback).
5. GAMMA: mesh routes are HTTPRoutes (and GRPCRoutes) whose parent is a Service. HTTPRoutes stay in Networking; the mesh section links to them filtered to Service parents.
6. A namespace enrollment card: which namespaces are in which mesh, from namespace labels (and, for Linkerd, an annotation).

**Skipped in P1, with when to add:**
- Mesh traffic metrics (golden signals, Kiali-like graph): add when a user asks; the Prometheus proxy path (`pods-logs.md` → External observability) is the only allowed route.
- Control-plane health card (istiod, linkerd-destination, cilium-operator readiness): the Pods page already shows those pods. Add when asked.
- Per-pod "has sidecar" badge in the Pods table: add with the enrollment card's second iteration.
- Mesh rules in Health → Problems (for example a VirtualService pointing at a missing subset): add later under `health.md` rules (pure Rust, read-only, deterministic).
- GAMMA edges in the resource map: `map.rs` `route_edges` keeps only `Gateway` parents, so a route with a `Service` parent draws no `attaches-to` edge (its backend edges still draw). Named skip.
- GRPCRoute as a Networking kind: P1 lists it only through the generic machinery on the mesh pages. Promote when asked.
- `garita <mesh>` command-line tokens and command-palette create actions: navigation rows in the palette only.
- Multi-cluster mesh views: deferred with every multi-cluster view (`open-items.md`).

---

## 2. Findings that shape the design

### 2.1 The v2.4.1 Sidebar decision, and why a mesh section does not reverse it

v2.4.1 removed the Sidebar's Custom Resources tree (CHANGELOG 2.4.1 Changed; `docs/impl/v2.4.1-tasks.md` D1, D22, Q1). That tree had one row per API group and one per CRD kind, generated from `list_crds`, unbounded, with an always-mounted 60 s CRD poll. Q1 option D ("A, plus a slim sidebar entry") was offered and not chosen.

A mesh section keeps that decision intact if it obeys three rules. The UX doc must keep all three:
1. **Fixed, curated rows.** The row count never grows with the cluster's CRDs. Precedent: the GitOps section's fixed CRD-backed rows (ArgoCD, Flux).
2. **No per-CRD row in the Sidebar.** Mesh kinds are listed inside the mesh pages, never as Sidebar rows. Generic meshes appear only inside the "Other meshes" page.
3. **No `useCRDs` observer in the Sidebar.** Row state comes from the one detection query, cached like `useApiPresence` (5 min `staleTime`, no `refetchInterval`, refreshed by the TopBar refresh and a context switch).

The CRDs page stays the place for every CRD. The mesh section is a lens on a few API groups and must not grow into a second CRD browser.

### 2.2 Gateway API code today: what is Gateway API and what is mesh

Nothing in `src/` or `src-tauri/src/` is mesh-specific today. The only hits for istio, linkerd or cilium are the NetworkPolicy view's note about Cilium policies (`NetpolView.tsx`) and a `Mesh` parent kind in a `map.rs` test fixture.

| Site | What it does | Class |
|---|---|---|
| `gateway.rs` `list_gateways`, `gateway_api_resource` | Lists `gateway.networking.k8s.io/v1` Gateways. | Gateway API. An Istio ambient waypoint is a Gateway (class `istio-waypoint`), so it shows here; it stays a Gateway row. |
| `gateway.rs` `list_http_routes` | Lists HTTPRoutes; `parent_refs` as `Kind/name`, default kind `Gateway`. | **Both.** Parent kind `Gateway` = ingress route; parent kind `Service` = GAMMA mesh route. Today they are mixed in one list; a mesh route already shows `Service/<name>` in the Parent column. |
| `gateway.rs` `list_gateway_classes` | Gateway create form picker. | Gateway API. |
| `presence.rs` keys `gw`, `httproute` | Discovery presence of the two plurals. | Gateway API; also the GAMMA prerequisite. |
| `map.rs` `route_edges` | `attaches-to` edges for `Gateway` parents only. | Gateway API; GAMMA named skip (section 1). |
| `Sidebar.tsx`, `CommandPalette.tsx`, `App.tsx`, `ResourceViews.tsx` (`gw`, `httproute`) | Networking rows and views. | Gateway API views; GAMMA routes are listed here too. |
| `create/forms/networking.tsx` HTTPRoute form | `parentRefs` are `{ name, sectionName }` with no kind; backend `weight` is supported. | Gateway-parent only today. P2 adds the Service parent. |
| `resourceTemplates.ts`, `kubectlEquiv.ts`, `kindToResourceType.ts`, `resourceQueryKey.ts`, `resourceMap.ts`, `UnusedPage.tsx`, `MapPage.tsx` | Per-kind rows for `gw` and `httproute`. | Gateway API; unchanged by this plan. |

### 2.3 Where GAMMA lives

GAMMA is not a mesh; it is the Gateway API used for east-west traffic, implemented by Istio, Linkerd and Cilium. One route object, one home:
- **HTTPRoutes stay in Networking → HTTPRoutes.** That view gains a way to show only mesh routes (parent kind `Service`). No second HTTPRoute list.
- **The mesh section links there.** The Overview shows the number of mesh routes and opens HTTPRoutes filtered to them. A mesh page may show the routes its own controller accepted, if section 5 ships `status.parents[].controllerName` (for example Istio's `istio.io/gateway-controller`); otherwise it shows all mesh routes with a note.
- **GRPCRoute** is not a Garita kind. Linkerd and Cilium both use it for GAMMA, so the mesh pages list `gateway.networking.k8s.io` `grpcroutes` through the generic objects list (P1).
- Gateways (including Istio waypoints) stay in Networking → Gateways.

### 2.4 Detection rules

- **Discovery, never `list_crds`.** `list_crds` needs a cluster-wide `list customresourcedefinitions`, which namespace-scoped users often lack. Discovery is normally open to every authenticated user. Detection = one API-group list call plus `discovery::group` per matched group, with the `presence.rs` rules: never `Err` for one group (only for client construction); a discovery error is state `unknown` with the verbatim message.
- **Never hardcode a mesh CRD version** (the `argoproj.io` rule). Every list, read, write and form takes the version from discovery.
- **"APIs found", never "mesh running".** Discovery proves an API is served, not that a control plane is up. Two known false positives:
  - AKS does not delete Istio CRDs when the add-on is disabled (Microsoft Learn, `istio-deploy-addon`).
  - Every cluster that runs Cilium as its CNI serves `cilium.io`, mesh features on or off. Cilium's GAMMA needs `kubeProxyReplacement=true` and `gatewayAPI.enabled=true` (docs.cilium.io), Helm values Garita cannot read. The Cilium row and page must say so.
- **Marker resource per mesh.** A mesh counts as found when its marker resource is served (table in 2.5), not when any group with the suffix exists.

### 2.5 Known-mesh table (data, one row per mesh)

Group match rule: the group equals the listed name or ends with `.` plus it. The "first-class" column is defined in section 4.6.

| Key | Label | API groups | Marker resource | View |
|---|---|---|---|---|
| `istio` | Istio | `*.istio.io` (`networking`, `security`, `telemetry`, `extensions`); `sailoperator.io` for OpenShift Service Mesh 3 control-plane objects (group name to verify at freeze) | `virtualservices` in `networking.istio.io` | first-class |
| `linkerd` | Linkerd | `linkerd.io`, `*.linkerd.io` (`policy`, `workload`) | `servers` in `policy.linkerd.io` | first-class |
| `cilium` | Cilium | `cilium.io`, curated kinds only (Envoy config and Cilium network policies; the CNI internals such as CiliumNode stay on the CRDs page) | `ciliumenvoyconfigs` | first-class, with the CNI caveat (2.4) |
| `gamma` | Gateway API for mesh (GAMMA) | `gateway.networking.k8s.io` | `httproutes` (existing `httproute` presence key) | first-class (2.3) |
| `consul` | Consul | `consul.hashicorp.com` | `serviceintentions` | generic |
| `kuma` | Kuma / Kong Mesh | `kuma.io` | `meshes` (to verify at freeze) | generic |
| `aws-lattice` | AWS Gateway API Controller (VPC Lattice) | `application-networking.k8s.aws` | `targetgrouppolicies` | generic; its Gateways and HTTPRoutes use the Networking views |
| `osm` | Open Service Mesh | `*.openservicemesh.io` (to verify) | to verify | **cut (Q1)**; not in the A.3 table |

### 2.6 Cloud-managed meshes

| Offering | What it serves in the cluster | Where it lands | Evidence |
|---|---|---|---|
| GKE Cloud Service Mesh (`TRAFFIC_DIRECTOR`) | Istio APIs, Gateway API, and Google Cloud APIs | Istio page; Gateway API views; GAMMA | Google Cloud managed control plane overview: configured with "Istio APIs, Gateway API, or Google Cloud APIs"; managed `ISTIOD` and the in-cluster control plane deprecated, date 2026-09-28. **Inference, not stated:** the Google Cloud API configuration lives in Google Cloud, not as Kubernetes objects, so Garita cannot see it. |
| AKS Istio-based add-on | Upstream Istio CRDs; blocked: ProxyConfig, WorkloadEntry, WorkloadGroup, IstioOperator, WasmPlugin; no ambient mode | Istio page | Microsoft Learn `istio-about` (updated 2026-11-20). Injection needs `istio.io/rev=asm-X-Y`; `istio-injection=enabled` makes injection skip the namespace (`istio-deploy-addon`), so the enrollment card must read `istio.io/rev`. Gateway API is documented for ingress (`istio-gateway-api`, updated 2026-12-08); that page does not mention GAMMA, so AKS GAMMA support is **unverified**. |
| OpenShift Service Mesh 3 | Upstream Istio (Sail Operator), no longer Maistra | Istio page | Red Hat OSSM 3 GA blog (Istio 1.24 based; IstioRevision and IstioRevisionTag CRDs). |
| AWS VPC Lattice via the AWS Gateway API Controller | Gateway API Gateways and HTTPRoutes, plus `application-networking.k8s.aws` kinds | Networking views; generic row | Controller docs (`gateway-api-controller.eks.aws.dev`). |
| HashiCorp Consul | `consul.hashicorp.com/v1alpha1` | generic | HashiCorp Consul CRD docs. |
| Kong Mesh (Kuma) | `kuma.io` | generic | Kuma and Kong Mesh policy docs. |

### 2.7 Cut candidates (decided 2026-12-10, Q1: App Mesh, OSSM 2.x and Open Service Mesh are cut)

| Offering | Recommendation | Why | Evidence strength |
|---|---|---|---|
| AWS App Mesh (`appmesh.k8s.aws`) | Cut | AWS ended support on 2026-09-30; console and resources are no longer reachable. AWS points to ECS Service Connect, which is not Kubernetes. | AWS App Mesh docs: firm. |
| OpenShift Service Mesh 2.x (`maistra.io`) | Cut | 2.6 end of life 2026-03-12; OSSM 3 replaced it and is covered by the Istio page. | One Red Hat blog post (German edition): weak, verify. |
| Open Service Mesh | Cut, or keep as one generic row until 2027 | Upstream archived; the AKS OSM add-on retires 2027-09-30. A generic row costs one table line. | Azure retirement notice seen only through a mirror and the docs.azure.cn page: medium. |
| Google Cloud service-routing APIs | Out of reach | Not Kubernetes objects (inference above). | Inference. |
| ECS Service Connect | Out of scope | Not Kubernetes. | AWS docs. |

---

## 3. Phases

**P1: read surfaces plus YAML edit and delete.** Section 1 items 1 to 6. Writes are only the ones `CustomResourcePanel` already has (YAML Review & save through the PREVIEW-GATE, delete with Background propagation), so P1 adds no write command.

**P2: guided create and edit forms.** The list is short on purpose; each kind gets a create form and an edit form (the "no edit form without a create form" rule):

| # | Kind | Forms | Why this one |
|---|---|---|---|
| 1 | HTTPRoute with a Service parent (GAMMA) | Extend the existing create form: parent kind Gateway or Service | One form serves Istio, Linkerd and Cilium mesh routing, including weighted canary backends (the form already has `weight`). |
| 2 | Istio VirtualService | Create + edit | The daily Istio task: routing and traffic split. |
| 3 | Istio DestinationRule | Create + edit | Subsets and TLS mode; the other half of a canary. |
| 4 | Istio PeerAuthentication | Create + edit | mTLS mode (namespace-wide or by selector); small, high value. |
| 5 (P2b, decided Q3) | Istio AuthorizationPolicy | Create + edit | Access control; users get it wrong in YAML, but rules are nested lists. |

Not in P2, and why: Linkerd authorization needs three linked objects (Server, AuthorizationPolicy, MeshTLSAuthentication), which is a flow, not a form; Cilium mesh routing is GAMMA (form 1) and CiliumEnvoyConfig is raw Envoy configuration, where YAML is better; generic meshes stay YAML only.

**An HTTPRoute edit form is not implied by "Guided forms too".** `writes.md` names HTTPRoute as a kind with no edit form ("nested list-of-list; YAML is better"). A narrow weight-only edit form (the canary step "move 10 % to 50 %") would reopen that skip: user call (section 8, Q2). **Decided (Q2):** reopened for the mesh scope; field set frozen in A.2 T3-1.

**Later (backlog, not scheduled):** the P1 skips in section 1; Linkerd policy flow; Kiali-style traffic graph.

---

## 4. UX brief (U1)

This section is self-contained. Write `docs/ux/27-service-mesh-nav.md` from it. Where the UX needs data that section 5 does not list, write it as a "data ask"; T3 decides.

### 4.1 Goal

A cluster operator who runs a service mesh opens Garita and, from a new Sidebar section, sees which mesh APIs the cluster serves, which namespaces are enrolled, the mesh's configuration objects grouped the way the mesh documents them, and the mesh routes. They can read any object, edit its YAML through the existing review, delete it, and (P2) create or edit the key kinds with guided forms.

### 4.2 Decided (do not reopen)

- Meshes: Istio, Linkerd, Cilium and GAMMA first-class; every other mesh in the known-mesh table through one generic page; cloud-managed meshes land by API group (section 2.6). Cut candidates are the user's call (section 2.7).
- Writes: P1 YAML edit and delete; P2 guided forms for the kinds in section 3.
- The CRDs page stays as it is and remains the way to reach any CRD not in the table.
- Detection wording says "APIs found" or "Not installed", never "running" or "healthy".

### 4.3 What already exists (reuse, do not redesign)

- **Sidebar.** `SidebarSection` + `NavItem` (`Sidebar.tsx`). `NavItem` has no disabled state today; Gateways, ArgoCD and Flux rows are never disabled: when their CRDs are absent, the page shows a "Not installed" card.
- **List states** (`utils/viewState.ts`, `ViewState.tsx`): Not installed, No access (403, no Retry), Nothing here ("couldn't confirm" subtitle when presence is unknown), Error (with Retry). A skeleton stays while presence loads, so Nothing here never flashes.
- **Objects list and panel** (v2.4.1, `ui.md` → CRDs page and custom resource panel): list with Name, Namespace, Age; row trash; panel with Overview, Summary (conditions, only `Ready` coloured; labels; annotations; Managed by), Events, YAML (Neat, Find, Copy, Edit, Review & save); `DeleteCustomResourceConfirm` with typed name for cluster-scoped objects. Disabled-with-reason rules: read-only first ("Read-only mode."), then an explicit RBAC denial (`crDeniedReason`), never hidden.
- **Namespaces page** rows carry labels (not annotations).
- **HTTPRoutes list** (Networking) with a Parent column that already shows `Service/<name>` for a mesh route; the HTTPRoute create form (P2 extends it).
- **Create and edit hosts**: TopBar New / `⌘N` with guided form plus YAML mode; `ResourceEditor` with the merge-patch diff preview.

### 4.4 Proposed Sidebar shape (default; U1 may change it with a reason)

Section **"Service mesh"**, placed after Networking, fixed rows:
1. **Overview**: always enabled.
2. **Istio**, 3. **Linkerd**, 4. **Cilium**: one row each.
5. **Other meshes**: every found table row that is not first-class.

GAMMA has no row of its own (section 2.3). Compare this with the one-row alternative ("Service mesh" opens one page with a tab per mesh) and pick one; the trade-off is one-click access to the mesh the user runs versus two to four rows that show "Not installed" on most clusters.

**Absent mesh rows: shown, not hidden.** U1 decides whether such a row is (a) enabled and opens the page's "Not installed" state, as Gateways, ArgoCD and Flux do today, or (b) visibly disabled. Either way:
- The row stays in the tab order (`aria-disabled`, never the `disabled` attribute), and the reason is reachable by keyboard and screen reader, not only in a hover tooltip. This is the v2.4.0 lesson (the namespace trash that `visibility: hidden` took out of the tab order).
- The reason names what was looked for, for example "Istio APIs not found in this cluster (looked for networking.istio.io)".
- While detection loads, rows show neither state (no flash).
- Detection `unknown` (discovery failed) is its own state with the verbatim message, not "Not installed".

### 4.5 Navigation constraint (U1 decides, T3 freezes)

Opening a mesh kind reuses the v2.4.1 objects list (`crd-instances`). Today that view lights up the **CRDs** Sidebar row (`active === "crd" || active === "crd-instances"`), and its back button reads **All CRDs** and goes to the CRDs page. From a mesh page both are wrong. Specify: which Sidebar row is highlighted, what the back control says and where it goes, the breadcrumb, and what a context switch shows (today: "Pick a CRD on the CRDs page to see its objects." with **Open CRDs**).

### 4.6 "First-class" means this checklist (generic meshes get only items 1 and 2)

1. Detection state and the API groups found, with versions (from discovery).
2. Kinds listed and each opens the objects list and panel; YAML edit and delete.
3. Curated kind order and labels in the mesh's own groupings (Istio: Traffic, Security, Telemetry, Extensions, Control plane; Linkerd: Policy, Routes (Gateway API), Workloads; Cilium: Envoy config, Policies, Mesh routes). Kinds the cluster serves but the curated list does not name are appended, so a new upstream kind shows without a code change (Cilium excepted: curated only, see 2.5).
4. Namespace enrollment: Istio `istio-injection=enabled`, `istio.io/rev=<rev>` (AKS requires this), `istio.io/dataplane-mode=ambient`; Linkerd `linkerd.io/inject: enabled` (an **annotation**, not a label: data ask in 5); Cilium has no per-namespace enrollment, so say so instead of showing an empty card.
5. Mesh routes for that mesh (GAMMA, section 2.3).
6. Columns beyond Name, Namespace, Age for the kinds' lists, if section 5's printer-column option holds at the freeze (for example VirtualService Hosts and Gateways, PeerAuthentication Mode). Design the list both with and without them.

### 4.7 States to specify (every page)

| State | Where |
|---|---|
| Detection loading | Sidebar rows and every page |
| Detection `unknown` (verbatim discovery error) | Rows and pages |
| Not installed (marker resource not served) | Mesh pages; Overview row per mesh |
| APIs found but no objects (Nothing here) | Each kind list |
| No access (403 on a list) | Each kind list; enrollment card (namespaces list denied) |
| Error with Retry | Each list and card |
| CRD not established or no served version | Kind entry (`crdInstancesReason` wording) |
| Read-only mode | Every write control: disabled, "Read-only mode." wins over RBAC |
| RBAC denied (`can_i` explicit `allowed: false` only; errors allow) | Edit, Review & save, Delete; P2 Create and form Save |
| Zero meshes found | Overview: what Garita looks for, and the CRDs page for anything else |
| Several meshes found (for example Cilium CNI plus Istio) | Overview; normal, not a warning |
| Cilium found | Its caveat: mesh features depend on Helm settings Garita cannot read |
| Context switch | Selection cleared; no panel or confirm aimed at the old cluster |

### 4.8 P2 form flows to design

For each kind in section 3: the fields, their order, validation messages, which fields are immutable on edit (shown disabled with a reason, never omitted), and the empty and error states. Rules the design must keep:
- Create reports YAML; the YAML toggle shows exactly what is sent (one way: form to YAML; no YAML back to form).
- Edit is clone, mutate, merge patch, previewed as a diff before save. Arrays are replaced whole: a form that edits one route rewrites that whole list, which the diff shows.
- `apiVersion` is shown read-only and comes from discovery.
- The managed-by banner (ArgoCD or Flux) shows on edit and does not block saving.
- Create is disabled with a reason in read-only mode or on an explicit `create` denial.
- HTTPRoute with a Service parent: verify the parent fields (a Service parent uses `port` where a Gateway parent uses `sectionName`) and the hostname rules against the Gateway API mesh documentation; T3 re-checks.
- PeerAuthentication: show the effect of scope (no selector = whole namespace; in the mesh root namespace = whole mesh).
- Copy: the UI says "Merge", never "Apply".

### 4.9 Copy and naming traps

- Istio has its own `Gateway` kind (`networking.istio.io`). It must never read as the Networking "Gateways" row (Gateway API). Label it "Istio Gateway" or similar wherever both can appear.
- Linkerd has two HTTPRoute kinds (`policy.linkerd.io` legacy, still supported, and Gateway API). Tell them apart in labels.
- "Mesh routes" or "GAMMA routes": pick one term and use it in the Overview, the HTTPRoutes filter and the mesh pages.

### 4.10 Accessibility and visual rules

Type floor 10.5 px (the Sidebar headings are a documented 10 px exception), no `dim` for text (use `mute`), visible focus rings in both themes, role-named colour tokens only, every `ConfirmModal` with `contextLabel` / `contextColor`, disabled controls focusable with their reason.

### 4.11 Deliverable

`docs/ux/27-service-mesh-nav.md`: the Sidebar shape and its rationale; the Overview, mesh page and Other meshes page layouts; the navigation answers (4.5); the state table filled with exact copy; the P2 form flows; the data asks; and acceptance checks a reviewer can run.

---

## 5. Contract sketch (superseded by A.3; kept as history)

**P1 detection (one new command).** Rust `list_mesh_apis(context: String) -> Result<Vec<MeshApis>, String>`; JS `invoke("list_mesh_apis", { context })` from a `useMeshApis` hook in `useResources.ts`.

```rust
pub struct MeshApis {
    pub mesh: String,           // table key: "istio" | "linkerd" | "cilium" | "gamma" | "consul" | ...
    pub state: String,          // "installed" | "absent" | "unknown" (marker resource rule)
    pub message: String,        // "" unless state == "unknown" (verbatim discovery error)
    pub groups: Vec<MeshGroup>, // matched groups that are served
}
pub struct MeshGroup {
    pub group: String,
    pub version: String,        // preferred served version
    pub resources: Vec<MeshResource>,
}
pub struct MeshResource {
    pub kind: String,
    pub plural: String,
    pub namespaced: bool,
}
```
```ts
export interface MeshApis { mesh: string; state: PresenceState; message: string; groups: MeshGroup[] }
export interface MeshGroup { group: string; version: string; resources: MeshResource[] }
export interface MeshResource { kind: string; plural: string; namespaced: boolean }
```

**Freeze questions for T3:**
1. **Read version.** v2.4.1 reads a CRD's objects at its storage version everywhere (`crdReadVersion`). Discovery gives the preferred version, which can differ, so one object could be read at two versions. Options: build the target from `list_crds` when the user may list CRDs and from discovery otherwise; or accept the preferred version for the mesh pages and document it.
2. **Objects-list target.** The CR commands take `group, version, kind, plural, scope` flat, so a discovery-built `CRD` value (`name` = `<plural>.<group>`) can drive them, and it passes the panel host rule (`selectedCr.crd.name === crdTarget.name`). Decide this against the navigation answer: a distinct view id, or an origin flag on `crd-instances`.
3. **Printer columns.** The API server can return the CRD's printer columns as a Table (`Accept: application/json;as=Table;v=v1;g=meta.k8s.io`). That gives first-class columns for every mesh kind with no per-kind Rust. Feasibility on kube 0.95 is unchecked; the fallback is Name, Namespace, Age.
4. **Enrollment data.** `NamespaceRow` has `labels` only. Linkerd needs one annotation: an additive struct field, either `annotations` or a narrow `mesh_injection` value.
5. **Mesh routes.** Filtering `parent_refs` by the `Service/` prefix works today. Per-mesh routes need `status.parents[].controllerName`: an additive field on `HttpRouteInfo`.

**P2 writes (sketch).**
- `CREATE_FORM` and `EDIT_FORM` are keyed by `ResourceType`; mesh kinds are not one. Recommended: key mesh forms by `<plural>.<group>` on the custom-resource path, so no kind joins the per-kind tables and no version is hardcoded. The alternative, promoting each kind to a `ResourceType`, puts it in every per-kind site and in `gvk_for` with a hardcoded version, which clashes with the discovery rule.
- Create must resolve the plural from discovery. `create_resource_from_yaml` uses `kind_to_plural`, which turns `AuthorizationPolicy` into `authorizationpolicys` and would 404 (section 7).
- New write commands (names to freeze): `create_custom_resource` and `patch_custom_resource` (`cr_request` first, `Patch::Merge`, `dry_run: Option<bool>`), plus a raw JSON read for the edit base. All go through `invokeWrite`, are added to `writeBackstop.test.ts`, and log to the Journal.
- `useCustomResourcePermissions` checks `update` and `delete`; P2 adds `create`.

| Rust param | JS arg | Command |
|---|---|---|
| `context: String` | `context` | `list_mesh_apis` |
| `dry_run: Option<bool>` | `dryRun` | P2 create and patch commands |

---

## 6. Hard-rule check

| Rule | How this plan keeps it |
|---|---|
| Optional params are `Option<T>` | P2 `dry_run: Option<bool>`; P1 adds no optional param. |
| Five silent tables | Recommended path adds no `ResourceType`; if T3 promotes a kind, `resource-types.md` → Adding a New Resource Type applies in full. |
| Never hardcode a CRD version | Discovery everywhere; forms read `apiVersion` from discovery. |
| Guided edit = clone, mutate, `mergePatch`, `Patch::Merge`; no SSA | P2 forms; `grep -rn "Patch::Strategic" src-tauri/src` stays one hit. |
| No edit form without a create form | Every P2 kind gets both; HTTPRoute edit stays a user call. |
| Every write through `invokeWrite` | P1 reuses existing write hooks; P2 adds hooks there. |
| PREVIEW-GATE on YAML Save | `YamlSaveGate` custom-resource path, unchanged. |
| Plurals from discovery | P2 create uses discovery (section 5). |
| `can_i` fails open; denied = disabled with reason | Existing `useCustomResourcePermissions`, plus `create`. |
| Deletes send Background | `delete_custom_resource` already does. |
| `ConfirmModal` context | `DeleteCustomResourceConfirm` already does. |
| Secrets | Mesh objects name Secrets (for example DestinationRule `credentialName`) but no mesh view reads Secret data. |
| `panic = "abort"` parsers | New discovery and JSON code has no `unwrap`, `expect` or indexing. |
| UI says "Merge" | Section 4.8. |
| Docs and CHANGELOG in the same diff | Each P1 and P2 task updates `ui.md`, `resource-types.md`, `writes.md` and `[Unreleased]`. |

---

## 7. Pre-existing findings (not in this plan's scope; for the main session)

1. `create_resource_from_yaml` (`resource_create.rs`) builds the plural with `kind_to_plural`, against the hard rule "resolve plurals from discovery, never `kind_to_plural`". Kinds outside its irregular arms get a wrong plural (`AuthorizationPolicy` to `authorizationpolicys`, `ServiceEntry` to `serviceentrys`). `argocd.rs:305` uses it too (only for ten fixed built-in kinds, so no live bug there). **Now in scope: fixed in P1 (A.2 T3-8).**
2. The Gateway API kinds hardcode `gateway.networking.k8s.io/v1` (`gateway.rs`, `pods.rs` delete and get arms, `resource_edit.rs` `gvk_for`). Lower risk (v1 is GA), but it is the pattern the discovery rule forbids for other CRD groups.

---

## 8. Still open

| ID | Question | Owner |
|---|---|---|
| Q1 | Cut list in section 2.7: App Mesh, OSSM 2.x, Open Service Mesh. | **Resolved (A.1):** all three cut. |
| Q2 | Reopen the HTTPRoute edit-form skip for a weight-only edit form? | **Resolved (A.1):** reopened for the mesh scope (A.2 T3-1). |
| Q3 | AuthorizationPolicy forms in P2 or later (P2b)? | **Resolved (A.1):** P2b. |
| Q4 | Accept "every service mesh" = the known-mesh table plus the CRDs page for the rest? | **Resolved (A.1):** accepted. |
| Q5 | Freeze questions 1 to 5 in section 5. | **Resolved (A.2, A.3):** 1 = T3-4; 2 = T3-5; 3 = DA5 deferred; 4 = DA3; 5 = DA4 deferred, `Service/` filter ships. |

---

## Sources

- AWS App Mesh end of support: https://docs.aws.amazon.com/app-mesh/latest/userguide/concepts.html
- Google Cloud Service Mesh managed control plane: https://docs.cloud.google.com/service-mesh/docs/managed-control-plane-overview
- AKS Istio add-on: https://learn.microsoft.com/en-us/azure/aks/istio-about ; https://learn.microsoft.com/en-us/azure/aks/istio-deploy-addon ; https://learn.microsoft.com/en-us/azure/aks/istio-gateway-api
- AKS Open Service Mesh retirement (mirror of the Azure notice): https://mc.merill.net/message/AZ-open-service-mesh-add-on-for-aks-will-be-retired-on-september-30-2027
- OpenShift Service Mesh 3: https://www.redhat.com/en/blog/introducing-red-hat-openshift-service-mesh-3 ; 2.6 end of life: https://www.redhat.com/de/blog/introducing-openshift-service-mesh-31
- Linkerd Gateway API: https://linkerd.io/docs/features/gateway-api/
- Cilium GAMMA: https://docs.cilium.io/en/stable/network/servicemesh/gateway-api/gamma/
- Istio waypoints (Gateway API): https://istio.io/latest/docs/ambient/usage/waypoint/
- Consul CRDs: https://developer.hashicorp.com/consul/docs/connect/k8s/crds
- Kuma policies: https://kuma.io/docs/2.8.x/policies/meshtrafficpermission/
- AWS Gateway API Controller: https://www.gateway-api-controller.eks.aws.dev/dev/api-types/target-group-policy/
