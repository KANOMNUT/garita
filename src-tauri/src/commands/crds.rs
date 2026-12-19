use k8s_openapi::apiextensions_apiserver::pkg::apis::apiextensions::v1::{
    CustomResourceDefinition as K8sCRD, CustomResourceDefinitionVersion,
};
use kube::{api::{ApiResource, DynamicObject, ListParams, Patch, PatchParams}, Api};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};

use super::argocd::operation_message_display;
use super::extras::ResourceCondition;
use super::pods::{self, is_dns1123_label, NeatYaml, ReplaceTarget, YamlSavePreview};
use super::resource_edit::{api_resource_for, require_namespace};
use super::utils::{age_from_timestamp, client_for_context, to_chrono};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CRD {
    pub name: String,
    pub group: String,
    pub kind: String,
    pub plural: String,
    pub scope: String,
    pub versions: String,
    pub established: bool,
    pub age: String,
    /// The version Garita reads and writes this CRD's objects at: the storage version when it is
    /// served, else the first served version; "" when none is served.
    pub read_version: String,
}

/// The version Garita reads and writes a CRD's objects at (`CRD.read_version`). The storage version
/// never needs a conversion, so it wins when it is served; otherwise the first served version.
fn read_version(versions: &[CustomResourceDefinitionVersion]) -> String {
    versions
        .iter()
        .find(|v| v.storage && v.served)
        .or_else(|| versions.iter().find(|v| v.served))
        .map(|v| v.name.clone())
        .unwrap_or_default()
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CRDResource {
    pub name: String,
    pub namespace: String,
    pub age: String,
}

#[tauri::command]
pub async fn list_crds(context: String) -> Result<Vec<CRD>, String> {
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    let api: Api<K8sCRD> = Api::all(client);
    let list = api.list(&ListParams::default()).await
        .map_err(|e| format!("Failed to list CRDs: {}", e))?;
    Ok(list.items.into_iter().map(|crd| {
        let spec = &crd.spec;
        let group = spec.group.clone();
        let kind = spec.names.kind.clone();
        let plural = spec.names.plural.clone();
        let scope = spec.scope.clone();
        let versions = spec.versions.iter()
            .filter(|v| v.served)
            .map(|v| v.name.as_str())
            .collect::<Vec<_>>()
            .join(", ");
        let read_version = read_version(&spec.versions);
        let established = crd.status.as_ref()
            .and_then(|s| s.conditions.as_ref())
            .map(|cs| cs.iter().any(|c| c.type_ == "Established" && c.status == "True"))
            .unwrap_or(false);
        CRD {
            name: crd.metadata.name.unwrap_or_default(),
            group,
            kind,
            plural,
            scope,
            versions,
            established,
            age: age_from_timestamp(crd.metadata.creation_timestamp.as_ref().map(|t| &t.0)),
            read_version,
        }
    }).collect())
}

/// Decide which namespace (if any) a CRD-instance list should be scoped to.
/// Pulled out as a pure function so the fix — `namespace: Option<String>`, not a bare
/// `String` (a bare bool/String errors "missing required key" when the caller omits it,
/// per CLAUDE.md) — is unit-testable without a live `Client`. See
/// docs/plan-kubeconfig-and-parity.md §4.5: both branches of this decision were
/// previously identical, silently ignoring the namespace picker for namespaced CRDs.
fn crd_list_namespace<'a>(namespace: &'a Option<String>, scope: &str) -> Option<&'a str> {
    match namespace {
        Some(ns) if scope == "Namespaced" && ns != "all" && !ns.is_empty() => Some(ns.as_str()),
        _ => None,
    }
}

#[tauri::command]
pub async fn list_crd_resources(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: Option<String>,
) -> Result<Vec<CRDResource>, String> {
    // The same path checks as `cr_request`, before connecting: kube-core does not encode these.
    let ns = crd_list_namespace(&namespace, &scope);
    for (field, value, ok) in [
        ("API group", group.as_str(), is_api_group(&group)),
        ("version", version.as_str(), is_dns1123_label(&version)),
        ("plural", plural.as_str(), is_dns1123_label(&plural)),
        ("namespace", ns.unwrap_or_default(), ns.is_none_or(is_dns1123_label)),
    ] {
        if !ok {
            return Err(format!("Failed to list CRD resources: invalid {} '{}'", field, value));
        }
    }
    let ar = api_resource_for(&group, &version, &kind, &plural);
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;

    let items = match ns {
        Some(ns) => Api::<DynamicObject>::namespaced_with(client, ns, &ar),
        None => Api::<DynamicObject>::all_with(client, &ar),
    };

    let list = items.list(&ListParams::default()).await
        .map_err(|e| format!("Failed to list CRD resources: {}", e))?;

    Ok(list.items.into_iter().map(|item| CRDResource {
        name: item.metadata.name.unwrap_or_default(),
        namespace: item.metadata.namespace.unwrap_or_default(),
        age: age_from_timestamp(item.metadata.creation_timestamp.as_ref().map(|t| &t.0)),
    }).collect())
}

// ─── Custom resource objects (v2.4.1) ────────────────────────────────────────
//
// These commands take the CRD's group, version, kind, plural and scope flat, like
// `list_crd_resources`. The scope comes from the CRD, never from the namespace value. Every one
// calls `cr_request` before it connects.

/// One entry of `metadata.ownerReferences`.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq)]
pub struct CustomResourceOwner {
    pub kind: String,
    pub name: String,
    /// `controller: true` on the reference; absent reads false.
    pub controller: bool,
}

/// Allowlisted, bounded configuration fields for a supported mesh resource. This is not the object's
/// spec: only the labels and values selected by `mesh_configuration_summary` cross the IPC boundary.
#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CustomResourceSummaryField {
    pub label: String,
    pub values: Vec<String>,
}

#[derive(Serialize, Deserialize, Debug, Clone, PartialEq, Eq)]
pub struct CustomResourceConfigurationSummary {
    pub fields: Vec<CustomResourceSummaryField>,
}

/// Display shape of one custom resource object (the panel's Overview and Summary). Built by `cr_detail`.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct CustomResourceDetail {
    pub name: String,
    /// "" for a cluster-scoped object.
    pub namespace: String,
    /// The object's own `apiVersion` (the version it was read at); the request's when absent.
    pub api_version: String,
    /// The object's own `kind`; the request's when absent.
    pub kind: String,
    /// `age_from_timestamp(metadata.creationTimestamp)`.
    pub age: String,
    /// `metadata.creationTimestamp` as RFC 3339; "" when absent.
    pub created: String,
    /// `metadata.deletionTimestamp` as RFC 3339 while the object is being deleted.
    pub deletion_timestamp: Option<String>,
    pub generation: Option<i64>,
    /// `status.observedGeneration` when it is an integer.
    pub observed_generation: Option<i64>,
    /// `status.phase`, else `status.state`, when it is a string; "" otherwise.
    pub phase: String,
    /// `cr_conditions(status)`.
    pub conditions: Vec<ResourceCondition>,
    /// Sorted by key.
    pub labels: BTreeMap<String, String>,
    /// Sorted by key. Values verbatim (a custom resource is not a Secret; `cr_request` keeps core kinds out).
    pub annotations: BTreeMap<String, String>,
    pub owners: Vec<CustomResourceOwner>,
    /// `metadata.finalizers`, in order.
    pub finalizers: Vec<String>,
    /// Allowlisted configuration for supported mesh kinds and API versions; never the raw spec.
    #[serde(default)]
    pub configuration_summary: Option<CustomResourceConfigurationSummary>,
}

const SUMMARY_ITEM_LIMIT: usize = 8;
const SUMMARY_TEXT_LIMIT: usize = 160;
const SUMMARY_ROUTE_SCAN_LIMIT: usize = 64;

/// One displayed value: control characters and the invisible characters that can reorder or hide text
/// (zero-width, bidi) are dropped, and the rest is cut at `SUMMARY_TEXT_LIMIT`.
fn bounded_summary_text(raw: &str) -> Option<String> {
    let hidden = |c: char| {
        c.is_control() || matches!(c, '\u{200B}'..='\u{200F}' | '\u{202A}'..='\u{202E}' | '\u{2060}'..='\u{2069}' | '\u{FEFF}')
    };
    let mut chars = raw.chars().filter(|c| !hidden(*c));
    let mut shown: String = chars.by_ref().take(SUMMARY_TEXT_LIMIT).collect();
    if shown.trim().is_empty() {
        return None;
    }
    if chars.next().is_some() {
        shown.push('…');
    }
    Some(shown)
}

fn summary_scalar(value: Option<&serde_json::Value>) -> Option<String> {
    value.and_then(serde_json::Value::as_str).and_then(bounded_summary_text)
}

/// `when_empty` says what an absent value means. "Not configured" is right only where absence has no effect of its own.
fn summary_field(label: &str, mut values: Vec<String>, when_empty: &str) -> CustomResourceSummaryField {
    if values.is_empty() {
        values.push(when_empty.to_string());
    }
    CustomResourceSummaryField { label: label.to_string(), values }
}

const NOT_CONFIGURED: &str = "Not configured";
/// Istio: a policy without a selector or targets.
const ALL_WORKLOADS: &str = "All workloads in the namespace (the whole mesh if this is the root namespace)";

/// The first `SUMMARY_ITEM_LIMIT` items through `show` (index, item), then "+n more". Empty for an absent or empty list.
fn summary_list(
    value: Option<&serde_json::Value>,
    show: impl Fn(usize, &serde_json::Value) -> Option<String>,
) -> Vec<String> {
    let Some(items) = value.and_then(serde_json::Value::as_array) else { return Vec::new() };
    let mut values: Vec<String> =
        items.iter().take(SUMMARY_ITEM_LIMIT).enumerate().filter_map(|(i, item)| show(i, item)).collect();
    if items.len() > SUMMARY_ITEM_LIMIT {
        values.push(format!("+{} more", items.len() - SUMMARY_ITEM_LIMIT));
    }
    values
}

/// `summary_list` for an object's entries.
fn summary_entries(
    value: Option<&serde_json::Value>,
    show: impl Fn(String, &serde_json::Value) -> String,
) -> Vec<String> {
    let Some(entries) = value.and_then(serde_json::Value::as_object) else { return Vec::new() };
    let mut values: Vec<String> = entries
        .iter()
        .take(SUMMARY_ITEM_LIMIT)
        .filter_map(|(key, value)| bounded_summary_text(key).map(|key| show(key, value)))
        .collect();
    if entries.len() > SUMMARY_ITEM_LIMIT {
        values.push(format!("+{} more", entries.len() - SUMMARY_ITEM_LIMIT));
    }
    values
}

fn summary_strings(value: Option<&serde_json::Value>) -> Vec<String> {
    summary_list(value, |_, item| item.as_str().and_then(bounded_summary_text))
}

/// `key=value` per label. An empty value is legal and stays: dropping it would make a selector look wider than it is.
fn summary_labels(value: Option<&serde_json::Value>) -> Vec<String> {
    summary_entries(value, |key, value| format!("{}={}", key, summary_scalar(Some(value)).unwrap_or_default()))
}

fn summary_array_len(value: Option<&serde_json::Value>) -> usize {
    value.and_then(serde_json::Value::as_array).map_or(0, Vec::len)
}

/// `[namespace/]name` of a reference.
fn summary_ref_name(reference: &serde_json::Value) -> Option<String> {
    let name = summary_scalar(reference.get("name"))?;
    Some(match summary_scalar(reference.get("namespace")) {
        Some(namespace) => format!("{}/{}", namespace, name),
        None => name,
    })
}

fn summary_weight(target: &serde_json::Value) -> String {
    target.get("weight").and_then(serde_json::Value::as_i64)
        .map_or_else(|| "weight not set".to_string(), |weight| format!("configured weight {}", weight))
}

/// Where the routes of one list (http, tls or tcp) send traffic: destinations, a delegate, a redirect or a direct
/// response. Appends to `output`, which the caller shares between the three lists.
fn route_destination_summaries(spec: &serde_json::Value, route_type: &str, output: &mut Vec<String>) {
    use serde_json::Value;
    if output.len() > SUMMARY_ITEM_LIMIT {
        return; // an earlier list already said that something is omitted
    }
    let Some(routes) = spec.get(route_type).and_then(Value::as_array) else { return };
    for (number, route) in routes.iter().take(SUMMARY_ROUTE_SCAN_LIMIT).enumerate() {
        let part = |key: &str| route.get(key).filter(|value| !value.is_null());
        let targets: Vec<String> = if summary_array_len(part("route")) > 0 {
            part("route").and_then(Value::as_array).into_iter().flatten()
                .take(SUMMARY_ITEM_LIMIT + 1)
                .filter_map(|destination| {
                    let target = destination.get("destination")?;
                    let host = summary_scalar(target.get("host"))?;
                    let subset = summary_scalar(target.get("subset")).map(|s| format!("subset {}, ", s)).unwrap_or_default();
                    Some(format!("{} ({}{})", host, subset, summary_weight(destination)))
                })
                .collect()
        } else if let Some(delegate) = part("delegate") {
            vec![format!("delegate VirtualService {}", summary_ref_name(delegate).unwrap_or_default())]
        } else if part("redirect").is_some() {
            vec!["redirect".to_string()]
        } else if part("directResponse").is_some() {
            vec!["direct response".to_string()]
        } else {
            Vec::new()
        };
        for target in targets {
            if output.len() >= SUMMARY_ITEM_LIMIT {
                output.push("Additional destinations omitted".to_string());
                return;
            }
            output.push(format!("{} route {} → {}", route_type.to_uppercase(), number + 1, target));
        }
    }
    if routes.len() > SUMMARY_ROUTE_SCAN_LIMIT {
        output.push("Additional routes omitted".to_string());
    }
}

fn istio_gateway_server_summary(index: usize, server: &serde_json::Value) -> Option<String> {
    let port = server.get("port");
    let port_text = [
        summary_scalar(port.and_then(|p| p.get("name"))),
        port.and_then(|p| p.get("number")).and_then(serde_json::Value::as_u64).map(|n| n.to_string()),
        summary_scalar(port.and_then(|p| p.get("protocol"))),
    ].into_iter().flatten().collect::<Vec<_>>().join(" / ");
    let hosts = summary_strings(server.get("hosts")).join(", ");
    let detail = [port_text, hosts].into_iter().filter(|part| !part.is_empty()).collect::<Vec<_>>().join(" · ");
    Some(if detail.is_empty() { format!("Server {}", index + 1) } else { format!("Server {}: {}", index + 1, detail) })
}

fn gateway_api_listener_summary(index: usize, listener: &serde_json::Value) -> Option<String> {
    let text = |key: &str| summary_scalar(listener.get(key));
    let name = text("name").unwrap_or_else(|| format!("Listener {}", index + 1));
    let port = listener.get("port").and_then(serde_json::Value::as_u64).map_or_else(|| "port not set".to_string(), |n| n.to_string());
    let protocol = text("protocol").unwrap_or_else(|| "protocol not set".to_string());
    let hostname = text("hostname").unwrap_or_else(|| "hostname not set".to_string());
    Some(format!("{}: {} / {} · {}", name, port, protocol, hostname))
}

/// `[namespace/]Kind/name` of one reference: a route's `parentRefs`, an Istio policy's `targetRefs`.
fn object_ref_summary(_: usize, reference: &serde_json::Value) -> Option<String> {
    let name = summary_scalar(reference.get("name"))?;
    let kind = summary_scalar(reference.get("kind")).unwrap_or_else(|| "Gateway".to_string());
    let namespace = summary_scalar(reference.get("namespace")).map(|ns| format!("{}/", ns)).unwrap_or_default();
    let section = summary_scalar(reference.get("sectionName")).map(|s| format!(" section {}", s)).unwrap_or_default();
    let port = reference.get("port").and_then(serde_json::Value::as_u64).map(|p| format!(" port {}", p)).unwrap_or_default();
    Some(format!("{}{}/{}{}{}", namespace, kind, name, section, port))
}

fn gateway_backend_summaries(spec: &serde_json::Value) -> Vec<String> {
    use serde_json::Value;
    let Some(rules) = spec.get("rules").and_then(Value::as_array) else { return Vec::new() };
    let mut values = Vec::new();
    for (rule_number, rule) in rules.iter().take(SUMMARY_ROUTE_SCAN_LIMIT).enumerate() {
        let list = |key: &str| rule.get(key).and_then(Value::as_array).map(Vec::as_slice).unwrap_or_default();
        let redirects = || list("filters").iter().any(|f| f.get("type").and_then(Value::as_str) == Some("RequestRedirect"));
        let targets: Vec<String> = if list("backendRefs").is_empty() && redirects() {
            vec!["redirect".to_string()]
        } else {
            list("backendRefs").iter().take(SUMMARY_ITEM_LIMIT + 1).filter_map(|backend| {
                let name = summary_scalar(backend.get("name"))?;
                let kind = summary_scalar(backend.get("kind")).unwrap_or_else(|| "Service".to_string());
                let namespace = summary_scalar(backend.get("namespace")).map(|ns| format!("{}/", ns)).unwrap_or_default();
                Some(format!("{}{}/{} ({})", namespace, kind, name, summary_weight(backend)))
            }).collect()
        };
        for target in targets {
            if values.len() >= SUMMARY_ITEM_LIMIT {
                values.push("Additional backends omitted".to_string());
                return values;
            }
            values.push(format!("Rule {} → {}", rule_number + 1, target));
        }
    }
    if rules.len() > SUMMARY_ROUTE_SCAN_LIMIT {
        values.push("Additional rules omitted".to_string());
    }
    values
}

/// The rule count of an AuthorizationPolicy, with the two cases where the bare number misleads: no rule at all (an
/// ALLOW policy then allows nothing, any other never matches), and a rule without conditions (it matches every request).
fn authorization_rules_summary(spec: &serde_json::Value) -> String {
    let rules = spec.get("rules").and_then(serde_json::Value::as_array).map(Vec::as_slice).unwrap_or_default();
    let allow = spec.get("action").and_then(serde_json::Value::as_str).is_none_or(|action| action == "ALLOW");
    let unconditional = |rule: &serde_json::Value| ["from", "to", "when"].iter().all(|key| summary_array_len(rule.get(*key)) == 0);
    if rules.is_empty() {
        format!("0 ({})", if allow { "allows nothing" } else { "never matches" })
    } else if rules.iter().any(unconditional) {
        format!("{} (one matches every request)", rules.len())
    } else {
        rules.len().to_string()
    }
}

fn mesh_configuration_summary(
    group: &str,
    version: &str,
    kind: &str,
    spec: &serde_json::Value,
) -> Option<CustomResourceConfigurationSummary> {
    use serde_json::Value;
    let one = |value: Option<String>| value.into_iter().collect::<Vec<_>>();
    let count = |key: &str| vec![summary_array_len(spec.get(key)).to_string()];
    let selector = || summary_field("Workload selector", summary_labels(spec.pointer("/selector/matchLabels")), ALL_WORKLOADS);
    let fields = match (group, version, kind) {
        ("networking.istio.io", "v1" | "v1beta1" | "v1alpha3", "VirtualService") => {
            let [http, tls, tcp] = ["http", "tls", "tcp"].map(|key| summary_array_len(spec.get(key)));
            let total = http.saturating_add(tls).saturating_add(tcp);
            let mut destinations = Vec::new();
            for route_type in ["http", "tls", "tcp"] {
                route_destination_summaries(spec, route_type, &mut destinations);
            }
            // No hosts = a delegate. Istio refuses gateways on it: the VirtualService that names it decides.
            let (no_hosts, no_gateways) = if summary_array_len(spec.get("hosts")) == 0 {
                ("None (a delegate VirtualService)", "Set by the VirtualService that delegates to this one")
            } else {
                (NOT_CONFIGURED, "mesh (default)")
            };
            vec![
                summary_field("Hosts", summary_strings(spec.get("hosts")), no_hosts),
                summary_field("Gateways", summary_strings(spec.get("gateways")), no_gateways),
                summary_field("Routes", vec![format!("HTTP {} · TLS {} · TCP {} ({} total)", http, tls, tcp, total)], NOT_CONFIGURED),
                summary_field("Destinations and weights", destinations, NOT_CONFIGURED),
            ]
        }
        ("networking.istio.io", "v1" | "v1beta1" | "v1alpha3", "DestinationRule") => {
            let policy = |key: &str| spec.get("trafficPolicy").and_then(|p| p.get(key)).filter(|value| !value.is_null());
            let load_balancer = policy("loadBalancer").map(|lb| {
                summary_scalar(lb.get("simple")).unwrap_or_else(|| {
                    if lb.get("consistentHash").is_some() { "Consistent hash" }
                    else if lb.get("localityLbSetting").is_some() { "Locality settings" }
                    else { "Configured" }.to_string()
                })
            });
            let policies: Vec<String> = [
                ("connectionPool", "Connection pool"),
                ("loadBalancer", "Load balancer"),
                ("outlierDetection", "Outlier detection"),
                ("tls", "TLS"),
                ("portLevelSettings", "Port-level settings"),
                ("tunnel", "Tunnel"),
                ("proxyProtocol", "Proxy protocol"),
                ("retryBudget", "Retry budget"),
            ].iter().filter_map(|(key, label)| {
                let value = policy(key)?;
                let tls_mode = if *key == "tls" { summary_scalar(value.get("mode")) } else { None };
                Some(tls_mode.map_or_else(|| label.to_string(), |mode| format!("{} ({})", label, mode)))
            }).collect();
            let subsets = summary_list(spec.get("subsets"), |_, subset| {
                let own = subset.get("trafficPolicy").is_some_and(|p| !p.is_null());
                summary_scalar(subset.get("name")).map(|name| if own { format!("{} (own traffic policy)", name) } else { name })
            });
            vec![
                summary_field("Hosts", one(summary_scalar(spec.get("host"))), NOT_CONFIGURED),
                summary_field("Subsets", subsets, NOT_CONFIGURED),
                summary_field("Load balancer", one(load_balancer), NOT_CONFIGURED),
                summary_field("Traffic policy fields", policies, NOT_CONFIGURED),
            ]
        }
        ("networking.istio.io", "v1" | "v1beta1" | "v1alpha3", "Gateway") => vec![
            summary_field("Selectors", summary_labels(spec.get("selector")), "All workloads"),
            summary_field("Servers", count("servers"), NOT_CONFIGURED),
            summary_field("Ports, protocols, and hosts", summary_list(spec.get("servers"), istio_gateway_server_summary), NOT_CONFIGURED),
        ],
        ("gateway.networking.k8s.io", "v1" | "v1beta1" | "v1alpha2", "Gateway") => vec![
            summary_field("Gateway class", one(summary_scalar(spec.get("gatewayClassName"))), NOT_CONFIGURED),
            summary_field("Listeners", count("listeners"), NOT_CONFIGURED),
            summary_field("Listener ports, protocols, and hosts", summary_list(spec.get("listeners"), gateway_api_listener_summary), NOT_CONFIGURED),
        ],
        ("gateway.networking.k8s.io", "v1" | "v1beta1" | "v1alpha2", "HTTPRoute") => vec![
            summary_field("Parent refs", summary_list(spec.get("parentRefs"), object_ref_summary), NOT_CONFIGURED),
            summary_field("Hostnames", summary_strings(spec.get("hostnames")), "Any hostname the parent accepts"),
            summary_field("Rules", count("rules"), NOT_CONFIGURED),
            summary_field("Backends and weights", gateway_backend_summaries(spec), NOT_CONFIGURED),
        ],
        ("security.istio.io", "v1" | "v1beta1" | "v1alpha1", "AuthorizationPolicy") => {
            let action = summary_scalar(spec.get("action")).map(|action| match summary_scalar(spec.pointer("/provider/name")) {
                Some(provider) => format!("{} (provider {})", action, provider),
                None => action,
            });
            // A policy sets a selector or target references, never both. `targetRef` is the older single form.
            let single = spec.get("targetRef").filter(|t| t.is_object()).map(|t| Value::Array(vec![t.clone()]));
            let targets = spec.get("targetRefs").filter(|t| summary_array_len(Some(*t)) > 0).or(single.as_ref());
            vec![
                summary_field("Action", one(action), "ALLOW (default)"),
                match targets {
                    Some(_) => summary_field("Targets", summary_list(targets, object_ref_summary), NOT_CONFIGURED),
                    None => selector(),
                },
                summary_field("Rules", vec![authorization_rules_summary(spec)], NOT_CONFIGURED),
            ]
        }
        ("security.istio.io", "v1" | "v1beta1" | "v1alpha1", "PeerAuthentication") => vec![
            selector(),
            summary_field("mTLS mode", one(summary_scalar(spec.pointer("/mtls/mode"))), "Default (inherit)"),
            summary_field("Port-level mTLS overrides", summary_entries(spec.get("portLevelMtls"), |port, value| {
                format!("{}: {}", port, summary_scalar(value.get("mode")).unwrap_or_else(|| "Default (inherit)".to_string()))
            }), "None"),
        ],
        _ => return None,
    };
    Some(CustomResourceConfigurationSummary { fields })
}

/// A CRD's API group: a DNS subdomain of at least two dot-separated DNS-1123 labels ("acme.io"),
/// at most 253 bytes. Never empty, never contains `/`.
fn is_api_group(group: &str) -> bool {
    group.len() <= 253
        && group.split('.').count() >= 2
        && group.split('.').all(is_dns1123_label)
}

/// A name that is safe as one URL path segment: 1 to 253 characters, not `.` or `..`, none of
/// `/ % ? #`, no control or whitespace character. Wider than a DNS name on purpose: the API server
/// owns the exact naming rules (an RBAC name may contain `:`), this only keeps the name inside its
/// segment.
fn is_path_segment_name(name: &str) -> bool {
    let len = name.chars().count();
    (1..=253).contains(&len)
        && name != "."
        && name != ".."
        && !name.chars().any(|c| matches!(c, '/' | '%' | '?' | '#') || c.is_control() || c.is_whitespace())
}

/// Validates a request before any network call. Returns the `ApiResource` and the namespace to use
/// (`Some(ns)` for a namespaced CRD, `None` for a cluster-scoped one, whose namespace is ignored).
/// Called first by every custom resource command, read or write: a CRD always has a group, and
/// without the empty-group refusal a webview-supplied `group: ""` with `plural: "secrets"` would
/// read, replace or delete a core Secret with no reveal, no masking and no Secret rules.
///
/// kube-core pastes group, version and plural into the request path unencoded (5.3 encodes namespace
/// and name), so for those three the format checks are the only barrier: a value that came from the
/// cluster (a CRD's group, version and plural, an object's namespace and name) always passes, and a
/// malformed or hostile webview call cannot steer the path (for example `group: "x/../../api"` to a
/// core Secret). `kind` never enters the URL and gets no format check.
///
/// Order: empty group; empty version, kind, plural or name; invalid group, version, plural, name;
/// scope; `require_namespace`; invalid namespace (namespaced only; a cluster-scoped request
/// ignores its namespace). `label` is `kind`, or "custom resource" when `kind` is empty. The
/// messages describe a bad request, not a failed read or write, so the write commands use them too.
pub(crate) fn cr_request<'a>(
    group: &str,
    version: &str,
    kind: &str,
    plural: &str,
    scope: &str,
    namespace: &'a str,
    name: &str,
) -> Result<(ApiResource, Option<&'a str>), String> {
    let label = if kind.is_empty() { "custom resource" } else { kind };
    if group.is_empty() {
        return Err(format!("Failed to get {}: a custom resource needs an API group", label));
    }
    for (field, value) in [("version", version), ("kind", kind), ("plural", plural), ("name", name)] {
        if value.is_empty() {
            return Err(format!("Failed to get {}: missing {}", label, field));
        }
    }
    if !is_api_group(group) {
        return Err(format!("Failed to get {}: invalid API group '{}'", label, group));
    }
    if !is_dns1123_label(version) {
        return Err(format!("Failed to get {}: invalid version '{}'", label, version));
    }
    if !is_dns1123_label(plural) {
        return Err(format!("Failed to get {}: invalid plural '{}'", label, plural));
    }
    if !is_path_segment_name(name) {
        return Err(format!("Failed to get {}: invalid name '{}'", label, name));
    }
    let namespaced = match scope {
        "Namespaced" => true,
        "Cluster" => false,
        other => return Err(format!("Failed to get {}: unknown scope '{}'", label, other)),
    };
    require_namespace(namespaced, namespace, kind)?;
    if namespaced && !is_dns1123_label(namespace) {
        return Err(format!("Failed to get {}: invalid namespace '{}'", label, namespace));
    }
    let ar = api_resource_for(group, version, kind, plural);
    Ok((ar, if namespaced { Some(namespace) } else { None }))
}

/// `status.conditions` entries that are objects with a non-empty string `type`, in order, first per
/// type wins. `status`: a string verbatim; a bool as "True" / "False"; anything else "Unknown".
/// `reason` and `lastTransitionTime`: strings verbatim, else "". `message`: a string through
/// `operation_message_display` (2000 characters, cut by characters), else "". `[]` when `status`
/// is `None`, not an object, or has no `conditions` array. `status` is untrusted input: no
/// `unwrap`, `expect` or indexing.
fn cr_conditions(status: Option<&serde_json::Value>) -> Vec<ResourceCondition> {
    use serde_json::Value;
    let Some(list) = status.and_then(|s| s.get("conditions")).and_then(Value::as_array) else {
        return Vec::new();
    };
    let text = |obj: &serde_json::Map<String, Value>, key: &str| -> String {
        obj.get(key).and_then(Value::as_str).unwrap_or_default().to_string()
    };
    let mut seen: HashSet<&str> = HashSet::new();
    let mut out = Vec::new();
    for entry in list {
        let Some(obj) = entry.as_object() else { continue };
        let Some(type_) = obj.get("type").and_then(Value::as_str).filter(|t| !t.is_empty()) else {
            continue;
        };
        if !seen.insert(type_) {
            continue;
        }
        let status = match obj.get("status") {
            Some(Value::String(s)) => s.clone(),
            Some(Value::Bool(true)) => "True".to_string(),
            Some(Value::Bool(false)) => "False".to_string(),
            _ => "Unknown".to_string(),
        };
        out.push(ResourceCondition {
            type_: type_.to_string(),
            status,
            reason: text(obj, "reason"),
            message: obj
                .get("message")
                .and_then(Value::as_str)
                .map(operation_message_display)
                .unwrap_or_default(),
            last_transition: text(obj, "lastTransitionTime"),
        });
    }
    out
}

fn non_empty_or(value: &str, fallback: &str) -> String {
    if value.is_empty() { fallback.to_string() } else { value.to_string() }
}

/// The panel shape. `ar` supplies `apiVersion` and `kind` when the object's TypeMeta is absent.
fn cr_detail(obj: &DynamicObject, ar: &ApiResource) -> CustomResourceDetail {
    use serde_json::Value;
    let meta = &obj.metadata;
    let status = obj.data.get("status");
    let (api_version, kind) = match &obj.types {
        Some(t) => (non_empty_or(&t.api_version, &ar.api_version), non_empty_or(&t.kind, &ar.kind)),
        None => (ar.api_version.clone(), ar.kind.clone()),
    };
    let rfc3339 = |t: &k8s_openapi::apimachinery::pkg::apis::meta::v1::Time| {
        to_chrono(&t.0).to_rfc3339_opts(chrono::SecondsFormat::Secs, true)
    };
    let phase = ["phase", "state"]
        .iter()
        .find_map(|key| status.and_then(|s| s.get(*key)).and_then(Value::as_str))
        .unwrap_or_default()
        .to_string();
    CustomResourceDetail {
        name: meta.name.clone().unwrap_or_default(),
        namespace: meta.namespace.clone().unwrap_or_default(),
        api_version,
        kind,
        age: age_from_timestamp(meta.creation_timestamp.as_ref().map(|t| &t.0)),
        created: meta.creation_timestamp.as_ref().map(rfc3339).unwrap_or_default(),
        deletion_timestamp: meta.deletion_timestamp.as_ref().map(rfc3339),
        generation: meta.generation,
        observed_generation: status.and_then(|s| s.get("observedGeneration")).and_then(Value::as_i64),
        phase,
        conditions: cr_conditions(status),
        labels: meta.labels.clone().unwrap_or_default(),
        annotations: meta.annotations.clone().unwrap_or_default(),
        owners: meta
            .owner_references
            .iter()
            .flatten()
            .map(|o| CustomResourceOwner {
                kind: o.kind.clone(),
                name: o.name.clone(),
                controller: o.controller.unwrap_or(false),
            })
            .collect(),
        finalizers: meta.finalizers.clone().unwrap_or_default(),
        configuration_summary: obj.data.get("spec").and_then(|spec| {
            mesh_configuration_summary(&ar.group, &ar.version, &ar.kind, spec)
        }),
    }
}

/// The journal kind of a custom resource write: "<plural>.<group>", kubectl's noun for it.
fn cr_journal_kind(plural: &str, group: &str) -> String {
    format!("{}.{}", plural, group)
}

/// The two YAML replace commands refuse an ArgoCD Application: a replace rewrites the whole object,
/// which can clear a running sync `.operation` and overwrite `status`. Applications are edited from
/// the ArgoCD view. Keyed on group and plural, because the plural is what reaches the URL (`kind` is
/// never checked against it). Reads stay open. Runs after `cr_request`, before connecting.
fn refuse_argo_application_replace(group: &str, plural: &str) -> Result<(), String> {
    if group == "argoproj.io" && plural == "applications" {
        return Err(format!("Unsupported resource type: {}", cr_journal_kind(plural, group)));
    }
    Ok(())
}

fn cr_api(client: kube::Client, ar: &ApiResource, ns: Option<&str>) -> Api<DynamicObject> {
    match ns {
        Some(ns) => Api::namespaced_with(client, ns, ar),
        None => Api::all_with(client, ar),
    }
}

/// One custom resource object. `Ok(None)` when it is gone (404), so the panel can say so instead of
/// showing an error box.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn get_custom_resource(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
) -> Result<Option<CustomResourceDetail>, String> {
    let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    match cr_api(client, &ar, ns).get(&name).await {
        Ok(obj) => Ok(Some(cr_detail(&obj, &ar))),
        Err(kube::Error::Api(ae)) if ae.code == 404 => Ok(None),
        Err(e) => Err(format!("Failed to get {}: {}", kind, e)),
    }
}

/// One custom resource object, raw: the whole `DynamicObject` as JSON (`apiVersion`, `metadata`
/// with `resourceVersion` and `managedFields`, `spec`, `status`), no filtering and no neat. The guided
/// edit forms clone it, change the leaves they model and send a merge patch, so it must be what the
/// API server has. A missing object is an `Err` (as `get_resource_json` and the YAML reads), shown
/// by the editor as a load error. Not logged (a read, like `get_custom_resource`).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, as the v2.4.1 six
pub async fn get_custom_resource_json(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
) -> Result<serde_json::Value, String> {
    let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    let obj = cr_api(client, &ar, ns).get(&name).await
        .map_err(|e| format!("Failed to get {}: {}", kind, e))?;
    serde_json::to_value(&obj).map_err(|e| format!("Failed to serialize {}: {}", kind, e))
}

/// Merge-patch one custom resource (`Patch::Merge` only: no server-side apply, no strategic merge,
/// no field manager). The Ok strings are `patch_resource`'s, because `ResourceEditor` treats a
/// dry-run reply without "dry run" as a real write. Logged on every attempt that is not a dry run,
/// failures and `cr_request` refusals included (the body runs in an `async` block).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields plus the patch, as the v2.4.1 six
pub async fn patch_custom_resource(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
    patch: serde_json::Value,
    dry_run: Option<bool>,
) -> Result<String, String> {
    let dry = dry_run.unwrap_or(false);
    let mut api_patch_attempted = false;
    let result: Result<String, String> = async {
        let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
        let client = client_for_context(&context).await
            .map_err(|e| format!("Failed to connect: {}", e))?;
        let pp = PatchParams { dry_run: dry, ..Default::default() };
        // CRD validation errors may quote arbitrary submitted values. Keep the full message for
        // the UI, but omit it from persistent logs after an API patch attempt.
        api_patch_attempted = true;
        cr_api(client, &ar, ns).patch(&name, &pp, &Patch::Merge(&patch)).await
            .map_err(|e| format!("Failed to patch {}: {}", kind, e))?;
        if dry {
            Ok(format!("{}/{} would be patched (dry run)", kind, name))
        } else {
            Ok(format!("{}/{} patched", kind, name))
        }
    }
    .await;
    if !dry {
        let log_result = custom_resource_patch_log_result(&result, api_patch_attempted);
        crate::app_log::log_write(&context, "patch", &cr_journal_kind(&plural, &group), &namespace, &name,
            Some(&patch), &log_result);
    }
    result
}

fn custom_resource_patch_log_result(
    result: &Result<String, String>,
    api_patch_attempted: bool,
) -> Result<String, String> {
    if api_patch_attempted && result.is_err() {
        Err("Custom-resource patch failed; API error details omitted from logs".to_string())
    } else {
        result.clone()
    }
}

/// The shared fetch of the two YAML reads (one function, a `neat` flag, like `fetch_resource_yaml`).
#[allow(clippy::too_many_arguments)] // the eight command fields plus `neat`
async fn fetch_custom_resource_yaml(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
    neat: bool,
) -> Result<(String, Vec<String>), String> {
    let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    let obj = cr_api(client, &ar, ns).get(&name).await
        .map_err(|e| format!("Failed to get {}: {}", kind, e))?;
    pods::render_obj(&obj, neat)
}

/// The object as YAML, exactly as the API server has it. The editor is seeded from this, never
/// from the neat text. A missing object is an `Err` here (the YAML tab shows it as an error).
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn get_custom_resource_yaml(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
) -> Result<String, String> {
    fetch_custom_resource_yaml(context, group, version, kind, plural, scope, namespace, name, false)
        .await
        .map(|(yaml, _)| yaml)
}

/// Display only: the same fetch with the noise removed (`neat_value`). Never feed the result to
/// `apply_custom_resource_yaml`.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn get_custom_resource_yaml_neat(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
) -> Result<NeatYaml, String> {
    fetch_custom_resource_yaml(context, group, version, kind, plural, scope, namespace, name, true)
        .await
        .map(|(yaml, hidden)| NeatYaml { yaml, hidden })
}

/// Delete one custom resource. Background propagation is sent explicitly (`delete_params_for`);
/// there is no propagation parameter. Logged on every attempt, like `delete_resource`.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn delete_custom_resource(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
        let dp = pods::delete_params_for(None)?;
        let client = client_for_context(&context).await
            .map_err(|e| format!("Failed to connect: {}", e))?;
        cr_api(client, &ar, ns).delete(&name, &dp).await
            .map_err(|e| format!("Failed to delete {}: {}", kind, e))?;
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "delete", &cr_journal_kind(&plural, &group), &namespace, &name,
        Some(&serde_json::json!({ "propagation": "background" })), &result);
    result
}

/// Dry-run a custom resource YAML save without writing anything, through the one replace path in
/// `pods.rs` (`preview_replace`), so the preview validates exactly what the save does. API
/// refusals are outcomes (`rejected` / `conflict`); `Err` is "preview unavailable", and a bad
/// request (`cr_request`) is one too.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn preview_custom_resource_yaml(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
    yaml: String,
) -> Result<YamlSavePreview, String> {
    crate::app_log::log_read("preview_custom_resource_yaml", &context);
    let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
    refuse_argo_application_replace(&group, &plural)?;
    if let Some(p) = pods::invalid_yaml_preview(&yaml) {
        return Ok(p);
    }
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    let namespaced = ns.is_some();
    pods::preview_replace(
        client,
        ns.unwrap_or_default(),
        &ReplaceTarget::Custom { ar: &ar, namespaced },
        &ar,
        namespaced,
        &name,
        &yaml,
    )
    .await
}

/// Save a custom resource YAML (a replace), through the one replace path in `pods.rs`
/// (`apply_replace`). The frontend reaches it only after the preview gate. Logged on every attempt.
#[tauri::command]
#[allow(clippy::too_many_arguments)] // flat CRD fields, frozen IPC signature (v2.4.1 §2.4)
pub async fn apply_custom_resource_yaml(
    context: String,
    group: String,
    version: String,
    kind: String,
    plural: String,
    scope: String,
    namespace: String,
    name: String,
    yaml: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let (ar, ns) = cr_request(&group, &version, &kind, &plural, &scope, &namespace, &name)?;
        refuse_argo_application_replace(&group, &plural)?;
        let client = client_for_context(&context).await
            .map_err(|e| format!("Failed to connect: {}", e))?;
        let namespaced = ns.is_some();
        pods::apply_replace(
            client,
            ns.unwrap_or_default(),
            &ReplaceTarget::Custom { ar: &ar, namespaced },
            &name,
            &yaml,
        )
        .await
    }
    .await;
    crate::app_log::log_write(&context, "apply", &cr_journal_kind(&plural, &group), &namespace, &name,
        serde_yaml::from_str::<serde_json::Value>(&yaml).ok().as_ref(), &result);
    result
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::{json, Value};

    #[test]
    fn custom_resource_patch_api_errors_are_omitted_from_persistent_logs() {
        let response = Err("Failed to patch Widget: Invalid value: \"private-key-material\"".to_string());
        let logged = custom_resource_patch_log_result(&response, true).unwrap_err();
        assert_eq!(logged, "Custom-resource patch failed; API error details omitted from logs");
        assert!(!logged.contains("private-key-material"));
    }

    #[test]
    fn custom_resource_patch_preserves_non_api_errors_and_successes_in_logs() {
        let connect = Err("Failed to connect: unavailable".to_string());
        assert_eq!(custom_resource_patch_log_result(&connect, false), connect);
        let success = Ok("Widget/example patched".to_string());
        assert_eq!(custom_resource_patch_log_result(&success, true), success);
    }

    #[test]
    fn namespaced_scope_with_specific_namespace_scopes_the_list() {
        let ns = Some("kube-system".to_string());
        assert_eq!(crd_list_namespace(&ns, "Namespaced"), Some("kube-system"));
    }

    #[test]
    fn namespaced_scope_with_all_lists_cluster_wide() {
        let ns = Some("all".to_string());
        assert_eq!(crd_list_namespace(&ns, "Namespaced"), None);
    }

    #[test]
    fn cluster_scope_ignores_namespace_even_if_provided() {
        let ns = Some("kube-system".to_string());
        assert_eq!(crd_list_namespace(&ns, "Cluster"), None);
    }

    #[test]
    fn namespaced_scope_with_no_namespace_lists_cluster_wide() {
        // The existing `useCRDResources` caller does not pass `namespace` at all.
        assert_eq!(crd_list_namespace(&None, "Namespaced"), None);
    }
    // ---- read_version ------------------------------------------------------

    fn version(name: &str, served: bool, storage: bool) -> CustomResourceDefinitionVersion {
        CustomResourceDefinitionVersion {
            name: name.to_string(),
            served,
            storage,
            ..Default::default()
        }
    }

    #[test]
    fn read_version_prefers_the_served_storage_version() {
        let vs = [version("v1beta1", true, false), version("v1", true, true)];
        assert_eq!(read_version(&vs), "v1");
    }

    #[test]
    fn read_version_falls_back_to_the_first_served_when_storage_is_not_served() {
        let vs = [version("v1alpha1", false, true), version("v1beta1", true, false), version("v1", true, false)];
        assert_eq!(read_version(&vs), "v1beta1");
    }

    #[test]
    fn read_version_is_empty_when_nothing_is_served() {
        assert_eq!(read_version(&[version("v1", false, true)]), "");
        assert_eq!(read_version(&[]), "");
    }

    // ---- cr_request --------------------------------------------------------

    #[test]
    fn cr_request_namespaced_with_a_namespace_scopes_the_call() {
        let (ar, ns) = cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "prod", "w1").expect("ok");
        assert_eq!(ns, Some("prod"));
        assert_eq!(ar.api_version, "acme.io/v1");
        assert_eq!((ar.group.as_str(), ar.version.as_str(), ar.kind.as_str(), ar.plural.as_str()),
            ("acme.io", "v1", "Widget", "widgets"));
    }

    #[test]
    fn cr_request_namespaced_without_a_namespace_uses_the_require_namespace_message() {
        let err = cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "", "w1").expect_err("err");
        assert_eq!(err, "Widget is namespace-scoped and requires a namespace");
    }

    #[test]
    fn cr_request_cluster_scope_ignores_the_namespace() {
        for namespace in ["", "prod"] {
            let (_, ns) = cr_request("acme.io", "v1", "Gadget", "gadgets", "Cluster", namespace, "g1").expect("ok");
            assert_eq!(ns, None, "{:?}", namespace);
        }
    }

    #[test]
    fn cr_request_rejects_an_unknown_scope() {
        let err = cr_request("acme.io", "v1", "Widget", "widgets", "namespaced", "prod", "w1").expect_err("err");
        assert_eq!(err, "Failed to get Widget: unknown scope 'namespaced'");
        let err = cr_request("acme.io", "v1", "Widget", "widgets", "", "prod", "w1").expect_err("err");
        assert_eq!(err, "Failed to get Widget: unknown scope ''");
    }

    #[test]
    fn cr_request_names_each_missing_field() {
        let ok = ["acme.io", "v1", "Widget", "widgets", "w1"];
        let call = |g: &str, v: &str, k: &str, p: &str, n: &str| {
            cr_request(g, v, k, p, "Namespaced", "prod", n).map(|_| ())
        };
        assert_eq!(call("acme.io", "", ok[2], ok[3], ok[4]).expect_err("version"), "Failed to get Widget: missing version");
        assert_eq!(call("acme.io", "v1", ok[2], "", ok[4]).expect_err("plural"), "Failed to get Widget: missing plural");
        assert_eq!(call("acme.io", "v1", ok[2], ok[3], "").expect_err("name"), "Failed to get Widget: missing name");
        // No kind: the label falls back to "custom resource".
        assert_eq!(
            call("acme.io", "v1", "", ok[3], ok[4]).expect_err("kind"),
            "Failed to get custom resource: missing kind"
        );
    }

    #[test]
    fn cr_request_refuses_an_empty_group_so_a_core_secret_is_out_of_reach() {
        let err = cr_request("", "v1", "Secret", "secrets", "Namespaced", "prod", "db-password").expect_err("err");
        assert_eq!(err, "Failed to get Secret: a custom resource needs an API group");
        let err = cr_request("", "v1", "", "secrets", "Namespaced", "prod", "db-password").expect_err("err");
        assert_eq!(err, "Failed to get custom resource: a custom resource needs an API group");
        // The group check comes first, so it wins over every other missing field.
        let err = cr_request("", "", "Secret", "", "", "", "").expect_err("err");
        assert_eq!(err, "Failed to get Secret: a custom resource needs an API group");
    }

    #[test]
    fn cr_request_accepts_cluster_sourced_values() {
        let (ar, ns) = cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "kube-system", "w-1.a")
            .expect("ok");
        assert_eq!(ns, Some("kube-system"));
        assert_eq!(ar.api_version, "acme.io/v1");
        // A built-in group, and an RBAC-style name with colons.
        let (ar, _) = cr_request(
            "rbac.authorization.k8s.io", "v1", "Role", "roles", "Namespaced", "prod", "system:controller:x",
        )
        .expect("ok");
        assert_eq!((ar.group.as_str(), ar.plural.as_str()), ("rbac.authorization.k8s.io", "roles"));
        // Versions and plurals with digits and dashes.
        cr_request("a-b.c1.io", "v1beta1", "Widget", "wid-gets2", "Namespaced", "prod", "w1").expect("ok");
        // 253 bytes is the longest group, 253 characters the longest name.
        let group = format!("{}.{}.{}.io", "a".repeat(63), "b".repeat(63), "c".repeat(63));
        assert!(group.len() <= 253);
        cr_request(&group, "v1", "Widget", "widgets", "Namespaced", "prod", &"n".repeat(253)).expect("ok");
    }

    #[test]
    fn cr_request_cluster_scope_ignores_even_a_hostile_namespace() {
        let (_, ns) = cr_request("acme.io", "v1", "Gadget", "gadgets", "Cluster", "../ignored", "g1").expect("ok");
        assert_eq!(ns, None);
    }

    #[test]
    fn cr_request_rejects_an_invalid_group() {
        let long = format!("{}.io", "a".repeat(251));
        assert_eq!(long.len(), 254);
        let groups = ["x/../../api", "acme", "Acme.io", "acme..io", "-acme.io", "acme.io-", ".acme.io", "acme.io.", "acme.io/x", "acme io", long.as_str()];
        for group in groups {
            let err = cr_request(group, "v1", "Widget", "widgets", "Namespaced", "prod", "w1").expect_err(group);
            assert_eq!(err, format!("Failed to get Widget: invalid API group '{}'", group));
        }
    }

    #[test]
    fn cr_request_rejects_an_invalid_version() {
        for version in ["v1/x", "V1", "v1?x", "v1.0", "-v1", "v1 "] {
            let err = cr_request("acme.io", version, "Widget", "widgets", "Namespaced", "prod", "w1").expect_err(version);
            assert_eq!(err, format!("Failed to get Widget: invalid version '{}'", version));
        }
    }

    #[test]
    fn cr_request_rejects_an_invalid_plural() {
        for plural in ["secrets/x", "Widgets", "a.b", "../secrets", "wid_gets"] {
            let err = cr_request("acme.io", "v1", "Widget", plural, "Namespaced", "prod", "w1").expect_err(plural);
            assert_eq!(err, format!("Failed to get Widget: invalid plural '{}'", plural));
        }
    }

    #[test]
    fn cr_request_rejects_an_invalid_name() {
        let long = "n".repeat(254);
        let names = [".", "..", "a/b", "a%2Fb", "a?b", "a#b", "a b", "a\tb", " a", "a\nb", "a\u{0}b", "a\u{a0}b", long.as_str()];
        for name in names {
            let err = cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "prod", name).expect_err(name);
            assert_eq!(err, format!("Failed to get Widget: invalid name '{}'", name));
        }
        // A name that merely contains dots is fine, and so is a cluster-scoped request.
        cr_request("acme.io", "v1", "Gadget", "gadgets", "Cluster", "", "..a").expect("ok");
        assert_eq!(
            cr_request("acme.io", "v1", "Gadget", "gadgets", "Cluster", "", "a/b").expect_err("slash"),
            "Failed to get Gadget: invalid name 'a/b'"
        );
    }

    #[test]
    fn cr_request_rejects_an_invalid_namespace_only_when_namespaced() {
        for namespace in ["prod/x", "..", "Prod", "a.b", "-p", "p-", "a b"] {
            let err = cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", namespace, "w1").expect_err(namespace);
            assert_eq!(err, format!("Failed to get Widget: invalid namespace '{}'", namespace));
            // The same value is ignored for a cluster-scoped CRD.
            cr_request("acme.io", "v1", "Gadget", "gadgets", "Cluster", namespace, "g1").expect("ignored");
        }
    }

    #[test]
    fn cr_request_checks_run_in_the_documented_order() {
        // An empty field wins over an invalid one.
        assert_eq!(
            cr_request("x/../../api", "", "Widget", "widgets", "Namespaced", "prod", "w1").expect_err("empty version"),
            "Failed to get Widget: missing version"
        );
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "prod", "").expect_err("empty name"),
            "Failed to get Widget: missing name"
        );
        // The empty group wins over everything.
        assert_eq!(
            cr_request("", "V1", "Widget", "Widgets", "Namespaced", "Prod", "a/b").expect_err("empty group"),
            "Failed to get Widget: a custom resource needs an API group"
        );
        // Group, then version, then plural, then name.
        assert_eq!(
            cr_request("x/../../api", "V1", "Widget", "Widgets", "Namespaced", "Prod", "a/b").expect_err("group"),
            "Failed to get Widget: invalid API group 'x/../../api'"
        );
        assert_eq!(
            cr_request("acme.io", "V1", "Widget", "Widgets", "Namespaced", "Prod", "a/b").expect_err("version"),
            "Failed to get Widget: invalid version 'V1'"
        );
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "Widgets", "Namespaced", "Prod", "a/b").expect_err("plural"),
            "Failed to get Widget: invalid plural 'Widgets'"
        );
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "Prod", "a/b").expect_err("name"),
            "Failed to get Widget: invalid name 'a/b'"
        );
        // Name beats scope; scope beats the namespace checks; an empty namespace is the
        // require_namespace message, not "invalid namespace".
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "widgets", "Bogus", "Prod", "a/b").expect_err("name over scope"),
            "Failed to get Widget: invalid name 'a/b'"
        );
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "widgets", "Bogus", "Prod", "w1").expect_err("scope"),
            "Failed to get Widget: unknown scope 'Bogus'"
        );
        assert_eq!(
            cr_request("acme.io", "v1", "Widget", "widgets", "Namespaced", "", "w1").expect_err("empty ns"),
            "Widget is namespace-scoped and requires a namespace"
        );
    }

    /// Calls all eight commands with `group` on a context that does not exist and expects `want` from
    /// each: the request check runs before `client_for_context`, so never "Failed to connect".
    async fn assert_all_refuse(group: &str, want: &str) {
        let args = || {
            ("no-such-context".to_string(), group.to_string(), "v1".to_string(), "Secret".to_string(),
             "secrets".to_string(), "Namespaced".to_string(), "prod".to_string(), "db-password".to_string())
        };
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(get_custom_resource(c, g, v, k, p, s, ns, n).await.expect_err("get"), want);
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(get_custom_resource_yaml(c, g, v, k, p, s, ns, n).await.expect_err("yaml"), want);
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(get_custom_resource_yaml_neat(c, g, v, k, p, s, ns, n).await.expect_err("neat"), want);
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(delete_custom_resource(c, g, v, k, p, s, ns, n).await.expect_err("delete"), want);
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(
            preview_custom_resource_yaml(c, g, v, k, p, s, ns, n, "a: 1".into()).await.expect_err("preview"),
            want
        );
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(
            apply_custom_resource_yaml(c, g, v, k, p, s, ns, n, "a: 1".into()).await.expect_err("apply"),
            want
        );
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(get_custom_resource_json(c, g, v, k, p, s, ns, n).await.expect_err("json"), want);
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(
            patch_custom_resource(c, g, v, k, p, s, ns, n, json!({"a": 1}), None).await.expect_err("patch"),
            want
        );
    }

    /// The two YAML replace commands refuse an ArgoCD Application after `cr_request` and before they
    /// connect (the context does not exist, so "Failed to connect" would mean the guard did not run).
    /// The reads and the merge patch are not in the guard.
    #[tokio::test]
    async fn yaml_replace_refuses_an_argocd_application_before_connecting() {
        let want = "Unsupported resource type: applications.argoproj.io";
        let args = || {
            ("no-such-context".to_string(), "argoproj.io".to_string(), "v1alpha1".to_string(),
             "Application".to_string(), "applications".to_string(), "Namespaced".to_string(),
             "argocd".to_string(), "guestbook".to_string())
        };
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(
            preview_custom_resource_yaml(c, g, v, k, p, s, ns, n, "a: 1".into()).await.expect_err("preview"),
            want
        );
        let (c, g, v, k, p, s, ns, n) = args();
        assert_eq!(
            apply_custom_resource_yaml(c, g, v, k, p, s, ns, n, "a: 1".into()).await.expect_err("apply"),
            want
        );
        // Only the pair is refused: another group with the plural, or this group with another plural.
        assert!(refuse_argo_application_replace("acme.io", "applications").is_ok());
        assert!(refuse_argo_application_replace("argoproj.io", "appprojects").is_ok());
        // A read is not refused: it gets as far as connecting.
        let (c, g, v, k, p, s, ns, n) = args();
        let err = get_custom_resource_yaml(c, g, v, k, p, s, ns, n).await.expect_err("read");
        assert!(err.starts_with("Failed to connect"), "{}", err);
    }

    /// The list checks its path segments before it connects, like the object commands.
    #[tokio::test]
    async fn the_list_refuses_path_steering_before_connecting() {
        for (g, v, p, ns, want) in [
            ("", "v1", "secrets", "shop", "invalid API group ''"),
            ("x/../../api", "v1", "secrets", "shop", "invalid API group 'x/../../api'"),
            ("acme.io", "v1/x", "widgets", "shop", "invalid version 'v1/x'"),
            ("acme.io", "v1", "../secrets", "shop", "invalid plural '../secrets'"),
            ("acme.io", "v1", "widgets", "..", "invalid namespace '..'"),
        ] {
            let err = list_crd_resources("no-such-context".into(), g.into(), v.into(), "Widget".into(),
                p.into(), "Namespaced".into(), Some(ns.into())).await.unwrap_err();
            assert_eq!(err, format!("Failed to list CRD resources: {want}"));
        }
        let err = list_crd_resources("no-such-context".into(), "acme.io".into(), "v1".into(), "Widget".into(),
            "widgets".into(), "Namespaced".into(), Some("all".into())).await.unwrap_err();
        assert!(err.starts_with("Failed to connect"), "{err}");
    }

    /// All eight commands run `cr_request` before they connect: with an empty group each returns the
    /// request error, never "Failed to connect" (the context does not exist).
    #[tokio::test]
    async fn every_command_refuses_an_empty_group_before_connecting() {
        assert_all_refuse("", "Failed to get Secret: a custom resource needs an API group").await;
    }

    /// The same for a group that would steer the request path to the core API.
    #[tokio::test]
    async fn every_command_refuses_a_path_steering_group_before_connecting() {
        assert_all_refuse("x/../../api", "Failed to get Secret: invalid API group 'x/../../api'").await;
    }

    // ---- cr_conditions -----------------------------------------------------

    #[test]
    fn cr_conditions_is_empty_without_a_conditions_array() {
        assert!(cr_conditions(None).is_empty());
        assert!(cr_conditions(Some(&json!("Ready"))).is_empty());
        assert!(cr_conditions(Some(&json!([{"type": "Ready"}]))).is_empty());
        assert!(cr_conditions(Some(&json!({}))).is_empty());
        assert!(cr_conditions(Some(&json!({"conditions": {"type": "Ready"}}))).is_empty());
        assert!(cr_conditions(Some(&json!({"conditions": "Ready"}))).is_empty());
    }

    #[test]
    fn cr_conditions_skips_entries_without_a_usable_type() {
        let status = json!({"conditions": [
            "Ready", 7, null, [],
            {"status": "True"},
            {"type": "", "status": "True"},
            {"type": 3, "status": "True"},
            {"type": null},
            {"type": "Ready", "status": "True"},
        ]});
        let got = cr_conditions(Some(&status));
        assert_eq!(got.len(), 1);
        assert_eq!(got[0].type_, "Ready");
    }

    #[test]
    fn cr_conditions_status_is_a_string_a_bool_or_unknown() {
        let status = json!({"conditions": [
            {"type": "A", "status": "False"},
            {"type": "B", "status": true},
            {"type": "C", "status": false},
            {"type": "D", "status": 1},
            {"type": "E"},
            {"type": "F", "status": null},
            {"type": "G", "status": "Maybe"},
        ]});
        let got: Vec<(String, String)> =
            cr_conditions(Some(&status)).into_iter().map(|c| (c.type_, c.status)).collect();
        let want: Vec<(String, String)> = [
            ("A", "False"), ("B", "True"), ("C", "False"), ("D", "Unknown"),
            ("E", "Unknown"), ("F", "Unknown"), ("G", "Maybe"),
        ]
        .iter()
        .map(|(t, s)| (t.to_string(), s.to_string()))
        .collect();
        assert_eq!(got, want);
    }

    #[test]
    fn cr_conditions_text_fields_default_to_empty_and_the_first_type_wins() {
        let status = json!({"conditions": [
            {"type": "Ready", "status": "True", "reason": "AllGood", "message": "ok",
             "lastTransitionTime": "2026-10-30T10:00:00Z"},
            {"type": "Stalled", "status": "False", "reason": 5, "message": 6, "lastTransitionTime": false},
            {"type": "Ready", "status": "False", "reason": "Later"},
            {"type": "Healthy"},
        ]});
        let got = cr_conditions(Some(&status));
        let types: Vec<&str> = got.iter().map(|c| c.type_.as_str()).collect();
        assert_eq!(types, ["Ready", "Stalled", "Healthy"]);
        assert_eq!(got[0].status, "True");
        assert_eq!(got[0].reason, "AllGood");
        assert_eq!(got[0].message, "ok");
        assert_eq!(got[0].last_transition, "2026-10-30T10:00:00Z");
        assert_eq!((got[1].reason.as_str(), got[1].message.as_str(), got[1].last_transition.as_str()), ("", "", ""));
        assert_eq!((got[2].status.as_str(), got[2].reason.as_str()), ("Unknown", ""));
    }

    #[test]
    fn cr_conditions_cuts_a_long_multibyte_message_by_characters() {
        let message = "é".repeat(2100);
        let status = json!({"conditions": [{"type": "Ready", "status": "True", "message": message}]});
        let got = cr_conditions(Some(&status));
        let cut = &got[0].message;
        assert_eq!(cut.chars().count(), 2001);
        assert!(cut.ends_with('\u{2026}'));
        assert!(cut.starts_with("éé"));
    }

    // ---- cr_detail ---------------------------------------------------------

    fn widget_ar() -> ApiResource {
        api_resource_for("acme.io", "v1", "Widget", "widgets")
    }

    fn object(v: Value) -> DynamicObject {
        serde_json::from_value(v).expect("a DynamicObject")
    }

    #[test]
    fn cr_detail_reads_metadata_in_sorted_order() {
        let obj = object(json!({
            "apiVersion": "acme.io/v1beta1",
            "kind": "Widget",
            "metadata": {
                "name": "w1",
                "namespace": "prod",
                "creationTimestamp": "2026-10-30T10:00:00Z",
                "generation": 4,
                "labels": {"b": "2", "a": "1"},
                "annotations": {"z": "last", "m": "mid"},
                "finalizers": ["acme.io/second", "acme.io/first"],
                "ownerReferences": [
                    {"apiVersion": "v1", "kind": "Deployment", "name": "d1", "uid": "u1", "controller": true},
                    {"apiVersion": "v1", "kind": "Team", "name": "t1", "uid": "u2"},
                ],
            },
            "spec": {"size": 3},
        }));
        let d = cr_detail(&obj, &widget_ar());
        assert_eq!((d.name.as_str(), d.namespace.as_str()), ("w1", "prod"));
        assert_eq!((d.api_version.as_str(), d.kind.as_str()), ("acme.io/v1beta1", "Widget"));
        assert_eq!(d.created, "2026-10-30T10:00:00Z");
        assert_ne!(d.age, "");
        assert_eq!(d.generation, Some(4));
        assert_eq!(d.labels.keys().map(String::as_str).collect::<Vec<_>>(), ["a", "b"]);
        assert_eq!(d.annotations.keys().map(String::as_str).collect::<Vec<_>>(), ["m", "z"]);
        assert_eq!(d.finalizers, ["acme.io/second", "acme.io/first"]);
        assert_eq!(
            d.owners,
            vec![
                CustomResourceOwner { kind: "Deployment".into(), name: "d1".into(), controller: true },
                CustomResourceOwner { kind: "Team".into(), name: "t1".into(), controller: false },
            ]
        );
        assert_eq!(d.deletion_timestamp, None);
    }

    #[test]
    fn cr_detail_reports_a_deletion_in_progress() {
        let obj = object(json!({
            "metadata": {"name": "w1", "deletionTimestamp": "2026-10-30T11:30:00Z"},
        }));
        let d = cr_detail(&obj, &widget_ar());
        assert_eq!(d.deletion_timestamp.as_deref(), Some("2026-10-30T11:30:00Z"));
    }

    #[test]
    fn cr_detail_observed_generation_needs_an_integer() {
        let with = |v: Value| cr_detail(&object(json!({"metadata": {"name": "w"}, "status": {"observedGeneration": v}})), &widget_ar());
        assert_eq!(with(json!(7)).observed_generation, Some(7));
        assert_eq!(with(json!("7")).observed_generation, None);
        assert_eq!(with(json!(7.5)).observed_generation, None);
        assert_eq!(with(json!(null)).observed_generation, None);
        let none = cr_detail(&object(json!({"metadata": {"name": "w"}})), &widget_ar());
        assert_eq!((none.observed_generation, none.generation), (None, None));
    }

    #[test]
    fn cr_detail_phase_comes_from_phase_then_state_and_only_from_strings() {
        let phase = |status: Value| cr_detail(&object(json!({"metadata": {"name": "w"}, "status": status})), &widget_ar()).phase;
        assert_eq!(phase(json!({"phase": "Running", "state": "Other"})), "Running");
        assert_eq!(phase(json!({"state": "Provisioned"})), "Provisioned");
        assert_eq!(phase(json!({"phase": 3})), "");
        assert_eq!(phase(json!({"phase": {"name": "x"}, "state": ["y"]})), "");
        assert_eq!(phase(json!("Running")), "");
        let no_status = cr_detail(&object(json!({"metadata": {"name": "w"}})), &widget_ar());
        assert_eq!(no_status.phase, "");
    }

    #[test]
    fn cr_detail_falls_back_to_the_request_without_type_meta() {
        let d = cr_detail(&object(json!({"metadata": {"name": "w1"}})), &widget_ar());
        assert_eq!((d.api_version.as_str(), d.kind.as_str()), ("acme.io/v1", "Widget"));
        assert_eq!((d.created.as_str(), d.age.as_str()), ("", "\u{2014}"));
        // An empty TypeMeta string falls back too.
        let d = cr_detail(&object(json!({"apiVersion": "", "kind": "", "metadata": {"name": "w1"}})), &widget_ar());
        assert_eq!((d.api_version.as_str(), d.kind.as_str()), ("acme.io/v1", "Widget"));
    }

    #[test]
    fn cr_detail_of_a_cluster_scoped_object_has_an_empty_namespace() {
        let ar = api_resource_for("acme.io", "v1", "Gadget", "gadgets");
        let d = cr_detail(&object(json!({"metadata": {"name": "g1"}})), &ar);
        assert_eq!((d.name.as_str(), d.namespace.as_str()), ("g1", ""));
        assert!(d.labels.is_empty() && d.annotations.is_empty() && d.owners.is_empty() && d.finalizers.is_empty());
        assert!(d.conditions.is_empty());
    }

    #[test]
    fn cr_detail_conditions_come_from_status() {
        let obj = object(json!({
            "metadata": {"name": "w1"},
            "status": {"conditions": [{"type": "Ready", "status": "True"}]},
        }));
        let d = cr_detail(&obj, &widget_ar());
        assert_eq!(d.conditions.len(), 1);
        assert_eq!(d.conditions[0].type_, "Ready");
    }

    #[test]
    fn cr_detail_includes_the_allowlisted_mesh_configuration_summary() {
        let ar = api_resource_for("networking.istio.io", "v1", "VirtualService", "virtualservices");
        let obj = object(json!({
            "apiVersion": "networking.istio.io/v1",
            "kind": "VirtualService",
            "metadata": {"name": "reviews", "namespace": "payments"},
            "spec": {"hosts": ["reviews.example.test"], "http": [{"route": [
                {"destination": {"host": "reviews", "subset": "stable"}, "weight": 90}
            ]}]}
        }));
        let detail = cr_detail(&obj, &ar);
        let summary = detail.configuration_summary.expect("mesh summary");
        assert_eq!(summary_values(&summary, "Hosts"), ["reviews.example.test"]);
        assert_eq!(summary_values(&summary, "Routes"), ["HTTP 1 · TLS 0 · TCP 0 (1 total)"]);
        assert!(summary_values(&summary, "Destinations and weights").iter().any(|value| value.contains("configured weight 90")));
    }

    #[test]
    fn cr_detail_serialises_exactly_the_documented_keys() {
        let d = cr_detail(&object(json!({"metadata": {"name": "w1"}})), &widget_ar());
        let value = serde_json::to_value(&d).expect("json");
        let mut keys: Vec<&str> = value.as_object().expect("object").keys().map(String::as_str).collect();
        keys.sort_unstable();
        let mut want = vec![
            "name", "namespace", "api_version", "kind", "age", "created", "deletion_timestamp",
            "generation", "observed_generation", "phase", "conditions", "labels", "annotations",
            "owners", "finalizers", "configuration_summary",
        ];
        want.sort_unstable();
        assert_eq!(keys, want);
        let owner = serde_json::to_value(CustomResourceOwner { kind: "K".into(), name: "n".into(), controller: true })
            .expect("json");
        assert_eq!(owner, json!({"kind": "K", "name": "n", "controller": true}));
    }

    fn summary_values<'a>(summary: &'a CustomResourceConfigurationSummary, label: &str) -> Vec<&'a str> {
        summary.fields.iter().find(|field| field.label == label)
            .map(|field| field.values.iter().map(String::as_str).collect())
            .unwrap_or_default()
    }

    #[test]
    fn mesh_summary_virtual_service_shows_hosts_gateways_routes_and_configured_weights() {
        let spec = json!({
            "hosts": ["garita-detail-preview.mesh-uat.svc.cluster.local"],
            "gateways": ["mesh"],
            "http": [{"route": [
                {"destination": {"host": "garita-detail-preview.mesh-uat.svc.cluster.local", "subset": "stable"}, "weight": 80},
                {"destination": {"host": "garita-detail-preview.mesh-uat.svc.cluster.local", "subset": "canary"}, "weight": 20}
            ]}],
            "privateKey": "do-not-export"
        });
        let summary = mesh_configuration_summary("networking.istio.io", "v1", "VirtualService", &spec).expect("known mesh kind");
        assert_eq!(summary_values(&summary, "Hosts"), ["garita-detail-preview.mesh-uat.svc.cluster.local"]);
        assert_eq!(summary_values(&summary, "Gateways"), ["mesh"]);
        assert_eq!(summary_values(&summary, "Routes"), ["HTTP 1 · TLS 0 · TCP 0 (1 total)"]);
        assert_eq!(summary_values(&summary, "Destinations and weights"), [
            "HTTP route 1 → garita-detail-preview.mesh-uat.svc.cluster.local (subset stable, configured weight 80)",
            "HTTP route 1 → garita-detail-preview.mesh-uat.svc.cluster.local (subset canary, configured weight 20)",
        ]);
        let rendered = serde_json::to_string(&summary).expect("summary JSON");
        assert!(!rendered.contains("do-not-export"));
        assert!(!rendered.contains("privateKey"));
    }

    #[test]
    fn mesh_summary_destination_rule_shows_hosts_subsets_and_policy_fields() {
        let spec = json!({
            "host": "garita-detail-preview.mesh-uat.svc.cluster.local",
            "subsets": [{"name": "stable"}, {"name": "canary"}],
            "trafficPolicy": {
                "loadBalancer": {"simple": "ROUND_ROBIN"}
            }
        });
        let summary = mesh_configuration_summary("networking.istio.io", "v1", "DestinationRule", &spec).expect("known mesh kind");
        assert_eq!(summary_values(&summary, "Hosts"), ["garita-detail-preview.mesh-uat.svc.cluster.local"]);
        assert_eq!(summary_values(&summary, "Subsets"), ["stable", "canary"]);
        assert_eq!(summary_values(&summary, "Load balancer"), ["ROUND_ROBIN"]);
        assert_eq!(summary_values(&summary, "Traffic policy fields"), ["Load balancer"]);
    }

    #[test]
    fn mesh_summary_istio_gateway_shows_selectors_and_server_ports_protocols_and_hosts() {
        let spec = json!({
            "selector": {"app.kubernetes.io/name": "garita-detail-gateway-preview"},
            "servers": [{
                "port": {"number": 18080, "name": "http-preview", "protocol": "HTTP"},
                "hosts": ["preview.mesh-uat.example.test"]
            }]
        });
        let summary = mesh_configuration_summary("networking.istio.io", "v1", "Gateway", &spec).expect("known mesh kind");
        assert_eq!(summary_values(&summary, "Selectors"), ["app.kubernetes.io/name=garita-detail-gateway-preview"]);
        assert_eq!(summary_values(&summary, "Servers"), ["1"]);
        assert_eq!(summary_values(&summary, "Ports, protocols, and hosts"), [
            "Server 1: http-preview / 18080 / HTTP · preview.mesh-uat.example.test",
        ]);
    }

    #[test]
    fn mesh_summary_gateway_api_gateway_shows_class_and_listener_configuration() {
        let spec = json!({
            "gatewayClassName": "istio",
            "listeners": [{"name": "https", "port": 443, "protocol": "HTTPS", "hostname": "*.example.test"}]
        });
        let summary = mesh_configuration_summary("gateway.networking.k8s.io", "v1", "Gateway", &spec)
            .expect("known mesh kind");
        assert_eq!(summary_values(&summary, "Gateway class"), ["istio"]);
        assert_eq!(summary_values(&summary, "Listeners"), ["1"]);
        assert_eq!(summary_values(&summary, "Listener ports, protocols, and hosts"), [
            "https: 443 / HTTPS · *.example.test",
        ]);
    }

    #[test]
    fn mesh_summary_gateway_api_http_route_shows_parents_hosts_rules_backends_and_weights() {
        let spec = json!({
            "parentRefs": [{"group": "", "kind": "Service", "name": "garita-detail-preview", "port": 8080}],
            "hostnames": ["route-preview.mesh-uat.example.test"],
            "rules": [{"backendRefs": [{"name": "reviews", "port": 9080, "weight": 1}]}]
        });
        let summary = mesh_configuration_summary("gateway.networking.k8s.io", "v1", "HTTPRoute", &spec).expect("known mesh kind");
        assert_eq!(summary_values(&summary, "Parent refs"), ["Service/garita-detail-preview port 8080"]);
        assert_eq!(summary_values(&summary, "Hostnames"), ["route-preview.mesh-uat.example.test"]);
        assert_eq!(summary_values(&summary, "Rules"), ["1"]);
        assert_eq!(summary_values(&summary, "Backends and weights"), ["Rule 1 → Service/reviews (configured weight 1)"]);
    }

    #[test]
    fn mesh_summary_istio_policies_show_configuration_without_evaluating_effective_policy() {
        let auth = json!({
            "action": "DENY",
            "selector": {"matchLabels": {"app": "payments"}},
            "rules": [{"to": [{"operation": {"methods": ["POST"]}}]}]
        });
        let auth_summary = mesh_configuration_summary("security.istio.io", "v1", "AuthorizationPolicy", &auth).expect("known mesh kind");
        assert_eq!(summary_values(&auth_summary, "Action"), ["DENY"]);
        assert_eq!(summary_values(&auth_summary, "Workload selector"), ["app=payments"]);
        assert_eq!(summary_values(&auth_summary, "Rules"), ["1"]);

        let peer = json!({
            "selector": {"matchLabels": {"app": "payments"}},
            "mtls": {"mode": "STRICT"},
            "portLevelMtls": {"8080": {"mode": "PERMISSIVE"}}
        });
        let peer_summary = mesh_configuration_summary("security.istio.io", "v1", "PeerAuthentication", &peer).expect("known mesh kind");
        assert_eq!(summary_values(&peer_summary, "Workload selector"), ["app=payments"]);
        assert_eq!(summary_values(&peer_summary, "mTLS mode"), ["STRICT"]);
        assert_eq!(summary_values(&peer_summary, "Port-level mTLS overrides"), ["8080: PERMISSIVE"]);
    }

    fn values(group: &str, kind: &str, spec: serde_json::Value, label: &str) -> Vec<String> {
        let summary = mesh_configuration_summary(group, "v1", kind, &spec).expect("known mesh kind");
        summary_values(&summary, label).into_iter().map(String::from).collect()
    }

    #[test]
    fn mesh_summary_states_what_an_absent_policy_field_means() {
        let auth = |spec, label| values("security.istio.io", "AuthorizationPolicy", spec, label);
        assert_eq!(auth(json!({}), "Action"), ["ALLOW (default)"]);
        assert_eq!(auth(json!({}), "Workload selector"), [ALL_WORKLOADS]);
        assert_eq!(auth(json!({}), "Rules"), ["0 (allows nothing)"]);
        assert_eq!(auth(json!({"action": "DENY"}), "Rules"), ["0 (never matches)"]);
        assert_eq!(auth(json!({"rules": [{"to": [{}]}, {}]}), "Rules"), ["2 (one matches every request)"]);
        assert_eq!(auth(json!({"rules": [{"from": [{}]}]}), "Rules"), ["1"]);
        assert_eq!(auth(json!({"action": "CUSTOM", "provider": {"name": "ext-authz"}}), "Action"), ["CUSTOM (provider ext-authz)"]);
        let peer = |spec, label| values("security.istio.io", "PeerAuthentication", spec, label);
        assert_eq!(peer(json!({}), "Workload selector"), [ALL_WORKLOADS]);
        assert_eq!(peer(json!({}), "mTLS mode"), ["Default (inherit)"]);
        assert_eq!(peer(json!({}), "Port-level mTLS overrides"), ["None"]);
        let vs = |spec, label| values("networking.istio.io", "VirtualService", spec, label);
        assert_eq!(vs(json!({"hosts": ["reviews"]}), "Gateways"), ["mesh (default)"]);
        assert_eq!(vs(json!({}), "Hosts"), ["None (a delegate VirtualService)"]);
        assert_eq!(vs(json!({}), "Gateways"), ["Set by the VirtualService that delegates to this one"]);
        assert_eq!(values("networking.istio.io", "Gateway", json!({}), "Selectors"), ["All workloads"]);
        let route = |label| values("gateway.networking.k8s.io", "HTTPRoute", json!({"rules": [{"filters": [{"type": "RequestRedirect"}]}]}), label);
        assert_eq!(route("Hostnames"), ["Any hostname the parent accepts"]);
        assert_eq!(route("Backends and weights"), ["Rule 1 → redirect"]);
    }

    #[test]
    fn mesh_summary_keeps_a_label_with_an_empty_value() {
        let spec = json!({"selector": {"matchLabels": {"canary": "", "app": "payments"}}});
        let mut shown = values("security.istio.io", "PeerAuthentication", spec, "Workload selector");
        shown.sort();
        assert_eq!(shown, ["app=payments", "canary="]);
    }

    #[test]
    fn mesh_summary_names_routes_without_destinations() {
        let spec = json!({"http": [
            {"delegate": {"name": "reviews", "namespace": "team-a"}}, {"redirect": {"uri": "/x"}}, {"directResponse": {"status": 503}}
        ]});
        assert_eq!(values("networking.istio.io", "VirtualService", spec, "Destinations and weights"), [
            "HTTP route 1 → delegate VirtualService team-a/reviews", "HTTP route 2 → redirect", "HTTP route 3 → direct response",
        ]);
    }

    #[test]
    fn mesh_summary_marks_unscanned_routes_even_at_the_item_limit() {
        let mut routes: Vec<_> = (0..SUMMARY_ITEM_LIMIT).map(|_| json!({"route": [{"destination": {"host": "h"}}]})).collect();
        routes.resize(SUMMARY_ROUTE_SCAN_LIMIT + 1, json!({}));
        let shown = values("networking.istio.io", "VirtualService", json!({"http": routes}), "Destinations and weights");
        assert_eq!((shown.len(), shown.last().map(String::as_str)), (SUMMARY_ITEM_LIMIT + 1, Some("Additional routes omitted")));
    }

    #[test]
    fn mesh_summary_destination_rule_shows_subset_policies_and_the_tls_mode() {
        let spec = json!({
            "subsets": [{"name": "v3", "trafficPolicy": {"loadBalancer": {"simple": "ROUND_ROBIN"}}}, {"name": "v4"}],
            "trafficPolicy": {"tls": {"mode": "DISABLE"}, "tunnel": {}, "proxyProtocol": {}, "retryBudget": {}}
        });
        let rule = |label| values("networking.istio.io", "DestinationRule", spec.clone(), label);
        assert_eq!(rule("Subsets"), ["v3 (own traffic policy)", "v4"]);
        assert_eq!(rule("Load balancer"), [NOT_CONFIGURED]);
        assert_eq!(rule("Traffic policy fields"), ["TLS (DISABLE)", "Tunnel", "Proxy protocol", "Retry budget"]);
    }

    #[test]
    fn summary_text_drops_characters_that_hide_or_reorder_text() {
        assert_eq!(bounded_summary_text("a\u{202E}b\u{200B}c\u{2066}d\n").as_deref(), Some("abcd"));
        assert_eq!(bounded_summary_text("\u{200B}"), None);
    }

    #[test]
    fn mesh_summary_says_once_that_destinations_are_omitted() {
        let routes = |count: usize| {
            let route: Vec<_> = (0..count).map(|i| json!({"destination": {"host": format!("h{}", i)}})).collect();
            json!([{ "route": route }])
        };
        let spec = json!({"http": routes(9), "tls": routes(1), "tcp": routes(1)});
        let summary = mesh_configuration_summary("networking.istio.io", "v1", "VirtualService", &spec).expect("known mesh kind");
        let values = summary_values(&summary, "Destinations and weights");
        assert_eq!(values.len(), SUMMARY_ITEM_LIMIT + 1);
        assert_eq!(values.iter().filter(|v| **v == "Additional destinations omitted").count(), 1);
    }

    #[test]
    fn mesh_summary_targeted_authorization_policy_shows_targets_not_an_empty_selector() {
        let target = json!({"group": "", "kind": "Service", "name": "payments"});
        for spec in [json!({"targetRefs": [target.clone()]}), json!({"targetRefs": [], "targetRef": target.clone()})] {
            let summary = mesh_configuration_summary("security.istio.io", "v1", "AuthorizationPolicy", &spec).expect("known mesh kind");
            assert_eq!(summary_values(&summary, "Targets"), ["Service/payments"]);
            assert!(summary_values(&summary, "Workload selector").is_empty());
        }
        let untargeted = mesh_configuration_summary("security.istio.io", "v1", "AuthorizationPolicy", &json!({"targetRefs": []})).expect("known mesh kind");
        assert_eq!(summary_values(&untargeted, "Workload selector"), [ALL_WORKLOADS]);
        assert!(summary_values(&untargeted, "Targets").is_empty());
    }

    #[test]
    fn mesh_summary_uses_only_supported_group_kind_and_version_shapes() {
        let spec = json!({"hosts": ["example.test"]});
        assert!(mesh_configuration_summary("other.example.io", "v1", "VirtualService", &spec).is_none());
        assert!(mesh_configuration_summary("networking.istio.io", "v9", "VirtualService", &spec).is_none());
        assert!(mesh_configuration_summary("networking.istio.io", "v1", "UnknownMeshKind", &spec).is_none());
    }

    // ---- cr_journal_kind ---------------------------------------------------

    #[test]
    fn cr_journal_kind_is_plural_dot_group() {
        assert_eq!(cr_journal_kind("widgets", "acme.io"), "widgets.acme.io");
    }
}
