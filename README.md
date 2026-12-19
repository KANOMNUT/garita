# Garita

Garita (gah-REE-tah) is the Spanish word for a fortress sentry box.

A cross-platform desktop GUI for managing Kubernetes clusters, built with Tauri v2, React 18 and Rust. Every Kubernetes call goes from the Rust backend through kube-rs; there is no `kubectl` binary dependency.

Website: [kanomnut.github.io/garita](https://kanomnut.github.io/garita/)

![Garita's Pods view with sample data: summary cards, three node cards with CPU and memory bars, and a table of eleven pods with status, CPU and memory.](site/demo.png)

*The Pods view, with sample data.*

<table>
<tr>
<td align="center" valign="top" width="33%"><a href="site/full-namespaces.png"><img src="site/gallery-namespaces.png" width="260" alt="Garita's Namespaces page with sample data: the namespace legacy-batch is Terminating, and its side panel lists the conditions that keep it from being deleted."></a></td>
<td align="center" valign="top" width="33%"><a href="site/full-pod.png"><img src="site/gallery-pod.png" width="260" alt="Garita's Pod panel with sample data: the Summary tab lists the pod's metadata, service account and conditions."></a></td>
<td align="center" valign="top" width="33%"><a href="site/full-argocd.png"><img src="site/gallery-argocd.png" width="260" alt="Garita's ArgoCD application panel with sample data: Healthy and Synced chips side by side, then the sync options Prune, Dry run and Force with a line of help each, above the Sync, Refresh and Hard refresh buttons."></a></td>
</tr>
<tr>
<td align="center" valign="top"><sub>A namespace stuck in Terminating, and why. Sample data.</sub></td>
<td align="center" valign="top"><sub>The Pod panel's Summary: service account and conditions. Sample data.</sub></td>
<td align="center" valign="top"><sub>ArgoCD: health and sync shown separately, sync options explained before you sync. Sample data.</sub></td>
</tr>
</table>

<sub>All screenshots use sample data. Select one for the full screenshot.</sub>

**Your kubeconfig is read-only to Garita.** It reads your default kubeconfig plus any kubeconfig files you import in-app, by file picker or by pasting YAML, both behind a preview of the contexts the file defines. Imported files are registered by path, never merged into `~/.kube/config`, and removing one deletes nothing from disk. Selecting a cluster in Garita does not change your `kubectl` default.

## Installation

Direct downloads from the latest GitHub release; the links always point at the newest version.

| Platform | File |
|---|---|
| macOS (Apple Silicon) | [`Garita-macOS-arm64.dmg`](https://github.com/KANOMNUT/garita/releases/latest/download/Garita-macOS-arm64.dmg) |
| Linux (Debian/Ubuntu) | [`Garita-linux-amd64.deb`](https://github.com/KANOMNUT/garita/releases/latest/download/Garita-linux-amd64.deb) |
| Linux (Fedora/RHEL) | [`Garita-linux-amd64.rpm`](https://github.com/KANOMNUT/garita/releases/latest/download/Garita-linux-amd64.rpm) |
| Windows (x86_64) | [`Garita-windows-amd64-setup.exe`](https://github.com/KANOMNUT/garita/releases/latest/download/Garita-windows-amd64-setup.exe) or [`Garita-windows-amd64.msi`](https://github.com/KANOMNUT/garita/releases/latest/download/Garita-windows-amd64.msi) |

macOS is ARM64 only; Linux and Windows are x86_64 only. On an Intel Mac, build from source with `make mac-universal` (see [Development](#development)).

Needs a current system webview: macOS 13.3 or later (on macOS 12, install the latest Safari; untested), Ubuntu 22.04 or later with updates, Fedora/RHEL (rpm) with current webkit2gtk, Windows 10 or later.

**Linux:**

```bash
sudo apt install ./Garita-linux-amd64.deb     # Debian/Ubuntu
sudo dnf install ./Garita-linux-amd64.rpm     # Fedora/RHEL
```

**Windows:** the installers are unsigned, so SmartScreen warns: choose "More info", then "Run anyway". Or install with Scoop:

```powershell
scoop install https://kanomnut.github.io/garita/scoop/garita.json
```

**Homebrew (macOS):**

```bash
brew tap KANOMNUT/garita https://github.com/KANOMNUT/garita
brew install --cask kanomnut/garita/garita
brew uninstall --zap --cask garita            # later, to remove the app and its data
```

**macOS without an administrator password:** drag `Garita.app` into `~/Applications` (create it if it is missing) instead of `/Applications`; in-app updates then need no password either. For Homebrew on a standard account, see [`docs/homebrew-tap-setup.md`](docs/homebrew-tap-setup.md).

**macOS first launch:** Garita is ad-hoc signed, not notarized, so Gatekeeper blocks a downloaded copy until you run (the Homebrew cask does this for you):

```bash
xattr -rd com.apple.quarantine /Applications/Garita.app      # or ~/Applications/Garita.app
```

**Verify a download** against the release's [`SHA256SUMS.txt`](https://github.com/KANOMNUT/garita/releases/latest/download/SHA256SUMS.txt) and its build provenance:

```bash
sha256sum --ignore-missing -c SHA256SUMS.txt                  # Linux; on macOS: shasum -a 256 <file>
gh attestation verify Garita-linux-amd64.deb -R KANOMNUT/garita
```

**Updating.** On macOS the app installs a new version after you confirm (Settings → Updates); with Homebrew, `brew upgrade --cask garita`. On Linux and Windows the app shows a notice and opens the release page; install the new package over the old one, or run `scoop update garita`.

**The `garita` command.** `garita [--context <name>] [-n <namespace>] [kind]` opens the app (`garita --help` lists the options). The `.deb`, `.rpm`, the Windows installers and the Homebrew cask put it on your `PATH`; on Windows, open a new terminal window first. Otherwise, Settings → Command line installs it or shows the command to run.

To build from source, see [Development](#development).

## Features

Per-release detail is in [`CHANGELOG.md`](CHANGELOG.md).

### Resource kinds

- **Workloads**: Pods, Deployments, StatefulSets, DaemonSets, ReplicaSets, Jobs, CronJobs, HPAs, PodDisruptionBudgets
- **Networking**: Services, Ingresses, NetworkPolicies, Gateways, HTTPRoutes (Gateway API, with a Route type filter: All, Ingress or Mesh routes), Endpoints, EndpointSlices
- **Config & Storage**: ConfigMaps, Secrets, PersistentVolumeClaims, PersistentVolumes, StorageClasses, ResourceQuotas, LimitRanges, VolumeSnapshots, cert-manager Certificates
- **RBAC**: ServiceAccounts, Roles, ClusterRoles, RoleBindings, ClusterRoleBindings
- **Cluster**: Nodes, Namespaces (a Terminating namespace shows what blocks its deletion), CRDs, PriorityClasses, Events, Mutating/ValidatingWebhookConfigurations
- **Custom Resources**: the CRDs page groups every installed CRD by API group; open a CRD's objects to view, edit (checked by a server dry run first) or delete them
- **Service mesh**: Overview, Istio, Linkerd, Cilium and Other meshes pages show a summary and each kind's objects in place, with details in the right panel. Pick a kind under its mesh in the Sidebar. Pages follow the namespace picker. Known Istio and Gateway API kinds show their saved configuration (hosts, routes, weights, policy mode) beside the metadata. Garita reads the cluster's APIs only, so it can't tell whether a mesh's control plane is running.
- **Foldable Sidebar sections**: fold a section to save space; its item count and current page stay visible. Collapse all / Expand all controls sit at the top, and Garita remembers your choice on this computer.
- **Helm** releases; **ArgoCD** Applications, ApplicationSets, AppProjects and Repositories; **Flux v2** Kustomizations and HelmReleases

### Clusters and access

- **Bring your own kubeconfig**: import extra files, enable or disable each one, and see which file each context came from and which other files it shadows.
- **Proxies**: each cluster's kubeconfig `proxy-url` (`http://`, `https://` or `socks5://`) is honoured; proxy credentials never appear in error messages or the diagnostics log.
- **Context switching** without restarting and without touching your `kubectl` default; scope every view to one namespace or browse cluster-wide.
- **Cluster trust states**: each cluster is classified reachable / unreachable / expired auth / forbidden, with install hints for the GKE, EKS and AKS auth plugins, instead of an empty table.
- **Cluster identity guard**: a colour and label per cluster, shown on the sidebar chip, in the top bar and inside every destructive confirmation.
- **Permission-aware UI**: actions you lack RBAC for are disabled with the reason. Batched `SelfSubjectAccessReview`; fails open, so a cluster that cannot answer keeps every action enabled. Accurate once a specific namespace is selected.
- **Who can…**: which subjects can do a verb on a resource, from Roles, ClusterRoles and their bindings.

### Browsing

- **Tables** sort by name, namespace, status, restarts and age, with per-type column visibility. Pods filter by Running, Pending, CrashLoopBackOff, ImagePullBackOff, Terminating and Succeeded.
- **Command palette** (⌘K) with cluster-wide fuzzy search across every type and namespace.
- **Refresh**: views poll on an interval; ⟳ in the top bar (or `r`) refreshes now.
- **Summary tab** on every resource: conditions, status fields, owner references, labels and annotations. A Secret value shows only after you reveal that object, and is dropped again on Hide, on close or when you select something else.
- **Workloads** list their owned pods (resolved through ReplicaSets / Jobs), an ownership tree (Deployment → ReplicaSets → Pods, CronJob → Jobs → Pods) and their pod template with requests and limits.
- **Pod containers**: env vars (ConfigMap/Secret sources link to their page), volume mounts, probes, declared ports, init containers under an `[init]` badge, pod-level CPU and memory (`spec.resources`) in their own card, and restart history with colour-coded exit codes (OOMKilled flagged).
- **Metrics** from `metrics.k8s.io` (needs metrics-server): CPU/MEM bars against request and limit, and sparklines in the node strip and pod rows.
- **Metric and log history** (optional): name a Prometheus and a Loki or VictoriaLogs service per cluster for CPU and memory charts and pod logs up to 7 days back. Garita reaches them only through the API server's service proxy, with fixed queries.
- **Find in YAML**: Ctrl+F (⌘F on macOS) in any YAML view.
- **Light and dark themes**: Settings → Appearance (System, Light or Dark).

### Pods and logs

- **Logs**: live streaming, previous instance, init containers and download, plus one aggregated tail across up to 20 pods of a workload, colour-tagged per pod.
- **Shell**: an interactive terminal into running containers (xterm.js), plus ephemeral **debug containers** for images without a shell.
- **Log filters**: include, exclude and highlight (regex), level chips, JSON rows, and node or zone narrowing for multi-pod tails.
- **Port forwarding** for pods and Services; pod forwards pre-fill from declared container ports.
- **Bulk pod operations**: delete, restart, copy names/YAML or export logs, with confirmation and partial-success reporting.

### Editing

- **Create**: `+New` / ⌘N opens a form for the kind you are viewing when it has one, or a pre-filled YAML example for anything else, with a server-side dry run before you commit.
- **Guided edit**: a form for the common kinds that previews the exact JSON merge patch and warns when ArgoCD or Flux manages the resource. Fields the form does not model are never touched; immutable fields are shown disabled with the reason.
- **Service mesh forms**: create and edit forms for Istio VirtualService, DestinationRule and PeerAuthentication, and for an HTTPRoute attached to a Service (mesh). An HTTPRoute attached only to a Gateway is edited as YAML.
- **YAML** view and edit for any resource. Save and Helm upgrade show a server-side dry-run diff first. Fields newer than Garita's built-in Kubernetes types are kept, except new `metadata` fields.
- **Compare** an object with the same kind in another namespace or cluster, and see which field manager last wrote each field.
- **Merge from file**: a multi-document YAML file, previewed key by key against the live object, dry-run, then merged with per-document results. It is a JSON merge patch, not `kubectl apply`, and never prunes.
- **Workload actions**: scale, restart, pause/resume, rollout history, rollback.
- **Delete** from any table row or detail panel (Helm releases show "Uninstall").
- **Confirmations** on destructive actions (delete, scale-to-zero, rollback, ArgoCD sync/prune, Helm uninstall) name the cluster you are about to act on. Deleting more than 10 pods requires typing the namespace (the cluster label when they span namespaces); cluster-scoped deletes require typing the resource name.
- **Read-only mode and guardrails** per cluster: disable every write control, require typing the cluster label to confirm writes, or cap bulk actions. Every write dialog shows the kubectl equivalent.
- **Journal**: what Garita sent from this machine (writes, shell sessions, port-forwards), newest first, with the result of each. Secret values are never recorded.
- **Timeline tab** on Deployment, StatefulSet, DaemonSet, Helm release and ArgoCD application panels: events, rollout revisions, Helm and ArgoCD history and your own actions in one list.

### Health

- **Problems**: fixed, explainable rules (crash loops, OOM kills, image pulls, unschedulable pods, unavailable workloads, failed Jobs, Services without endpoints, pending PVCs, nodes not ready, expiring certificates, missing readiness probes) with evidence. No scores.
- **Node capacity**: requests, limits and usage against allocatable per node.
- **Hints**: right-sizing per container and the quotas, limit ranges, PDBs, priority class and webhooks that apply or may apply to a workload.
- **Map**: one namespace as a graph of what connects to what (owners, selectors, routes, volumes, references), with a kind filter, a List view and "Show only this" for one object's chain.
- **Network policies (approximation)**: which pod groups the standard NetworkPolicy objects let talk to which, and "Who can reach this pod" in the Pod panel. Not a connectivity test.
- **Possibly unused** objects that nothing in the cluster references, and **Deprecated APIs** in Helm manifests and last-applied annotations.
- **Diagnostics**: a local, scrubbed, rotating log file (Settings). Nothing is uploaded.

### Helm and GitOps

- **Helm**: release list, values view/edit/upgrade, install from a configured repo, revision history and rollback. Upgrades extract the chart from the release secret, so private repos, OCI registries, CI-deployed and local charts upgrade without a configured `helm repo`.
- **ArgoCD**: health computed locally from each resource's `.status`, so it works with `resourceHealthSource: appTree` (ArgoCD v2.8+) and needs no ArgoCD login. Managed resources link to their pages, and the Resources tab has its own Refresh / Hard Refresh.

### What Garita deliberately does not do

These are choices, not gaps. Each one trades a convenience for a property you can rely on.

- **No `kubectl` binary dependency.** Every Kubernetes call goes through the API directly, so there is no second tool whose version or PATH can disagree with the app.
- **Never writes to your kubeconfig.** Selecting a cluster is app-local state; your `current-context` and every kubeconfig file stay exactly as you left them.
- **No server-side apply.** Edits are JSON merge patches built from a diff against the live object. Server-side apply conflicts with ArgoCD and Flux, which own fields on the resources you most want to edit.
- **No node shell and no privileged pods.** Garita never schedules a pod on your behalf to get a shell on a node.
- **No built-in AI, no telemetry, no analytics, no crash upload.** Nothing about your clusters leaves your machine.
- **Checks GitHub for new versions.** Garita looks for a new release shortly after launch and once a day. It sends no cluster data. On macOS it installs an update only after you confirm; on Linux and Windows it shows a notice and opens the release page. Turn it off in Settings → Updates → "Check for updates automatically".
- **No ArgoCD REST API.** ArgoCD is driven through its CRDs, and resource health is computed from Kubernetes status fields, so no ArgoCD login is needed.
- **No Helm repo add, remove or update.** Garita lists the repos you already configured; changing them is a one-time `helm repo` step in a terminal.
- **No in-cluster agent.** There is nothing to install in, or leave running on, your clusters.
- **A drain never falls back to deleting pods that a PodDisruptionBudget protects.** Drain only evicts. A pod the budget refuses is reported as blocked and left running.

### Cluster auth

Any cluster with standard kubeconfig auth works. Managed platforms need their exec-credential plugin:

| Platform | Needs |
|---|---|
| kubeadm, k3s, k0s, RKE2, kind, minikube, Rancher, OpenShift | Nothing extra (certificate or token auth) |
| GKE | `gke-gcloud-auth-plugin`: `gcloud components install gke-gcloud-auth-plugin` |
| EKS | AWS CLI v2, or `aws-iam-authenticator`: `brew install aws-iam-authenticator` |
| AKS | `kubelogin`: `brew install Azure/kubelogin/kubelogin` |

Plugins are found on the shell `PATH` and in common install locations (Homebrew, the AWS CLI v2 installer, `~/.krew/bin`, `~/.azure/bin`), so they resolve even when the app is launched outside a terminal.

## Development

| Tool | Version |
|---|---|
| Rust (stable, via [rustup](https://rustup.rs)) | >= 1.95 |
| Node.js (npm >= 9) | >= 22.6 |
| tauri-cli | `cargo install tauri-cli --version "^2.0"` |

- **macOS:** Xcode Command Line Tools (`xcode-select --install`; installing them needs an administrator once). The build itself needs no administrator password.
- **Linux:** WebKit2GTK and related packages; `make deps` installs them.
- **Windows:** the MSVC Rust toolchain (`rustup toolchain install stable-x86_64-pc-windows-msvc`) and Visual Studio Build Tools with "Desktop development with C++". `make` runs from PowerShell, cmd or Git Bash and needs Git for Windows.

```bash
git clone https://github.com/KANOMNUT/garita
cd garita
make deps    # Rust targets + npm dependencies for this OS
make dev     # cargo tauri dev, with frontend hot reload
npm test     # Vitest
cargo test --lib --manifest-path src-tauri/Cargo.toml   # Rust unit tests, no cluster needed
```

### Build

Tauri cannot cross-compile, so each platform builds on its own OS. `make build` builds for the current OS; `make help` lists the per-platform targets (`make mac`, `make mac-universal`, `make windows`, `make linux`, …) and where the bundles land. Signing and releases: [`docs/build-and-release.md`](docs/build-and-release.md).

### Layout

| Path | Contents |
|---|---|
| `src/` | React frontend. UI only; all data comes from Tauri commands via `invoke()` |
| `src-tauri/` | Rust backend. Tauri commands in `src/commands/`, Kubernetes access via kube-rs |
| `docs/` | Architecture overview, auth, build and release guides; per-feature contracts in `docs/claude/`; release plans and UX specs |
| `index.html` | Download landing page (GitHub Pages; the app entry is `app.html`) |

## Contributing

See [`CONTRIBUTING.md`](CONTRIBUTING.md) for setup, the checks CI runs and pull request conventions. Report vulnerabilities privately as described in [`SECURITY.md`](SECURITY.md).

## License

Garita is licensed under the Apache License 2.0; see [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). Third-party notices: [`THIRD_PARTY_LICENSES`](THIRD_PARTY_LICENSES).
