//! `create_resource_from_yaml` (v2.5.0 T3-8): plural and scope from discovery. Dry run only, so
//! nothing is written (T51-6 forbids cluster-scoped writes).
use super::Ns;
use crate::commands::resource_create::create_resource_from_yaml;

#[tokio::test]
#[ignore]
async fn create_dry_run_resolves_scope_from_discovery() {
    let Some(ctx) = super::ctx() else { return };
    let ns = Ns::create(&ctx).await;
    let n = ns.name.clone();

    // Namespaced kind: accepted, and the dry run wrote nothing.
    let cm = format!("apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: made-by-create\n  namespace: {n}\ndata:\n  k: v\n");
    let out = create_resource_from_yaml(ctx.clone(), cm, Some(true)).await.unwrap();
    assert_eq!(out, "ConfigMap/made-by-create would be created (dry run)");
    assert!(ns.kubectl(&["get", "cm", "made-by-create"]).await.is_err());

    // Cluster-scoped kind carrying a stray metadata.namespace: the namespace is not part of the
    // URL, and the API server accepts the body (K0.1 #6; if it ever refuses, strip it client-side).
    let role = format!("apiVersion: rbac.authorization.k8s.io/v1\nkind: ClusterRole\nmetadata:\n  name: garita-live-create\n  namespace: {n}\nrules: []\n");
    let out = create_resource_from_yaml(ctx.clone(), role, Some(true)).await.unwrap();
    assert_eq!(out, "ClusterRole/garita-live-create would be created (dry run)");

    // Namespaced kind with no namespace: refused before anything is sent.
    let bare = "apiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: no-namespace\n";
    let err = create_resource_from_yaml(ctx.clone(), bare.into(), Some(true)).await.unwrap_err();
    assert_eq!(err, "Missing required field: metadata.namespace");

    ns.cleanup().await;
}
