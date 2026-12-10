use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use kube::{Client, Config};
use kube::config::KubeConfigOptions;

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

/// Error text that is safe to show: a serde-saphyr parse error prints, under `{}`, a multi-line
/// source snippet (`--> <input>:6:11` and the surrounding lines of the file), and those lines can
/// hold a `token:` value, proxy userinfo, a `client-secret` or exec env values. kube 5.3 wraps such
/// an error in `KubeconfigError::Parse` / `InvalidStructure` (the kubeconfig) and `AuthExecParse`
/// (an exec plugin's output). Keep the first line only (it names the line, column and reason),
/// then `app_log::scrub`, which removes URL userinfo and `Bearer` tokens but not a bare
/// `token: value` line, so the snippet has to go first.
pub(crate) fn safe_error_text(text: &str) -> String {
    // The marker line is indented by the width of the line-number gutter (`" --> "`, `"  --> "`).
    let has_snippet = text.lines().skip(1).any(|l| l.trim_start().starts_with("--> "));
    let first = if has_snippet { text.lines().next().unwrap_or("") } else { text };
    crate::app_log::scrub(first)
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

    let options = KubeConfigOptions {
        context: Some(context.to_string()),
        cluster: None,
        user: None,
    };
    let proxy = super::context::effective_proxy(
        super::context::proxy_url_for_context(&kubeconfig, context).as_deref(),
        super::context::insecure_for_context(&kubeconfig, context),
    ).map_err(anyhow::Error::msg)?;
    let mut config = Config::from_custom_kubeconfig(kubeconfig, &options).await?;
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
    let client = Client::try_from(config)?;

    // Cache the new client
    if let Ok(mut map) = client_cache().lock() {
        map.insert(context.to_string(), client.clone());
    }

    Ok(client)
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
