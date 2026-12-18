# Plan: Service Mesh Overview detail pane

**Status:** Built in v2.6.0 (`docs/impl/service-mesh-tasks.md` K2.14)  
**Scope:** Frontend Service Mesh Overview, selected-mesh side pane, and resource navigation. No new resource kinds or write paths.

## Goal

Let users inspect one mesh's discovered APIs and configuration resources from the Overview without leaving the Overview. Keep the existing mesh pages as the place to browse full object lists, and keep `CustomResourcePanel` as the place to inspect one object.

## Proposed interaction

1. Selecting an Istio, Linkerd, Cilium, or Other meshes row opens a resizable detail pane on the right. The selected row gets a visible selected state.
2. The pane shows discovery evidence and the mesh's resource kinds, grouped with the existing `meshSections` result. It does not render full custom-resource YAML or duplicate `CustomResourcePanel`.
3. **Open {mesh} page** in the pane opens the existing mesh page. Selecting a kind from the pane opens that kind's existing object list. Selecting an object there opens the existing `CustomResourcePanel`.
4. The **Mesh routes** row keeps its current direct navigation to HTTPRoutes filtered to mesh routes.
5. Closing the pane or pressing Escape returns focus to the Overview row that opened it.

This changes the Overview mesh-row action from direct navigation to opening details. The pane's **Open {mesh} page** action preserves direct access to the current mesh page.

## Information to show

### Recommended resource shortlist for a follow-up slice

Keep the pane useful across installations by deriving its kind inventory from discovery. The first slice should show inventory only; add these concise summaries after measuring the query cost and accepting the inventory flow. Do not require all meshes to implement the same resource types.

| Priority | Resource | Pane summary |
|---|---|---|
| P1 | Istio `VirtualService` | Hosts; gateways; route count; destination hosts and configured weights |
| P1 | Istio `DestinationRule` | Hosts; subset names; load-balancer mode; whether traffic policy fields are set |
| P1 | Istio `Gateway` | Selectors; server count; ports, protocols, and hosts |
| P1 | Gateway API `HTTPRoute` | Parent refs; hostnames; rule count; backend refs |
| P2 | Istio `AuthorizationPolicy` and `PeerAuthentication` | Policy action or mode and selector when present; describe configuration only |
| P2 | Linkerd, Cilium, and other discovered mesh kinds | Concise kind-specific fields only where the API shape is known and versioned |

Show a kind only when discovery finds it. For Linkerd, Cilium, and Other meshes, use `meshSections` labels and discovered scope/version instead of assuming Istio's kind set. Unknown kinds still get an inventory row and a **View objects** action, without a guessed summary.

### Every mesh

- Mesh label and API state: **APIs found**, **Not installed**, **Unknown**, or **None found**. API discovery does not prove that a control plane is running.
- Marker group and kind used to identify the mesh, plus discovered API groups and versions.
- Discovered resource kinds, using the current `meshSections` labels and groups. Do not add a second mesh-kind table.
- Scope and API version for each kind, from discovery.
- **Open {mesh} page** action.

### Configuration summary rules

Small summaries describe saved configuration, not measured traffic or claims about effective policy. Counts are on-demand and only requested for a selected kind; each kind row opens its existing object list. The first implementation ships API inventory alone.

Do not show Secret values, private keys, raw policy documents, or full specs in the Overview pane. Clicking **View objects** opens the existing kind page and object detail flow.

## Data and code to reuse

- `MeshOverview` already receives cached `MeshApis` rows. Its table already shows API status, API groups, namespace enrollment, and mesh-route count.
- `meshSections(page, rows)` is the source for curated and generic kind groups and display labels.
- `meshCrd(group, resource)` builds a readable CRD target from discovery without a second CRD lookup.
- `useCRDResources(context, crd, enabled, namespace?)` and `CRDInstanceView` already list custom-resource objects. `CustomResourcePanel` already renders Overview, Summary, Events, and YAML for one selected object.
- `MeshEnrollment` and `useMeshRouteCount` already provide the namespace-enrollment and route-count details.

## Minimal implementation

1. Add selected-mesh state to `App`. Keep it scoped to the Overview; clear it when the user leaves Overview or changes cluster context.
2. Add `MeshOverviewDetailPanel` beside `MeshOverview`, using the existing detail-panel width preference, resize behavior, close affordance, and Escape handling. Keep `CustomResourcePanel` unchanged.
3. Add explicit `Details` accessible names to the mesh row actions and an **Open {mesh} page** action in the pane. Keep Mesh routes navigation unchanged.
4. Populate pane metadata from the existing `MeshApis` result and `meshSections`. List kinds and scope without fetching every object's YAML.
5. Add **View objects** on each kind row. It calls the existing mesh-kind navigation path; the list and object panel remain the same components used today.
6. Update `docs/ux/27-service-mesh-nav.md` and the Service mesh section in `docs/claude/ui.md` in the same change.

## Resource counts and query limits

Object counts can help users decide which kind to open, but one `list_crd_resources` call per discovered kind can create a large request burst. Keep counts out of the first slice. If counts are added later:

- Query only while the detail pane is open.
- Load counts on demand per expanded group or selected kind. Do not fan out across every discovered kind at mount.
- Use `useCRDResources`; do not add a backend command unless measured latency or permissions require aggregation.
- Show per-kind loading, denied, and failed states without turning one failed count into a failed mesh pane.
- Keep namespace behavior explicit: inventory counts are cluster-wide only when the request and RBAC allow it; never imply a namespace-filtered count is cluster-wide.

## Guardrails

- Overview remains read-only. No create, edit, delete, or sync actions in the pane.
- Never claim **running**, **healthy**, **enforced**, or **traffic split observed** from CRD presence or configured weights alone.
- Policy summaries describe objects and selectors. Do not claim effective access without evaluating workload selection and policy precedence.
- Use role-based CSS tokens, visible focus rings, `aria-expanded` / `aria-controls` for collapsible groups, and `aria-current` for the selected row.
- A discovery or count refresh must not silently switch the selected mesh or close a selected object panel.

## Acceptance criteria

- Selecting each mesh row opens its detail pane without leaving Overview; selecting another row replaces pane content.
- Istio, Linkerd, Cilium, and Other meshes show only discovered kinds, with the same grouping and labels as their mesh pages.
- Pane metadata uses discovered API state and never presents API presence as control-plane health.
- **Open {mesh} page** opens the current page. **View objects** opens the selected kind's existing list.
- Mesh routes still opens filtered HTTPRoutes directly.
- Closing the pane or pressing Escape restores focus to its opener. Context switch and leaving Overview clear the pane.
- Opening an object from the kind list still uses the existing `CustomResourcePanel`, RBAC hints, read-only guardrails, and Secret masking.
- Empty discovery, a mesh-specific discovery error, and a per-kind count error remain local to their own rows.
- No new `ResourceType`, duplicate object-detail component, or write flow is introduced.

## Verification

- Unit-test selected-mesh state, discovery-to-pane kind groups, empty/error rows, and return-to-origin behavior.
- Render Overview plus each mesh's detail pane with the mesh test fixtures.
- Manually check row selection, **Open {mesh} page**, kind-to-list-to-object flow, Escape/focus return, context switch, and narrow-window sizing in both themes.

## Open decisions

- Confirm mesh-row click should open the pane, with **Open {mesh} page** as the secondary action.
- Decide whether first release needs only API inventory or also on-demand object counts.
- Choose which resource-specific summaries are worth a later slice; start with Istio `VirtualService` and `DestinationRule` if needed.

## Follow-up: configuration in the object Overview (2026-12-16)

User follow-up requested Hosts, gateways, route counts, destinations and configured weights for `VirtualService`, plus concise summaries for related mesh resources. This applies to the existing object's `CustomResourcePanel` **Overview** tab after a user opens an object. It does not change the inventory-only mesh Overview detail pane described above.

The backend returns an allowlisted, bounded summary only for supported group/version/kind shapes: Istio `VirtualService`, `DestinationRule`, `Gateway`, `AuthorizationPolicy`, and `PeerAuthentication`, plus Gateway API `Gateway` and `HTTPRoute`. Unknown kinds or API versions keep the metadata-only panel. Never send the full spec or claim configured weights are observed traffic or that a policy is effective.

Acceptance: `VirtualService` shows hosts, gateways, HTTP/TLS/TCP route counts, destination hosts/subsets, and explicitly configured weights. Related supported kinds show the fields listed in `docs/claude/ui.md` → Custom resource panel. Unit tests cover extraction and rendering, including unknown kinds and versions.
