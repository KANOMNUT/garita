use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use kube::{Client, Config};
use kube::config::{ExecAuthCluster, KubeConfigOptions, Kubeconfig, KubeconfigError};

// ─── Caches ──────────────────────────────────────────────────────────────────

/// Per-read timeout for every client (kube 0.95 applied 295 s globally).
const READ_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(295);

// Resolved exec-plugin paths — zsh only spawned once per unique binary name.
static CMD_CACHE: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

// kube Clients — built once per context name; kube-rs refreshes auth tokens
// internally so the same Client can be safely reused across requests.
static CLIENT_CACHE: OnceLock<Mutex<HashMap<String, Client>>> = OnceLock::new();

fn cmd_cache() -> &'static Mutex<HashMap<String, String>> {
    CMD_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn client_cache() -> &'static Mutex<HashMap<String, Client>> {
    CLIENT_CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

/// Drop all cached clients (call after a context switch so the new context
/// gets a fresh client on its first request).
pub fn invalidate_client_cache() {
    if let Some(m) = CLIENT_CACHE.get() {
        if let Ok(mut map) = m.lock() {
            map.clear();
        }
    }
}

// ─── Shell / path resolution ─────────────────────────────────────────────────

/// Find the absolute path of a binary by asking a login shell.
/// Explicitly sources .zshrc/.zprofile so Homebrew-managed PATH entries are
/// visible even though `zsh -l` is login-but-non-interactive (skips .zshrc).
fn which_via_shell(bin: &str) -> Option<String> {
    let zsh_cmd = format!(
        "[ -f ~/.zprofile ] && source ~/.zprofile 2>/dev/null; \
         [ -f ~/.zshrc ] && source ~/.zshrc 2>/dev/null; \
         which {}",
        bin
    );
    let bash_cmd = format!(
        "[ -f ~/.bash_profile ] && source ~/.bash_profile 2>/dev/null; \
         [ -f ~/.bashrc ] && source ~/.bashrc 2>/dev/null; \
         which {}",
        bin
    );
    for (shell, cmd) in &[("/bin/zsh", zsh_cmd.as_str()), ("/bin/bash", bash_cmd.as_str())] {
        if let Ok(out) = std::process::Command::new(shell)
            .args(["-l", "-c", cmd])
            .output()
        {
            if out.status.success() {
                let raw = String::from_utf8_lossy(&out.stdout);
                // Take the last non-empty line — sourcing files may print extra lines.
                let path = raw.lines()
                    .rev()
                    .find(|l| !l.trim().is_empty())
                    .unwrap_or("")
                    .trim()
                    .to_string();
                if !path.is_empty() && std::path::Path::new(&path).exists() {
                    return Some(path);
                }
            }
        }
    }
    None
}

/// Search common install locations when the shell lookup fails.
/// Covers GKE (gke-gcloud-auth-plugin), EKS (aws / aws-iam-authenticator),
/// AKS (kubelogin), and generic system paths.
fn find_in_known_paths(bin: &str) -> Option<String> {
    let home = std::env::var("HOME").unwrap_or_default();
    let candidates = [
        // ── GKE — gke-gcloud-auth-plugin ─────────────────────────────────────
        format!("/opt/homebrew/share/google-cloud-sdk/bin/{}", bin),
        format!("/opt/homebrew/Caskroom/google-cloud-sdk/latest/google-cloud-sdk/bin/{}", bin),
        format!("{}/google-cloud-sdk/bin/{}", home, bin),
        format!("{}/Library/google-cloud-sdk/bin/{}", home, bin),
        format!("/usr/local/google-cloud-sdk/bin/{}", bin),
        format!("{}/Downloads/google-cloud-sdk/bin/{}", home, bin),

        // ── EKS — aws CLI and aws-iam-authenticator ───────────────────────────
        // AWS CLI v2 default install locations
        format!("/usr/local/bin/{}", bin),
        format!("{}/Library/Python/3.11/bin/{}", home, bin),
        format!("{}/Library/Python/3.10/bin/{}", home, bin),
        format!("{}/Library/Python/3.9/bin/{}", home, bin),
        format!("{}/.local/bin/{}", home, bin),
        // AWS CLI v2 macOS pkg installer
        format!("/usr/local/aws-cli/v2/current/bin/{}", bin),
        // aws-iam-authenticator common locations
        format!("{}/bin/{}", home, bin),

        // ── AKS — kubelogin ───────────────────────────────────────────────────
        format!("/opt/homebrew/bin/{}", bin),
        // kubelogin via krew plugin manager
        format!("{}/.krew/bin/{}", home, bin),
        // kubelogin manual install
        format!("{}/kubelogin/{}", home, bin),

        // ── Linux system paths ────────────────────────────────────────────────
        format!("/usr/bin/{}", bin),
        format!("/snap/bin/{}", bin),
    ];
    candidates.into_iter().find(|p| std::path::Path::new(p).exists())
}

/// Resolve a command to its absolute path.
/// Result is cached so the shell is only spawned once per unique binary name.
fn resolve_command(cmd: &str) -> String {
    if cmd.starts_with('/') {
        return cmd.to_string();
    }
    // Check cache
    if let Ok(map) = cmd_cache().lock() {
        if let Some(cached) = map.get(cmd) {
            return cached.clone();
        }
    }
    let resolved = which_via_shell(cmd)
        .or_else(|| find_in_known_paths(cmd))
        .unwrap_or_else(|| cmd.to_string());
    // Store in cache
    if let Ok(mut map) = cmd_cache().lock() {
        map.insert(cmd.to_string(), resolved.clone());
    }
    resolved
}

// ─── Kube client ─────────────────────────────────────────────────────────────

/// Return a kube Client for the given context.
/// Clients are cached — the same instance is reused across all commands for the
/// same context. kube-rs handles auth-token refresh internally.
///
/// The one chokepoint for connect errors: the text goes through `app_log::scrub` before it
/// returns, so no command's "Failed to connect: …" can carry a proxy credential. kube's own
/// `ProxyProtocolUnsupported` / `ProxyProtocolDisabled` print the proxy URI with `{:?}`, userinfo
/// included.
pub async fn client_for_context(context: &str) -> anyhow::Result<Client> {
    client_for_context_inner(context).await.map_err(scrubbed)
}

/// Error text that is safe to show. A serde-saphyr parse error prints, under `{}`, a multi-line
/// source snippet (`--> <input>:6:11` and the lines around the error); kube 5.3 wraps one in
/// `KubeconfigError::Parse` (the kubeconfig) and `AuthExecParse` (an exec plugin's output). The
/// snippet can hold values `scrub` has no key for: exec `env` `value:` lines, camelCase
/// `clientKeyData`, key-less cropped fragments. `app_log::scrub` therefore cuts such a message to
/// its first line itself (so the app log and the Journal are covered too), then redacts what it
/// knows (`token:`, URL userinfo, `Bearer`, ...).
pub(crate) fn safe_error_text(text: &str) -> String {
    crate::app_log::scrub(text)
}

/// `e` with its message passed through `safe_error_text` (the error chain is flattened to the
/// top-level text, which is what every caller displays).
fn scrubbed(e: anyhow::Error) -> anyhow::Error {
    anyhow::Error::msg(safe_error_text(&e.to_string()))
}

async fn client_for_context_inner(context: &str) -> anyhow::Result<Client> {
    // Fast path: return cached client
    if let Ok(map) = client_cache().lock() {
        if let Some(client) = map.get(context) {
            return Ok(client.clone());
        }
    }

    // Slow path: build a new client (runs once per context per app session)
    // Union of the default kubeconfig + enabled app-registered entries (see
    // commands/kubeconfig.rs) — never a merge into the user's own file.
    let mut kubeconfig = super::kubeconfig::load_merged_kubeconfig()?;

    // Replace relative exec commands with absolute paths so the bundled .app
    // can find auth plugins (e.g. gke-gcloud-auth-plugin) without a shell PATH.
    for named in kubeconfig.auth_infos.iter_mut() {
        if let Some(auth) = named.auth_info.as_mut() {
            if let Some(exec) = auth.exec.as_mut() {
                if let Some(cmd) = exec.command.as_deref() {
                    exec.command = Some(resolve_command(cmd));
                }
            }
        }
    }

    let config = build_config(kubeconfig, context).await?;
    let client = Client::try_from(config)?;

    // Cache the new client
    if let Ok(mut map) = client_cache().lock() {
        map.insert(context.to_string(), client.clone());
    }

    Ok(client)
}

/// Whether `e` is kube's loader choking on a proxy environment variable: `ParseNoProxy` (`NO_PROXY`
/// that kube's private parser rejects) or `ParseProxyUrl` (an unparsable `HTTPS_PROXY`). Nothing else.
fn env_proxy_error(e: &KubeconfigError) -> bool {
    matches!(e, KubeconfigError::ParseNoProxy(_) | KubeconfigError::ParseProxyUrl(_))
}

/// The `Config` kube's loader builds for a named context (no cluster or user override), minus its
/// last step, the proxy lookup that reads `HTTPS_PROXY` / `NO_PROXY`. `proxy_url` stays `None`.
/// Used only when that lookup failed (`env_proxy_error`); `commands::utils::tests` compares it with
/// kube's own `Config::from_custom_kubeconfig` field by field. The CA bytes come from the kubeconfig,
/// which is untrusted: no `unwrap`, `expect` or indexing here (`panic = "abort"` in release).
fn config_without_env_proxy(kubeconfig: &Kubeconfig, context: &str) -> anyhow::Result<Config> {
    let ctx = kubeconfig
        .contexts
        .iter()
        .find(|c| c.name == context)
        .and_then(|c| c.context.as_ref())
        .ok_or_else(|| KubeconfigError::LoadContext(context.to_string()))?;
    let cluster = kubeconfig
        .clusters
        .iter()
        .find(|c| c.name == ctx.cluster)
        .and_then(|c| c.cluster.as_ref())
        .ok_or_else(|| KubeconfigError::LoadClusterOfContext(ctx.cluster.clone()))?;
    // Like kube (and client-go): a context whose user is unset or missing connects with no credentials.
    let mut auth_info = ctx
        .user
        .as_ref()
        .and_then(|u| kubeconfig.auth_infos.iter().find(|a| &a.name == u))
        .and_then(|a| a.auth_info.clone())
        .unwrap_or_default();
    let exec_cluster = ExecAuthCluster::try_from(cluster)?;
    if let Some(exec) = auth_info.exec.as_mut() {
        if exec.provide_cluster_info {
            exec.cluster = Some(exec_cluster.clone());
        }
    }
    let url = cluster
        .server
        .as_deref()
        .ok_or(KubeconfigError::MissingClusterUrl)?
        .parse::<http::Uri>()
        .map_err(KubeconfigError::ParseClusterUrl)?;

    let mut config = Config::new(url);
    config.default_namespace = ctx.namespace.clone().unwrap_or_else(|| "default".to_string());
    config.accept_invalid_certs = cluster.insecure_skip_tls_verify.unwrap_or(false);
    config.disable_compression = cluster.disable_compression.unwrap_or(false);
    config.tls_server_name = cluster.tls_server_name.clone();
    config.auth_info = auth_info;
    config.root_cert = exec_cluster
        .certificate_authority_data
        .as_deref()
        .map(certificate_ders)
        .transpose()?;
    Ok(config)
}

/// The DER of every PEM `CERTIFICATE` block, in order. A well-formed block with another label is
/// skipped, as kube's `certs()` does; any other PEM error fails (the iterator itself ends quietly on
/// the trailing `MissingHeader`). The error text is categorical, never the input.
fn certificate_ders(pem: &[u8]) -> anyhow::Result<Vec<Vec<u8>>> {
    let mut out = Vec::new();
    for item in x509_parser::pem::Pem::iter_from_buffer(pem) {
        let block = item.map_err(|e| anyhow::anyhow!("failed to parse PEM-encoded certificates: {e}"))?;
        if block.label == "CERTIFICATE" {
            out.push(block.contents);
        }
    }
    Ok(out)
}

/// Everything `client_for_context` does to a kubeconfig before `Client::try_from`. `effective_proxy`
/// runs first, with `?`: it parses the kubeconfig `proxy-url` with the same parser, so a
/// `ParseProxyUrl` out of kube's loader can only come from the `HTTPS_PROXY` / `https_proxy`
/// environment.
async fn build_config(kubeconfig: Kubeconfig, context: &str) -> anyhow::Result<Config> {
    let options = KubeConfigOptions {
        context: Some(context.to_string()),
        cluster: None,
        user: None,
    };
    let proxy = super::context::effective_proxy(
        super::context::proxy_url_for_context(&kubeconfig, context).as_deref(),
        super::context::insecure_for_context(&kubeconfig, context),
    ).map_err(anyhow::Error::msg)?;
    // kube's loader reads HTTPS_PROXY and NO_PROXY and fails the whole build on a value it cannot
    // parse, although the proxy it finds is replaced below. On exactly that error, build the same
    // Config without the proxy step. The environment is never changed: Helm, exec plugins, the
    // updater and a relaunched app keep seeing it as it is (see cluster-access.md, "Env proxies").
    // Delete this arm once kube-client stops failing on proxy variables.
    let mut config = match Config::from_custom_kubeconfig(kubeconfig.clone(), &options).await {
        Err(e) if env_proxy_error(&e) => config_without_env_proxy(&kubeconfig, context)?,
        other => other?,
    };
    config.proxy_url = proxy; // T51-7: kubeconfig proxy-url only, never the environment
    // kube 4.0 removed the default read timeout (0.95: 295 s). Set it back so a dead API server
    // still fails a call instead of hanging it. `reset_reader_on_write` stays off, as on 0.95: on,
    // kube's 60 s WebSocket pings would reset the timer and an exec or attach session could never
    // time out.
    config.read_timeout = Some(READ_TIMEOUT);
    // kube 5.x retries 429, 503 and 504 up to 15 times by default, honouring `Retry-After`. A drain
    // eviction that a PodDisruptionBudget refuses answers 429, so a retry would hold the call for
    // minutes and hide the refusal the drain reports. 0.95 never retried; keep it that way.
    config.default_retry = false;
    Ok(config)
}

// ─── Provider auth-error hints ────────────────────────────────────────────────

/// Map a raw auth-plugin error message to a friendly, provider-specific install hint.
/// Returns `None` when no known pattern matches — callers decide the fallback (e.g.
/// `friendly_helm_error` falls back to the raw message; `check_cluster_access` does too).
///
/// Extracted from `helm.rs`'s `friendly_helm_error` (see docs/plan-kubeconfig-and-parity.md
/// §2.1) so `check_cluster_access` can reuse the same provider hint bank instead of
/// duplicating it. `friendly_helm_error`'s observable output is unchanged — it still always
/// returns a `String`, appending `\n---\n{msg}` after each hint exactly as before.
/// Display name of the app; interpolated into user-facing strings.
pub const PRODUCT_NAME: &str = "Garita";

pub(crate) fn friendly_auth_error(msg: &str) -> Option<String> {
    // GKE
    if msg.contains("gke-gcloud-auth-plugin") {
        return Some(format!(
            "GKE auth plugin not found (gke-gcloud-auth-plugin).\n\
             \n\
             Install:\n\
             \u{2022} gcloud components install gke-gcloud-auth-plugin\n\
             \u{2022} brew install --cask google-cloud-sdk\n\
             \n\
             Then restart {}.", PRODUCT_NAME)
        );
    }
    // EKS — aws-iam-authenticator
    if msg.contains("aws-iam-authenticator") {
        return Some(format!(
            "EKS auth plugin not found (aws-iam-authenticator).\n\
             \n\
             Install:\n\
             \u{2022} brew install aws-iam-authenticator\n\
             \u{2022} Or install AWS CLI v2: https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html\n\
             \n\
             Then restart {}.", PRODUCT_NAME)
        );
    }
    // EKS — aws CLI exec credential plugin
    if msg.contains("aws eks get-token") || msg.contains("\"aws\"") && msg.contains("exec") {
        return Some(format!(
            "EKS auth requires the AWS CLI.\n\
             \n\
             Install:\n\
             \u{2022} brew install awscli\n\
             \u{2022} Or: https://docs.aws.amazon.com/cli/latest/userguide/install-cliv2.html\n\
             \n\
             Then restart {}.", PRODUCT_NAME)
        );
    }
    // AKS — kubelogin
    if msg.contains("kubelogin") {
        return Some(format!(
            "AKS auth plugin not found (kubelogin).\n\
             \n\
             Install:\n\
             \u{2022} brew install Azure/kubelogin/kubelogin\n\
             \u{2022} Or: https://azure.github.io/kubelogin/\n\
             \n\
             Then restart {}.", PRODUCT_NAME)
        );
    }
    // Generic exec/credential plugin error
    if msg.contains("credential plugin") || msg.contains("exec plugin") || msg.contains("exec format error") {
        return Some(format!(
            "Kubernetes auth plugin failed to run.\n\
             \n\
             The authentication plugin configured in your kubeconfig could not be executed.\n\
             Common causes:\n\
             \u{2022} GKE:     install gke-gcloud-auth-plugin\n\
             \u{2022} EKS:     install aws-iam-authenticator or AWS CLI v2\n\
             \u{2022} AKS:     install kubelogin\n\
             \u{2022} OIDC:    install kubelogin or your OIDC provider's plugin\n\
             \n\
             After installing, restart {}.", PRODUCT_NAME)
        );
    }
    None
}

// ─── Age helpers ─────────────────────────────────────────────────────────────

/// Kubernetes times are `jiff::Timestamp` since k8s-openapi 0.29; callers pass `&time.0`.
pub fn age_from_timestamp(ts: Option<&k8s_openapi::jiff::Timestamp>) -> String {
    ts.map(|t| {
        // Truncating division of the exact difference, as chrono's `num_seconds` did.
        let ns = k8s_openapi::jiff::Timestamp::now().as_nanosecond() - t.as_nanosecond();
        let secs = (ns / 1_000_000_000).max(0) as u64;
        format_age(secs)
    })
    .unwrap_or_else(|| "—".to_string())
}

/// The one conversion from a Kubernetes time to chrono. Every timestamp string that reaches the
/// webview is still formatted with chrono (`to_rfc3339()` keeps `+00:00`, the
/// `SecondsFormat::Secs, true` sites keep `Z`), so the strings are byte-identical to the 0.95 build.
/// jiff's range (years -9999 to 9999) sits inside chrono's, so the fallback never fires.
pub fn to_chrono(t: &k8s_openapi::jiff::Timestamp) -> chrono::DateTime<chrono::Utc> {
    let ns = t.as_nanosecond();
    chrono::DateTime::from_timestamp(
        ns.div_euclid(1_000_000_000) as i64,
        ns.rem_euclid(1_000_000_000) as u32,
    )
    .unwrap_or(chrono::DateTime::UNIX_EPOCH)
}

pub fn format_age(secs: u64) -> String {
    if secs < 60 {
        format!("{}s", secs)
    } else if secs < 3600 {
        format!("{}m", secs / 60)
    } else if secs < 86400 {
        let h = secs / 3600;
        let m = (secs % 3600) / 60;
        if m > 0 { format!("{}h{}m", h, m) } else { format!("{}h", h) }
    } else {
        let d = secs / 86400;
        let h = (secs % 86400) / 3600;
        if h > 0 { format!("{}d{}h", d, h) } else { format!("{}d", d) }
    }
}

// ─── Resource quantity parsers ───────────────────────────────────────────────

/// Parse a CPU quantity string like "250m" or "1.5" to millicores.
pub(crate) fn parse_cpu_millis(s: &str) -> Option<i64> {
    if s.ends_with('m') { s[..s.len()-1].parse().ok() }
    else { s.parse::<f64>().ok().map(|v| (v * 1000.0) as i64) }
}

/// Parse a Kubernetes memory Quantity to bytes: binary suffixes `Ki`..`Ei`, decimal `k`..`E` and
/// `m`, no suffix (bytes), exponent form (`129e6`) and a decimal mantissa (`1.5Gi`). `None` for
/// garbage, empty, negative, non-finite or overflowing input. Never panics.
pub(crate) fn parse_mem_bytes(s: &str) -> Option<i64> {
    const SUFFIXES: [(&str, f64); 13] = [
        ("Ki", 1024.0),
        ("Mi", 1_048_576.0),
        ("Gi", 1_073_741_824.0),
        ("Ti", 1_099_511_627_776.0),
        ("Pi", 1_125_899_906_842_624.0),
        ("Ei", 1_152_921_504_606_846_976.0),
        ("k", 1e3),
        ("M", 1e6),
        ("G", 1e9),
        ("T", 1e12),
        ("P", 1e15),
        ("E", 1e18),
        ("m", 1e-3),
    ];
    let (num, mult) = SUFFIXES
        .iter()
        .find_map(|(suf, m)| s.strip_suffix(suf).map(|n| (n, *m)))
        .unwrap_or((s, 1.0));
    let v = num.parse::<f64>().ok()? * mult;
    (v.is_finite() && v >= 0.0 && v < i64::MAX as f64).then_some(v as i64)
}

/// Memory quantity in whole MiB (floor).
pub(crate) fn parse_mem_mib(s: &str) -> Option<i64> {
    parse_mem_bytes(s).map(|b| b / 1_048_576)
}

// ─── Dynamic-object plural helper ────────────────────────────────────────────

/// Map a Kubernetes `kind` (e.g. "Gateway") to its lowercase plural resource name (e.g.
/// "gateways"), for building an `ApiResource` when talking to a CRD/DynamicObject.
///
/// Consolidated from two independent, both-slightly-wrong copies (see
/// docs/plan-tls-cert-and-context-new.md §3.2): `resource_create.rs` used a `y`→`ies` suffix
/// rule that turns `Gateway` into `gatewaies`, and `argocd.rs` used a bare `+s` fallback that
/// turns `PriorityClass` into `priorityclasss`. This version keeps the explicit-irregular-arms
/// + `+s` fallback shape (the correct one) and adds the missing `PriorityClass` arm.
pub(crate) fn kind_to_plural(kind: &str) -> String {
    match kind {
        "Ingress"                    => "ingresses".to_string(),
        "NetworkPolicy"              => "networkpolicies".to_string(),
        "HorizontalPodAutoscaler"    => "horizontalpodautoscalers".to_string(),
        "CustomResourceDefinition"   => "customresourcedefinitions".to_string(),
        "PodDisruptionBudget"        => "poddisruptionbudgets".to_string(),
        "ClusterRole"                => "clusterroles".to_string(),
        "ClusterRoleBinding"         => "clusterrolebindings".to_string(),
        "RoleBinding"                => "rolebindings".to_string(),
        "ServiceAccount"             => "serviceaccounts".to_string(),
        "StorageClass"               => "storageclasses".to_string(),
        "PriorityClass"              => "priorityclasses".to_string(),
        "Endpoints"                  => "endpoints".to_string(),
        k                            => format!("{}s", k.to_lowercase()),
    }
}

// ─── Namespace macro ─────────────────────────────────────────────────────────

/// Resolve "all" / "" to a namespaced or cluster-scoped kube Api.
macro_rules! namespaced_or_all {
    ($client:expr, $ty:ty, $ns:expr) => {
        if $ns == "all" || $ns.is_empty() {
            kube::Api::<$ty>::all($client)
        } else {
            kube::Api::<$ty>::namespaced($client, &$ns)
        }
    };
}

pub(crate) use namespaced_or_all;

#[cfg(test)]
mod tests {
    use super::{age_from_timestamp, friendly_auth_error, kind_to_plural, parse_mem_bytes, parse_mem_mib, safe_error_text, scrubbed, to_chrono};

    /// Regression test for the `endpointss` bug (docs/plan-kubeconfig-and-parity.md §3.1): the
    /// bare `+s` fallback used to turn "Endpoints" (already plural) into "endpointss".
    #[test]
    fn endpoints_plural_is_not_doubled() {
        assert_eq!(kind_to_plural("Endpoints"), "endpoints");
    }

    #[test]
    fn memory_quantity_table() {
        for (q, mib) in [
            ("128Mi", 128), ("1Gi", 1024), ("1G", 953), ("512M", 488), ("1.5Gi", 1536),
            ("134217728", 128), ("129e6", 123), ("1Ti", 1_048_576), ("1024Ki", 1), ("1k", 0),
        ] {
            assert_eq!(parse_mem_mib(q), Some(mib), "{q}");
        }
        assert_eq!(parse_mem_bytes("1k"), Some(1000));
        assert_eq!(parse_mem_bytes("1E3"), Some(1000));
        assert_eq!(parse_mem_bytes("1E"), Some(1_000_000_000_000_000_000));
        assert_eq!(parse_mem_bytes("1Ei"), Some(1_152_921_504_606_846_976));
        assert_eq!(parse_mem_bytes("1500m"), Some(1));
        for bad in ["garbage", "", "-1Gi", "Gi", "inf", "NaN", "1e400", "9Ei", "1 Gi", "1Gib"] {
            assert_eq!(parse_mem_bytes(bad), None, "{bad}");
        }
    }


    /// kube's `ProxyProtocolUnsupported` prints the proxy URI with `{:?}`, userinfo included; the
    /// chokepoint in `client_for_context` must leave no password in the text. Built at runtime.
    #[test]
    fn connect_errors_are_scrubbed_of_proxy_credentials() {
        let uri: http::Uri = ["wss", "://", "zed", ":", "hunter2", "@", "px9:3128"].concat().parse().expect("uri");
        let e = scrubbed(anyhow::anyhow!("proxy protocol unsupported: {:?}", uri));
        let text = e.to_string();
        assert!(!text.contains("hunter2"), "{text}");
        assert!(text.starts_with("proxy protocol unsupported"), "{text}");
        // Text without a credential is unchanged.
        assert_eq!(scrubbed(anyhow::anyhow!("Failed to connect: refused")).to_string(), "Failed to connect: refused");
    }
    /// The client-build path: an error that wraps a serde-saphyr parse error (a kubeconfig, or an
    /// exec plugin's output) loses its multi-line source snippet before it reaches a command.
    #[test]
    fn client_errors_lose_the_parse_snippet() {
        let secret = "sekret-token-0123";
        let bad = format!("users:\n- name: u\n  user:\n    token: {secret}\nclusters: [\n");
        let raw = kube::config::Kubeconfig::from_yaml(&bad).expect_err("invalid").to_string();
        assert!(raw.contains(secret), "serde-saphyr no longer prints a snippet? {raw}");
        let e = scrubbed(anyhow::Error::new(kube::config::Kubeconfig::from_yaml(&bad).expect_err("invalid")));
        let text = e.to_string();
        assert!(!text.contains(secret) && !text.contains('\n'), "{text}");
        assert!(text.starts_with("failed to parse kubeconfig YAML"), "{text}");
        // Ordinary multi-line text without the marker is kept (apart from `scrub`).
        assert_eq!(safe_error_text("line one\nline two"), "line one\nline two");
    }

    // ─── Env proxy fallback (U-NP) ───────────────────────────────────────────

    use super::{build_config, config_without_env_proxy, env_proxy_error};
    use kube::config::{Kubeconfig, KubeConfigOptions, KubeconfigError};
    use kube::Config;

    /// Every case that needs proxy variables re-runs this test binary with them set (never
    /// `set_var` in-process, as kube's own tests do): the child tests below return at once unless
    /// their marker is set. Names match case-insensitively on Windows, so only the upper-case ones
    /// are ever set.
    const PROXY_VARS: [&str; 6] = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "NO_PROXY", "no_proxy"];
    const CASE_MARKER: &str = "GARITA_TEST_ENV_PROXY_CASE";
    const PARITY_MARKER: &str = "GARITA_TEST_ENV_PROXY_PARITY";

    fn run_child(test: &str, marker: (&str, &str), env: &[(&str, &str)]) {
        let mut cmd = std::process::Command::new(std::env::current_exe().expect("current exe"));
        cmd.args(["--exact", &format!("commands::utils::tests::{test}")]);
        for var in PROXY_VARS.iter().chain([&CASE_MARKER, &PARITY_MARKER]) {
            cmd.env_remove(var);
        }
        cmd.env(marker.0, marker.1);
        for (k, v) in env {
            cmd.env(k, v);
        }
        let out = cmd.output().expect("run the test binary");
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success() && stdout.contains("1 passed"),
            "{test} ({}={}): {stdout}\n{}",
            marker.0,
            marker.1,
            String::from_utf8_lossy(&out.stderr)
        );
    }

    const CTX: &str = "garita-test";
    const KUBECONFIG_PROXY: &str = "http://proxy.example.test:3128";

    fn one_context(proxy_url: Option<&str>) -> Kubeconfig {
        let proxy = proxy_url.map(|p| format!("    proxy-url: {p}\n")).unwrap_or_default();
        Kubeconfig::from_yaml(&format!(
            "clusters:\n- name: c\n  cluster:\n    server: https://cluster.example.test:6443\n{proxy}\
             contexts:\n- name: {CTX}\n  context: {{ cluster: c, user: u }}\n\
             users:\n- name: u\n  user: {{}}\ncurrent-context: {CTX}\n"
        ))
        .expect("kubeconfig")
    }

    fn options(context: &str) -> KubeConfigOptions {
        KubeConfigOptions { context: Some(context.to_string()), cluster: None, user: None }
    }

    fn uri(s: &str) -> http::Uri {
        s.parse().expect("uri")
    }

    /// `kube`: which loader error the environment must cause (`None`: the control, kube succeeds).
    /// `proxy_url`: the kubeconfig's own `proxy-url`, which is also what `build_config` must return.
    struct Case {
        proxy_url: Option<&'static str>,
        env: &'static [(&'static str, &'static str)],
        kube: Option<&'static str>,
    }

    const CASES: &[Case] = &[
        Case { proxy_url: Some(KUBECONFIG_PROXY), env: &[("NO_PROXY", "<local>")], kube: Some("no_proxy") },
        Case { proxy_url: Some(KUBECONFIG_PROXY), env: &[("NO_PROXY", "example.test,")], kube: Some("no_proxy") },
        Case { proxy_url: Some(KUBECONFIG_PROXY), env: &[("NO_PROXY", " ")], kube: Some("no_proxy") },
        Case { proxy_url: Some(KUBECONFIG_PROXY), env: &[("NO_PROXY", "no/host")], kube: Some("no_proxy") },
        Case { proxy_url: None, env: &[("HTTPS_PROXY", "http://bad host")], kube: Some("proxy_url") },
        Case {
            proxy_url: None,
            env: &[("HTTPS_PROXY", "http://127.0.0.1:9"), ("NO_PROXY", "<local>")],
            kube: Some("no_proxy"),
        },
        // Control: a NO_PROXY that parses. kube succeeds (and drops the proxy for this host); so does
        // `build_config`, which ignores NO_PROXY and keeps the kubeconfig's proxy-url.
        Case { proxy_url: Some(KUBECONFIG_PROXY), env: &[("NO_PROXY", "10.0.0.0/8,.example.test")], kube: None },
    ];

    fn loader_error(e: &KubeconfigError) -> &'static str {
        match e {
            KubeconfigError::ParseNoProxy(_) => "no_proxy",
            KubeconfigError::ParseProxyUrl(_) => "proxy_url",
            _ => "other",
        }
    }

    #[test]
    fn env_proxy_errors_are_only_the_two_env_reads() {
        let bad_proxy = "http://a b".parse::<http::Uri>().expect_err("a space is not a URI");
        assert!(env_proxy_error(&KubeconfigError::ParseProxyUrl(bad_proxy)));
        assert!(env_proxy_error(&KubeconfigError::ParseNoProxy(kube::config::NoProxyError::EmptyValue)));
        assert!(!env_proxy_error(&KubeconfigError::CurrentContextNotSet));
        assert!(!env_proxy_error(&KubeconfigError::LoadContext("c".into())));
        assert!(!env_proxy_error(&KubeconfigError::MissingClusterUrl));
        let bad_url = "http://a b".parse::<http::Uri>().expect_err("a space is not a URI");
        assert!(!env_proxy_error(&KubeconfigError::ParseClusterUrl(bad_url)));
    }

    /// Parent: one child per case; the child proves the variable reached kube, then checks `build_config`.
    #[test]
    fn unparsable_env_proxy_does_not_stop_the_build() {
        for (i, case) in CASES.iter().enumerate() {
            run_child("env_proxy_case_child", (CASE_MARKER, &i.to_string()), case.env);
        }
    }

    /// Does nothing unless started by `unparsable_env_proxy_does_not_stop_the_build`.
    #[tokio::test]
    async fn env_proxy_case_child() {
        let Ok(i) = std::env::var(CASE_MARKER) else { return };
        let case = CASES.get(i.parse::<usize>().expect("case index")).expect("case");
        let kc = one_context(case.proxy_url);
        let kube = Config::from_custom_kubeconfig(kc.clone(), &options(CTX)).await;
        match (case.kube, &kube) {
            (Some(want), Err(e)) => {
                assert_eq!(loader_error(e), want, "{e}");
                assert!(env_proxy_error(e));
            }
            (None, Ok(_)) => {}
            (want, got) => panic!("kube loader: wanted {want:?}, got {:?}", got.as_ref().map(|_| ()).map_err(|e| e.to_string())),
        }
        let config = build_config(kc, CTX).await.expect("build_config must not fail on a proxy variable");
        assert_eq!(config.proxy_url, case.proxy_url.map(uri), "proxy comes from the kubeconfig only");
        assert_eq!(config.cluster_url, uri("https://cluster.example.test:6443"));
        assert!(!config.default_retry);
        assert_eq!(config.read_timeout, Some(super::READ_TIMEOUT));
    }

    const NON_CERT_BLOCK: &str = "-----BEGIN X509 CRL-----\nAAAA\n-----END X509 CRL-----\n";

    fn parity_kubeconfig() -> Kubeconfig {
        use base64::{engine::general_purpose::STANDARD, Engine as _};
        let pem = crate::commands::tls_cert::tests::FIXTURE_PEM;
        let ca = STANDARD.encode(format!("{pem}{NON_CERT_BLOCK}{pem}"));
        Kubeconfig::from_yaml(&format!(
            "clusters:\n\
             - name: a\n  cluster:\n    server: https://a.example.test:6443\n    certificate-authority-data: {ca}\n    \
             tls-server-name: api.example.test\n    disable-compression: true\n\
             - name: b\n  cluster:\n    server: https://b.example.test:6443\n    insecure-skip-tls-verify: true\n\
             contexts:\n\
             - name: exec\n  context: {{ cluster: a, user: exec-user, namespace: team-a }}\n\
             - name: token\n  context: {{ cluster: b, user: token-user }}\n\
             - name: ghost\n  context: {{ cluster: a, user: nobody }}\n\
             users:\n\
             - name: exec-user\n  user:\n    exec:\n      apiVersion: client.authentication.k8s.io/v1\n      \
             command: garita-test-plugin\n      args: [get-token]\n      env:\n      - name: PLACEHOLDER_VAR\n        \
             value: placeholder-value\n      provideClusterInfo: true\n\
             - name: token-user\n  user:\n    token: placeholder-token\n\
             current-context: exec\n"
        ))
        .expect("kubeconfig")
    }

    /// Parent: the fallback must build the same `Config` as kube's loader, so run the child with the
    /// proxy variables removed (kube's loader reads them).
    #[test]
    fn fallback_config_matches_kubes_loader() {
        run_child("fallback_parity_child", (PARITY_MARKER, "1"), &[]);
    }

    /// Does nothing unless started by `fallback_config_matches_kubes_loader`. Compares every field of
    /// kube 5.3's `Config` except `proxy_url` (the one thing the fallback leaves out), taken before
    /// Garita's own overrides. `Config` has no `PartialEq`; every field is compared directly, and the
    /// whole `Debug` text is compared last so a field added by a later kube cannot slip through.
    #[tokio::test]
    async fn fallback_parity_child() {
        if std::env::var(PARITY_MARKER).is_err() {
            return;
        }
        assert!(PROXY_VARS.iter().all(|v| std::env::var(v).is_err()), "the parity child needs a clean environment");
        let kc = parity_kubeconfig();
        for name in ["exec", "token", "ghost"] {
            let kube = Config::from_custom_kubeconfig(kc.clone(), &options(name)).await.expect("kube loader");
            let ours = config_without_env_proxy(&kc, name).expect("fallback");
            assert_eq!(ours.cluster_url, kube.cluster_url, "{name}");
            assert_eq!(ours.default_namespace, kube.default_namespace, "{name}");
            assert_eq!(ours.root_cert, kube.root_cert, "{name}");
            assert_eq!(ours.root_cert_file, kube.root_cert_file, "{name}");
            assert_eq!(ours.connect_timeout, kube.connect_timeout, "{name}");
            assert_eq!(ours.read_timeout, kube.read_timeout, "{name}");
            assert_eq!(ours.write_timeout, kube.write_timeout, "{name}");
            assert_eq!(ours.reset_reader_on_write, kube.reset_reader_on_write, "{name}");
            assert_eq!(ours.accept_invalid_certs, kube.accept_invalid_certs, "{name}");
            assert_eq!(ours.disable_compression, kube.disable_compression, "{name}");
            assert_eq!(ours.tls_server_name, kube.tls_server_name, "{name}");
            assert_eq!(ours.headers, kube.headers, "{name}");
            assert_eq!(ours.default_retry, kube.default_retry, "{name}");
            // `auth_info.exec.cluster` is `#[serde(skip)]` on `ExecConfig`, so the JSON of `auth_info`
            // does not carry it: compare it on its own. `ExecAuthCluster` has no `PartialEq` outside
            // kube's own tests, but it serialises (CA bytes included).
            let json = |c: &Config| serde_json::to_value(&c.auth_info).expect("auth_info");
            assert_eq!(json(&ours), json(&kube), "{name}");
            let exec_cluster = |c: &Config| {
                serde_json::to_value(c.auth_info.exec.as_ref().and_then(|e| e.cluster.as_ref())).expect("exec cluster")
            };
            assert_eq!(exec_cluster(&ours), exec_cluster(&kube), "{name}");
            // Premise: the child's environment gave kube no proxy, so the one skipped field agrees too.
            assert!(kube.proxy_url.is_none() && ours.proxy_url.is_none(), "{name}");
            assert_eq!(format!("{ours:?}"), format!("{kube:?}"), "{name}");
            match name {
                "exec" => {
                    assert_eq!(ours.root_cert.as_ref().map(Vec::len), Some(2), "two certificates, the CRL block skipped");
                    assert_eq!(ours.default_namespace, "team-a");
                    assert!(ours.disable_compression);
                    assert_eq!(ours.tls_server_name.as_deref(), Some("api.example.test"));
                    let cluster = exec_cluster(&ours);
                    assert!(cluster.is_object(), "provideClusterInfo must fill exec.cluster: {cluster}");
                }
                "token" => {
                    assert_eq!(ours.root_cert, None);
                    assert!(ours.accept_invalid_certs);
                    assert_eq!(ours.default_namespace, "default");
                    assert!(ours.auth_info.token.is_some());
                }
                _ => assert!(ours.auth_info.exec.is_none() && ours.auth_info.token.is_none(), "missing user: no credentials"),
            }
        }
    }

    /// The fallback refuses what kube's loader refuses, so a broken kubeconfig is not rescued into a
    /// half-built client. None of these errors depends on the environment: they all come before kube
    /// reads a proxy variable.
    #[tokio::test]
    async fn fallback_refuses_what_kubes_loader_refuses() {
        let yaml = |cluster: &str, context: &str| {
            Kubeconfig::from_yaml(&format!(
                "clusters:\n- name: c\n  cluster:\n{cluster}\ncontexts:\n- name: x\n  context: {{ {context} }}\n\
                 users:\n- name: u\n  user: {{}}\n"
            ))
            .expect("kubeconfig")
        };
        let cases = [
            ("unknown context", yaml("    server: https://c.example.test", "cluster: c"), "nope"),
            ("missing cluster", yaml("    server: https://c.example.test", "cluster: gone"), "x"),
            ("no server", yaml("    insecure-skip-tls-verify: true", "cluster: c"), "x"),
            ("unparsable server", yaml("    server: http://bad host", "cluster: c"), "x"),
            (
                "armor error in the CA",
                yaml(
                    "    server: https://c.example.test\n    certificate-authority-data: LS0tLS1CRUdJTiBDRVJUSUZJQ0FURS0tLS0tCiEhISEKLS0tLS1FTkQgQ0VSVElGSUNBVEUtLS0tLQo=",
                    "cluster: c",
                ),
                "x",
            ),
        ];
        for (what, kc, ctx) in cases {
            let kube = Config::from_custom_kubeconfig(kc.clone(), &options(ctx)).await.expect_err(what);
            let ours = config_without_env_proxy(&kc, ctx).expect_err(what);
            assert!(!env_proxy_error(&kube), "{what}: {kube}");
            let (k, o) = (kube.to_string(), ours.to_string());
            // The CA case words the PEM error differently (another PEM crate); the prefix is the same.
            assert_eq!(k.split(':').next(), o.split(':').next(), "{what}: kube `{k}`, fallback `{o}`");
            // And `build_config` passes the kube error through unchanged.
            let built = build_config(kc, ctx).await.expect_err(what);
            assert_eq!(built.to_string(), k, "{what}");
        }
    }

    #[test]
    fn classifies_known_provider_hints() {
        assert!(friendly_auth_error("exec: \"gke-gcloud-auth-plugin\": executable file not found")
            .unwrap()
            .contains("gcloud components install"));
        assert!(friendly_auth_error("exec: \"aws-iam-authenticator\": executable file not found")
            .unwrap()
            .contains("brew install aws-iam-authenticator"));
        assert!(friendly_auth_error("exec: \"kubelogin\": executable file not found")
            .unwrap()
            .contains("kubelogin"));
        assert!(friendly_auth_error("the credential plugin exited with an error")
            .unwrap()
            .contains("auth plugin failed to run"));
    }

    #[test]
    fn returns_none_for_unmatched_messages() {
        // Unreachable/connection-refused/generic errors are NOT auth-plugin errors and must
        // fall through to the caller's own fallback rather than being mislabeled.
        assert!(friendly_auth_error("connection refused").is_none());
        assert!(friendly_auth_error("dial tcp: i/o timeout").is_none());
        assert!(friendly_auth_error("").is_none());
    }

    // ─── Kubernetes time on k8s-openapi 0.29 (jiff) ──────────────────────────

    fn ts(s: &str) -> k8s_openapi::jiff::Timestamp {
        s.parse().expect("timestamp")
    }

    /// Every timestamp string that reaches the webview is formatted from the chrono value, so these
    /// are the exact strings the 0.95 build produced: `+00:00` for `to_rfc3339()`, `Z` for the
    /// `SecondsFormat::Secs, true` sites, and the sub-second part only where chrono printed it.
    #[test]
    fn to_chrono_keeps_both_webview_formats() {
        use chrono::SecondsFormat;
        let t = to_chrono(&ts("2026-12-10T05:06:07Z"));
        assert_eq!(t.to_rfc3339(), "2026-12-10T05:06:07+00:00");
        assert_eq!(t.to_rfc3339_opts(SecondsFormat::Secs, true), "2026-12-10T05:06:07Z");
        let micro = to_chrono(&ts("2026-12-10T05:06:07.123456Z"));
        assert_eq!(micro.to_rfc3339(), "2026-12-10T05:06:07.123456+00:00");
        assert_eq!(micro.to_rfc3339_opts(SecondsFormat::Secs, true), "2026-12-10T05:06:07Z");
        // Before 1970 the nanosecond part must stay positive (div_euclid / rem_euclid).
        assert_eq!(to_chrono(&ts("1969-12-31T23:59:59.5Z")).to_rfc3339(), "1969-12-31T23:59:59.500+00:00");
    }

    /// The typed YAML tab serialises `Time` and `MicroTime` through serde: both must still be the
    /// API server's own strings.
    #[test]
    fn k8s_time_types_serialise_to_the_apis_strings() {
        use k8s_openapi::apimachinery::pkg::apis::meta::v1::{MicroTime, Time};
        let t = serde_json::to_value(Time(ts("2026-12-10T05:06:07Z"))).expect("time");
        assert_eq!(t, "2026-12-10T05:06:07Z");
        let m = serde_json::to_value(MicroTime(ts("2026-12-10T05:06:07.123456Z"))).expect("micro");
        assert_eq!(m, "2026-12-10T05:06:07.123456Z");
    }

    #[test]
    fn age_from_timestamp_truncates_and_clamps() {
        let now = k8s_openapi::jiff::Timestamp::now();
        let ago = |secs: i64| now.checked_sub(k8s_openapi::jiff::SignedDuration::from_secs(secs)).expect("sub");
        assert_eq!(age_from_timestamp(Some(&ago(90))), "1m");
        assert_eq!(age_from_timestamp(Some(&ago(3 * 86400 + 2 * 3600))), "3d2h");
        let future = now.checked_add(k8s_openapi::jiff::SignedDuration::from_secs(60)).expect("add");
        assert_eq!(age_from_timestamp(Some(&future)), "0s");
        assert_eq!(age_from_timestamp(None), "—");
    }
}
