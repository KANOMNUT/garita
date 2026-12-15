# Create / edit / delete / merge write paths

Section names are grep targets (`CLAUDE.md`, Detailed docs).

## Delete propagation (v1.3.0)

`delete_resource(context, namespace, resource_type, name, propagation: Option<String>)`. Pure, tested `delete_params_for`: `None`, `""`, `"background"` → Background; `"foreground"` → Foreground; `"orphan"` → Orphan; anything else → `Failed to delete: unknown propagation policy '…'` **before** the client is built. Every arm (typed macros and `DynamicObject`) uses it.

**Always send Background explicitly.** With no policy the server default applies, and for `batch/v1` Jobs that is **orphan** (deleting a Job left its pods). kubectl sends Background. `delete_namespace(context, name)` is its own command and also sends Background explicitly, through `delete_params_for(None)` (the namespace controller removes the contents either way, so the effect is unchanged). `delete_custom_resource` (v2.4.1) does the same and takes no propagation parameter. Checks: `grep -n "DeleteParams::default()" src-tauri/src/commands/extras.rs` is empty; `grep -rn "DeleteParams::default()" src-tauri/src` matches only `delete_pod` (`pods.rs`), `delete_node` (`nodes.rs`) and `delete_argocd_app` (`argocd.rs`). `delete_pod`, `delete_node` and `delete_argocd_app` are separate commands that keep the library default on purpose (no dependents to orphan, or an ArgoCD finalizer choice).

- **Picker** (radio group in the delete confirm) only for `deploy sts ds jobs rs cron`, per-row and panel header. Resets to Background on open and sends the policy explicitly. Other kinds omit it; the backend sends Background.
- **ArgoCD cascade is a finalizer choice, never `propagationPolicy`.** `delete_argocd_app` ("Delete app + resources" / "Delete app only") adds or clears finalizers.
- Without cascade it merge-patches `finalizers: []`, clearing **all** finalizers (Known Open Item).

## Neat YAML (v1.3.0)

`get_resource_yaml_neat(context, namespace, resource_type, name) -> NeatYaml { yaml, hidden }` is **display only**. Same fetch as `get_resource_yaml` (one function, `neat` flag), then pure `neat_value` removes, in order, listing in `hidden` only paths that existed:

1. `metadata.managedFields`
2. `metadata.annotations.kubectl.kubernetes.io/last-applied-configuration` (an emptied `annotations` is dropped, not listed)
3. `status`
4. `metadata.uid`
5. `metadata.resourceVersion`
6. `metadata.generation`
7. `metadata.creationTimestamp`

`spec` is never touched. `get_resource_yaml` is unchanged. **Neat output never reaches `apply_resource_yaml`**: the editor seed and Save use `get_resource_yaml`. Neat keys are alphabetical (serialised from JSON).

## Resource Creation (v0.8.0)

`ResourceCreator.tsx` (⌘N) calls `create_resource_from_yaml` (`resource_create.rs`), shows the result inline, auto-closes 2 s after success.

When a guided form creates successfully, `ResourceCreator` returns the created object name to the app; the objects list search is set to that name. Dry runs and YAML-mode creates do not change the search.

**Plural and scope come from discovery (v2.5.0).** `create_resource_from_yaml` parses the YAML first (errors before it connects), then connects and calls `discovery::pinned_kind` once for the `ApiResource` and the scope; a discovery failure is `Failed to discover <apiVersion> <kind>: …` (the `apply_file.rs` text). `kind_to_plural` is deleted, so New on a custom resource list and a pasted YAML create now save at the right plural for irregular kinds (`ServiceEntry`, `AuthorizationPolicy`). The scope comes from `ApiCapabilities`, not from the YAML: a cluster-scoped kind uses `Api::all_with` and **ignores** a `metadata.namespace` in the body (the Journal logs `""`); a namespaced kind uses `Api::namespaced_with(metadata.namespace)`, and an empty `metadata.namespace` is `Missing required field: metadata.namespace` before anything is sent. There is no fallback to the context's namespace here (`apply_file.rs` has one; create keeps its explicit rule). A missing `apiVersion` still defaults to `v1`. Both changed cases failed at the server before. `live::create` proves the three cases on a real API server (dry run only).

## Universal Delete Button (v0.9.3)

- Backend: one `delete_resource` in `pods.rs`, matching `resource_type` to a typed `Api` or `DynamicObject`. Unsupported kinds: `Err("delete_resource: unsupported resource type '<k>'")`.
- Hook: `useDeleteResource()` calls `invokeWrite("delete_resource", { context, namespace, resourceType, name, propagation })` (`propagation` optional) and invalidates via `RESOURCE_QUERY_KEY` (`src/utils/resourceQueryKey.ts`).
- UI: per-row in `GenericResourceTable` and the `ResourceDetailPanel` header, both behind `ConfirmModal`. Cluster-scoped kinds require typing the name (`requireTyping`).
- Custom resources do not use `delete_resource` (its `resource_type` match is per kind and has no dynamic arm). They have `delete_custom_resource` beside it, with its own hook, `useDeleteCustomResource`, and its own confirm; see Custom resources (v2.4.1).

## TLS Certificate Tab (v1.0.0)

`get_tls_certificate_info(context, namespace, name) -> Result<Vec<TlsCertInfo>, String>` (`tls_cert.rs`). The TLS tab shows only for `kind === "sec"` **and** `type_ === "kubernetes.io/tls"`, through one hoisted `hasTlsTab` used by `tabsFor()`, the hook's `enabled` and the render branch (three gates would let a stale tab fire on an Opaque Secret).

- **Invariant: `result.len()` == number of PEM CERTIFICATE blocks. Never drop a block.** Unparseable blocks come back with `parse_error` set and other fields defaulted. No `filter_map`. Only skips: EOF with no BEGIN, and well-formed non-CERTIFICATE labels.
- **`panic = "abort"`**: a parser panic kills the app. No `unwrap`/`expect`/indexing; `catch_unwind` does nothing under abort.
- IP SANs are raw bytes (`GeneralName::IPAddress(&[u8])`): format via length-checked `Ipv4Addr::from` / `Ipv6Addr::from`, never hex or `{:?}`.
- **Security:** reads `tls.crt` and `ca.crt` only; never `tls.key`. No raw PEM/DER returned. `parse_error` holds categorical library messages, never input bytes.
- Crates: `x509-parser` + `sha2` (11 transitive crates, no C, no openssl).
- Role badge (`TLS` / `Root CA` / `Intermediate CA`) comes from `is_ca` + `self_signed` in the frontend. Render the whole chain, not only the leaf.

## Shared Expiry Rule (v1.0.0)

`src/utils/expiry.ts` is the **single** expiry definition; `grep -rn "DAYS_MS" src/` returns one hit. `expiryState(notAfter, notBefore?)` uses a **proportional** threshold `min(lifetime/3, 30d)`, falling back to 7 days without `not_before` (cert-manager rows). An absolute 30-day rule would paint 6-day Let's Encrypt certs permanently red. `relativeFromIso` lives here too.

## Context-Aware `+New` (v1.0.0)

`+New` / ⌘N opens a kind-aware creator: a guided form where one exists, plus YAML mode pre-filled from `src/utils/resourceTemplates.ts`.

`src/components/create/`:

| File | Purpose |
|------|---------|
| `emit.ts` | Types, validators, serialisers. No React. |
| `fields.tsx` | Shared field primitives |
| `registry.ts` | Frozen `CreateFormProps` contract + kind→form map (`CREATE_FORM`) |
| `forms/*.tsx` | `keyvalue`, `namespace`, `workloads`, `networking`, `storage`, `rbac` |

23 kinds have forms. Rules:

- **Primitives shared, form shape explicit per kind.** No schema/OpenAPI form engine (rejected: widget registry, `oneOf`/`anyOf`, incomplete CRD schemas, worse than a template). Never add a per-kind branch to a primitive.
- **`metadata(name, namespace: string | null, …)` in `emit.ts` is the ONLY code that emits `namespace:`.** Cluster-scoped forms pass `null` and have no namespace input. Exception one level down: `subjects[].namespace` is required for `kind: ServiceAccount` in both RoleBinding and ClusterRoleBinding.
- **Each form reports `(yaml, valid)`; `ResourceCreator` never re-serialises**, so the YAML toggle equals what submit sends.
- **Block scalars use an explicit indicator (`|2-`).** Bare `|-` auto-detects indent from the first line, stripping a value's own leading whitespace or failing on a less-indented later line.
- **Parameterise only identical shapes.** `roles`/`croles` and `rbindings`/`crbindings`: one component + scope token. `deploy`/`sts`/`ds`/`jobs`/`cron`: five components sharing `ContainerListField` / `emitPodSpec` (`ds` no replicas, `jobs` no selector, `cron` nests a Job). `cm` and `sec` are separate (Secret has four type bodies); they share only `emitDataBlock()`. `rq` (flat map) and `lr` (array) differ.
- **Validate all free text interpolated into YAML** (DNS-1123 names/namespaces, newline guards). A pasted newline injects a sibling key.
- The namespace form opens from TopBar **New** (`New namespace…`) and `⌘N` on the Namespaces page (kind `ns`); the Sidebar `+` is gone. `ns` is a `ResourceType` member now, so the extra `"ns"` in `CreatableKind = ResourceType | "ns"` is redundant but harmless.
- **Namespace delete.** It is not a `delete_resource` kind: the page's row trash and the panel's header trash both open `DeleteNamespaceConfirm`, which calls `useDeleteNamespace` (`invokeWrite("delete_namespace")`, Background). The protected set (`default`, `kube-system`, `kube-public`, `kube-node-lease`) is offered disabled with a reason, never hidden, and so is a namespace that is already Terminating; the reasons and their order are in `utils/namespaces.ts` (`namespaceDeleteReason`, tested) and `ui.md` → Namespaces: picker and page. A namespace label edit is a YAML Save through the same preview gate as any kind (`ns` arm in the one replace path); there is no namespace edit form.
- `create_resource_from_yaml` takes `dry_run: Option<bool>` (a bare `bool` errors `missing required key dry_run`).
- A new picker almost always has an existing hook in `useResources.ts`.
- `scripts/check-emit.ts` asserts serialiser invariants, incl. byte identity of the original `cm`/`sec` output and of the HTTPRoute Gateway-parent output (Case 34).
- **`NumberField` and `SelectField` take an optional `error`** (same classes as `TextField`: `ring-bad/50`, the message in `text-bad` instead of the hint). A form shows an error only for a field the user has touched or filled (`name ? nameError : ""`); a "required" message waits for a touch.
- **HTTPRoute create has Attach to (v2.6.0).** `HttpRouteForm` has a `role="group"` of two `aria-pressed` buttons, **Gateway (ingress)** and **Service (mesh)**; one route has one parent type, and each side keeps its own parent rows in state, so switching back restores them. A Service parent emits `group: ""`, `kind: Service`, `name` and `port` only when set, never `sectionName` (the Gateway API defaults an unset group to its own; GEP-1294 attaches to a Service port with `parentRef.port`). **Hostnames are hidden in Service mode and `serialiseHttpRoute` never emits them** for a Service parent (GEP-1294: a mesh should infer nothing from hostnames). The Gateway-parent output did not change by a byte. The serialiser, its emit helpers and the field checks (`validatePort`, `validateWeight`, `allWeightsZero`) live in `create/meshEmit.ts` (React-free, with `meshEmit.test.ts`), moved out of `forms/networking.tsx` because `check-emit.ts` cannot import a JSX file. `pad` and `mergeDash` are exported from `emit.ts` for it. Backend ports and weights are now validated (a port 1 to 65535, a whole weight of 0 or more); a rule whose backends all carry an explicit weight of 0 is refused ("At least one backend needs a weight above 0."; a blank weight is the default of 1).

No create form has been verified against a live API server (Known Open Items). Cheapest end-to-end check: create a `kubernetes.io/tls` Secret via the form, then open its TLS tab.

### Secret Types (v1.0.1)

`SecretForm` (`forms/keyvalue.tsx`) switches over four `type`s. `emitSecret()` (`emit.ts`) is the one serialiser, over the `SecretPayload` discriminated union; every switch returns in each case with **no `default`**, so `tsc` (TS2366) enforces exhaustiveness. Per-type state is not reset on type change.

| Type | Emitted | Notes |
|---|---|---|
| `Opaque` | `stringData` map | Shares `emitDataBlock()` with ConfigMap |
| `kubernetes.io/tls` | `stringData` `tls.crt` + `tls.key` (required), `ca.crt` omitted when blank | Cleartext PEM is fine: `stringData` merges into `data` before validation. Only non-empty is checked |
| `kubernetes.io/dockerconfigjson` | `stringData[".dockerconfigjson"]` from `dockerConfigJson()` | `auth = base64(user:pass)` computed **client-side** (kubectl parity). Use `btoa(String.fromCharCode(...new TextEncoder().encode(s)))`; bare `btoa()` throws on non-Latin-1. Blank email/username/password omitted; submit blocked without username and password. Legacy `.dockercfg` unsupported |
| `kubernetes.io/service-account-token` | annotation only | The server accepts a missing SA, then the token controller deletes the Secret seconds later. SA is a live dropdown driven by the form's own `ns` state (not the `namespace` prop), with a non-blocking warning. Legacy since 1.24 |

`TextField` has `multiline?: boolean` (for PEM).

## Guided Edit (v1.1.0)

Pencil button in the `ResourceDetailPanel` header opens `src/components/edit/ResourceEditor.tsx`: form, **Patch** preview, **Dry run**, Save. Contract: `docs/plan-guided-edit.md`.

### The central invariant: clone, mutate, diff. Never re-serialise.

```
get_resource_json  →  base (raw JSON; frozen to the first fetch per open session)
                   →  next = structuredClone(base)  →  form mutates ONLY its own paths
                   →  mergePatch(base, next)        →  patch_resource (Patch::Merge)
```

**Every patch value came from the live object verbatim or is exactly what the user typed.**

**RFC 7386 replaces arrays wholesale.** Edit targets (`containers`, `env`, `ports`, `rules`, `subjects`, `limits`) are arrays, so a form that rebuilds the array from its own state deletes sidecars, `volumeMounts`, `probes`, `securityContext`. Cloning the server array and changing one field closes it.

- No `resourceVersion`: last-write-wins per field, like `kubectl patch`.
- Never use `apply_resource_yaml` for form edits (whole-object replace). `patch_resource` is raw `serde_json::Value` end to end.
- **Do NOT add element-wise array merge to `patch.ts`.**
- Tests that guard whole-array replace must assert the **edited element's own** unmodelled fields (e.g. `applied.x[0].securityContext`), not only siblings. `applyMergePatch(orig, patch) deepEqual next` alone is circular. Mutation-test every new oracle.

### Why not server-side apply

**Rejected.** ArgoCD's controller is a field manager on every resource it manages; SSA conflicts on co-owned fields unless `force: true`, which clobbers. `Patch::Merge` never conflicts. SSA also merges lists by key only with `x-kubernetes-list-type: map`, which CRDs often lack. Revisit only if two writers must co-edit different elements of one list on a built-in type.

Strategic merge patch rejected: CRDs do not accept it. JSON Patch (RFC 6902) rejected: positional indices race controllers.

**One sanctioned exception:** `start_debug_container` (`Patch::Strategic` on Pod `ephemeralcontainers`). See Debug containers in `pods-logs.md`. Never generalise; `grep -rn "Patch::Strategic" src-tauri/src` returns exactly one hit.

### The two sharp edges of RFC 7386

1. **Deleting a map key needs an explicit `null`.** `{"data":{"oldKey":null}}` deletes; omission keeps it. `mergePatch` handles this centrally. It also treats `next[k] === undefined` as missing (emits `null`), since `undefined` vanishes in JSON.
2. **Maps merge by key**, so a patch cannot clobber ArgoCD's `argocd.argoproj.io/refresh` annotation or `.operation`. Forms must still never *emit* either.

### Secret: read and write use different fields

| Operation | Field | Note |
|---|---|---|
| Read | `live.data`, base64 | Form decodes to display |
| Add / edit | `stringData`, cleartext | Never hand-base64 (except docker `auth`) |
| Delete | `data: { oldKey: null }` | **Cannot go through `stringData`**; the key would survive |

Both channels can appear in one patch. ConfigMap is plain clone-and-mutate.

### Rust side: one table, two commands

`resource_edit.rs` uses `DynamicObject` + `ApiResource`. `gvk_for(resource_type) -> (group, version, kind, plural, namespaced)` is its only per-kind knowledge.

- **`gvk_for` is the kind table of `get_resource_json` / `patch_resource` and, through `resolve_kind` (`pods.rs`), of the YAML tab (read, save, preview).** It lacks `argo-appsets` / `argo-projects` (their version must come from `argo_api_resource` discovery; do not widen the hardcoded `v1alpha1`), so `resolve_kind` adds those two in its fallback. Editability is decided only by `EDIT_FORM`. The `argocd` row's version is still hardcoded (Known Open Item).
- `get_resource_json` returns the object **raw**: no filtering, no status stripping (any omission becomes a field the patch could clobber).
- `patch_resource(…, patch, dry_run: Option<bool>)`.
- The table's `namespaced` bool alone decides scope, never the caller. `require_namespace()` turns `""` into a readable error instead of a 404.
- Tests (no cluster): every editable kind and every reachable kind resolves; `namespaced == false` set equals `CLUSTER_SCOPED_KINDS`; `croles`/`crbindings` cluster-scoped; `argocd` namespaced; long aliases match short ones.

### Frontend contract

`patch.ts` and `quantity.ts` are React/JSX-free (Node type-stripping in `check-emit.ts` cannot strip JSX); `registry.ts` and `forms/*.tsx` hold JSX.

- **Forms report a mutated clone, not a patch:** `onChange(next, valid)`. Only `ResourceEditor` calls `mergePatch`.
- `mergePatch` returns `undefined` for no change, normalised to `{}` **once**, at the host. No second `?? {}`.
- **Diff base frozen to the first successful fetch per open session.** `useResourceJson` is `staleTime: 0`; diffing a refetched `live` against old edits creates a phantom patch. `base` and `next` seed from one fetch. The editor stays mounted while closed, so seeding depends on `open` and waits for `!isFetching` (keyed on `[live]` alone, a reopen shows an empty modal).
- **`usePatchResource` skips invalidation for `dryRun`.** If the response lacks `"dry run"` (backend ignored the flag), `ResourceEditor` invalidates manually. Same guard in `ResourceCreator`.
- **Effect-loop hazard:** a form's reporting `useEffect` lists **only its own state**, never `onChange` or `live`. `registry.ts` shows the shape.
- Never filter keys out of form state to hide them: maps are rebuilt wholesale, so a hidden key becomes a `null` deletion. Render it disabled instead.

### Immutable fields: render disabled with a reason, never omit

`TextField` / `NumberField` / `SelectField` / `CheckField` take `disabled?` + `hint?`. Only for immutable fields already part of the form (Secret `type`, RoleBinding `roleRef`, PVC `storageClassName`/`accessModes`, Service `clusterIP`). **Never add a field just to disable it.** Citations: `docs/plan-guided-edit.md` §5.1. Never quote server error text in a hint (it changes across versions).

### Managed-by warning

ArgoCD/Flux revert edits on the next sync (~3 min). Banner: *"Managed by **{app}** — changes will be reverted on the next sync."* It **does not block** saving. Zero extra requests: `resolveManagedBy()` (exported from `ResourceDetailPanel.tsx`) reads the fetched `live`. The `app.kubernetes.io/instance` fallback (Helm sets it too) reads "Possibly managed by".

### Scope: 20 registrations

**Hard rule: no edit form for a kind without a create form.** Exceptions: `argocd`, `flux-ks`, `flux-hr` (flat specs). A request to edit a kind with no create form is two features; say so.

| Tier | Kinds | Registrations |
|---|---|---|
| 1, full | `cm`, `sec`, `deploy`/`sts`/`ds`, `svc`, `ing`, `roles`/`croles`, `rbindings`/`crbindings`, `argocd` | 12 (8 components) |
| 2, narrow | `pvc`, `sa`, `rq`, `lr`, `cron`, `flux-ks`, `flux-hr`, `httproute` (mesh scope only, below) | 8 |

No edit form: `jobs` (template immutable), `netpol`/`gw` (nested list-of-list; YAML is better), `pv` (rarely edited), `sc` (almost nothing mutable), `ns` (a named skip of v2.4.0: labels are edited in the Namespace panel's YAML tab through the Review and save gate; `ui.md` → Namespaces: picker and page). `deploy`/`sts`/`ds` are one component (identical `spec.template.spec.containers` path). **`replicas` is not in the form**: `WorkloadActions` owns scale/restart/pause/rollback.

**HTTPRoute edit form (v2.6.0, the mesh scope only).** The skip "HTTPRoute is a nested list-of-list; YAML is better" is reopened for one scope: the traffic split of a **mesh route** (a route with a Service parent). `HttpRouteEditForm` (`edit/forms/networking.tsx`, `EDIT_FORM.httproute`) edits the `name` and `port` of Service parentRefs and the `name`, `port` and `weight` of core-Service backendRefs, and adds or removes a backend. Everything else is kept by cloning, and some of it is shown. **Shown, as a read-only line `{Kind}/{name} (…)` followed by "(read-only, kept)"** (no "Edit in the YAML tab."): a parentRef or backendRef the form cannot edit, that is a Gateway parent (`Gateway/edge (section https)`), another kind or group (`Backend/legacy (example.io)`), or a ref that names a namespace other than the route's own (`Service/reviews (namespace backend)`, because the form lists only the route's namespace and would otherwise show a Service name that points elsewhere). A Service ref with no namespace or the route's own is editable. **Shown, with "Edit in the YAML tab."**: one summary line per rule (`matches`, `filters`, `timeouts`, `sessionPersistence`; a rule with no backends has only this line) and `spec.hostnames`. **Kept and not shown**: every other field, such as a backendRef's own `filters` or a rule's `name`. A route cannot gain or lose a rule or a parent here. `buildHttpRouteNext` (`edit/transforms.ts`, with `seedHttpRoute`) clones `live`, mutates only those leaves, and replaces `spec.rules[].backendRefs` whole (a merge patch has no element-wise array merge); a blank weight or port deletes only its own key; a new backend row with nothing typed in it (no Service, port or weight) is dropped, while one with a port or weight but no Service shows "Pick a Service." and blocks Save. A rule that is already all-zero in the live object does not raise "At least one backend needs a weight above 0." on edit (the Gateway API accepts it), unlike create. The pencil in `ResourceDetailPanel` is disabled on a route with no Service parent (`isMeshRoute`), with "This form edits mesh routes (Service parent). Use YAML for Gateway routes." after the read-only and RBAC reasons. Removing the last backend of a rule is refused ("Each rule needs at least one backend. Use YAML to remove the rule."). The note "A progressive-delivery controller, for example Flagger or Argo Rollouts, may change these weights again." shows under any backend list of two or more. A Gateway-route edit form stays a named skip. `check-emit.ts` Case 36 and `transforms.test.ts` assert that the unmodelled fields survive. The "no edit form without a create form" rule holds: the create form exists.

## Key & Quantity Validators (v1.1.0)

Both fixed bugs were one shared primitive used across domains that only look alike. Grammars match upstream; do not simplify.

**Three key grammars.** `entryErrors(entries, kind)` (`create/emit.ts`) takes a **required** `kind: "data" | "label" | "annotation"`, no default, so `tsc` forces a choice per call site.

| kind | Validator | Upstream | Rule |
|---|---|---|---|
| `data` | `validateKey` | `IsConfigMapKey` | `[-._a-zA-Z0-9]+`, ≤253, not `.`/`..`/`..`-prefixed. CM/Secret keys, env names |
| `label` | `validateLabelKey(k, false)` | `IsLabelKey` | Optional DNS-1123 prefix (≤253) + `/` + name (`[A-Za-z0-9]([-A-Za-z0-9_.]*[A-Za-z0-9])?`, ≤63); one `/` max; case-sensitive. Also selectors, StorageClass `parameters`, ResourceQuota `hard` |
| `annotation` | `validateLabelKey(k, true)` | `ValidateAnnotations` | Same, lowercased first (`Foo.com/bar` legal) |

- No reserved-prefix rule exists upstream (`kubernetes.io/`, `k8s.io/`). Do not add one.
- **Values are not validated**, on purpose (changing `entryErrors`' per-key contract touches ~29 call sites and risks disabling Save).
- **System-managed annotations are read-only in place, never filtered.** `SYSTEM_MANAGED_ANNOTATION_KEYS` (`create/fields.tsx`) is an exact-key `Set` (`argocd.argoproj.io/sync-wave`, `argocd.argoproj.io/hook`, `kubectl.kubernetes.io/default-container` are hand-authored and stay editable). Matching rows: inputs disabled, no delete, `title={value}`. They stay in state. `check-emit.ts` case 29: every key in the Set passes `validateLabelKey`.
- **CPU/memory are Quantities.** `QuantityField` (no character stripping) backs `ResourcesField` and edit-side container resources. `NumberField` stays digits-only for `replicas`/`port`. `validateQuantity` (`edit/quantity.ts`) implements the full upstream BNF (binarySI Ki-Ei, decimalSI `m`/`k`/`M`/`G`/`T`/`P`/`E`, exponent), rejects leading `-`. Submit is gated: `cpu: 100` is legal but means 100 cores. `check-emit.ts` case 28: `100m` reaches YAML as `cpu: 100m`.
- `create/forms/storage.tsx` keeps a narrower local `validateQuantity` for PVC/PV capacity (fails closed). Left alone.

## Merge from File (v1.2.0)

Contract: `docs/plan-kubeconfig-and-parity.md` §3.1.

**Not `kubectl apply`.** Apply three-way merges and prunes removed fields; RFC 7386 does not. SSA loses for the ArgoCD reason above. **UI says "Merge from file"; preview header "These keys will be set:"; never "Apply".**

### `serde_yaml` 0.9.34 hangs on malformed multi-document YAML

After one document in `Deserializer::from_str` fails, `.next()` **never returns `None`**. One `.next()` + one `deserialize()` on the bad document is fine; advancing past it hangs. So `.collect()` / `.filter_map(…).collect()` loops forever on pasted YAML, hanging a Tokio worker.

- **`split_yaml_documents` (`apply_file.rs`) is a `for` loop with `break` on the first error. Never an iterator chain.**
- Its regression test **hangs rather than fails** if it regresses. Deliberate.
- Preview stops at the first parse error; `MergeFromFileModal` disables Merge and says where parsing stopped. Skipping a bad document is impossible (later bytes are corrupted state).
- Single-document `serde_yaml::from_str` is unaffected.

### Other frozen rules

- **Plural and scope come from discovery** (`kube::discovery::oneshot::pinned_kind`), never a suffix rule (the old `kind_to_plural`, deleted in v2.5.0).
- Never split on the literal `---` (appears inside block scalars/PEM).
- `split_yaml_documents` is `pub(crate)`; `diff_manifests` / `index_manifest` in `helm.rs` also use it, with their own hang-not-fail test.
- Document count obeys the bulk limit (G2); the dialog has the read-only block, typed cluster label and `mergeFromFileEquiv` note (never `kubectl apply`).
- `api.get_opt(&name)`: `None` = create, `Some` = update.
- One document's failure never aborts the batch (per-doc results).
- `mergePreview.ts`: **arrays are leaf values with state `"replaced"`**; `check-emit.ts` asserts it on `containers`.
- Non-dry-run success calls `qc.invalidateQueries()` **unfiltered**.
- Skip invalidation for `dryRun`; detect an ignored flag from the response text.
- Clear the preview whenever the input text changes, and reset all modal state on `[open, context]` (the modal never unmounts).

## YAML Save and Helm upgrade previews (v1.3.1)

Both writes go through a **PREVIEW-GATE**: an `lg` `ConfirmModal` runs a server dry run, shows a diff, then enables the write. `YamlSaveGate.tsx` ("Review & save…", `⌘S` opens it, never saves directly) and `HelmUpgradeGate.tsx` ("Review upgrade…").

### One replace path

`apply_resource_yaml` and `preview_resource_yaml` both call `replace_resource_yaml(client, namespace, target, name, yaml, dry_run)` (`pods.rs`), where `target` is a `ReplaceTarget`: `Kind(&str)` for a Garita kind string, or `Custom { ar, namespaced }` for a custom resource (v2.4.1). The command bodies are shared too: `apply_replace` and `preview_replace` hold the save and the dry run, and the commands (`apply_resource_yaml`, `preview_resource_yaml`, `apply_custom_resource_yaml`, `preview_custom_resource_yaml`) call them, each adding only its own request checks, connection and log line. **There is one replace arm, in `replace_resource_yaml`** (since v2.5.0 no per-kind typed macros exist), so the preview validates exactly what Save does (`PostParams { dry_run: true, .. }`); a second replace function would be a second path.

**One dynamic arm, one kind table (v2.5.0).** The YAML read (`fetch_resource_yaml`), the save and the preview all resolve a kind string through `resolve_kind` (`pods.rs`): `gvk_for` (`resource_edit.rs`) plus the two ArgoCD kinds it lacks (`argo-appsets`, `argo-projects`, which keep the hardcoded `argoproj.io/v1alpha1` they always had). They read and write a `DynamicObject`, scoped by the table's namespaced flag (`scoped_api`), so **no typed `k8s-openapi` struct sits between the YAML and the server**: a replace removes every field the body omits, so a typed struct older than the server (fields added after the pinned `k8s-openapi` feature) would silently drop them. A kind missing from the table is `Unsupported resource type: …`, never a typed fallback. The test `every_old_fetch_and_replace_token_resolves_to_the_same_kind` pins every token the old per-kind arms accepted to its group, version, kind, plural and scope; a token it misses gets its row in `resolve_kind`'s fallback, not in `gvk_for`. Not fixed: `DynamicObject.metadata` is the typed `ObjectMeta`, so a `metadata.*` field newer than the pinned types still drops. `ReplaceError::apply_message` keeps the error strings (`Invalid YAML: …`, `Failed to apply <label>: …`, `Unsupported resource type: …`); the label is the lowercase kind for a Garita kind (`deployment`, `persistentvolumeclaim`, `kustomization`) and the CRD's own kind for a custom resource.

Behaviour that changed with it: a YAML with a wrongly typed value (for example `replicas: "two"`) is no longer refused by the app ("Invalid YAML: …"); the server refuses it and the preview shows `rejected` with the server's text. A YAML that does not parse as one mapping is still `invalid`; an empty document now parses (as an object with nothing in it, pinned by the unit test `an_empty_document_parses_so_the_server_has_to_refuse_it`) and reaches the server, which refuses it: `make live` (kind v1.31.0, 2026-12-11) showed a dry-run preview of an empty document come back `rejected` with "the name of the object (orphan-cm based on URL) was undeterminable: name must be provided" (`yaml_preview_ok_conflict_invalid_then_apply`; the harness never sends an empty document as a real save). Every alias `gvk_for` holds is accepted by the read, the save and the preview alike (before v2.5.0 the save refused aliases the read and the preview accepted, such as `pvcs` and `deployments`), **except `argocd` and `application`**: those two are read-only as YAML. The read resolves them, but the save and the preview refuse them (`kind_is_read_only_yaml`, checked in `replace_resource_yaml` and in `live_api_resource`; the save says `Unsupported resource type: argocd`, the preview is unavailable). A whole-object replace of an ArgoCD Application would clear or rewrite its sync `.operation` and overwrite its `status`, and every ArgoCD write is a merge patch (the sync `.operation`, the refresh annotation, the guided form's `spec`), never a whole-object replace. Before v2.5.0 all three were unsupported. That guard covers the kind tokens only; the CRDs-page route (`ReplaceTarget::Custom`) has its own since v2.6.0 (Custom resources, below).

### `preview_resource_yaml` outcomes

`preview_resource_yaml(context, namespace, resource_type, name, yaml) -> YamlSavePreview { outcome, message, live, result, dropped_paths }`. Parses one document (never the multi-doc iterator), reads the **raw** live object, runs the dry-run replace.

| `outcome` | When | `message` |
|---|---|---|
| `ok` | Dry run succeeded | `""`; `result` filled, `dropped_paths` `[]` |
| `invalid` | YAML does not parse as one object | `Invalid YAML: …`; `live` null |
| `rejected` | API said no (non-409), **incl. a failed live GET** | `ae.message` verbatim |
| `conflict` | 409, stale `resourceVersion` | `ae.message` verbatim |

Pure `classify_replace_error(code)`: 409 conflict, else rejected. **`Err` = preview unavailable** (`Failed to connect: …`, `Failed to preview: …`, unsupported kind). The frontend **never treats `Err` as approval**: Unavailable state, primary "Save without preview", typed name required. Rejected or conflict blocks the primary.

### `dropped_paths`

**Always `[]` since v2.5.0.** The field stays in `YamlSavePreview` so the IPC shape is frozen (v1.3.1). Before v2.5.0 the YAML tab deserialised into pinned `k8s-openapi` structs and the preview listed the paths the typed round-trip would drop; the YAML read and the save now go through a `DynamicObject` (One replace path, above), so nothing is dropped and there is nothing to list. The backend code that computed the list (`dropped_paths`, `collect_dropped`, the typed round-trip) is deleted.

The frontend's "Save and drop N fields" acknowledgement (`YamlSaveGate.tsx`, `diffRows.ts`, `types/k8s.ts`) is therefore unreachable: it never shows while `dropped_paths` is `[]`. It stays as dead frontend code until a later cleanup (named skip, `open-items.md`); do not re-add a Rust producer for it. Unknown `metadata.*` fields are still dropped by the typed `ObjectMeta`, and the preview cannot report them.

### Helm upgrade preview

`preview_helm_upgrade(context, namespace, release, values_yaml) -> HelmUpgradePreview { outcome, message, current_values, new_values, resources, rendered_manifest }` (`helm.rs`):

1. Parse `values_yaml` as one document (empty/comment-only = `{}`; non-mapping = invalid). Failure: `invalid`, `Invalid values YAML: …`, both values `null`.
2. `helm get values <rel> -o json` (`null` → `{}`).
3. `extract_chart_from_k8s`: **the release-secret path `upgrade_helm_release` uses, never a repo lookup.**
4. `helm upgrade <rel> <chart_dir> --values <tmp> --namespace … --kube-context … --dry-run -o json`, separate `.arg()`s; read `.manifest`.
5. `helm get manifest`, then pure `diff_manifests(current, rendered, default_ns)`: split via `split_yaml_documents`, keyed `(kind, namespace-or-release-ns, name)`, JSON-compared, sorted, each `new` / `changed` / `removed` / `unchanged`.

Non-zero dry run exit: `Ok` + `rejected` with trimmed stderr, **except** a `friendly_auth_error` match, which is `Err`. Unrunnable helm, failed extraction, non-JSON output: `Err`. Unparseable manifest: `rejected`. `upgrade_helm_release` is unchanged and runs after the gate. Tabs: Values (`helmValuesDiff`, credential keys masked) and Rendered resources ("View rendered manifest"). The slot-6 `helm upgrade` text notes the chart comes from the release.

### PREVIEW-GATE rules

- Loading = `phase="review"` + `confirmDisabled`, **never `running` / `isPending`**, so a hung dry run can be cancelled. Initial focus "Back to editor" (`initialFocus="cancel"`, `cancelLabel`). The dialog never edits the editor text.
- **Rejected blocks; unavailable requires a typed name** ("Save without preview" / "Upgrade without preview"). Never conflate them.
- The preview is a read (not backstopped). The real write (`useApplyResource`, `useUpgradeHelmRelease`) is backstopped and logged.

## Custom resources (v2.4.1)

The objects of a CRD (not a `SelectedResource` member; the reads, the host rule and `cr_request` are in `resource-types.md` → CRD instances and the custom resource panel) can be edited as YAML and deleted from `CustomResourcePanel.tsx`; the objects list has the row trash. There is no Compare and no Field managers for them (`crd-instances` is in `EXCLUDED` in `resourceCompare.ts`). Three Istio kinds have a guided create and edit form (below): VirtualService, DestinationRule and PeerAuthentication. There is no `EDIT_FORM` entry; the forms are keyed by CRD name (`MESH_CREATE_FORM`, `MESH_EDIT_FORM`).

**YAML save goes through the same PREVIEW-GATE.** `YamlSaveGate` takes an optional `crd?: CRD`. When it is set, the gate's preview and save use `usePreviewCustomResourceYaml` / `useApplyCustomResource` with `{ context, crd, namespace, name, yaml }`, and `resourceType` is ignored (the panel passes `"crd-instances"`). Both hook pairs are called on every render and `crd` picks one. Everything else is unchanged: the states, the typed name for "Save without preview" after an `Err`, `replaceEquiv`, and `contextLabel` / `contextColor`. The panel passes `hasForm={false}` and a no-op `onOpenForm`.
- `preview_custom_resource_yaml` and `apply_custom_resource_yaml` run `cr_request` first, then the one replace path (`ReplaceTarget::Custom`, above). The YAML is parsed as one document into a `DynamicObject` (never the multi-document iterator). An unparseable document is an `invalid` outcome, returned before the app connects.
- The apply error text uses the CRD's kind as its label (`Failed to apply Widget: …`); the built-in kinds' text is unchanged.
- A CRD with a status subresource ignores `status` in a replace. The review already leaves `status` out of the comparison ("Ignored in the comparison: status, managed fields, …").
- **The editor is seeded from the full YAML** (`useCustomResourceYaml`), never from the neat text; the neat query is off while editing.
- **ArgoCD Applications are not replaced from here (v2.6.0, U-K1-2).** `preview_custom_resource_yaml` and `apply_custom_resource_yaml` refuse group `argoproj.io` with plural `applications` (`Unsupported resource type: applications.argoproj.io`), because a replace would rewrite the sync `.operation` and `status`; the panel for that CRD (`crYamlReplaceReason`, `utils/crds.ts`) disables Edit, Review & save… and `⌘S` / `Ctrl+S` with "ArgoCD Applications are edited from the ArgoCD view. A YAML replace would rewrite their sync operation and status.", after read-only and RBAC. Reads stay. The refusal covers the two YAML replace commands only. Two accepted routes can still write an Application: Merge from file (`apply_yaml_documents`) merge-patches an existing object and never replaces it, and `patch_custom_resource` is a merge patch, which is the sanctioned way to write ArgoCD fields.
- **Disabled, never hidden.** Edit, Review & save…, `⌘S` / `Ctrl+S`, the panel's trash and the row trash are disabled with one reason, read-only first, then an explicit RBAC denial (`crDeniedReason`; `useCustomResourcePermissions` checks `delete`, `update`, `create` and `patch` and fails open; `create` is for New {Kind}, `patch` is for the Edit with form pencil, because the guided save is a PATCH, and `update` is for the YAML save, which is a PUT). Edit has a third reason after those two: "The YAML is still loading." or "The YAML didn't load." Review & save and `⌘S` use only the first two (plus the ArgoCD Application reason above, which Edit takes too). The click handlers bail out when a reason is set; `invokeWrite` is the backstop.
- **No discard confirm** (user decision Q11 A): Cancel, a tab switch, closing the panel or selecting another object drops the edit, as in the resource panel's and the Pod panel's YAML editors.
- The edit banner reads "Editing — changes apply directly to the cluster", the resource panel's string, kept on purpose. The "Merge, never Apply" rule is about the merge UI and does not cover it; the save button reads "Review & save…".

**Guided create and edit (v2.6.0).** Forms are registered by CRD name (`<plural>.<group>`), so they show from both origins (a mesh page and the CRDs page): `MESH_CREATE_FORM` (`create/registry.ts`, props `MeshCreateFormProps` = `CreateFormProps` + `apiVersion`, which is `group/version` from discovery; `namespace` is the picker's value with "all" as "" and the form asks "Pick a namespace.") and `MESH_EDIT_FORM` (`edit/registry.ts`). Create goes through `create_resource_from_yaml` (it resolves the plural from discovery). Edit is clone, mutate, `mergePatch`, `Patch::Merge`: `ResourceEditor` takes `crd?: CRD`; with it the form is `MESH_EDIT_FORM[crd.name]`, the object is read by `useCustomResourceJson` (`get_custom_resource_json`, a raw read) and written by `usePatchCustomResource` (`invokeWrite("patch_custom_resource")`, which invalidates the custom resource keys unless it was a dry run). Both read hooks are called on every render with exclusive `enabled` flags (`open && !crd` / `open && !!crd`), because `get_resource_json` refuses `"crd-instances"`. The kubectl equivalent is `patchEquiv` with `crdKubectlNoun(crd)`. `ResourceCreator` takes `crd?: CRD` too: with a registered form it opens in form mode titled `New {label}`, without one it stays the blank YAML editor; an explicit `create` denial (`useCustomResourcePermissions` now also checks `create`; `crDeniedReason("create", …)`) disables Create and Dry run and shows the reason as a line above the guardrail block. A context switch closes the creator (`App.tsx`) and unmounts the panel with its editor. The edit rules are the guided-edit rules: arrays are cloned and replaced whole, a blank optional leaf deletes only its own key, and a live value the form does not offer is kept as text ("{Field} is {value}. It is kept; edit it in the YAML tab.").

**PeerAuthentication form (`security.istio.io`).** Create (`PeerAuthenticationForm`, `create/forms/mesh.tsx`) and edit (`PeerAuthenticationEditForm`, `edit/forms/mesh.tsx`) share `PeerAuthFields`: two scope radios (**Whole namespace** / **Workloads with these labels**), the workload labels, a live effect line (`peerAuthEffect`, "may" in `istio-system` because Garita cannot read the mesh config), the mTLS mode select (`UNSET`, `DISABLE`, `PERMISSIVE`, `STRICT`; create defaults to `PERMISSIVE`) with a one-line gloss each (`MTLS_HINTS`), and a warning strip when `STRICT` is chosen. There is no "existing policy" note (it would cost a read per object on every open; K1.4 #1). Create is `serialisePeerAuthentication` (`meshEmit.ts`): a whole-namespace policy has no `selector`; the mode is always written. Edit is `buildPeerAuthenticationNext` (`transforms.ts`): it mutates `spec.selector.matchLabels` and `spec.mtls.mode` only, so `portLevelMtls` and every other field survive; switching to the whole namespace deletes `spec.selector` (the merge patch sends `null`) but only when the live object had labels, so an untouched form yields no patch; the mode is written only when it differs from the live one. `transforms.test.ts`, `meshEmit.test.ts` and `check-emit.ts` Case 37 assert it. When the live object has `spec.portLevelMtls`, the edit form shows one read-only line under the mode (`portLevelNote`: "Port-level mTLS is set for port 9080. It is kept; edit it in the YAML tab.", "ports 9080, 9090" for several), because the mode above then does not tell the whole story; the map itself is kept. Like the other two Istio edit forms, it has no Labels field (K1.3's path list names none).

**DestinationRule form (`networking.istio.io`).** Create (`DestinationRuleForm`) and edit (`DestinationRuleEditForm`) share `DestinationRuleFields` (`create/forms/mesh.tsx`): Host (required, "Enter the host this rule applies to, for example reviews."), TLS mode (**Default (inherit)**, `ISTIO_MUTUAL`, `DISABLE`, `SIMPLE`, a one-line gloss each, and the standing hint "MUTUAL needs certificates; use YAML."), Load balancer (**Default (inherit)**, `ROUND_ROBIN`, `LEAST_REQUEST`, `RANDOM`, `PASSTHROUGH`) and a list of subsets (Name, Labels). `MUTUAL` is not an option (`SelectField` has no disabled option, and a primitive gets no per-kind branch). Messages: "Subset names must be unique.", "Add at least one label to each subset.", and "Name each subset." (a subset with labels but no name; my addition). A new subset row nobody filled in is dropped, not an error; an existing row is never dropped silently. Create is `serialiseDestinationRule` (`meshEmit.ts`): Default emits no key, and no `trafficPolicy` at all when both selects are Default. Edit is `buildDestinationRuleNext` (`transforms.ts`): it writes `spec.host`, `spec.trafficPolicy.tls.mode`, `spec.trafficPolicy.loadBalancer.simple` and each subset's `name` and `labels`, each only when it differs from the live value. Default deletes only its own leaf, and a parent only when that left it empty (`tls.credentialName`, `loadBalancer.localityLbSetting`, `connectionPool` stay). A live `MUTUAL`, an unknown TLS or balancer value, or a `consistentHash` balancer is kept and shown as "TLS mode is MUTUAL. It is kept; edit it in the YAML tab." / "Load balancer is consistentHash. It is kept; edit it in the YAML tab.". `spec.subsets` is replaced whole; each element is mutated on the clone by its live index, so a subset's own `trafficPolicy` survives and adding or removing a row never moves another row's unmodelled fields. The edit form says "Saving rewrites the whole subsets list. Fields this form doesn't show are kept as they are." above the list. `credentialName` and certificate fields are not modelled (Garita reads no Secret). `check-emit.ts` Case 38 and `transforms.test.ts` assert it.

**VirtualService form (`networking.istio.io`).** Create (`VirtualServiceForm`) and edit (`VirtualServiceEditForm`) share `VirtualServiceFields`: Hosts (required, "Add at least one host, for example reviews or *.example.com."), Gateways (optional, "Empty means the mesh itself."), and HTTP Routes ("Add at least one route."). A route has an optional **Match URI** (**Any request**, `prefix`, `exact`, `regex`; a type with no path says "Enter a path or leave the match empty.") and Destinations (Host, a Service select with "custom…"; Subset; Port; Weight; "Pick a destination host."). One `uri` match per route is modelled. The weights line "Istio expects weights that add up to 100 (now {n})." is a **non-blocking hint**, shown only with two or more destinations (Garita does not encode a mesh's validation rule; the dry run shows the verdict). Create is `serialiseVirtualService` (`meshEmit.ts`): `gateways` and `match` are omitted when empty, `subset`, `port.number` and `weight` only when set. Edit is `buildVirtualServiceNext` (`transforms.ts`): it writes `spec.hosts`, `spec.gateways` and, per route, the `uri` match and each destination's `host`, `subset`, `port.number` and `weight`, each only when it differs from the live value, so an untouched form yields no patch. `spec.http` is replaced whole; each route and destination is the clone's own element looked up by its live index, so `retries`, `headers`, `mirror`, `timeout`, a destination's `headers`, and `tcp` / `tls` all survive and adding or removing a row never moves another row's fields. A blank subset, port or weight deletes only its own key (the `port` object only when that leaves it empty). The edit form shows what it keeps: "This route also has {retries, headers}. They are kept." per route, "This VirtualService also has tcp or tls routes. Edit them in YAML.", and for a route whose live match it cannot model (several matches, or a match on headers, a method or anything beyond one `uri`) "Match: {summary}. It is kept; edit it in the YAML tab.", the match never rewritten. "Saving rewrites the whole routes list. Fields this form doesn't show are kept as they are." sits above the first route. A new route or destination nobody filled in is dropped; an existing one never is. A live route with no `route` list (a redirect, a direct response, a delegate) shows no Destinations section, never gains `route: []` and does not block Save (`noDestinations`); an object with `tcp` or `tls` routes needs no HTTP route. `check-emit.ts` Case 39 and `transforms.test.ts` assert it.

**Delete.** `delete_custom_resource` sends Background explicitly through `delete_params_for(None)`. There is no propagation parameter and no picker. One `DeleteCustomResourceConfirm`, hosted in `App.tsx` outside the TopBar `<header>`, serves the row trash and the panel's header trash. It is destructive, its title is `Delete {Kind} {name}`, a cluster-scoped object requires the name typed, and its kubectl equivalent is `kubectl delete <plural>.<group> <name> -n <ns> --context <ctx>` (no `-n` for a cluster-scoped object). A failed delete keeps the dialog open with the backend message; the message clears when the target changes. After a success the host closes the panel if it showed that object. A context switch clears the target, so a confirm cannot be aimed at another cluster.

**Journal.** `delete_custom_resource`, `apply_custom_resource_yaml` and `patch_custom_resource` (the merge patch as the payload; not a dry run) call `log_write` on every attempt, failures included, with the kind `<plural>.<group>` (`cr_journal_kind`; for example `widgets.acme.io`); the preview logs only the Debug read line.

## Secret values in the webview (v1.4.1, #33)

**No Secret value is shown without a per-object reveal, and none stays in the webview after the panel or dialog that fetched it closes.** `list_secrets` ships keys and sizes only (`Secret.sizes`: decoded byte length per key, empty value = 0; there is no `data`). ConfigMap data is plaintext and unchanged.

- `secretReadOptions(kind)` (`useResources.ts`) is `{ gcTime: 0, staleTime: 0, retry: false }` for `kind === "sec"`, else `{}`. It is spread last into the five hooks that can hold Secret-derived text: `useRevealedSecret`, `useResourceJson`, `useResourceYaml`, `useResourceYamlNeat` and the revealed `useHelmValues`. A new hook that reads a Secret must spread it too.
- Removal is the guarantee and `gcTime: 0` is the backup (React Query keeps the largest `gcTime` any observer of a key ever set). `forgetSecret(qc, context, namespace, name)` removes exactly four keys: `["secret-reveal", ctx, ns, name]`, `["resource-json", "sec", ctx, ns, name]`, `["resource-yaml", "sec", ctx, ns, name]` and `["resource-yaml", "neat", "sec", ctx, ns, name]`. `forgetHelmValues(qc, context, namespace, release)` removes the revealed Helm key `["helm-values", ctx, ns, release, "revealed"]` and never the redacted one. Both have a vitest on a real `QueryClient` (`hooks/secretCache.test.ts`).
- **Where they run.** A cleanup effect in the `ResourceDetailPanel` root, keyed on `(kind, context, namespace, name)`, calls both on close, selection change and context or namespace switch (kind is in the key so Secret `x` then ConfigMap `x` still fires). The same cleanup clears the edit buffers and edit modes (`editContent`, `valuesEditContent`, `editMode`, `valuesEditMode`) for every kind, because those buffers can hold Secret or Helm values. Hide values (Secret) and Hide (Helm values) call them directly; a successful Helm upgrade calls `forgetHelmValues` in `useUpgradeHelmRelease.onSuccess`. The Compare dialog removes the exact `["resource-json", "sec", ...]` key of each side on unmount; it does not call `forgetSecret`, which would also end the panel's own reveal.
- **Reveal lives in the panel root** (`useRevealedSecret`, never in a tab body): an unobserved `gcTime: 0` query is dropped at once. Reveal is keyed on `(kind, context, namespace, name)` and persists across the tabs of one open panel. Values render only while `revealed`; data in the cache never implies display. The Secret YAML tab shows a placeholder until Reveal and its raw and neat queries are disabled until then. The guided editor and Compare are separate reads and never set `revealed`. Reveal is disabled only on an explicit `allowed: false` from the `get secrets` access check (`secretGetCheck`); it fails open like every other gate.
- The `QueryClient` in `App.tsx` sets `defaultOptions.mutations.gcTime: 0`, so preview results (`preview_resource_yaml`, `preview_yaml_documents`, `preview_helm_upgrade`) and write variables (YAML text, `stringData`) do not stay in the MutationCache after their dialog unmounts.
- Every diff and preview of a Secret masks `data.*` / `stringData.*`, their parent rows (`data`, `stringData`, `metadata`, `metadata.annotations` and the document root, so a whole-object added or removed row never prints values) and the `kubectl.kubernetes.io/last-applied-configuration` annotation with one rule (`isSecretMaskedPath` / `maskSecretValue` in `diffRows.ts`). Merge from file reuses it: `previewRows(..., maskSecret)` masks both `from` and `to` of a Secret document after the row state has been computed on the real values, so changed/unchanged stays true. The Helm gate says "Secret values in the rendered manifest are hidden."
- **Option A (the backend strips values unless `reveal`) is rejected for v1.4.1** and logged in `open-items.md`: `get_resource_json` / `get_resource_yaml` are the base the guided editor diffs and the YAML tab replaces with (a stripped base wipes the Secret), and Compare / the merge preview compute their states from the values.
- Search and the command palette read names only. ArgoCD repo Secrets and Helm release Secrets are read backend-side and ship no values.
- **The YAML find (v2.3.1, `YamlFind.tsx`) adds no reader.** It searches only the string its view renders (the YAML tab after Reveal, the edit buffer, or the shown Helm text), is keyed on object identity so Hide, a selection change and a panel close reset it, and never persists, sends or announces its query. No paths-table row. See `ui.md` → YAML find (v2.3.1).

**Paths table: every command that can put Secret-derived text in the webview. Add a row before adding a reader.**

| Command (`sec`) | Reaches the webview as | Control |
|---|---|---|
| `list_secrets` | keys + sizes | no values |
| `get_resource_map` | Secret names only (no data, no type) | Secrets are listed with `list_metadata` and the `type!=kubernetes.io/service-account-token,type!=helm.sh/release.v1` field selector; `map.rs` keeps names. A forbidden list goes to `skipped` and drops only the `uses-secret` edges |
| `get_resource_json` | whole object | explicit action only (Reveal, guided editor, Field managers, Compare); `secretReadOptions`; `forgetSecret`; Compare drops its two keys on unmount |
| `get_resource_yaml`, `get_resource_yaml_neat` | whole object as YAML | YAML tab, enabled only after Reveal; same options |
| `preview_resource_yaml`, `preview_yaml_documents` | `live` and `result` | masked by `diffRows`; mutation `gcTime: 0` |
| `get_resource_metadata` | annotations + labels | Rust replaces the last-applied value with `<redacted>`, key kept (`mask_last_applied`, `extras.rs`) |
| `preview_helm_upgrade` | `rendered_manifest`, values | Rust masks Secret `data`/`stringData` in the manifest (`mask_rendered_secrets`, `helm.rs`); `current_values` is the unredacted `helm get values -o json`: the Rust side does not redact it, the gate is the UI (the upgrade editor is reachable only after Reveal) and the dialog's mutation (`gcTime: 0`) |
| `install_helm_release` dry run | one string | success returns a fixed line, never helm's output (`install_output`); errors unchanged |
| `get_helm_values` | values YAML | redacted unless `reveal: Some(true)`; see `helm.md` |
| `get_tls_certificate_info` | `tls.crt` / `ca.crt` fields | parsed backend-side; `tls.key` never read |

The custom resource commands (v2.4.1) need no row: `cr_request` refuses an empty API group, so they cannot name a core Secret. That check is defense in depth (the webview is not a security boundary); the controls above are what keep Secret values behind a reveal. See `resource-types.md` → CRD instances and the custom resource panel.

## Shared diff rows (v1.3.1)

**One** helper, **one** renderer. Never add a second.

- `src/utils/diffRows.ts` (pure, tested): `DiffRow { path, state, from, to, masked?, inside? }`, `state` ∈ `added | removed | changed | replaced | unchanged | dropped`. `diffObjects(left, right, opts)`; arrays are leaf `replaced`. `insideArray` ("Inside this array") only when every element on both sides has a unique string `name`. Ignore lists `K8S_IGNORED` (status, managedFields, uid, resourceVersion, generation, creationTimestamp) and `COMPARE_IGNORED` (+ name, namespace). Secret `data`/`stringData` masked `••••••••` + byte count; Helm keys matching `password|secret|token|key|credential` masked. Cap `MAX_CHANGED_ROWS` = 200.
- `src/components/DiffRows.tsx` renders every consumer (YAML Save, Helm values, rollout diff, compare, Merge from file): glyph + word + role, unchanged rows collapsed per parent, `⌥↓` / `⌥↑` stepping.
- `mergePreview.ts` maps onto `DiffRow` but keeps its own state names and never emits `removed`.

## kubectl equivalents (v1.3.1)

Slot 6 of every write dialog (`kubectlEquivalent` prop, `KubectlEquivalent.tsx`); builders in `src/utils/kubectlEquiv.ts`. Text only, no shell-out; footer "Equivalent, not identical".

- Builders return argv lists; quoting happens at render (`quotePosix`, `quotePowerShell` for PowerShell 5.1). Always `--context`; `-n` for namespaced kinds.
- **No Secret value ever appears**: values become `<redacted>` (keys and `null` removals kept). The patch body is built **separately** from the Patch tab text (which shows `stringData` in clear). Never reuse the Patch tab text.
- `--cascade=` only for `CASCADE_KINDS` (deploy, sts, ds, jobs, rs, cron). **ArgoCD delete never shows `--cascade`**; "keep resources" renders two commands (merge patch `metadata.finalizers: []`, then delete) with a clears-every-finalizer footnote.
- ArgoCD sync/rollback render the real merge patch (`syncStrategy.hook.force`; rollback uses a placeholder source). Helm renders the real `helm` command. Trigger CronJob keeps `<job-name>`. Create is `kubectl create -f`.
- Merge from file: `mergeFromFileEquiv` returns a note, never `kubectl apply`.
- Contexts outside the default kubeconfig add a `--kubeconfig <file>` footnote (`kubeconfigFootnote`: `KubeContext.source` vs the `"default"` entry of `list_kubeconfigs`).
- `truncateForDisplay` shortens display only; copy text is complete.

## Rollout diff (v1.3.1)

`RevisionInfo.template` (`workload_actions.rs`) = the ReplicaSet's raw `spec.template` JSON with `pod-template-hash` stripped by `strip_pod_template_hash`, `null` when absent (`revision_template`, tested). Since v2.5.0 the ReplicaSets are listed as `DynamicObject` (`metadata` typed, `spec` raw), so the template keeps every field the server holds, and `rollback_patch` builds the merge patch from the same `revision_template`: the rollout diff shows exactly what rollback writes (`rollout_diff_template_is_what_rollback_patches`). Frontend: `RolloutHistory`, `RolloutDiffBody` (`WorkloadActions.tsx`), `utils/rolloutDiff.ts`.

- Rollback confirm is `lg`, **non-destructive**, diffing the current Deployment template (`get_resource_json("deploy")`, hash stripped) against the revision. **The diff informs, never gates**: a failed read shows a notice; rollback stays available.
- Each history row has a read-only **Compare** with a "Roll back to this revision…" link. Read-only mode disables Rollback and the link; Compare stays (no kubectl equivalent, no guardrail).
- Rollback restores the pod template only.
- `rollback_deployment` strips `pod-template-hash` before the merge patch (`kubectl rollout undo` parity; otherwise a duplicate ReplicaSet appears).
- Named skip, not a regression: a merge patch cannot remove keys the revision lacks, so a key the current template has and the revision does not (a field added since) survives a rollback; `kubectl rollout undo` replaces `/spec/template`. Merge-patch replaces arrays whole, so `containers[]`, `initContainers[]` and `volumes[]` arrive exactly as the revision had them.

## Run now (`trigger_cronjob`)

`trigger_cronjob` reads the CronJob as a `DynamicObject` and creates the Job from its raw `spec.jobTemplate.spec` (`manual_job`, pure, tested), so the manual Job carries every field the scheduled Jobs do, including ones newer than the pinned `k8s-openapi` types. The Job is named `<cronjob, first 48 chars>-manual-<unix seconds mod 1,000,000>` and carries only the annotation `cronjob.kubernetes.io/instantiate: manual`. A CronJob with no object `jobTemplate.spec` is `Failed to create job: CronJob has no jobTemplate.spec`. Named skip: `kubectl create job --from` also copies the template's labels and annotations and sets an owner reference; Run now does neither (`open-items.md`). Live coverage: `run_now_creates_a_job_from_the_cronjob_template` (`live/workloads.rs`). The raw read uses `get` and `pointer` only (panic-free on server JSON, `panic = "abort"`).
