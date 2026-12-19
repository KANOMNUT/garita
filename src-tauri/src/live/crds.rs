//! Custom resource commands (v2.4.1, D19) on a built-in API group. The harness never writes
//! cluster-scoped objects (T51-6) and kind ships no CRD, so a Role in the test's own namespace
//! stands in for a custom resource: it passes `cr_request` (non-empty group), runs the
//! `ReplaceTarget::Custom` arm, the dry run, the conflict and the delete on a real API server.
use super::{eventually, Ns};
use crate::commands::crds;

const GROUP: &str = "rbac.authorization.k8s.io";
const NAME: &str = "garita-cr";

/// The CRD fields every custom resource command takes, for a namespaced `Role` in `ns`.
struct Role {
    ctx: String,
    ns: String,
}

impl Role {
    async fn get(&self) -> Result<Option<crds::CustomResourceDetail>, String> {
        crds::get_custom_resource(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(),
        )
        .await
    }

    async fn yaml(&self) -> Result<String, String> {
        crds::get_custom_resource_yaml(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(),
        )
        .await
    }

    async fn neat(&self) -> Result<crate::commands::pods::NeatYaml, String> {
        crds::get_custom_resource_yaml_neat(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(),
        )
        .await
    }

    async fn preview(&self, yaml: String) -> Result<crate::commands::pods::YamlSavePreview, String> {
        crds::preview_custom_resource_yaml(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(), yaml,
        )
        .await
    }

    async fn apply(&self, yaml: String) -> Result<(), String> {
        crds::apply_custom_resource_yaml(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(), yaml,
        )
        .await
    }

    async fn delete(&self) -> Result<(), String> {
        crds::delete_custom_resource(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), NAME.into(),
        )
        .await
    }

    async fn json(&self, name: &str) -> Result<serde_json::Value, String> {
        crds::get_custom_resource_json(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), name.into(),
        )
        .await
    }

    async fn patch(&self, name: &str, patch: serde_json::Value, dry_run: Option<bool>) -> Result<String, String> {
        crds::patch_custom_resource(
            self.ctx.clone(), GROUP.into(), "v1".into(), "Role".into(), "roles".into(),
            "Namespaced".into(), self.ns.clone(), name.into(), patch, dry_run,
        )
        .await
    }
}

#[tokio::test]
#[ignore]
async fn custom_resource_read_preview_save_delete_on_a_builtin_group() {
    let Some(ctx) = super::ctx() else { return };
    let ns = Ns::create(&ctx).await;
    ns.kubectl(&["create", "role", NAME, "--verb=get", "--resource=pods"]).await.unwrap();
    let role = Role { ctx: ctx.clone(), ns: ns.name.clone() };
    let verbs = || ns.kubectl(&["get", "role", NAME, "-o", "jsonpath={.rules[0].verbs[*]}"]);

    // Reads.
    let detail = role.get().await.unwrap().expect("the role exists");
    println!("detail: kind={} api_version={} namespace={}", detail.kind, detail.api_version, detail.namespace);
    assert_eq!(detail.kind, "Role");
    assert_eq!(detail.name, NAME);
    assert_eq!(detail.namespace, ns.name);
    assert_eq!(detail.api_version, "rbac.authorization.k8s.io/v1");
    let yaml = role.yaml().await.unwrap();
    assert!(yaml.contains("kind: Role"), "{yaml}");
    let neat = role.neat().await.unwrap();
    assert!(neat.yaml.contains("kind: Role"), "{}", neat.yaml);
    assert!(!neat.yaml.contains("managedFields"), "{}", neat.yaml);
    assert!(neat.hidden.iter().any(|p| p == "metadata.managedFields"), "{:?}", neat.hidden);

    let edit = |f: &dyn Fn(&mut serde_yaml::Value)| {
        let mut v: serde_yaml::Value = serde_yaml::from_str(&yaml).unwrap();
        f(&mut v);
        serde_yaml::to_string(&v).unwrap()
    };
    let set_verbs = |v: &mut serde_yaml::Value| {
        v["rules"][0]["verbs"] = serde_yaml::Value::Sequence(vec!["get".into(), "list".into()]);
    };
    let changed = edit(&set_verbs);

    // Preview: ok, and the dry run wrote nothing.
    let p = role.preview(changed.clone()).await.unwrap();
    println!("preview ok: outcome={} dropped={:?}", p.outcome, p.dropped_paths);
    assert_eq!(p.outcome, "ok", "{}", p.message);
    assert_eq!(p.result["rules"][0]["verbs"], serde_json::json!(["get", "list"]));
    assert!(p.dropped_paths.is_empty());
    assert_eq!(verbs().await.unwrap(), "get");

    // A stale resourceVersion is a conflict.
    let stale = edit(&|v| {
        set_verbs(v);
        v["metadata"]["resourceVersion"] = "1".into();
    });
    let p = role.preview(stale).await.unwrap();
    println!("preview stale: {} / {}", p.outcome, p.message);
    assert_eq!(p.outcome, "conflict");

    // YAML that does not parse is invalid, with no cluster call needed.
    let p = role.preview("a: [".into()).await.unwrap();
    assert_eq!(p.outcome, "invalid");

    // Save.
    role.apply(changed).await.unwrap();
    assert_eq!(verbs().await.unwrap(), "get list");

    // Delete, then the object is gone: the read says so with None, not an error.
    role.delete().await.unwrap();
    let gone = eventually(30, || async { matches!(role.get().await, Ok(None)) }).await;
    assert!(gone, "the role still reads as present after delete");
    assert!(ns.kubectl(&["get", "role", NAME]).await.is_err());

    ns.cleanup().await;
}

/// v2.6.0 (K1.1): `get_custom_resource_json` returns the raw object and `patch_custom_resource` is a
/// JSON merge patch (maps merge by key, lists are replaced whole, `null` removes a key), with the
/// `patch_resource` reply strings. A 404 is an `Err` for both.
#[tokio::test]
#[ignore]
async fn custom_resource_json_and_merge_patch_on_a_builtin_group() {
    let Some(ctx) = super::ctx() else { return };
    let ns = Ns::create(&ctx).await;
    ns.kubectl(&["create", "role", NAME, "--verb=get", "--resource=pods"]).await.unwrap();
    let role = Role { ctx: ctx.clone(), ns: ns.name.clone() };
    let ns_ref = &ns;
    let jsonpath = |path: &'static str| async move {
        ns_ref.kubectl(&["get", "role", NAME, "-o", &format!("jsonpath={path}")]).await
    };

    // (1) The object comes back raw.
    let obj = role.json(NAME).await.unwrap();
    println!("json: apiVersion={} kind={}", obj["apiVersion"], obj["kind"]);
    assert_eq!(obj["apiVersion"], "rbac.authorization.k8s.io/v1");
    assert_eq!(obj["kind"], "Role");
    assert!(obj["metadata"]["resourceVersion"].is_string(), "{obj}");
    assert!(obj["metadata"]["managedFields"].is_array(), "{obj}");
    assert_eq!(obj["rules"][0]["verbs"], serde_json::json!(["get"]));

    let new_rules = serde_json::json!([
        { "apiGroups": [""], "resources": ["configmaps"], "verbs": ["get", "list"] }
    ]);

    // (2) A dry run says so and writes nothing.
    let msg = role.patch(NAME, serde_json::json!({ "rules": new_rules }), Some(true)).await.unwrap();
    println!("dry run: {msg}");
    assert!(msg.contains("(dry run)"), "{msg}");
    assert_eq!(jsonpath("{.rules[0].verbs[*]}").await.unwrap(), "get");

    // (3) A real patch: the list is replaced whole, a label kubectl set before survives, and a
    // `null` removes only its own key.
    ns.kubectl(&["label", "role", NAME, "kept=1"]).await.unwrap();
    let msg = role
        .patch(NAME, serde_json::json!({ "metadata": { "labels": { "patched": "yes" } }, "rules": new_rules }), None)
        .await
        .unwrap();
    println!("patch: {msg}");
    assert_eq!(msg, format!("Role/{NAME} patched"));
    assert_eq!(jsonpath("{.rules[0].verbs[*]}").await.unwrap(), "get list");
    assert_eq!(jsonpath("{.rules[*].resources[*]}").await.unwrap(), "configmaps");
    assert_eq!(jsonpath("{.metadata.labels.kept}").await.unwrap(), "1");
    assert_eq!(jsonpath("{.metadata.labels.patched}").await.unwrap(), "yes");
    role.patch(NAME, serde_json::json!({ "metadata": { "labels": { "patched": null } } }), None).await.unwrap();
    assert_eq!(jsonpath("{.metadata.labels.patched}").await.unwrap(), "");
    assert_eq!(jsonpath("{.metadata.labels.kept}").await.unwrap(), "1");

    // (4) A missing name is an Err for both, with the documented prefixes.
    let err = role.json("no-such-role").await.unwrap_err();
    println!("missing json: {err}");
    assert!(err.starts_with("Failed to get Role"), "{err}");
    let err = role.patch("no-such-role", serde_json::json!({ "metadata": { "labels": { "a": "b" } } }), None)
        .await
        .unwrap_err();
    println!("missing patch: {err}");
    assert!(err.starts_with("Failed to patch Role"), "{err}");

    ns.cleanup().await;
}
