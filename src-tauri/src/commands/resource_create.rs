use kube::{
    api::{DynamicObject, GroupVersionKind, PostParams},
    discovery::{self, Scope},
    Api,
};
use serde_json;
use serde_yaml;

use super::utils::client_for_context;

/// The namespace a create POSTs into. Scope comes from discovery, not from the YAML:
/// a cluster-scoped kind ignores a stray `metadata.namespace` (`None`); a namespaced kind needs
/// one and there is no fallback to the context's namespace (`apply_file` has one, create keeps
/// its explicit rule). `Err` is returned before anything is sent.
fn create_namespace(namespaced: bool, namespace: &str) -> Result<Option<&str>, String> {
    if !namespaced {
        Ok(None)
    } else if namespace.is_empty() {
        Err("Missing required field: metadata.namespace".to_string())
    } else {
        Ok(Some(namespace))
    }
}

#[tauri::command]
pub async fn create_resource_from_yaml(
    context: String,
    yaml: String,
    dry_run: Option<bool>,
) -> Result<String, String> {
    let dry_run = dry_run.unwrap_or(false);

    let value: serde_json::Value = serde_yaml::from_str::<serde_json::Value>(&yaml)
        .map_err(|e| format!("Invalid YAML: {}", e))?;

    let api_version = value["apiVersion"]
        .as_str()
        .unwrap_or("v1")
        .to_string();

    let kind = value["kind"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if kind.is_empty() {
        return Err("Missing required field: kind".to_string());
    }

    let namespace = value["metadata"]["namespace"]
        .as_str()
        .unwrap_or("")
        .to_string();

    let name = value["metadata"]["name"]
        .as_str()
        .unwrap_or("")
        .to_string();
    if name.is_empty() {
        return Err("Missing required field: metadata.name".to_string());
    }

    let (group, version) = match api_version.split_once('/') {
        Some((g, v)) => (g.to_string(), v.to_string()),
        None => (String::new(), api_version.clone()),
    };

    let obj: DynamicObject = serde_json::from_value(value.clone())
        .map_err(|e| format!("Invalid resource: {}", e))?;

    let client = client_for_context(&context)
        .await
        .map_err(|e| format!("Failed to connect: {}", e))?;

    // Plural and scope come from discovery: a suffix rule is wrong for irregular plurals
    // (`ServiceEntry`, `AuthorizationPolicy`, ...), and `metadata.namespace` says nothing about scope.
    let (ar, caps) = discovery::pinned_kind(&client, &GroupVersionKind::gvk(&group, &version, &kind))
        .await
        .map_err(|e| format!("Failed to discover {} {}: {}", api_version, kind, e))?;

    let (api, log_ns) = match create_namespace(matches!(caps.scope, Scope::Namespaced), &namespace)? {
        Some(ns) => (Api::<DynamicObject>::namespaced_with(client, ns, &ar), ns),
        None => (Api::<DynamicObject>::all_with(client, &ar), ""),
    };

    let pp = PostParams { dry_run, ..Default::default() };
    let created = api
        .create(&pp, &obj)
        .await
        .map(|_| ())
        .map_err(|e| format!("Failed to create: {}", e));
    if !dry_run {
        crate::app_log::log_write(&context, "create", &kind, log_ns, &name, Some(&value), &created);
    }
    created?;

    if dry_run {
        Ok(format!("{}/{} would be created (dry run)", kind, name))
    } else {
        Ok(format!("{}/{} created", kind, name))
    }
}

#[cfg(test)]
mod tests {
    use super::create_namespace;

    #[test]
    fn namespaced_kind_uses_its_namespace() {
        assert_eq!(create_namespace(true, "team-a"), Ok(Some("team-a")));
    }

    #[test]
    fn namespaced_kind_without_a_namespace_is_refused() {
        assert_eq!(
            create_namespace(true, ""),
            Err("Missing required field: metadata.namespace".to_string())
        );
    }

    #[test]
    fn cluster_scoped_kind_ignores_a_stray_namespace() {
        assert_eq!(create_namespace(false, "team-a"), Ok(None));
        assert_eq!(create_namespace(false, ""), Ok(None));
    }
}
