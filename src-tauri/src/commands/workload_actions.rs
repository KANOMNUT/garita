use chrono::{SecondsFormat, Utc};
use k8s_openapi::api::apps::v1::{
    DaemonSet as K8sDS, Deployment as K8sDeploy, StatefulSet as K8sSTS,
};
use k8s_openapi::apimachinery::pkg::apis::meta::v1::ObjectMeta;
use kube::{
    api::{DynamicObject, ListParams, Patch, PatchParams},
    Api,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

use super::resource_edit::api_resource_for;
use super::utils::{age_from_timestamp, client_for_context, to_chrono};

#[derive(Serialize, Deserialize, Debug, Clone)]
pub struct RevisionInfo {
    pub revision: i64,
    pub image: String,
    pub age: String,
    /// The ReplicaSet's `spec.template` with `pod-template-hash` stripped (the same helper
    /// rollback uses); `Null` when the ReplicaSet has none.
    pub template: serde_json::Value,
    /// ReplicaSet `creationTimestamp`, RFC3339 (UTC); "" when absent (v2.2.0 timeline).
    pub created_at: String,
}

/// Scale a Deployment or StatefulSet to `replicas`.
#[tauri::command]
pub async fn scale_workload(
    context: String,
    namespace: String,
    kind: String,
    name: String,
    replicas: i32,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let client = client_for_context(&context).await.map_err(|e| e.to_string())?;
        let patch = json!({ "spec": { "replicas": replicas } });
        match kind.as_str() {
            "deploy" | "deployment" => {
                let api: Api<K8sDeploy> = Api::namespaced(client, &namespace);
                api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
                    .await
                    .map_err(|e| format!("Failed to scale: {}", e))?;
            }
            "sts" | "statefulset" => {
                let api: Api<K8sSTS> = Api::namespaced(client, &namespace);
                api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
                    .await
                    .map_err(|e| format!("Failed to scale: {}", e))?;
            }
            _ => return Err(format!("Unsupported kind for scale: {}", kind)),
        }
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "scale", &kind, &namespace, &name, Some(&json!({ "replicas": replicas })), &result);
    result
}

/// Rolling restart by patching spec.template.metadata.annotations with a timestamp.
#[tauri::command]
pub async fn restart_workload(
    context: String,
    namespace: String,
    kind: String,
    name: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let client = client_for_context(&context).await.map_err(|e| e.to_string())?;
        let ts = Utc::now().to_rfc3339();
        let patch = json!({
            "spec": {
                "template": {
                    "metadata": {
                        "annotations": {
                            "kubectl.kubernetes.io/restartedAt": ts
                        }
                    }
                }
            }
        });
        match kind.as_str() {
            "deploy" | "deployment" => {
                let api: Api<K8sDeploy> = Api::namespaced(client, &namespace);
                api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
                    .await
                    .map_err(|e| format!("Failed to restart: {}", e))?;
            }
            "sts" | "statefulset" => {
                let api: Api<K8sSTS> = Api::namespaced(client, &namespace);
                api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
                    .await
                    .map_err(|e| format!("Failed to restart: {}", e))?;
            }
            "ds" | "daemonset" => {
                let api: Api<K8sDS> = Api::namespaced(client, &namespace);
                api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
                    .await
                    .map_err(|e| format!("Failed to restart: {}", e))?;
            }
            _ => return Err(format!("Unsupported kind for restart: {}", kind)),
        }
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "restart", &kind, &namespace, &name, None, &result);
    result
}

#[tauri::command]
pub async fn pause_deployment(
    context: String, namespace: String, name: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let client = client_for_context(&context).await.map_err(|e| e.to_string())?;
        let api: Api<K8sDeploy> = Api::namespaced(client, &namespace);
        let patch = json!({ "spec": { "paused": true } });
        api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
            .await
            .map_err(|e| format!("Failed to pause: {}", e))?;
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "pause", "deploy", &namespace, &name, None, &result);
    result
}

#[tauri::command]
pub async fn resume_deployment(
    context: String, namespace: String, name: String,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let client = client_for_context(&context).await.map_err(|e| e.to_string())?;
        let api: Api<K8sDeploy> = Api::namespaced(client, &namespace);
        let patch = json!({ "spec": { "paused": serde_json::Value::Null } });
        api.patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
            .await
            .map_err(|e| format!("Failed to resume: {}", e))?;
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "resume", "deploy", &namespace, &name, None, &result);
    result
}

/// The ReplicaSets of a namespace as raw objects: `metadata` is the typed `ObjectMeta`, everything
/// else (`spec`, `status`) stays JSON, so a pod template keeps every field the server holds.
fn replica_sets(client: kube::Client, namespace: &str) -> Api<DynamicObject> {
    Api::namespaced_with(client, namespace, &api_resource_for("apps", "v1", "ReplicaSet", "replicasets"))
}

/// The ReplicaSet's `deployment.kubernetes.io/revision`, if present and numeric.
fn rs_revision(meta: &ObjectMeta) -> Option<i64> {
    meta.annotations
        .as_ref()
        .and_then(|a| a.get("deployment.kubernetes.io/revision"))
        .and_then(|v| v.parse::<i64>().ok())
}

fn rs_owned_by(meta: &ObjectMeta, deploy_uid: &str) -> bool {
    meta.owner_references
        .as_ref()
        .map(|refs| refs.iter().any(|r| r.uid == deploy_uid))
        .unwrap_or(false)
}

/// Remove `metadata.labels["pod-template-hash"]` (and `labels` if that leaves
/// it empty). A ReplicaSet's template carries the hash its controller added;
/// patching it back into the Deployment would make the controller compute a
/// different hash and create a duplicate ReplicaSet. `kubectl rollout undo`
/// strips it for the same reason.
fn strip_pod_template_hash(template: &mut serde_json::Value) {
    let Some(meta) = template.get_mut("metadata").and_then(|m| m.as_object_mut()) else {
        return;
    };
    let mut drop_labels = false;
    if let Some(labels) = meta.get_mut("labels").and_then(|l| l.as_object_mut()) {
        labels.remove("pod-template-hash");
        drop_labels = labels.is_empty();
    }
    if drop_labels {
        meta.remove("labels");
    }
}

/// A ReplicaSet's raw `spec.template` with `pod-template-hash` stripped, or `Null` when it has
/// none. The one value both the rollout diff (`RevisionInfo.template`) and a rollback use, so
/// the diff shows exactly what rollback writes. Raw JSON, so a field newer than this build's
/// Kubernetes types is kept.
fn revision_template(rs: &DynamicObject) -> serde_json::Value {
    match rs.data.pointer("/spec/template") {
        Some(t) if t.is_object() => {
            let mut v = t.clone();
            strip_pod_template_hash(&mut v);
            v
        }
        _ => serde_json::Value::Null,
    }
}

/// The merge patch a rollback sends to the Deployment, or `None` when the revision has no pod
/// template. A merge patch replaces arrays whole, so the revision's own `containers` and
/// `volumes` arrive intact; keys the revision lacks are not removed from the Deployment (named
/// skip, `open-items.md`).
fn rollback_patch(rs: &DynamicObject) -> Option<serde_json::Value> {
    match revision_template(rs) {
        serde_json::Value::Null => None,
        template => Some(json!({ "spec": { "template": template } })),
    }
}

#[tauri::command]
pub async fn list_rollout_history(
    context: String, namespace: String, name: String,
) -> Result<Vec<RevisionInfo>, String> {
    let client = client_for_context(&context).await
        .map_err(|e| format!("Failed to connect: {}", e))?;
    let deploy_api: Api<K8sDeploy> = Api::namespaced(client.clone(), &namespace);
    let deploy = deploy_api.get(&name).await
        .map_err(|e| format!("Failed to get deployment: {}", e))?;
    let deploy_uid = deploy.metadata.uid.clone().unwrap_or_default();

    let rss = replica_sets(client, &namespace).list(&ListParams::default()).await
        .map_err(|e| format!("Failed to list replicasets: {}", e))?;

    let mut history: Vec<RevisionInfo> = rss
        .items
        .iter()
        .filter(|rs| rs_owned_by(&rs.metadata, &deploy_uid))
        .filter_map(revision_info)
        .collect();

    history.sort_by_key(|r| std::cmp::Reverse(r.revision));
    Ok(history)
}

/// `None` when the ReplicaSet carries no revision annotation.
fn revision_info(rs: &DynamicObject) -> Option<RevisionInfo> {
    let revision = rs_revision(&rs.metadata)?;
    let image = rs
        .data
        .pointer("/spec/template/spec/containers/0/image")
        .and_then(|i| i.as_str())
        .unwrap_or_default()
        .to_string();
    let ts = rs.metadata.creation_timestamp.as_ref().map(|t| &t.0);
    let created_at = ts.map(|t| to_chrono(t).to_rfc3339_opts(SecondsFormat::Secs, true)).unwrap_or_default();
    Some(RevisionInfo { revision, image, age: age_from_timestamp(ts), created_at, template: revision_template(rs) })
}

#[tauri::command]
pub async fn rollback_deployment(
    context: String, namespace: String, name: String, revision: i64,
) -> Result<(), String> {
    let result: Result<(), String> = async {
        let client = client_for_context(&context).await
            .map_err(|e| format!("Failed to connect: {}", e))?;
        let deploy_api: Api<K8sDeploy> = Api::namespaced(client.clone(), &namespace);
        let deploy = deploy_api.get(&name).await
            .map_err(|e| format!("Failed to get deployment: {}", e))?;
        let deploy_uid = deploy.metadata.uid.clone().unwrap_or_default();

        let rss = replica_sets(client, &namespace).list(&ListParams::default()).await
            .map_err(|e| format!("Failed to list replicasets: {}", e))?;

        let target = rss
            .items
            .iter()
            .find(|rs| rs_owned_by(&rs.metadata, &deploy_uid) && rs_revision(&rs.metadata) == Some(revision))
            .ok_or_else(|| format!("Failed to roll back: revision {} not found", revision))?;

        let patch = rollback_patch(target)
            .ok_or_else(|| format!("Failed to roll back: revision {} has no pod template", revision))?;
        deploy_api
            .patch(&name, &PatchParams::default(), &Patch::Merge(&patch))
            .await
            .map_err(|e| format!("Failed to roll back: {}", e))?;
        Ok(())
    }
    .await;
    crate::app_log::log_write(&context, "rollback", "deploy", &namespace, &name, None, &result);
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn rs_from(v: serde_json::Value) -> DynamicObject {
        serde_json::from_value(v).expect("rs")
    }

    #[test]
    fn revision_info_carries_created_at() {
        let rs = rs_from(json!({
            "metadata": {"name": "web-1", "creationTimestamp": "2026-03-04T05:06:07Z",
                         "annotations": {"deployment.kubernetes.io/revision": "3"}}
        }));
        let r = revision_info(&rs).expect("revision");
        assert_eq!((r.revision, r.created_at.as_str()), (3, "2026-03-04T05:06:07Z"));
        let bare = rs_from(json!({
            "metadata": {"name": "web-2", "annotations": {"deployment.kubernetes.io/revision": "4"}}
        }));
        assert_eq!(revision_info(&bare).expect("revision").created_at, "");
        let none = rs_from(json!({"metadata": {"name": "x"}}));
        assert!(revision_info(&none).is_none());
    }

    #[test]
    fn revision_info_reads_the_first_container_image() {
        let rs = rs_from(json!({
            "metadata": {"annotations": {"deployment.kubernetes.io/revision": "1"}},
            "spec": {"template": {"spec": {"containers": [{"name": "a", "image": "nginx:1"}, {"name": "b", "image": "x"}]}}}
        }));
        assert_eq!(revision_info(&rs).expect("revision").image, "nginx:1");
        let bare = rs_from(json!({"metadata": {"annotations": {"deployment.kubernetes.io/revision": "1"}}}));
        assert_eq!(revision_info(&bare).expect("revision").image, "");
    }

    #[test]
    fn revision_and_owner_read_the_typed_metadata() {
        let rs = rs_from(json!({
            "metadata": {"annotations": {"deployment.kubernetes.io/revision": "7"},
                         "ownerReferences": [{"apiVersion": "apps/v1", "kind": "Deployment", "name": "web", "uid": "u1"}]}
        }));
        assert_eq!(rs_revision(&rs.metadata), Some(7));
        assert!(rs_owned_by(&rs.metadata, "u1"));
        assert!(!rs_owned_by(&rs.metadata, "u2"));
        let odd = rs_from(json!({"metadata": {"annotations": {"deployment.kubernetes.io/revision": "x"}}}));
        assert_eq!(rs_revision(&odd.metadata), None);
        assert!(!rs_owned_by(&odd.metadata, "u1"));
    }

    #[test]
    fn strips_hash_keeping_other_labels() {
        let mut t = json!({"metadata": {"labels": {"app": "web", "pod-template-hash": "abc123"}}, "spec": {}});
        strip_pod_template_hash(&mut t);
        assert_eq!(t, json!({"metadata": {"labels": {"app": "web"}}, "spec": {}}));
    }

    #[test]
    fn hash_as_only_label_removes_labels() {
        let mut t = json!({"metadata": {"labels": {"pod-template-hash": "abc123"}, "annotations": {"a": "b"}}});
        strip_pod_template_hash(&mut t);
        assert_eq!(t, json!({"metadata": {"annotations": {"a": "b"}}}));
    }

    #[test]
    fn no_labels_is_unchanged() {
        let mut t = json!({"metadata": {"name": "x"}, "spec": {"containers": []}});
        let before = t.clone();
        strip_pod_template_hash(&mut t);
        assert_eq!(t, before);
        let mut no_meta = json!({"spec": {}});
        let before = no_meta.clone();
        strip_pod_template_hash(&mut no_meta);
        assert_eq!(no_meta, before);
    }

    /// A ReplicaSet whose template holds a key no `k8s-openapi` struct knows, in a container
    /// (inside an array a merge patch replaces whole), at the pod spec and in the metadata.
    fn rs_with_future_fields() -> DynamicObject {
        rs_from(json!({
            "metadata": {"name": "web-1", "annotations": {"deployment.kubernetes.io/revision": "2"}},
            "spec": {"template": {
                "metadata": {"labels": {"app": "web", "pod-template-hash": "abc123"}},
                "spec": {
                    "garitaFutureField": {"on": true},
                    "containers": [{"name": "app", "image": "nginx:1", "garitaFutureContainerField": [1]}]
                }
            }}
        }))
    }

    #[test]
    fn revision_template_is_stripped_and_keeps_unknown_fields() {
        let t = revision_template(&rs_with_future_fields());
        assert_eq!(t["metadata"]["labels"], json!({"app": "web"}));
        assert_eq!(t["spec"]["containers"][0]["image"], "nginx:1");
        assert_eq!(t["spec"]["garitaFutureField"], json!({"on": true}));
        assert_eq!(t["spec"]["containers"][0]["garitaFutureContainerField"], json!([1]));
    }

    #[test]
    fn rollout_diff_template_is_what_rollback_patches() {
        let rs = rs_with_future_fields();
        let patch = rollback_patch(&rs).expect("patch");
        assert_eq!(patch, json!({"spec": {"template": revision_template(&rs)}}));
        assert_eq!(patch["spec"]["template"]["spec"]["garitaFutureField"], json!({"on": true}));
        assert_eq!(revision_info(&rs).expect("revision").template, patch["spec"]["template"]);
    }

    #[test]
    fn revision_template_without_a_template_is_null_and_rollback_refuses() {
        for rs in [
            rs_from(json!({"metadata": {"name": "x"}})),
            rs_from(json!({"spec": {"template": null}})),
            rs_from(json!({"spec": {"template": "oops"}})),
            rs_from(json!({"spec": "oops"})),
        ] {
            assert_eq!(revision_template(&rs), serde_json::Value::Null);
            assert!(rollback_patch(&rs).is_none());
        }
    }

    #[test]
    fn null_template_does_not_panic() {
        let mut t = serde_json::Value::Null;
        strip_pod_template_hash(&mut t);
        assert_eq!(t, serde_json::Value::Null);
    }
}
