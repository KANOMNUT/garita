# Plan: Service Mesh kinds in the sidebar

**Status:** Built in v2.6.0 (`docs/impl/service-mesh-tasks.md` K2.14)  
**Design reference:** option 2 in [`service-mesh-page-options.html`](ux/service-mesh-page-options.html)  
**Scope:** Frontend navigation and the existing CRD resource detail pane. No backend changes.

## Goal

Move resource kinds from the Service Mesh page tabs into the left sidebar under the active mesh page. Keep the object list in the main pane. Selecting an object opens its detail in the same resizable right pane used by the Pod page.

## Current code to reuse

- `Sidebar` already has a persisted, collapsible **Service mesh** section. It already uses the cached `useMeshApis` result to show the Overview and mesh pages.
- `meshSections(meshPage, meshRows)` already builds the groups and kinds from discovered APIs. Use it as the only source for sidebar kind entries; do not duplicate a list of mesh kinds or add a Kubernetes query.
- `App` already keeps `meshPage`, `crdTarget`, `crdOrigin`, and `selectedCr`. `pickMeshKind` pins the selected CRD, clears the old selection and search, and keeps the user on the mesh page.
- Mesh objects already use the `CRDInstanceView` selection path. `selectedCr` renders `CustomResourcePanel` beside the list.
- `CustomResourcePanel` already follows the Pod detail pane pattern: shared resizable width, left resize handle, object header, Overview/YAML/Events tabs, close behavior, and the existing edit/delete guardrails.

The mesh detail pane should reuse `CustomResourcePanel`; do not build a mesh-only modal or a second detail component.

## Proposed navigation

```text
SERVICE MESH  [collapse]
  Overview
  Istio
    Traffic  [collapse]
      VirtualService
      DestinationRule
      Istio Gateway
    Routes  [collapse]
      HTTPRoute
    Security  [collapse]
      AuthorizationPolicy
      …
  Linkerd
  Cilium
  Other meshes
```

- Keep the existing top-level Service Mesh fold behavior and persistence.
- Show kind groups only while the user is on a mesh kind page. Overview and other resource-navigation designs keep their current sidebar shape.
- Build groups for the active mesh from `meshSections`; preserve the mesh-specific display labels already provided there.
- Let users collapse and reopen each kind group. Default the group containing `shownCrd` to open. The active kind remains visible and selected.
- Selecting a mesh page opens its current default kind. Selecting a kind calls the existing `pickMeshKind` flow.
- Keep the list/search/creator and selection behavior in the main resource view. The sidebar changes only which CRD is shown.

## Implementation steps

1. **Update the UX contract.** The existing mesh navigation spec says per-kind sidebar rows are out of scope and describes `MeshKinds` tabs. Add this user-approved option-2 decision to `docs/ux/27-service-mesh-nav.md`, and update the corresponding navigation contract in `docs/claude/ui.md`. Keep the existing `crdOrigin` and CRD-list behavior contracts.
2. **Add dynamic kind navigation to `Sidebar`.** Pass the active mesh page, `shownCrd`, and an `onPickMeshKind` callback. Use the already-cached mesh API rows with `meshSections`. Add collapsible kind-group controls with visible focus, `aria-expanded`, and `aria-controls`. Keep the current top-level persisted Service Mesh collapse.
3. **Wire selection through `App`.** Pass the existing `pickMeshKind` callback and `shownCrd`; do not add a new `ResourceType`, main view, invoke call, or origin state. Keep the current mesh page as the navigation origin while the list is shown.
4. **Remove the in-page kind tabs.** Update `MeshKindPage` to stop rendering `MeshKinds` as two horizontal rows. Preserve its mesh summary cards, API-discovery/loading/error states, route actions, and the selected kind/section guidance currently rendered by `MeshKinds` near the list.
5. **Keep the standard detail pane.** Confirm row selection still sets `selectedCr` for the active `shownCrd`, and `CustomResourcePanel` remains mounted beside the list only for that CRD. Switching kinds must close the old panel and clear the old selection/search through `pickMeshKind`; closing the panel or pressing Escape follows existing panel behavior.
6. **Review responsive and accessibility behavior.** Check long kind names in the 280 px sidebar, sidebar scrolling, collapsed-group keyboard operation, focus visibility, active-kind announcement, and panel/list sizing at narrow window widths. Keep the existing resource-detail panel resize and tab behavior.

## Acceptance criteria

- On an Istio page, the sidebar shows discovered Istio kinds grouped by the same categories as the current tabs. Linkerd, Cilium, and Other meshes show their own discovered groups.
- The top-level Service Mesh section and each kind group can collapse and reopen. The top-level section continues to use the existing persisted fold setting.
- The current kind is visibly selected and announced accessibly; selecting another kind updates the main list without leaving the current mesh page.
- The list retains existing search, refresh, create, delete, and namespace behavior. A kind change clears stale search and object selection.
- Clicking a resource opens the existing `CustomResourcePanel` in the right pane, matching the Pod pane’s placement and resizing. Overview, YAML, Events, close, Escape, and the existing write/RBAC/read-only behavior continue to work.
- Opening CRD instances from the CRDs page still highlights CRDs and keeps its existing back path. Opening a mesh kind still preserves `crdOrigin`; the sidebar reflects the mesh page while the kind list is open.
- No resource kind is added to `ResourceType`, and no Rust command or backend query is added.

## Verification when implemented

- Run `npx vitest run` and the existing UI tests relevant to sidebar state and resource-panel selection.
- Manually check Overview → Istio → kind → resource → close/Escape, changing kind with a resource panel open, the CRDs-page path, section collapse persistence, and a narrow window with long kind names.
- Review both light and dark themes for sidebar selection/focus contrast and panel/list sizing.

## Risks and decisions

- The mesh UX spec and `docs/claude/ui.md` currently describe kind tabs and explicitly exclude kind rows in the sidebar. The implementation must update those contracts in the same change; otherwise future work may restore the old layout.
- A discovery refresh can change the available kinds. Derive the active sidebar kind from `shownCrd` and the current `meshSections` result; preserve the existing `crdTarget` pinning rules so a refresh cannot silently switch the open list or panel.
- This draft follows the approved mock. It does not add per-kind counts, new detail content, or new write flows.
