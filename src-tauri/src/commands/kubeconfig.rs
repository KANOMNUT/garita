//! Kubeconfig lifecycle + de-anchoring — app-local registry of kubeconfig paths.
//!
//! See `docs/plan-kubeconfig-and-parity.md` §1 for the frozen contract. The load-bearing rule:
//! **the user's own kubeconfig is read-only to us.** Importing a kubeconfig never merges into
//! `~/.kube/config` — it registers a path (or, for pasted YAML, a file we write ourselves under
//! the app config dir) in a small local JSON registry, and `load_merged_kubeconfig()` unions the
//! default kubeconfig with the *enabled* registered entries at read time, every time.
//!
//! `client_for_context()` in `utils.rs` is the only other file that calls into this module
//! (`load_merged_kubeconfig`) — that function is on every Tauri command's path, so nothing here
//! may change its behaviour for a caller that has never touched the registry (empty registry =
//! byte-for-byte the old `Kubeconfig::read()` behaviour).

use kube::config::Kubeconfig;
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

use super::utils::{invalidate_client_cache, safe_error_text};

// ─── App config dir ─────────────────────────────────────────────────────────

/// Resolved once at startup from `tauri::AppHandle::path().app_config_dir()` (see `lib.rs`'s
/// `.setup()` closure). `client_for_context()` lives in `utils.rs` and has no `AppHandle`, so
/// resolving this once here keeps the registry reachable from there without threading
/// `AppHandle` through every command signature.
static CONFIG_DIR: OnceLock<PathBuf> = OnceLock::new();

pub fn init_config_dir(app: &tauri::AppHandle) {
    use tauri::Manager;
    if let Ok(dir) = app.path().app_config_dir() {
        let _ = std::fs::create_dir_all(&dir);
        let _ = CONFIG_DIR.set(dir);
    }
}

fn config_dir() -> Result<PathBuf, String> {
    CONFIG_DIR
        .get()
        .cloned()
        .ok_or_else(|| "App config directory not initialized".to_string())
}

// ─── Registry ────────────────────────────────────────────────────────────────

/// One app-registered kubeconfig path. Persisted at `<app_config_dir>/kubeconfigs.json`.
/// The *default* kubeconfig is never stored here — it is synthesized on every read (see
/// `default_kubeconfig_display_path`) so it is always present and always enabled.
#[derive(Debug, Clone, Serialize, Deserialize)]
struct RegistryEntry {
    path: String,
    enabled: bool,
    app_owned: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct Registry {
    #[serde(default)]
    entries: Vec<RegistryEntry>,
}

fn registry_path() -> Result<PathBuf, String> {
    Ok(config_dir()?.join("kubeconfigs.json"))
}

/// Missing file = empty registry (first run), not an error. A corrupt registry file degrades the
/// same way — an empty registry — rather than breaking every kube command in the app.
fn load_registry() -> Registry {
    let Some(dir) = CONFIG_DIR.get() else {
        return Registry::default();
    };
    match std::fs::read_to_string(dir.join("kubeconfigs.json")) {
        Ok(content) => serde_json::from_str(&content).unwrap_or_default(),
        Err(_) => Registry::default(),
    }
}

// ponytail: no lock around read-modify-write of the registry file. Mutations are user-triggered
// (add/remove/toggle in the switcher UI), not a hot path — add a mutex if concurrent writers ever
// show up in practice.
fn save_registry(reg: &Registry) -> Result<(), String> {
    let path = registry_path()?;
    let content = serde_json::to_string_pretty(reg)
        .map_err(|e| format!("Failed to serialize kubeconfig registry: {}", e))?;
    std::fs::write(&path, content).map_err(|e| format!("Failed to write kubeconfig registry: {}", e))
}

/// Best-effort display path for "the default kubeconfig" row: the first `$KUBECONFIG` entry, or
/// `~/.kube/config`. This is display/identity metadata only — it is NOT used to decide what to
/// merge (that's `Kubeconfig::read()`, which honours the full `$KUBECONFIG` list) and it is NOT
/// used to decide where to write anything. Moved here from the deleted `context.rs::kubeconfig_path()`.
fn default_kubeconfig_display_path() -> String {
    if let Ok(kc) = std::env::var("KUBECONFIG") {
        let sep = if cfg!(windows) { ';' } else { ':' };
        if let Some(first) = kc.split(sep).find(|s| !s.is_empty()) {
            return first.to_string();
        }
    }
    let home = std::env::var(if cfg!(windows) { "USERPROFILE" } else { "HOME" })
        .unwrap_or_else(|_| if cfg!(windows) { "C:\\Users\\default".to_string() } else { "/root".to_string() });
    Path::new(&home).join(".kube").join("config").to_string_lossy().to_string()
}

// ─── UTF-16 guard ────────────────────────────────────────────────────────────

const UTF16_ERROR: &str = "This kubeconfig file isn't valid UTF-16 text. Save it as UTF-8.";

/// kube 5.3's `Kubeconfig::read_from` decodes a file that starts with a UTF-16 byte order mark in
/// 2-byte chunks and indexes `chunk[1]`, so a BOM followed by an odd number of bytes panics, and
/// release builds abort on a panic. Every read of a kubeconfig file in the app goes through
/// `read_kubeconfig_from` / `read_default_kubeconfig`, which refuse such a file first.
/// A file that changes between this check and the read is not covered (nothing locks it).
fn guard_utf16(path: &Path) -> Result<(), String> {
    use std::io::Read;
    let odd = std::fs::File::open(path)
        .ok()
        .and_then(|mut f| {
            let mut head = [0u8; 2];
            f.read_exact(&mut head).ok()?;
            let utf16 = matches!(head, [0xFF, 0xFE] | [0xFE, 0xFF]);
            Some(utf16 && f.metadata().ok()?.len().saturating_sub(2) % 2 == 1)
        })
        .unwrap_or(false); // unreadable or short: `read_from` reports its own error
    if odd {
        return Err(format!("{}: {}", path.display(), UTF16_ERROR));
    }
    Ok(())
}

/// Both read wrappers return the error as text that is safe to show (`utils::safe_error_text`):
/// serde-saphyr prints a multi-line snippet of the file under `{}`, and it can hold a token or
/// proxy userinfo. No caller formats a raw `KubeconfigError`.
pub(crate) fn read_kubeconfig_from(path: impl AsRef<Path>) -> Result<Kubeconfig, String> {
    guard_utf16(path.as_ref())?;
    Kubeconfig::read_from(path).map_err(|e| safe_error_text(&e.to_string()))
}

/// The files `Kubeconfig::read()` reads: the non-empty `$KUBECONFIG` entries, else `~/.kube/config`.
fn default_read_paths(kubeconfig_env: Option<std::ffi::OsString>) -> Vec<PathBuf> {
    if let Some(value) = kubeconfig_env {
        let paths: Vec<PathBuf> =
            std::env::split_paths(&value).filter(|p| !p.as_os_str().is_empty()).collect();
        if !paths.is_empty() {
            return paths;
        }
    }
    std::env::home_dir().map(|h| h.join(".kube").join("config")).into_iter().collect()
}

pub(crate) fn read_default_kubeconfig() -> Result<Kubeconfig, String> {
    for path in default_read_paths(std::env::var_os("KUBECONFIG")) {
        guard_utf16(&path)?;
    }
    Kubeconfig::read().map_err(|e| safe_error_text(&e.to_string()))
}

/// `Kubeconfig::read()` (the default kubeconfig, honouring `$KUBECONFIG`) followed by
/// `.merge()`-ing every *enabled* registered entry, in registration order. Default-first,
/// registered-in-order after — first-wins-by-name (§1.3), matching kubectl's own merge rule.
///
/// A broken/deleted registered entry (unreadable file, or a merge that errors on a kind/apiVersion
/// mismatch) is skipped, not fatal — one bad file must not break every command in the app. Its
/// error surfaces through `list_kubeconfigs`, which reads each file individually.
///
/// A missing/unreadable *default* kubeconfig is likewise not fatal here: a user whose only
/// kubeconfig is one they pasted via `add_kubeconfig_yaml` (no `~/.kube/config` at all) must still
/// be able to use it. `Kubeconfig::default()` is an empty base — merging registered entries into
/// it just yields the registered union. `list_kubeconfigs`'s default-row `error` field is the
/// channel for surfacing a missing default to the user, not this function returning `Err`.
pub fn load_merged_kubeconfig() -> anyhow::Result<Kubeconfig> {
    let base = read_default_kubeconfig().unwrap_or_default();
    Ok(merge_in_order(base, read_registered(enabled_registry_paths()).into_iter().map(|(_, kc)| kc)))
}

fn enabled_registry_paths() -> Vec<String> {
    load_registry().entries.into_iter().filter(|e| e.enabled).map(|e| e.path).collect()
}

/// Reads each path with `Kubeconfig::read_from`, in order, dropping the unreadable ones.
fn read_registered(paths: Vec<String>) -> Vec<(String, Kubeconfig)> {
    paths
        .into_iter()
        .filter_map(|p| read_kubeconfig_from(&p).ok().map(|kc| (p, kc)))
        .collect()
}

/// `base.merge(next)` for each `next` in order; a merge that errors (kind/apiVersion mismatch)
/// skips that file.
fn merge_in_order(base: Kubeconfig, rest: impl IntoIterator<Item = Kubeconfig>) -> Kubeconfig {
    let mut merged = base;
    for kc in rest {
        if let Ok(m) = merged.clone().merge(kc) {
            merged = m;
        }
    }
    merged
}

/// Enabled kubeconfig file paths, in merge order (default first, then enabled registered
/// entries) — same membership as `load_merged_kubeconfig`'s union, but returned as plain paths
/// rather than parsed `Kubeconfig`s. For external tools that need a `$KUBECONFIG`-style path
/// list — currently only `helm.rs`, whose `helm` subprocess has no awareness of this app's
/// kubeconfig registry and otherwise resolves `--kube-context` against the OS's own
/// `$KUBECONFIG`/`~/.kube/config`, failing with a confusing "context not found" for any context
/// that lives only in a registered (non-default) kubeconfig.
pub(crate) fn enabled_kubeconfig_paths() -> Vec<String> {
    let mut paths = vec![default_kubeconfig_display_path()];
    paths.extend(load_registry().entries.into_iter().filter(|e| e.enabled).map(|e| e.path));
    paths
}

/// Enabled kubeconfig "groups" in merge order: `(source_path, parsed_config)`, default first,
/// then enabled registered entries in registration order. Used by `context.rs::list_contexts` to
/// compute per-context provenance (which file's CONTEXT entry won, and which other enabled files
/// shadow it — §1.3). Unreadable entries are skipped, mirroring `load_merged_kubeconfig`.
pub(crate) fn enabled_groups() -> Vec<(String, Kubeconfig)> {
    let mut groups = Vec::new();
    if let Ok(kc) = read_default_kubeconfig() {
        groups.push((default_kubeconfig_display_path(), kc));
    }
    groups.extend(read_registered(enabled_registry_paths()));
    groups
}

// ─── Paste-vs-file asymmetry (§1.4) ─────────────────────────────────────────

/// `Kubeconfig::read_from(path)` remaps relative `certificate-authority` / `client-certificate` /
/// `client-key` / `tokenFile` values to absolute, using the kubeconfig's own parent directory.
/// Pasted YAML has no such directory — a relative value would resolve against the app config dir
/// and fail opaquely at first request. Reject it up front instead, naming the offending field and
/// context. `exec.command` is exempt (`resolve_command()` in `utils.rs` already handles bare
/// binary names). Absolute paths and inline `*-data` fields are fine and are not checked here.
fn validate_no_relative_paths(kc: &Kubeconfig) -> Result<(), String> {
    for named_ctx in &kc.contexts {
        let Some(ctx) = &named_ctx.context else { continue };

        if let Some(cluster) = kc
            .clusters
            .iter()
            .find(|c| c.name == ctx.cluster)
            .and_then(|c| c.cluster.as_ref())
        {
            if let Some(ca) = &cluster.certificate_authority {
                if !Path::new(ca).is_absolute() {
                    return Err(format!(
                        "Context '{}' has a relative path in 'certificate-authority': '{}'. Pasted kubeconfigs must use absolute paths (or inline certificate-authority-data).",
                        named_ctx.name, ca
                    ));
                }
            }
        }

        if let Some(auth) = kc
            .auth_infos
            .iter()
            .find(|a| ctx.user.as_deref() == Some(a.name.as_str()))
            .and_then(|a| a.auth_info.as_ref())
        {
            if let Some(p) = &auth.client_certificate {
                if !Path::new(p).is_absolute() {
                    return Err(format!(
                        "Context '{}' has a relative path in 'client-certificate': '{}'. Pasted kubeconfigs must use absolute paths (or inline client-certificate-data).",
                        named_ctx.name, p
                    ));
                }
            }
            if let Some(p) = &auth.client_key {
                if !Path::new(p).is_absolute() {
                    return Err(format!(
                        "Context '{}' has a relative path in 'client-key': '{}'. Pasted kubeconfigs must use absolute paths (or inline client-key-data).",
                        named_ctx.name, p
                    ));
                }
            }
            if let Some(p) = &auth.token_file {
                if !Path::new(p).is_absolute() {
                    return Err(format!(
                        "Context '{}' has a relative path in 'tokenFile': '{}'. Pasted kubeconfigs must use absolute paths.",
                        named_ctx.name, p
                    ));
                }
            }
        }
    }
    Ok(())
}

/// A `serde_yaml` type error quotes the offending value (`invalid type: string "…", expected
/// struct ExecConfig`), and in a pasted kubeconfig that value can be a secret. The text between
/// double quotes is dropped (escape-aware), then the text goes through `safe_error_text`.
fn yaml_error_text(e: &serde_yaml::Error) -> String {
    let mut out = String::new();
    let (mut quoted, mut escaped) = (false, false);
    for c in e.to_string().chars() {
        match (quoted, escaped, c) {
            (true, true, _) => escaped = false,
            (true, false, '\\') => escaped = true,
            (true, false, '"') => {
                quoted = false;
                out.push('"');
            }
            (true, false, _) => {}
            (false, _, '"') => {
                quoted = true;
                out.push('"');
            }
            (false, _, _) => out.push(c),
        }
    }
    safe_error_text(&out)
}

/// Shared by `preview_kubeconfig_yaml` and `add_kubeconfig_yaml` — never trust a two-step check,
/// the add path re-validates rather than trusting a prior preview.
fn parse_and_validate_pasted_yaml(yaml: &str) -> Result<Kubeconfig, String> {
    let kc: Kubeconfig = serde_yaml::from_str(yaml)
        .map_err(|e| format!("Failed to parse kubeconfig YAML: {}", yaml_error_text(&e)))?;
    validate_no_relative_paths(&kc)?;
    Ok(kc)
}

// ─── KubeconfigEntry (frozen struct, §1.7) ──────────────────────────────────

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct KubeconfigEntry {
    pub path: String,
    pub source: String,
    pub enabled: bool,
    pub app_owned: bool,
    pub contexts: Vec<String>,
    pub error: Option<String>,
}

fn entry_from_result(
    path: String,
    source: &str,
    enabled: bool,
    app_owned: bool,
    result: Result<Kubeconfig, String>, // the error is already safe text (see `read_kubeconfig_from`)
) -> KubeconfigEntry {
    match result {
        Ok(kc) => KubeconfigEntry {
            path,
            source: source.to_string(),
            enabled,
            app_owned,
            contexts: kc.contexts.into_iter().map(|c| c.name).collect(),
            error: None,
        },
        Err(e) => KubeconfigEntry {
            path,
            source: source.to_string(),
            enabled,
            app_owned,
            contexts: Vec::new(),
            error: Some(format!("Failed to read kubeconfig: {}", e)),
        },
    }
}

fn build_default_entry() -> KubeconfigEntry {
    entry_from_result(default_kubeconfig_display_path(), "default", true, false, read_default_kubeconfig())
}

fn build_entry(path: String, enabled: bool, app_owned: bool) -> KubeconfigEntry {
    let result = read_kubeconfig_from(&path);
    entry_from_result(path, "registered", enabled, app_owned, result)
}

// ─── Filename sanitisation (§1.8) ───────────────────────────────────────────

/// `[-._a-zA-Z0-9]` only, non-matching chars replaced with `-`.
fn sanitize_filename(name: &str) -> String {
    let sanitized: String = name
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.' { c } else { '-' })
        .collect();
    if sanitized.is_empty() {
        "kubeconfig".to_string()
    } else {
        sanitized
    }
}

/// Collision-suffixed: `<base>.yaml`, then `<base>-2.yaml`, `<base>-3.yaml`, ...
fn unique_path(dir: &Path, base: &str) -> PathBuf {
    let candidate = dir.join(format!("{}.yaml", base));
    if !candidate.exists() {
        return candidate;
    }
    let mut n = 2;
    loop {
        let candidate = dir.join(format!("{}-{}.yaml", base, n));
        if !candidate.exists() {
            return candidate;
        }
        n += 1;
    }
}

/// Write a brand-new file with mode 0600 from the moment it exists — we are writing credentials
/// to disk. Plain `fs::write` + a follow-up `set_permissions` leaves the file at the umask default
/// (commonly 0644, world-readable) for the window between create and chmod; `create_new` + `mode`
/// sets the mode atomically at creation on unix. Non-unix has no equivalent story here.
#[cfg(unix)]
fn write_new_file_0600(path: &Path, content: &str) -> Result<(), String> {
    use std::io::Write;
    use std::os::unix::fs::OpenOptionsExt;
    let mut f = std::fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
        .map_err(|e| format!("Failed to write kubeconfig: {}", e))?;
    f.write_all(content.as_bytes()).map_err(|e| format!("Failed to write kubeconfig: {}", e))
}

#[cfg(not(unix))]
fn write_new_file_0600(path: &Path, content: &str) -> Result<(), String> {
    std::fs::write(path, content).map_err(|e| format!("Failed to write kubeconfig: {}", e))
}

// ─── Commands (§1.8) ─────────────────────────────────────────────────────────

#[tauri::command]
pub async fn list_kubeconfigs() -> Result<Vec<KubeconfigEntry>, String> {
    let mut result = vec![build_default_entry()];
    for entry in load_registry().entries {
        result.push(build_entry(entry.path, entry.enabled, entry.app_owned));
    }
    Ok(result)
}

/// Never writes anything, never mutates the registry. File-picker path is safe by construction —
/// `Kubeconfig::read_from` remaps relative cert/key paths against the picked file's own directory.
#[tauri::command]
pub async fn preview_kubeconfig_path(path: String) -> Result<KubeconfigEntry, String> {
    Ok(build_entry(path, true, false))
}

/// Never writes anything, never mutates the registry. Runs the paste-only relative-path check
/// (§1.4) since there is no file location for a pasted document's relative refs to resolve
/// against. `path` is empty — nothing has been written yet at preview time.
#[tauri::command]
pub async fn preview_kubeconfig_yaml(yaml: String) -> Result<KubeconfigEntry, String> {
    match parse_and_validate_pasted_yaml(&yaml) {
        Ok(kc) => Ok(KubeconfigEntry {
            path: String::new(),
            source: "registered".to_string(),
            enabled: true,
            app_owned: true,
            contexts: kc.contexts.into_iter().map(|c| c.name).collect(),
            error: None,
        }),
        Err(e) => Ok(KubeconfigEntry {
            path: String::new(),
            source: "registered".to_string(),
            enabled: true,
            app_owned: true,
            contexts: Vec::new(),
            error: Some(e),
        }),
    }
}

#[tauri::command]
pub async fn add_kubeconfig_path(path: String) -> Result<KubeconfigEntry, String> {
    // The default kubeconfig is already in the union unconditionally (§1.8). Registering it too
    // would make `enabled_groups()` see it twice, marking every context as shadowed by itself.
    if path == default_kubeconfig_display_path() {
        return Ok(build_default_entry());
    }

    // Validate it actually reads before registering — a file the user just picked that turns out
    // to be broken should not be silently added.
    read_kubeconfig_from(&path).map_err(|e| format!("Failed to read kubeconfig: {}", e))?;

    let mut reg = load_registry();
    if !reg.entries.iter().any(|e| e.path == path) {
        reg.entries.push(RegistryEntry { path: path.clone(), enabled: true, app_owned: false });
        save_registry(&reg)?;
    }
    invalidate_client_cache();
    Ok(build_entry(path, true, false))
}

#[tauri::command]
pub async fn add_kubeconfig_yaml(yaml: String, name: String) -> Result<KubeconfigEntry, String> {
    parse_and_validate_pasted_yaml(&yaml)?;

    let dir = config_dir()?.join("kubeconfigs");
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to create kubeconfigs directory: {}", e))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        // Best-effort: the file itself is created at 0600 regardless (see write_new_file_0600),
        // this just keeps the directory listing from being world-readable too.
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }

    let sanitized = sanitize_filename(&name);
    let path = unique_path(&dir, &sanitized);

    write_new_file_0600(&path, &yaml)?;

    let path_str = path.to_string_lossy().to_string();
    let mut reg = load_registry();
    reg.entries.push(RegistryEntry { path: path_str.clone(), enabled: true, app_owned: true });
    save_registry(&reg)?;

    invalidate_client_cache();
    Ok(build_entry(path_str, true, true))
}

/// De-registers only. Never deletes a file from disk — not the user's, not our own. De-registering
/// an `app_owned` file leaves it recoverable through the file picker.
#[tauri::command]
pub async fn remove_kubeconfig(path: String) -> Result<(), String> {
    let mut reg = load_registry();
    reg.entries.retain(|e| e.path != path);
    save_registry(&reg)?;
    invalidate_client_cache();
    Ok(())
}

#[tauri::command]
pub async fn set_kubeconfig_enabled(path: String, enabled: bool) -> Result<(), String> {
    // The default kubeconfig is always in the union — toggling it is a no-op.
    if path == default_kubeconfig_display_path() {
        return Ok(());
    }
    let mut reg = load_registry();
    if let Some(entry) = reg.entries.iter_mut().find(|e| e.path == path) {
        entry.enabled = enabled;
    }
    save_registry(&reg)?;
    invalidate_client_cache();
    Ok(())
}

// ─── Tests (§1.3, §1.9 item 1) ───────────────────────────────────────────────

#[cfg(test)]
mod tests {
    use super::*;
    use kube::config::{AuthInfo, Cluster, Context, NamedAuthInfo, NamedCluster, NamedContext};
    use std::collections::HashSet;

    fn kc_with(ctx_name: &str, cluster_name: &str, server: &str, user_name: &str) -> Kubeconfig {
        Kubeconfig {
            clusters: vec![NamedCluster {
                name: cluster_name.to_string(),
                cluster: Some(Cluster { server: Some(server.to_string()), ..Default::default() }),
                ..Default::default()
            }],
            auth_infos: vec![NamedAuthInfo { name: user_name.to_string(), auth_info: Some(AuthInfo::default()), ..Default::default() }],
            contexts: vec![NamedContext {
                name: ctx_name.to_string(),
                context: Some(Context {
                    cluster: cluster_name.to_string(),
                    user: Some(user_name.to_string()),
                    ..Default::default()
                }),
                ..Default::default()
            }],
            ..Default::default()
        }
    }

    /// §1.3's required test: merge two in-memory Kubeconfigs that share a context name, assert
    /// the base's cluster/user survive (first-wins-by-name, per `append_new_named`).
    #[test]
    fn merge_first_wins_on_duplicate_context_name() {
        let base = kc_with("shared", "base-cluster", "https://base.example", "base-user");
        let other = kc_with("shared", "other-cluster", "https://other.example", "other-user");

        let merged = base.merge(other).expect("merge should succeed");

        assert_eq!(merged.contexts.len(), 1, "duplicate context name must not be duplicated");
        let ctx = merged.contexts[0].context.as_ref().expect("context body present");
        assert_eq!(ctx.cluster, "base-cluster");
        assert_eq!(user_of(ctx), "base-user");

        // The base's cluster (and its server URL) must survive untouched.
        let cluster = merged
            .clusters
            .iter()
            .find(|c| c.name == "base-cluster")
            .expect("base cluster survives");
        assert_eq!(cluster.cluster.as_ref().unwrap().server.as_deref(), Some("https://base.example"));

        // The shadowed cluster/user are still present (merge is per-name, per-section — §1.3) —
        // they just aren't the ones this context resolves to.
        let names: HashSet<_> = merged.clusters.iter().map(|c| c.name.as_str()).collect();
        assert!(names.contains("other-cluster"));
    }

    fn base_valid_kc() -> Kubeconfig {
        kc_with("ctx", "cluster", "https://example.com", "user")
    }

    #[test]
    fn rejects_relative_certificate_authority() {
        let mut kc = base_valid_kc();
        kc.clusters[0].cluster.as_mut().unwrap().certificate_authority = Some("./certs/ca.pem".to_string());
        let err = validate_no_relative_paths(&kc).expect_err("relative CA path must be rejected");
        assert!(err.contains("certificate-authority"));
        assert!(err.contains("ctx"));
    }

    #[test]
    fn rejects_relative_client_certificate() {
        let mut kc = base_valid_kc();
        kc.auth_infos[0].auth_info.as_mut().unwrap().client_certificate = Some("certs/user.crt".to_string());
        let err = validate_no_relative_paths(&kc).expect_err("relative client-certificate must be rejected");
        assert!(err.contains("client-certificate"));
        assert!(err.contains("ctx"));
    }

    #[test]
    fn rejects_relative_client_key() {
        let mut kc = base_valid_kc();
        kc.auth_infos[0].auth_info.as_mut().unwrap().client_key = Some("./certs/user.key".to_string());
        let err = validate_no_relative_paths(&kc).expect_err("relative client-key must be rejected");
        assert!(err.contains("client-key"));
        assert!(err.contains("ctx"));
    }

    #[test]
    fn rejects_relative_token_file() {
        let mut kc = base_valid_kc();
        kc.auth_infos[0].auth_info.as_mut().unwrap().token_file = Some("token".to_string());
        let err = validate_no_relative_paths(&kc).expect_err("relative tokenFile must be rejected");
        assert!(err.contains("tokenFile"));
        assert!(err.contains("ctx"));
    }

    #[test]
    fn accepts_absolute_paths() {
        let mut kc = base_valid_kc();
        kc.clusters[0].cluster.as_mut().unwrap().certificate_authority = Some("/abs/ca.pem".to_string());
        let auth = kc.auth_infos[0].auth_info.as_mut().unwrap();
        auth.client_certificate = Some("/abs/user.crt".to_string());
        auth.client_key = Some("/abs/user.key".to_string());
        auth.token_file = Some("/abs/token".to_string());
        assert!(validate_no_relative_paths(&kc).is_ok());
    }

    #[test]
    fn accepts_inline_data_fields() {
        let mut kc = base_valid_kc();
        // Inline *-data fields, no plain path fields set at all — nothing to reject.
        kc.clusters[0].cluster.as_mut().unwrap().certificate_authority_data = Some("aGVsbG8=".to_string());
        kc.auth_infos[0].auth_info.as_mut().unwrap().client_certificate_data = Some("aGVsbG8=".to_string());
        assert!(validate_no_relative_paths(&kc).is_ok());
    }

    // ─── B0: parse fixtures (v2.4.2 kube bump guard) ─────────────────────────
    //
    // Real YAML on disk, read through `Kubeconfig::read_from` exactly as the app does for the
    // default file and for every registry entry. They assert the values the app reads (names,
    // server, proxy-url, exec command/args, remapped paths), not kube's struct layout, so they
    // must pass unchanged on kube 0.95 and after the move to serde-saphyr. No credentials, no
    // user:password URLs: the token is a placeholder and every URL is `.test` or loopback.
    // Exec commands are bare names on purpose: kube 5.3's `read_from` makes a command that
    // contains a path separator absolute, so a path-like command would change at the bump.

    /// The "default kubeconfig": EKS, GKE and AKS exec plugins, a token user, a proxied cluster,
    /// and a SOCKS5 one. No file paths, so a pasted copy is valid too.
    const DEFAULT_YAML: &str = r#"
apiVersion: v1
kind: Config
current-context: eks
clusters:
- name: eks-cluster
  cluster:
    server: https://eks.example.test
    certificate-authority-data: aGVsbG8=
- name: gke-cluster
  cluster:
    server: https://gke.example.test
    certificate-authority-data: aGVsbG8=
- name: aks-cluster
  cluster:
    server: https://aks.example.test:443
    certificate-authority-data: aGVsbG8=
    proxy-url: http://proxy.example.test:3128
- name: socks-cluster
  cluster:
    server: https://socks.example.test
    insecure-skip-tls-verify: true
    proxy-url: socks5://127.0.0.1:1080
users:
- name: eks-user
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: aws
      args: [eks, get-token, --cluster-name, demo]
      env:
      - name: AWS_PROFILE
        value: demo
      interactiveMode: IfAvailable
- name: gke-user
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: gke-gcloud-auth-plugin
      installHint: Install gke-gcloud-auth-plugin for use with kubectl
      provideClusterInfo: true
- name: aks-user
  user:
    exec:
      apiVersion: client.authentication.k8s.io/v1beta1
      command: kubelogin
      args: [get-token, --login, azurecli, --server-id, 00000000-0000-0000-0000-000000000000]
- name: token-user
  user:
    token: placeholder-token
contexts:
- name: eks
  context: {cluster: eks-cluster, user: eks-user, namespace: apps}
- name: gke
  context: {cluster: gke-cluster, user: gke-user}
- name: aks
  context: {cluster: aks-cluster, user: aks-user}
- name: token
  context: {cluster: socks-cluster, user: token-user}
"#;

    /// A registered file in a sub directory, with relative certificate, key and token paths.
    const RELATIVE_YAML: &str = r#"
apiVersion: v1
kind: Config
clusters:
- name: rel-cluster
  cluster:
    server: https://rel.example.test
    certificate-authority: certs/ca.pem
users:
- name: rel-user
  user:
    client-certificate: certs/user.crt
    client-key: certs/user.key
- name: rel-token-user
  user:
    tokenFile: certs/token
contexts:
- name: rel
  context: {cluster: rel-cluster, user: rel-user}
- name: rel-token
  context: {cluster: rel-cluster, user: rel-token-user}
"#;

    /// A second registered file that reuses the default file's context, cluster and user names.
    const SHADOW_YAML: &str = r#"
apiVersion: v1
kind: Config
current-context: extra
clusters:
- name: eks-cluster
  cluster:
    server: https://shadow.example.test
users:
- name: eks-user
  user:
    token: shadow-placeholder
contexts:
- name: eks
  context: {cluster: eks-cluster, user: eks-user}
- name: extra
  context: {cluster: eks-cluster, user: eks-user}
"#;

    /// The one place a test reads `Context.user`: kube 5.x makes it an `Option<String>`, so the
    /// bump changes this line only (e.g. `c.user.as_deref().unwrap_or_default()`).
    fn user_of(c: &Context) -> &str {
        c.user.as_deref().unwrap_or_default()
    }

    fn write_fixture(dir: &Path, rel: &str, yaml: &str) -> String {
        let path = dir.join(rel);
        std::fs::create_dir_all(path.parent().expect("fixture has a parent")).expect("create fixture dir");
        std::fs::write(&path, yaml).expect("write fixture");
        path.to_string_lossy().to_string()
    }

    fn auth<'a>(kc: &'a Kubeconfig, name: &str) -> &'a AuthInfo {
        kc.auth_infos
            .iter()
            .find(|a| a.name == name)
            .and_then(|a| a.auth_info.as_ref())
            .unwrap_or_else(|| panic!("user {name} with a body"))
    }

    fn cluster<'a>(kc: &'a Kubeconfig, name: &str) -> &'a Cluster {
        kc.clusters
            .iter()
            .find(|c| c.name == name)
            .and_then(|c| c.cluster.as_ref())
            .unwrap_or_else(|| panic!("cluster {name} with a body"))
    }

    fn context_names(kc: &Kubeconfig) -> Vec<&str> {
        kc.contexts.iter().map(|c| c.name.as_str()).collect()
    }

    #[test]
    fn default_file_lists_contexts_clusters_and_users() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let kc = Kubeconfig::read_from(write_fixture(dir.path(), "config", DEFAULT_YAML)).expect("parse");

        assert_eq!(context_names(&kc), ["eks", "gke", "aks", "token"]);
        let clusters: Vec<_> = kc.clusters.iter().map(|c| c.name.as_str()).collect();
        assert_eq!(clusters, ["eks-cluster", "gke-cluster", "aks-cluster", "socks-cluster"]);
        let users: Vec<_> = kc.auth_infos.iter().map(|a| a.name.as_str()).collect();
        assert_eq!(users, ["eks-user", "gke-user", "aks-user", "token-user"]);
        assert_eq!(kc.current_context.as_deref(), Some("eks"));

        let eks = kc.contexts[0].context.as_ref().expect("context body");
        assert_eq!((eks.cluster.as_str(), user_of(eks), eks.namespace.as_deref()), ("eks-cluster", "eks-user", Some("apps")));
        assert_eq!(cluster(&kc, "gke-cluster").server.as_deref(), Some("https://gke.example.test"));
        assert_eq!(cluster(&kc, "socks-cluster").insecure_skip_tls_verify, Some(true));
    }

    #[test]
    fn exec_plugins_keep_command_and_args() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let kc = Kubeconfig::read_from(write_fixture(dir.path(), "config", DEFAULT_YAML)).expect("parse");

        let eks = auth(&kc, "eks-user").exec.as_ref().expect("aws exec");
        assert_eq!(eks.command.as_deref(), Some("aws"));
        assert_eq!(eks.args.as_deref(), Some(&["eks", "get-token", "--cluster-name", "demo"].map(String::from)[..]));

        let gke = auth(&kc, "gke-user").exec.as_ref().expect("gke exec");
        assert_eq!(gke.command.as_deref(), Some("gke-gcloud-auth-plugin"));
        assert_eq!(gke.args, None);
        assert!(gke.provide_cluster_info);

        let aks = auth(&kc, "aks-user").exec.as_ref().expect("kubelogin exec");
        assert_eq!(aks.command.as_deref(), Some("kubelogin"));
        let args = aks.args.as_deref().expect("kubelogin args");
        assert_eq!(&args[..3], ["get-token", "--login", "azurecli"]);
        assert_eq!(args.len(), 5);
    }

    #[test]
    fn token_user_has_a_token_and_no_exec() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let kc = Kubeconfig::read_from(write_fixture(dir.path(), "config", DEFAULT_YAML)).expect("parse");
        let token_user = auth(&kc, "token-user");
        assert!(token_user.token.is_some());
        assert!(token_user.exec.is_none());
        assert!(auth(&kc, "eks-user").token.is_none());
    }

    #[test]
    fn proxy_url_is_read_per_cluster_through_its_context() {
        use crate::commands::context::proxy_url_for_context;
        let dir = tempfile::TempDir::new().expect("tempdir");
        let kc = Kubeconfig::read_from(write_fixture(dir.path(), "config", DEFAULT_YAML)).expect("parse");

        assert_eq!(proxy_url_for_context(&kc, "aks").as_deref(), Some("http://proxy.example.test:3128"));
        assert_eq!(proxy_url_for_context(&kc, "token").as_deref(), Some("socks5://127.0.0.1:1080"));
        assert_eq!(proxy_url_for_context(&kc, "eks"), None);
        assert_eq!(proxy_url_for_context(&kc, "missing"), None);
    }

    #[test]
    fn read_from_makes_relative_paths_absolute_against_the_files_directory() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let sub = dir.path().join("sub");
        let kc = Kubeconfig::read_from(write_fixture(dir.path(), "sub/rel.yaml", RELATIVE_YAML)).expect("parse");

        let ca = cluster(&kc, "rel-cluster").certificate_authority.as_deref().expect("ca path");
        assert_eq!(Path::new(ca), sub.join("certs").join("ca.pem"));
        let user = auth(&kc, "rel-user");
        assert_eq!(Path::new(user.client_certificate.as_deref().expect("cert")), sub.join("certs").join("user.crt"));
        assert_eq!(Path::new(user.client_key.as_deref().expect("key")), sub.join("certs").join("user.key"));
        let token_file = auth(&kc, "rel-token-user").token_file.as_deref().expect("tokenFile");
        assert_eq!(Path::new(token_file), sub.join("certs").join("token"));
        for p in [ca, token_file] {
            assert!(Path::new(p).is_absolute(), "{p}");
        }
    }

    /// The pasted-YAML path has no directory to resolve against, so it takes the raw text: the
    /// relative fixture is refused (naming the field and context), the path-free one is accepted.
    #[test]
    fn pasted_yaml_refuses_relative_paths_and_accepts_the_default_fixture() {
        let err = parse_and_validate_pasted_yaml(RELATIVE_YAML).expect_err("relative paths must be refused");
        assert!(err.contains("certificate-authority") && err.contains("'rel'"), "{err}");

        let kc = parse_and_validate_pasted_yaml(DEFAULT_YAML).expect("paths-free fixture is valid");
        assert_eq!(context_names(&kc), ["eks", "gke", "aks", "token"]);
        let aws = auth(&kc, "eks-user").exec.as_ref().and_then(|e| e.command.as_deref());
        assert_eq!(aws, Some("aws"));
        assert_eq!(cluster(&kc, "aks-cluster").proxy_url.as_deref(), Some("http://proxy.example.test:3128"));
    }

    /// The list the app shows: default file first, then each enabled registry entry in order,
    /// first-wins-by-name, an unreadable entry skipped, and provenance in the same order.
    #[test]
    fn merged_list_is_default_then_registry_in_order() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        let default = write_fixture(dir.path(), "config", DEFAULT_YAML);
        let rel = write_fixture(dir.path(), "sub/rel.yaml", RELATIVE_YAML);
        let shadow = write_fixture(dir.path(), "shadow.yaml", SHADOW_YAML);
        let missing = dir.path().join("gone.yaml").to_string_lossy().to_string();

        let groups = read_registered(vec![rel.clone(), missing, shadow.clone()]);
        let sources: Vec<_> = groups.iter().map(|(p, _)| p.as_str()).collect();
        assert_eq!(sources, [rel.as_str(), shadow.as_str()], "the unreadable entry is dropped");

        let base = Kubeconfig::read_from(&default).expect("default");
        let merged = merge_in_order(base, groups.into_iter().map(|(_, kc)| kc));

        assert_eq!(context_names(&merged), ["eks", "gke", "aks", "token", "rel", "rel-token", "extra"]);
        assert_eq!(merged.current_context.as_deref(), Some("eks"), "the default's current-context wins");

        // `eks` is defined in the default and the shadow file: the default's cluster and user win.
        let eks = merged.contexts.iter().find(|c| c.name == "eks").and_then(|c| c.context.as_ref()).expect("eks");
        assert_eq!((eks.cluster.as_str(), user_of(eks)), ("eks-cluster", "eks-user"));
        assert_eq!(cluster(&merged, "eks-cluster").server.as_deref(), Some("https://eks.example.test"));
        assert!(auth(&merged, "eks-user").exec.is_some() && auth(&merged, "eks-user").token.is_none());

        // The registered file's relative paths were remapped before the merge.
        let ca = cluster(&merged, "rel-cluster").certificate_authority.as_deref().expect("ca");
        assert!(Path::new(ca).is_absolute(), "{ca}");

        // Per-file entries as `list_kubeconfigs` builds them.
        let entry = build_entry(rel, true, false);
        assert_eq!((entry.source.as_str(), entry.error.as_deref()), ("registered", None));
        assert_eq!(entry.contexts, ["rel", "rel-token"]);
        let broken = build_entry(dir.path().join("gone.yaml").to_string_lossy().to_string(), true, false);
        assert!(broken.contexts.is_empty());
        assert!(broken.error.as_deref().is_some_and(|e| e.starts_with("Failed to read kubeconfig")));
    }

    #[test]
    fn merge_skips_a_file_whose_kind_conflicts() {
        let base = Kubeconfig::from_yaml("kind: Config\ncontexts:\n- name: a\n  context: {cluster: c, user: u}\n").expect("base");
        let clash = Kubeconfig::from_yaml("kind: Other\ncontexts:\n- name: b\n  context: {cluster: c, user: u}\n").expect("clash");
        let ok = Kubeconfig::from_yaml("kind: Config\ncontexts:\n- name: c\n  context: {cluster: c, user: u}\n").expect("ok");
        let merged = merge_in_order(base, [clash, ok]);
        assert_eq!(context_names(&merged), ["a", "c"]);
    }

    // ─── B5b: UTF-16 guard ───────────────────────────────────────────────────

    fn write_bytes(dir: &Path, name: &str, bytes: &[u8]) -> String {
        let path = dir.join(name);
        std::fs::write(&path, bytes).expect("write fixture");
        path.to_string_lossy().to_string()
    }

    /// kube 5.3 panics on a UTF-16 BOM followed by an odd number of bytes. The guard turns that
    /// into an `Err` on every read path the app uses, for both byte orders.
    #[test]
    fn utf16_bom_with_odd_length_is_an_error_not_a_panic() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        for (name, bytes) in [("le.yaml", [0xFF, 0xFE, 0x41]), ("be.yaml", [0xFE, 0xFF, 0x41])] {
            let path = write_bytes(dir.path(), name, &bytes);
            let err = read_kubeconfig_from(&path).expect_err("odd-length UTF-16 must be refused");
            assert!(err.to_string().contains(UTF16_ERROR) && err.contains(&path), "{err}");
            // The registry listing and the add command show the same text.
            let entry = build_entry(path.clone(), true, false);
            assert!(entry.error.as_deref().is_some_and(|e| e.contains(UTF16_ERROR)), "{:?}", entry.error);
            assert!(read_registered(vec![path]).is_empty());
        }
    }

    #[test]
    fn utf16_guard_leaves_other_files_to_the_reader() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        // Even length after the BOM: the guard passes and kube decodes it (here to a non-config text).
        let even = write_bytes(dir.path(), "even.yaml", &[0xFF, 0xFE, 0x41, 0x00]);
        let err = read_kubeconfig_from(&even).expect_err("`A` is not a kubeconfig");
        assert!(!err.to_string().contains(UTF16_ERROR), "{err}");
        // A real UTF-16LE kubeconfig with a BOM is read (kube 5.x decodes it; 0.95 could not).
        let mut bytes = vec![0xFF, 0xFE];
        bytes.extend(DEFAULT_YAML.encode_utf16().flat_map(u16::to_le_bytes));
        let kc = read_kubeconfig_from(write_bytes(dir.path(), "real.yaml", &bytes)).expect("UTF-16LE kubeconfig");
        assert_eq!(context_names(&kc), ["eks", "gke", "aks", "token"]);
        // A missing file and a one-byte file are the reader's errors, not the guard's.
        assert!(guard_utf16(&dir.path().join("missing.yaml")).is_ok());
        assert!(guard_utf16(Path::new(&write_bytes(dir.path(), "one.yaml", &[0xFF]))).is_ok());
    }

    #[test]
    fn default_read_paths_follow_kubeconfig_then_home() {
        let a = PathBuf::from("a-config");
        let b = PathBuf::from("b-config");
        let joined = std::env::join_paths([&a, &b]).expect("join");
        assert_eq!(default_read_paths(Some(joined)), [a, b]);
        let fallback = default_read_paths(None);
        assert!(fallback.iter().all(|p| p.ends_with(Path::new(".kube").join("config"))), "{fallback:?}");
        assert_eq!(default_read_paths(Some(std::ffi::OsString::new())), fallback, "an empty $KUBECONFIG falls through");
    }

    // ─── M1: no secret in a kubeconfig parse error ───────────────────────────

    const TOKEN: &str = "sekret-token-0123";
    const PASSWORD: &str = "pw9-placeholder";

    /// Two kubeconfigs with a secret just above an invalid line (a token; proxy userinfo built at
    /// runtime). serde-saphyr prints the lines around the error under `{}`, so the raw error of each
    /// holds its secret (the second element).
    fn broken_kubeconfigs() -> [(String, &'static str); 2] {
        let proxy = ["http", "://", "zed", ":", PASSWORD, "@", "px9:3128"].concat();
        [
            (format!("users:\n- name: u\n  user:\n    token: {TOKEN}\n    exec: [\n"), TOKEN),
            (format!("clusters:\n- name: c\n  cluster:\n    proxy-url: {proxy}\n    server: [\n"), PASSWORD),
        ]
    }

    fn assert_clean(what: &str, text: &str) {
        for secret in [TOKEN, PASSWORD, "zed"] {
            assert!(!text.contains(secret), "{what} leaks {secret}: {text}");
        }
        assert!(!text.contains('\n'), "{what} keeps the multi-line snippet: {text}");
    }

    #[test]
    fn parse_errors_from_a_file_carry_no_snippet() {
        let dir = tempfile::TempDir::new().expect("tempdir");
        for (i, (yaml, secret)) in broken_kubeconfigs().iter().enumerate() {
            let path = write_bytes(dir.path(), &format!("broken{i}.yaml"), yaml.as_bytes());

            // The raw kube error does hold the secret: this is what the wrappers must not pass on.
            let raw = Kubeconfig::read_from(&path).expect_err("invalid").to_string();
            assert!(raw.contains(secret), "serde-saphyr no longer prints a snippet? {raw}");

            let err = read_kubeconfig_from(&path).expect_err("invalid");
            assert_clean("read_kubeconfig_from", &err);
            assert!(err.starts_with("failed to parse kubeconfig YAML"), "{err}");
            let entry = build_entry(path.clone(), true, false);
            assert_clean("build_entry", entry.error.as_deref().expect("error"));
            assert!(entry.error.as_deref().is_some_and(|e| e.starts_with("Failed to read kubeconfig: ")));
            assert!(read_registered(vec![path]).is_empty());
        }
    }

    #[test]
    fn pasted_yaml_errors_carry_no_snippet_and_no_quoted_value() {
        for (yaml, _) in broken_kubeconfigs() {
            let err = parse_and_validate_pasted_yaml(&yaml).expect_err("invalid");
            assert_clean("pasted yaml", &err);
        }
        // A type error quotes the offending value: here a secret pasted into the wrong field.
        let wrong = format!("users:\n- name: u\n  user:\n    exec: {TOKEN}\n");
        let err = parse_and_validate_pasted_yaml(&wrong).expect_err("exec must be a mapping");
        assert!(err.contains("invalid type"), "{err}");
        assert_clean("pasted yaml (quoted value)", &err);
    }
}
