//! Service mesh discovery (v2.5.0, `docs/impl/service-mesh-tasks.md` A.3 and Addendum K0.1).
//!
//! One read command, `list_mesh_apis`, that reports which known meshes the cluster serves and the
//! API resources each one offers. Detection is a data table of API groups: Kubernetes has no
//! marker that says a group belongs to a mesh, so a mesh outside the table is reached through the
//! CRDs page, never found here. Nothing here talks to a mesh; it only reads API discovery, so the
//! answer is "this cluster serves these APIs", not "this mesh is running".
//!
//! The group lookup is shared with `presence.rs` (`lookup_from`): one place decides that a missing
//! API group is "absent" and any other discovery error is "unknown".

use futures::future::join_all;
use kube::discovery;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};

use super::presence::{lookup_from, GroupLookup};
use super::utils::client_for_context;

/// One row of the known-mesh table. Mirrors `MeshApis` in `src/types/k8s.ts`.
#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshApis {
    /// Table key: `istio`, `linkerd`, `cilium`, `gamma`, `consul`, `kuma`, `aws-lattice`.
    pub mesh: String,
    pub label: String,
    /// True for the four meshes with their own page.
    pub first_class: bool,
    /// The table's match rules; a rule matches the group itself and its subdomains.
    pub looked_for: Vec<String>,
    pub marker_group: String,
    /// `None` for a generic row: any served resource in a matched group counts.
    pub marker_kind: Option<String>,
    /// `installed`, `absent` or `unknown`.
    pub state: String,
    /// `""` unless `state` is `unknown` (the verbatim discovery error).
    pub message: String,
    /// Matched groups that resolved, sorted by group; present in any state.
    pub groups: Vec<MeshGroup>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshGroup {
    pub group: String,
    pub preferred_version: String,
    /// Sorted by kind; subresources excluded.
    pub resources: Vec<MeshResource>,
}

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct MeshResource {
    pub kind: String,
    pub plural: String,
    /// The preferred version if it serves the kind, else the first version that does.
    pub version: String,
    pub namespaced: bool,
}

struct MeshDef {
    mesh: &'static str,
    label: &'static str,
    first_class: bool,
    looked_for: &'static [&'static str],
    marker_group: &'static str,
    /// `(plural, kind)` that must be served; `None` for a generic row.
    marker: Option<(&'static str, &'static str)>,
}

/// The known-mesh table, in the order the rows are returned.
const MESHES: &[MeshDef] = &[
    MeshDef {
        mesh: "istio",
        label: "Istio",
        first_class: true,
        looked_for: &["istio.io", "sailoperator.io"],
        marker_group: "networking.istio.io",
        marker: Some(("virtualservices", "VirtualService")),
    },
    MeshDef {
        mesh: "linkerd",
        label: "Linkerd",
        first_class: true,
        looked_for: &["linkerd.io"],
        marker_group: "policy.linkerd.io",
        marker: Some(("servers", "Server")),
    },
    MeshDef {
        mesh: "cilium",
        label: "Cilium",
        first_class: true,
        looked_for: &["cilium.io"],
        marker_group: "cilium.io",
        marker: Some(("ciliumenvoyconfigs", "CiliumEnvoyConfig")),
    },
    MeshDef {
        mesh: "gamma",
        label: "Mesh routes",
        first_class: true,
        looked_for: &["gateway.networking.k8s.io"],
        marker_group: "gateway.networking.k8s.io",
        marker: Some(("httproutes", "HTTPRoute")),
    },
    MeshDef {
        mesh: "consul",
        label: "Consul",
        first_class: false,
        looked_for: &["consul.hashicorp.com"],
        marker_group: "consul.hashicorp.com",
        marker: None,
    },
    MeshDef {
        mesh: "kuma",
        label: "Kuma / Kong Mesh",
        first_class: false,
        looked_for: &["kuma.io"],
        marker_group: "kuma.io",
        marker: None,
    },
    MeshDef {
        mesh: "aws-lattice",
        label: "AWS Gateway API Controller (VPC Lattice)",
        first_class: false,
        looked_for: &["application-networking.k8s.aws"],
        marker_group: "application-networking.k8s.aws",
        marker: None,
    },
];

/// A rule matches the group itself and its subdomains (`istio.io` matches `networking.istio.io`
/// but not `notistio.io`).
fn rule_matches(rule: &str, group: &str) -> bool {
    group == rule || group.strip_suffix(rule).is_some_and(|head| head.ends_with('.'))
}

fn def_matches(def: &MeshDef, group: &str) -> bool {
    def.looked_for.iter().any(|rule| rule_matches(rule, group))
}

/// Every served group some table row looks for, deduplicated and sorted.
fn matched_groups(served: &[String]) -> BTreeSet<String> {
    served
        .iter()
        .filter(|g| MESHES.iter().any(|d| def_matches(d, g)))
        .cloned()
        .collect()
}

/// One group's resources. The version of a resource is the first version that serves its plural,
/// preferred first (`lookup_from` orders them); a plural served at several versions is one row.
/// `None` when the lookup did not resolve, or has no version at all.
fn mesh_group(group: &str, lookup: &GroupLookup) -> Option<MeshGroup> {
    let GroupLookup::Served(versions) = lookup else { return None };
    let preferred_version = versions.first()?.0.clone();
    let mut by_plural: BTreeMap<&str, MeshResource> = BTreeMap::new();
    for (version, resources) in versions {
        for r in resources {
            // kube's parser already leaves subresources out; a plural with a slash is one anyway.
            if r.plural.contains('/') {
                continue;
            }
            by_plural.entry(r.plural.as_str()).or_insert_with(|| MeshResource {
                kind: r.kind.clone(),
                plural: r.plural.clone(),
                version: version.clone(),
                namespaced: r.namespaced,
            });
        }
    }
    let mut resources: Vec<MeshResource> = by_plural.into_values().collect();
    resources.sort_by(|a, b| a.kind.cmp(&b.kind).then_with(|| a.plural.cmp(&b.plural)));
    Some(MeshGroup { group: group.to_string(), preferred_version, resources })
}

/// `(state, message)` of one row from the lookups of its matched groups.
fn row_state(def: &MeshDef, groups: &[(&str, &GroupLookup)]) -> (&'static str, String) {
    match def.marker {
        Some((plural, _)) => match groups.iter().find(|(g, _)| *g == def.marker_group) {
            None | Some((_, GroupLookup::Missing)) => ("absent", String::new()),
            Some((_, GroupLookup::Failed(m))) => ("unknown", m.clone()),
            Some((_, GroupLookup::Served(versions))) => {
                let served = versions.iter().any(|(_, rs)| rs.iter().any(|r| r.plural == plural));
                (if served { "installed" } else { "absent" }, String::new())
            }
        },
        None => {
            let any_served = groups.iter().any(|(_, l)| {
                matches!(l, GroupLookup::Served(vs) if vs.iter().any(|(_, rs)| !rs.is_empty()))
            });
            if any_served {
                return ("installed", String::new());
            }
            match groups.iter().find_map(|(_, l)| match l {
                GroupLookup::Failed(m) => Some(m.clone()),
                _ => None,
            }) {
                Some(m) => ("unknown", m),
                None => ("absent", String::new()),
            }
        }
    }
}

fn header(def: &MeshDef) -> MeshApis {
    MeshApis {
        mesh: def.mesh.to_string(),
        label: def.label.to_string(),
        first_class: def.first_class,
        looked_for: def.looked_for.iter().map(|s| s.to_string()).collect(),
        marker_group: def.marker_group.to_string(),
        marker_kind: def.marker.map(|(_, kind)| kind.to_string()),
        state: String::new(),
        message: String::new(),
        groups: Vec::new(),
    }
}

/// Every table row from the group lookups (keyed by group name, so the groups of a row come out
/// sorted).
fn build_rows(lookups: &BTreeMap<String, GroupLookup>) -> Vec<MeshApis> {
    MESHES
        .iter()
        .map(|def| {
            let groups: Vec<(&str, &GroupLookup)> = lookups
                .iter()
                .filter(|(g, _)| def_matches(def, g))
                .map(|(g, l)| (g.as_str(), l))
                .collect();
            let (state, message) = row_state(def, &groups);
            MeshApis {
                state: state.to_string(),
                message,
                groups: groups.iter().filter_map(|(g, l)| mesh_group(g, l)).collect(),
                ..header(def)
            }
        })
        .collect()
}

/// Every row `unknown` with the message: the group list itself could not be read.
fn unknown_rows(message: &str) -> Vec<MeshApis> {
    MESHES
        .iter()
        .map(|def| MeshApis { state: "unknown".to_string(), message: message.to_string(), ..header(def) })
        .collect()
}

/// The known-mesh table with what the cluster serves. `Err` only when the client cannot be built;
/// a failed group list makes every row `unknown`, so one bad answer never hides the page.
#[tauri::command]
pub async fn list_mesh_apis(context: String) -> Result<Vec<MeshApis>, String> {
    let client = client_for_context(&context)
        .await
        .map_err(|e| format!("Failed to connect: {}", e))?;

    let served: Vec<String> = match client.list_api_groups().await {
        Ok(list) => list.groups.into_iter().map(|g| g.name).collect(),
        Err(e) => return Ok(unknown_rows(&e.to_string())),
    };

    // Each `discovery::group` lists `/apis` again (kube cannot reuse the list above); accepted,
    // as `list_api_presence` does, and bounded by the 5 min `staleTime` of the hook.
    let wanted = matched_groups(&served);
    let lookups: BTreeMap<String, GroupLookup> = join_all(wanted.iter().map(|g| {
        let client = client.clone();
        async move { (g.clone(), lookup_from(discovery::group(&client, g).await)) }
    }))
    .await
    .into_iter()
    .collect();

    Ok(build_rows(&lookups))
}

#[cfg(test)]
mod tests {
    use super::super::presence::ServedResource;
    use super::*;

    /// `(plural, kind, namespaced)`.
    type Res<'a> = (&'a str, &'a str, bool);

    /// A group served at the given versions, preferred first: `(version, resources)`.
    fn served(versions: &[(&str, &[Res])]) -> GroupLookup {
        GroupLookup::Served(
            versions
                .iter()
                .map(|(v, rs)| {
                    (
                        v.to_string(),
                        rs.iter()
                            .map(|(plural, kind, namespaced)| ServedResource {
                                plural: plural.to_string(),
                                kind: kind.to_string(),
                                namespaced: *namespaced,
                            })
                            .collect(),
                    )
                })
                .collect(),
        )
    }

    fn lookups(items: Vec<(&str, GroupLookup)>) -> BTreeMap<String, GroupLookup> {
        items.into_iter().map(|(g, l)| (g.to_string(), l)).collect()
    }

    fn row<'a>(rows: &'a [MeshApis], mesh: &str) -> &'a MeshApis {
        rows.iter().find(|r| r.mesh == mesh).expect("row present")
    }

    fn istio_groups() -> Vec<(&'static str, GroupLookup)> {
        vec![
            (
                "networking.istio.io",
                served(&[
                    ("v1", &[("virtualservices", "VirtualService", true), ("gateways", "Gateway", true)]),
                    ("v1alpha3", &[("virtualservices", "VirtualService", true), ("envoyfilters", "EnvoyFilter", true)]),
                ]),
            ),
            ("security.istio.io", served(&[("v1", &[("authorizationpolicies", "AuthorizationPolicy", true)])])),
        ]
    }

    #[test]
    fn a_rule_matches_the_group_and_its_subdomains_only() {
        assert!(rule_matches("istio.io", "istio.io"));
        assert!(rule_matches("istio.io", "networking.istio.io"));
        assert!(rule_matches("gateway.networking.k8s.io", "gateway.networking.k8s.io"));
        assert!(!rule_matches("istio.io", "notistio.io"));
        assert!(!rule_matches("istio.io", "istio.io.evil.com"));
        assert!(!rule_matches("istio.io", ""));
        assert!(!rule_matches("gateway.networking.k8s.io", "networking.k8s.io"));
    }

    #[test]
    fn the_table_is_in_the_documented_order_with_the_documented_labels() {
        let keys: Vec<&str> = MESHES.iter().map(|d| d.mesh).collect();
        assert_eq!(keys, ["istio", "linkerd", "cilium", "gamma", "consul", "kuma", "aws-lattice"]);
        let labels: Vec<&str> = MESHES.iter().map(|d| d.label).collect();
        assert_eq!(
            labels,
            ["Istio", "Linkerd", "Cilium", "Mesh routes", "Consul", "Kuma / Kong Mesh", "AWS Gateway API Controller (VPC Lattice)"]
        );
        let first_class: Vec<&str> = MESHES.iter().filter(|d| d.first_class).map(|d| d.mesh).collect();
        assert_eq!(first_class, ["istio", "linkerd", "cilium", "gamma"]);
        // A generic row has no marker kind; the others name one.
        for d in MESHES {
            assert_eq!(d.marker.is_none(), !d.first_class, "{}", d.mesh);
            // The marker group must be one the row looks for, or the row could never be installed.
            assert!(def_matches(d, d.marker_group), "{} marker group is outside its own rules", d.mesh);
        }
    }

    #[test]
    fn only_groups_a_row_looks_for_are_looked_up() {
        let served_groups: Vec<String> = [
            "apps",
            "networking.istio.io",
            "sailoperator.io",
            "notistio.io",
            "policy.linkerd.io",
            "cilium.io",
            "gateway.networking.k8s.io",
            "networking.k8s.io",
            "kuma.io",
        ]
        .iter()
        .map(|s| s.to_string())
        .collect();
        let got: Vec<String> = matched_groups(&served_groups).into_iter().collect();
        assert_eq!(
            got,
            ["cilium.io", "gateway.networking.k8s.io", "kuma.io", "networking.istio.io", "policy.linkerd.io", "sailoperator.io"]
        );
    }

    #[test]
    fn marker_served_is_installed_and_lists_its_groups_sorted() {
        let rows = build_rows(&lookups(istio_groups()));
        let istio = row(&rows, "istio");
        assert_eq!((istio.state.as_str(), istio.message.as_str()), ("installed", ""));
        assert_eq!(istio.marker_kind.as_deref(), Some("VirtualService"));
        let groups: Vec<&str> = istio.groups.iter().map(|g| g.group.as_str()).collect();
        assert_eq!(groups, ["networking.istio.io", "security.istio.io"]);
        assert_eq!(rows.len(), 7);
    }

    #[test]
    fn marker_group_missing_or_marker_plural_not_served_is_absent() {
        let rows = build_rows(&lookups(vec![]));
        for r in &rows {
            assert_eq!((r.state.as_str(), r.message.as_str()), ("absent", ""), "{}", r.mesh);
            assert!(r.groups.is_empty());
        }
        let missing = build_rows(&lookups(vec![("networking.istio.io", GroupLookup::Missing)]));
        assert_eq!(row(&missing, "istio").state, "absent");
        // The group is served but the marker plural is not: absent, and the group is still listed.
        let other = build_rows(&lookups(vec![(
            "networking.istio.io",
            served(&[("v1", &[("gateways", "Gateway", true)])]),
        )]));
        let istio = row(&other, "istio");
        assert_eq!(istio.state, "absent");
        assert_eq!(istio.groups.len(), 1);
        assert_eq!(istio.groups[0].resources[0].kind, "Gateway");
    }

    #[test]
    fn marker_group_failing_is_unknown_with_the_verbatim_message_and_is_left_out() {
        let rows = build_rows(&lookups(vec![
            ("networking.istio.io", GroupLookup::Failed("403 forbidden: no list".into())),
            ("security.istio.io", served(&[("v1", &[("authorizationpolicies", "AuthorizationPolicy", true)])])),
        ]));
        let istio = row(&rows, "istio");
        assert_eq!((istio.state.as_str(), istio.message.as_str()), ("unknown", "403 forbidden: no list"));
        let groups: Vec<&str> = istio.groups.iter().map(|g| g.group.as_str()).collect();
        assert_eq!(groups, ["security.istio.io"], "a failed group is not listed");
    }

    #[test]
    fn a_non_marker_group_failing_does_not_change_the_state_and_is_left_out() {
        let mut items = istio_groups();
        items.push(("telemetry.istio.io", GroupLookup::Failed("timeout".into())));
        let rows = build_rows(&lookups(items));
        let istio = row(&rows, "istio");
        assert_eq!((istio.state.as_str(), istio.message.as_str()), ("installed", ""));
        assert!(istio.groups.iter().all(|g| g.group != "telemetry.istio.io"));
    }

    #[test]
    fn a_generic_row_is_installed_when_any_matched_group_serves_a_resource() {
        let kuma = |items: Vec<(&str, GroupLookup)>| row(&build_rows(&lookups(items)), "kuma").state.clone();
        assert_eq!(kuma(vec![("kuma.io", served(&[("v1alpha1", &[("meshes", "Mesh", false)])]))]), "installed");
        // A served group with no resource does not count.
        assert_eq!(kuma(vec![("kuma.io", served(&[("v1alpha1", &[])]))]), "absent");
        assert_eq!(kuma(vec![("kuma.io", GroupLookup::Missing)]), "absent");
        assert_eq!(kuma(vec![]), "absent");
    }

    #[test]
    fn a_generic_row_is_unknown_only_when_nothing_is_served_and_a_group_failed() {
        let rows = build_rows(&lookups(vec![
            ("kuma.io", GroupLookup::Failed("500".into())),
            ("policy.kuma.io", GroupLookup::Missing),
        ]));
        let kuma = row(&rows, "kuma");
        assert_eq!((kuma.state.as_str(), kuma.message.as_str()), ("unknown", "500"));
        assert!(kuma.groups.is_empty());
        // One group served wins over another that failed.
        let rows = build_rows(&lookups(vec![
            ("kuma.io", GroupLookup::Failed("500".into())),
            ("policy.kuma.io", served(&[("v1alpha1", &[("meshtraces", "MeshTrace", true)])])),
        ]));
        let kuma = row(&rows, "kuma");
        assert_eq!((kuma.state.as_str(), kuma.message.as_str()), ("installed", ""));
        assert_eq!(kuma.groups.len(), 1);
    }

    #[test]
    fn version_is_the_first_version_that_serves_the_plural_preferred_first() {
        let g = mesh_group(
            "networking.istio.io",
            &served(&[
                ("v1", &[("virtualservices", "VirtualService", true)]),
                ("v1beta1", &[("virtualservices", "VirtualService", true), ("proxyconfigs", "ProxyConfig", true)]),
            ]),
        )
        .expect("group resolves");
        assert_eq!(g.preferred_version, "v1");
        let by_kind: Vec<(&str, &str)> = g.resources.iter().map(|r| (r.kind.as_str(), r.version.as_str())).collect();
        assert_eq!(by_kind, [("ProxyConfig", "v1beta1"), ("VirtualService", "v1")], "one row per plural");
    }

    #[test]
    fn resources_are_sorted_by_kind_carry_scope_and_skip_subresources() {
        let g = mesh_group(
            "cilium.io",
            &served(&[(
                "v2",
                &[
                    ("ciliumnetworkpolicies", "CiliumNetworkPolicy", true),
                    ("ciliumclusterwideenvoyconfigs", "CiliumClusterwideEnvoyConfig", false),
                    ("ciliumnetworkpolicies/status", "CiliumNetworkPolicy", true),
                ],
            )]),
        )
        .expect("group resolves");
        let kinds: Vec<(&str, bool)> = g.resources.iter().map(|r| (r.kind.as_str(), r.namespaced)).collect();
        assert_eq!(kinds, [("CiliumClusterwideEnvoyConfig", false), ("CiliumNetworkPolicy", true)]);
    }

    #[test]
    fn a_group_that_did_not_resolve_or_has_no_version_has_no_entry() {
        assert!(mesh_group("x", &GroupLookup::Missing).is_none());
        assert!(mesh_group("x", &GroupLookup::Failed("e".into())).is_none());
        assert!(mesh_group("x", &GroupLookup::Served(vec![])).is_none());
    }

    #[test]
    fn a_failed_group_list_makes_every_row_unknown_with_no_groups() {
        let rows = unknown_rows("connection refused");
        assert_eq!(rows.len(), 7);
        for r in &rows {
            assert_eq!((r.state.as_str(), r.message.as_str()), ("unknown", "connection refused"), "{}", r.mesh);
            assert!(r.groups.is_empty());
        }
        assert_eq!(rows[0].mesh, "istio");
        assert_eq!(rows[6].marker_kind, None);
    }

    #[test]
    fn rows_serialise_with_the_field_names_the_frontend_reads() {
        let rows = build_rows(&lookups(istio_groups()));
        let v = serde_json::to_value(row(&rows, "istio")).expect("serialises");
        let mut keys: Vec<&str> = v.as_object().expect("object").keys().map(String::as_str).collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            ["first_class", "groups", "label", "looked_for", "marker_group", "marker_kind", "mesh", "message", "state"]
        );
        let g = &v["groups"][0];
        let mut gk: Vec<&str> = g.as_object().expect("object").keys().map(String::as_str).collect();
        gk.sort_unstable();
        assert_eq!(gk, ["group", "preferred_version", "resources"]);
        let mut rk: Vec<&str> = g["resources"][0].as_object().expect("object").keys().map(String::as_str).collect();
        rk.sort_unstable();
        assert_eq!(rk, ["kind", "namespaced", "plural", "version"]);
        let generic = serde_json::to_value(&build_rows(&lookups(vec![]))[4]).expect("serialises");
        assert!(generic["marker_kind"].is_null());
    }
}
