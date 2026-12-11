# Cluster auth, kubeconfig, trust, RBAC gating

Section names are grep targets (`CLAUDE.md`, Detailed docs).

## Cluster Auth

kube-rs handles auth natively. Exec plugins must be on `PATH` at launch:

| Provider | Plugin | Install |
|----------|--------|---------|
| GKE | `gke-gcloud-auth-plugin` | `gcloud components install gke-gcloud-auth-plugin` |
| EKS | `aws-iam-authenticator` or `aws` CLI v2 | `brew install aws-iam-authenticator` / AWS pkg |
| AKS | `kubelogin` | `brew install Azure/kubelogin/kubelogin` |
| OIDC | `kubelogin` or provider plugin | varies |

`fix_path()` (startup, all kube-rs calls) and `helm_path()` (each helm call) prepend these dirs, so launches from Finder/Spotlight work. GKE service accounts: set `GOOGLE_APPLICATION_CREDENTIALS`.

**kube-rs runs the exec plugin when it builds the client, and again when the token expires.** `Client::try_from(config)` calls `auth_layer()`, which calls `Auth::try_from` and so `auth_exec` (`client/builder.rs`, `client/auth/mod.rs` in kube-client; the same in 0.95 and 5.3). A missing plugin therefore fails `client_for_context` (`probe_cluster_access` reports it as state `auth`, through `friendly_auth_error`); a later `kube::Error::Auth` from a request is a failed refresh. kube 5.3 also runs the plugin one extra time per client build (`exec_identity_pem` calls `Auth::try_from` again, `client/builder.rs`), so the first connect per context is slower than on 0.95. This corrects an earlier claim that the plugin runs lazily on the first request: read from the kube source, not observed live (the harness cannot cover exec plugins).

Garita reads the union of the default kubeconfig and in-app registered files, and **never writes to any of them**. `helm_run` gets the same union via `KUBECONFIG`.

## Kubeconfig Lifecycle (v1.2.0)

Contract: `docs/plan-kubeconfig-and-parity.md` §1.

**Never merge an imported kubeconfig into `~/.kube/config`. The user's file is read-only to us.** An app-local registry at `<app_config_dir>/kubeconfigs.json` lists paths; `load_merged_kubeconfig()` unions default + enabled entries **at read time**.

`remove_kubeconfig` **de-registers only; it never deletes a file**, ours or the user's.

### De-anchoring

`switch_context`, `set_current_context_in_yaml` and `kubeconfig_path()` were deleted: they rewrote `current-context:` in the user's kubeconfig (wrong file with multi-entry `$KUBECONFIG`, broke CRLF). The write was never needed: every command takes `context` first and `client_for_context()` resolves it.

- Active context is app-local: `useActiveContext` + `localStorage["active-context"]`. Resolution, re-run whenever the enabled set changes: stored value *if in `list_contexts()`* → `get_current_context()` *if present* → first available → `""`.
- Cost: users who relied on Garita to change their kubectl default run `kubectl config use-context <name>`. The switcher shows that command as copyable text (no shell-out).
- `get_current_context` is read-only; it only seeds the active context.
- `KubeContext.is_kubeconfig_default` (renamed from `is_current`) means "your kubectl default", **not** "active in Garita".

### Merge semantics: first wins, per name, per section

`Kubeconfig::merge` keeps the first entry by name (kubectl-compatible); order is default, then registration order. **It runs separately over `clusters`, `auth_infos`, `contexts`**: a context can come from file A and its cluster from file B. So `KubeContext.source` is where the **context entry** came from; UI says "context defined in", never "cluster from". Losers appear in `shadowed_sources`. A unit test in `kubeconfig.rs` locks first-wins.

**The enabled set is the only set.** `list_contexts` shows the enabled union only; a disabled file adds no contexts and no `shadowed_sources`. `list_kubeconfigs` lists disabled files too, read pre-merge (for the toggle UI). Their sets differ on purpose.

### Paste vs file import

`Kubeconfig::read_from(path)` makes relative `certificate-authority`, `client-certificate`, `client-key`, `token_file` absolute against the file's directory. Pasted YAML has no base directory.

**Paste path only:** reject a relative value in any of those four fields, naming the field and context. Absolute paths and inline `*-data` are fine. `exec.command` is exempt (`resolve_command()` in `utils.rs`). **Both `preview_kubeconfig_yaml` and `add_kubeconfig_yaml` validate**; never trust the preview alone.

### Other frozen rules

- Four commands (path/yaml × preview/add), not one with `Option` unions.
- `preview_*` never writes or mutates the registry. A preview from input text is cleared when the text changes.
- **Identifier migration (v2.0.0).** The bundle identifier changed from `com.watchtower.app` to `io.github.kanomnut.garita`, which moves `app_config_dir`. `commands/migrate.rs` runs first in `.setup()` (before `init_config_dir`): if the new `kubeconfigs.json` is absent and the legacy sibling dir has one, it copies `kubeconfigs/*.yaml` and `diagnostics.json`, rebases `path` for `app_owned: true` entries under the legacy dir, leaves `app_owned: false` entries verbatim, and writes the registry last. It never modifies the legacy dir, swallows failures, and calls `invalidate_client_cache()` on success. `detect_legacy_install` reports whether the legacy dir exists. The log and journal are not migrated.
- `add_kubeconfig_yaml` writes `<app_config_dir>/kubeconfigs/<sanitised-name>.yaml` with **mode 0600 on unix**.
- `set_kubeconfig_enabled` on `"default"` is a no-op `Ok(())`; default is always in the union.
- **Every registry mutation calls `invalidate_client_cache()`**, else the cached client serves the previous cluster.
- `init_config_dir(app.handle())` runs in `.setup(…)` (`lib.rs::run()`), because `client_for_context()` has no `AppHandle`.
- The file picker needs `"dialog:allow-open"` in `capabilities/default.json`.
- `client_for_context()` is on every command's path: suspect it first for auth regressions.

## Proxy URL (v2.1.2, #50)

The `proxy-url` of the cluster entry a context references, and nothing else, decides whether a kube-rs call goes through a proxy. `client_for_context` (the only client construction site) sets `config.proxy_url` from `effective_proxy(proxy_url_for_context(..), insecure_for_context(..))`.

| proxy-url | Result |
|---|---|
| `http://host:port` | Supported. Userinfo, if present, is sent as Basic on the CONNECT, in cleartext (kube 5.3 percent-decodes it first; 0.95 sent it still encoded). |
| `https://host:port` (v2.4.2) | Supported (scheme lowercased). Userinfo, if present, is sent as Basic on the CONNECT, **inside TLS**. Trust and refusal rules: see "https proxy trust" below. |
| `socks5://`, `socks5h://` | Supported; `socks5h` is rewritten to `socks5` (kube resolves DNS at the proxy either way). No credentials. |
| `socks5(h)://` with userinfo | Refused: `SOCKS5 proxies with a user name and password aren't supported yet. Remove them from the proxy-url, or use an http proxy.` kube 5.3 cannot send SOCKS5 credentials: its builder calls `SocksV5::new(proxy_url, connector)` with no `with_auth`, and hyper-util's `SocksV5::new` leaves `proxy_auth` empty, so userinfo in the URL would be **dropped** and the connection made without credentials. The refusal therefore stays (v2.4.2, B7b; decision U-3). |
| any other scheme | Refused: `This proxy type isn't supported: {scheme}. Supported types: http, https, socks5.` |
| `https://` on a cluster with `insecure-skip-tls-verify: true` | Refused: `An https proxy can't be used with insecure-skip-tls-verify on this cluster. Remove insecure-skip-tls-verify from this cluster in the kubeconfig and set its certificate-authority.` |
| no scheme, no host, unparsable | Refused: `The proxy-url in your kubeconfig isn't a valid URL. Use http://host:port, https://host:port or socks5://host:port.` |

Fail closed (T51-8): kube 0.95 silently ignored a proxy form it could not honour and sent the traffic direct. kube 5.3 no longer does: an unusable scheme fails the client build with `ProxyProtocolUnsupported`, whose text prints the whole proxy URL, userinfo included. kube 5.3 honours `http`, `https` and `socks5` (the scheme match is exact, so `effective_proxy` lowercases it). Garita refuses first, so the user gets a clear message that carries no URL (and `client_for_context` scrubs whatever kube still prints, B7c). The messages name the scheme at most, never the host or userinfo. `effective_proxy(raw, insecure_skip_tls_verify)` takes the cluster's flag from `insecure_for_context` (internal, no IPC change).

- **https proxy trust (v2.4.2).** kube 5.3 opens the TLS connection to an `https://` proxy with the **cluster's** TLS settings (`rustls_https_connector_with_connector`, `rustls_client_config`). Consequences, read from the kube-client 5.3 source unless marked observed:
  - When the cluster entry sets `certificate-authority` or `certificate-authority-data`, the proxy's certificate must chain to **that CA**: the root store holds only it, with no system roots. System roots (rustls-platform-verifier) apply only when the cluster sets no CA. **Observed live:** `live::proxy::through_https_proxy` passes with a proxy certificate signed by the kind cluster's own CA (taken from the control-plane node, `run.sh`), which is no system root, so the cluster CA validated it. A corporate https proxy with its own CA fails unless that CA is also in the cluster's CA bundle. This is a limit the user sees as a connect failure.
  - The cluster's `tls-server-name`, when set, is also the name checked on the proxy's certificate: with it set, the proxy's certificate must be valid for that name under the cluster CA (not observed live).
  - The cluster's client certificate goes to the proxy only if the proxy asks for one. The private key is never exposed and nothing can be replayed, but the certificate's subject is visible to the proxy (and, on TLS 1.2, to anyone on the path), as with client-go (B7f; not observed live).
  - **Fail closed:** a cluster with `insecure-skip-tls-verify: true` would also skip checking the proxy's certificate, so `effective_proxy` refuses an `https://` proxy there (`An https proxy can't be used with insecure-skip-tls-verify on this cluster. Remove insecure-skip-tls-verify from this cluster in the kubeconfig and set its certificate-authority.`). The security review (B7f) accepted this default; the message does not suggest an http proxy.
  - Basic credentials in an `https://` proxy URL travel only inside TLS; on `http://` they are cleartext.
- **Env proxies (T51-7):** Garita's own cluster connections (kube-rs) ignore proxy environment variables, still true on kube 5.3 (re-verified in `config/file_loader.rs`): the loader picks the cluster entry's `proxy-url`, else `HTTPS_PROXY` / `https_proxy` (`HTTP_PROXY` is no longer read; 0.95 read both), then drops it if `NO_PROXY` exempts the API server (`NO_PROXY` is new in 5.x, read only when a proxy was found, the kubeconfig's included). `build_config` (called by `client_for_context`) overwrites `config.proxy_url` right after `from_custom_kubeconfig` with the cluster entry's value (or none), so the environment never decides the route. **Helm differs:** `helm_output` inherits the environment, so client-go keeps honouring `HTTP(S)_PROXY` / `NO_PROXY` when the cluster entry has no `proxy-url`. **An unparsable proxy variable cannot stop a connection (v2.4.2, U-NP).** kube's loader still reads the variables before the override and fails on a value it cannot parse (`KubeconfigError::ParseProxyUrl` for `HTTPS_PROXY` / `https_proxy`, `ParseNoProxy` for `NO_PROXY`: `<local>`, a trailing comma, a blank value, `no/host`). `utils.rs` `build_config` catches exactly those two variants (`env_proxy_error`) and rebuilds the same `Config` without kube's loader (`config_without_env_proxy`: context, cluster, user, exec `cluster` info, namespace, CA, TLS name, compression, minus the proxy step); every other loader error passes through unchanged. `effective_proxy` runs first and parses the kubeconfig `proxy-url` with the same parser, so a `ParseProxyUrl` out of kube can only come from the environment. The proxy that applies is still the kubeconfig's. The environment is never changed. **Do not simplify this back:** never remove, save or rewrite the proxy variables at startup (or clean `NO_PROXY` in place). Helm, exec auth plugins, the updater (reqwest), the browser `open_release_page` starts, the Unix detach re-exec and `relaunch()` after an update all inherit the environment, so a startup rewrite silently changes the proxy behaviour of every one of them, and a relaunched app would not even have the original value. Delete the fallback once kube-client stops failing on proxy variables. Tests (`commands::utils::tests`): `env_proxy_errors_are_only_the_two_env_reads`; `unparsable_env_proxy_does_not_stop_the_build` (re-runs the test binary per case, as kube's own tests do, never `set_var`; each case first proves kube fails with the expected variant, then that `build_config` returns the kubeconfig's `proxy-url`); `fallback_config_matches_kubes_loader` (every field of kube's `Config` except `proxy_url`, plus `auth_info.exec.cluster` and a whole-`Debug` comparison, in a child with the proxy variables removed); `fallback_refuses_what_kubes_loader_refuses`; and `make live` (`live-verification.md`).
- **Provenance:** `KubeContext.proxy` is `display_proxy` of the raw value: `scheme://host[:port]`, with userinfo, path and query dropped. `display_proxy` (and `effective_proxy`, with the invalid-URL message) rejects a URL whose userinfo contains `/`, `?` or `#`, and a port that is not a valid u16. `ClusterAccess.via_proxy` is true when the context's cluster entry has a non-empty proxy-url (computed in `classify_cluster_access`).
- **Where userinfo can and cannot appear:** the raw proxy-url is read only by `proxy_for_cluster` / `proxy_url_for_context` (grep) and handed to `display_proxy` and `effective_proxy`; no command returns it. `app_log::scrub` redacts URL userinfo (`scheme://<redacted>@host`; userinfo runs to the LAST `@` before whitespace or end of input, so over-redaction such as `oci://<redacted>@sha256:` is accepted). It is applied to every app-log line (`app_log::log`), to `ClusterAccess.message` on every state, and to Helm error text (`helm_run`'s `Err` and the preview stderr in `helm.rs`). **Connect errors are scrubbed at the one chokepoint (v2.4.2, B7c):** `client_for_context` passes its error text through `app_log::scrub` before returning, so every command's `Failed to connect: …` is clean. Reason: kube 5.3's `Error::ProxyProtocolUnsupported` / `ProxyProtocolDisabled` print the proxy URI with `{:?}`, userinfo included (hyper-util's tunnel and SOCKS errors do not). Errors a command builds from a later request (`Failed to list pods: …`) are not scrubbed by that chokepoint; the proxy crates do not format the URI there (observed live for a wrong Basic password: `live::proxy::bad_credentials_never_leak` checks the command errors, the app log and the Journal). The unit test is `connect_errors_are_scrubbed_of_proxy_credentials` (`utils.rs`).
- **Scrub limits (accepted):** userinfo stops at whitespace, so a password with a space keeps its head in Helm text (Go rejects that URL and client-go echoes it; the kube path refuses it without echoing). On compact JSON the last-`@` rule swallows neighbouring fields (`"url":"https://<redacted>@e.com"`).
- **Kubeconfig parse errors carry no source snippet (v2.4.2).** kube 5.3 parses with serde-saphyr, whose `Display` prints a multi-line snippet of the file around the error. The snippet can hold values `scrub` has no key for: exec `env` `value:` lines, camelCase `clientKeyData`, key-less cropped fragments (a bare `token:` line or URL userinfo `scrub` would redact anyway). So `app_log::scrub` cuts any message with a `--> ` continuation line to its first line (line, column and reason), and `utils::safe_error_text` is `scrub`. That covers the app log and the Journal as well as the UI. `read_kubeconfig_from` / `read_default_kubeconfig` return `Result<_, String>` holding that text; `list_kubeconfigs` (and `preview_kubeconfig_path`), `add_kubeconfig_path` and `get_current_context` show it (`list_contexts` drops the error with `.ok()` and shows none). A pasted kubeconfig's `serde_yaml` error also loses its double-quoted values (`yaml_error_text`). `client_for_context` runs its error through `safe_error_text` too; `AuthExecParse` (an exec plugin's output, also serde-saphyr) is covered wherever its text reaches the log, the Journal or `client_for_context`. Tests: `parse_errors_from_a_file_carry_no_snippet`, `pasted_yaml_errors_carry_no_snippet_and_no_quoted_value`, `client_errors_lose_the_parse_snippet`, `scrub_cuts_a_parse_snippet_to_its_first_line`. Known gap: an exec plugin whose output fails to parse during a later token refresh surfaces as a `kube::Error::Auth` inside whatever command was running, and a command formats it with `{}` into its own `Err` (the UI banner); only the log and the Journal are cut.
- **Wart (T51-3):** a refused proxy-url fails the client build, so `check_cluster_access` classifies it as `auth` (the message is the text above). The state set is frozen.
- **Helm** is untouched: `helm_run` sets `KUBECONFIG` and client-go reads `proxy-url` itself (observed live, `live::proxy::helm_list_through_http_proxy`).
- **Unverified:** a plain `http://` API server behind an HTTP proxy (kube adds no proxy headers to non-tunnelled requests).
- Observed live through squid and a SOCKS5 server by the harness (`live-verification.md`).

## Cluster Trust States (v1.2.0)

`check_cluster_access(context) -> ClusterAccess { state, message, server_version, via_proxy }`, `state` ∈ `ok` / `unreachable` / `auth` / `forbidden` / `unknown`.

**Returns `Ok` for failures; the state is the payload.** `Err` only when structurally broken (context undefined).

Classification on `Client::apiserver_version()`: `client_for_context()` fails → `auth`; `Ok` → `ok` + version; `Api(ae)` 401 → `auth`, 403 → `forbidden`; connect/DNS/TLS/timeout → `unreachable`; else `unknown`. A missing exec plugin arrives as `kube::Error::Auth` from `apiserver_version()`, not `Error::Api` (the plan's §2.1 table is wrong here; trust the code).

`friendly_auth_error(msg) -> Option<String>` (`utils.rs`) is the one provider-hint bank, shared with `friendly_helm_error` (which still returns a `String` ending `\n---\n{msg}`).

Frontend: `useClusterAccess(context)` shows a dismissible banner when `state !== "ok"` (coloured per state; a genuine query error is muted, never red). `server_version` also feeds the debug-container capability rule. Non-`ok` states log a scrubbed `warn` line.

## Permission Gating — `can_i` (v1.2.0)

`can_i(context, checks: Vec<AccessCheck>) -> Vec<AccessResult>`: one batched `SelfSubjectAccessReview` command, input order, `join_all`. `AccessCheck.subresource` is `Option` with `serde(default)`.

- **Check per `(verb, resource, namespace)`, never per object** (a per-row check on a 200-row table is 200 requests).
- **FAIL OPEN, not negotiable.** Only explicit `allowed: false` disables. Missing `RBAC_RESOURCE` entry, query error, no data: enabled. A cluster where SSAR does not answer must not render a fully-disabled UI.
- **SSAR answers RBAC only**; admission webhooks (Kyverno/OPA/Gatekeeper) can still deny. Greying out is a hint. **Keep the confirm-and-fail error path**; never drop error handling because "we already checked".
- Denied = **disabled with a reason tooltip, never hidden.** Exception: `GenericResourceTable`'s optional `onDelete` hides the column.
- **Namespace `"all"` fails open:** `usePermissions` returns `ALWAYS_ALLOWED` without a query (a cluster-wide SSAR would deny every namespace-scoped user and hide every delete on first launch). Real gating needs a specific namespace.
- **`services/proxy` hint (v2.3.0).** `ObservabilityDialog` runs one `useAccessChecks` for `get services/proxy` (subresource `proxy`, no `resourceName`) in the namespace the user typed, once it is valid and blurred. It is a hint line only: it fails open like every `can_i` use, and it **never disables Test**, because an unnamed SSAR answers `allowed: false` for a Role scoped by `resourceNames`, which still lets the real call through. Only an explicit `allowed: false` changes the wording (`hintLine`); the Test result is the authority.
- `usePermissions` also returns `canUpdate` (verb `update`, same batched call), gating YAML edit and Save… in both panels ("You don't have permission to update {kind}s in {namespace}."). **Helm Values has no RBAC hint**, by design (Known Open Item).
- `RBAC_RESOURCE` (`useResources.ts`, exported) maps `ResourceType` → `{ group, resource }` in **plural API terms**. Verify plurals against the Rust file that lists the kind: a wrong plural greys out a legal action. Absent on purpose: `helm`, `argo-repos` (not RBAC resources), `ep`/`eps` (never deletable).
- **Secret reveal gate.** Reveal is disabled only on an explicit `allowed: false` from a `get secrets` check (`secretGetCheck`) and fails open; a 403 after the click shows the error. Property and paths table: `writes.md` (Secret values in the webview). ArgoCD repo-credential and Helm release-secret reads (`argocd.rs`, `helm.rs`) are backend-only and return no values.

## Who can and subject permissions (v1.4.1, #32)

Both answer "what do the RBAC bindings say", **not** "what can the current user do": no SSAR, and the page never says "no one can". Fixed always-shown note: "Computed from RBAC bindings. Admission webhooks and non-RBAC authorizers (for example cloud IAM mappings) are not visible here." (`WHO_CAN_NOTE`; Permissions sections use the shorter `NOTE_ALWAYS` in `whoCan.ts`, since `subject_permissions` returns no notes.)

- `who_can(context, verb, group, resource, namespace?, subresource?) -> { grants, notes, skipped }`. `group` is verbatim (`""` = core); the frontend resolves it from `RBAC_RESOURCE`, the CRD list, or free text via `parseResourceInput` (`resource`, `resource.group`, `resource/sub`). No discovery call.
- **Namespace:** `None` (or `""` / `"all"`) = ClusterRoleBindings only (grants valid in every namespace). `Some(ns)` = ClusterRoleBindings plus the RoleBindings and Roles in `ns`. A RoleBinding never grants cluster-scoped resources or non-resource URLs, even through a ClusterRole; the frontend sends `None` for `CLUSTER_SCOPED_KINDS`. `scope` is `cluster` for a ClusterRoleBinding, `namespace` for a RoleBinding.
- **Matching:** pure `rule_matches(rule, verb, group, resource, subresource) -> Option<bool>` (`Some(true)` = via `*`): wildcards in verbs/groups/resources, `resource/sub`, `*/sub` (RBAC has no `resource/*`). `resourceNames` cannot restrict `create` or `deletecollection`, so for those verbs a named rule grants nothing; otherwise it limits the grant (`resource_names` non-empty). Several matching rules in one role: unrestricted if any has no `resourceNames`; `via_wildcard` only if every one used `*`.
- **Notes** (fixed strings): the always-note; an aggregated ClusterRole with no rules ("ClusterRole {name} is aggregated and its rules are not filled in yet; results may be incomplete."); a binding to a missing role ("Binding {name} references {kind} {role}, which does not exist."), **not** emitted when that role kind's list was skipped.
- **Partial = `skipped`** (`problems::SkippedSource`, ids `roles`, `clusterroles`, `rolebindings`, `clusterrolebindings`). A forbidden list goes to `skipped`; `Err` only for client construction. `whoCanState` No access = zero grants and a source the answer depends on was skipped: the binding sources read (ClusterRoleBindings always; RoleBindings with a namespace) or the role sources (`clusterroles`, plus `roles` with a namespace), since an unread role yields no grant and would read as "nobody".
- `subject_permissions(context, subject_kind, name, namespace?) -> RuleGrant[]`: every rule reachable by the subject from all bindings, labelled by binding. `via_group` = the implicit group the binding reaches it through (`None` when named directly, which wins): ServiceAccount ∈ `system:serviceaccounts`, `system:serviceaccounts:<ns>`, `system:authenticated`; User ∈ `system:authenticated`; Group none. RoleBinding grants carry `non_resource_urls: []`. **`Err` if any of its four lists fails** (`Failed to list roles|cluster roles|role bindings|cluster role bindings: {e}`): an unread role must never read as "can do nothing".
- **A ServiceAccount subject without `namespace` in a RoleBinding means the binding's namespace** (Kubernetes `appliesToUser`); `subject_list` and the binding flattening apply it. ClusterRoleBindings have nothing to default to; User/Group never get a namespace.
- `RoleBindingRow` / `ClusterRoleBindingRow` gain `subject_list: RbacSubject[]` (additive; `subjects: string` stays). Role/ClusterRole "Bound to" comes from explicit binding reads (a ClusterRole reads cluster role bindings and role bindings in all namespaces; a failed role-binding list shows a partial line) via pure `boundTo`. A User subject adds "Group memberships come from the identity provider and aren't visible here."
- On demand: `staleTime` 30 s, `retry: false`, no interval. A binding to a Group does not expand its members.
