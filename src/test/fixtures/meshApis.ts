import type { CustomResourceDetail, HttpRouteInfo, MeshApis, MeshGroup, MeshResource, NamespaceRow } from "../../types/k8s";

const resources = (kinds: string[], version = "v1", namespaced = true): MeshResource[] => kinds.map((kind) => ({
  kind,
  plural: ({
    AuthorizationPolicy: "authorizationpolicies",
    CiliumClusterwideNetworkPolicy: "ciliumclusterwidenetworkpolicies",
    CiliumNetworkPolicy: "ciliumnetworkpolicies",
    DestinationRule: "destinationrules",
    GRPCRoute: "grpcroutes",
    HTTPRoute: "httproutes",
    PeerAuthentication: "peerauthentications",
    ProxyDefaults: "proxydefaults",
    RequestAuthentication: "requestauthentications",
    ServiceEntry: "serviceentries",
    ServiceIntentions: "serviceintentions",
    TargetGroupPolicy: "targetgrouppolicies",
    WorkloadEntry: "workloadentries",
    WorkloadGroup: "workloadgroups",
  } as Record<string, string>)[kind] ?? `${kind.toLowerCase()}s`,
  version,
  namespaced,
}));

const group = (name: string, kinds: string[], version = "v1", namespaced = true): MeshGroup => ({
  group: name,
  preferred_version: version,
  resources: resources(kinds, version, namespaced),
});

const ciliumGroup = group("cilium.io", ["CiliumEnvoyConfig", "CiliumNetworkPolicy", "CiliumClusterwideNetworkPolicy"], "v2");
ciliumGroup.resources.find((resource) => resource.kind === "CiliumClusterwideNetworkPolicy")!.namespaced = false;

const mesh = (name: string, label: string, groups: MeshGroup[], over: Partial<MeshApis> = {}): MeshApis => ({
  mesh: name,
  label,
  first_class: ["istio", "linkerd", "cilium", "gamma"].includes(name),
  looked_for: [`${name}.io`],
  marker_group: `${name}.io`,
  marker_kind: "Marker",
  state: "installed",
  message: "",
  groups,
  ...over,
});

/** Discovery rows used by sidebar rendering tests. No cluster calls or ResourceType registry entries. */
export const MOCK_MESH_APIS: MeshApis[] = [
  mesh("istio", "Istio", [
    group("networking.istio.io", ["VirtualService", "DestinationRule", "Gateway", "ServiceEntry", "Sidecar", "WorkloadEntry", "WorkloadGroup", "EnvoyFilter", "ProxyConfig"]),
    group("security.istio.io", ["PeerAuthentication", "AuthorizationPolicy", "RequestAuthentication"]),
    group("telemetry.istio.io", ["Telemetry"]),
    group("extensions.istio.io", ["WasmPlugin"]),
    group("sailoperator.io", ["Istio", "IstioRevision", "IstioRevisionTag", "IstioCNI", "ZTunnel"]),
  ]),
  mesh("linkerd", "Linkerd", [
    group("policy.linkerd.io", ["Server", "ServerAuthorization", "AuthorizationPolicy", "MeshTLSAuthentication", "NetworkAuthentication", "HTTPRoute"]),
    group("workload.linkerd.io", ["ExternalWorkload"]),
  ]),
  mesh("cilium", "Cilium", [
    ciliumGroup,
  ]),
  mesh("gamma", "Gateway API", [group("gateway.networking.k8s.io", ["HTTPRoute", "GRPCRoute"]) ]),
  mesh("consul", "Consul", [group("consul.hashicorp.com", ["ServiceIntentions", "ProxyDefaults"], "v1alpha1")], { first_class: false }),
  mesh("kuma", "Kuma / Kong Mesh", [], { first_class: false, state: "absent" }),
  mesh("aws-lattice", "AWS Lattice", [group("application-networking.k8s.aws", ["TargetGroupPolicy"], "v1alpha1")], { first_class: false }),
];

export const MOCK_MESH_NAMESPACES: NamespaceRow[] = [
  { name: "payments", phase: "Active", age: "12d", labels: { "istio-injection": "enabled" }, annotations: { "linkerd.io/inject": "enabled" }, deletion_timestamp: null, conditions: [], finalizers: [] },
  { name: "catalog", phase: "Active", age: "8d", labels: { "istio.io/rev": "stable" }, annotations: { "linkerd.io/inject": "ingress" }, deletion_timestamp: null, conditions: [], finalizers: [] },
  { name: "batch", phase: "Active", age: "3d", labels: { "istio-injection": "disabled" }, annotations: {}, deletion_timestamp: null, conditions: [], finalizers: [] },
];

export const MOCK_MESH_ROUTES: HttpRouteInfo[] = [
  { name: "reviews", namespace: "payments", parent_refs: ["Service/reviews"], hostnames: ["reviews.example.test"], rule_count: 1, status: "Accepted", age: "2d" },
  { name: "storefront", namespace: "catalog", parent_refs: ["Gateway/public"], hostnames: ["shop.example.test"], rule_count: 2, status: "Accepted", age: "4d" },
];

/** Example objects for checking the shared CRD detail panel without a live cluster. */
export const MOCK_MESH_RESOURCE_DETAILS: Record<string, CustomResourceDetail> = {
  "virtualservices.networking.istio.io": {
    name: "reviews-route",
    namespace: "payments",
    api_version: "networking.istio.io/v1",
    kind: "VirtualService",
    age: "2d",
    created: "2026-12-14T09:30:00Z",
    deletion_timestamp: null,
    generation: 2,
    observed_generation: 2,
    phase: "",
    conditions: [],
    labels: {},
    annotations: {},
    owners: [],
    finalizers: [],
    configuration_summary: {
      fields: [
        { label: "Hosts", values: ["reviews.example.test"] },
        { label: "Gateways", values: ["mesh-uat/public"] },
        { label: "Routes", values: ["HTTP 1 · TLS 0 · TCP 0 (1 total)"] },
        { label: "Destinations and weights", values: ["HTTP route 1 → reviews.payments.svc.cluster.local (subset stable) (configured weight 80)"] },
      ],
    },
  },
  "destinationrules.networking.istio.io": {
    name: "reviews-policy",
    namespace: "payments",
    api_version: "networking.istio.io/v1",
    kind: "DestinationRule",
    age: "2d",
    created: "2026-12-14T09:30:00Z",
    deletion_timestamp: null,
    generation: 3,
    observed_generation: 3,
    phase: "",
    conditions: [],
    labels: { "app.kubernetes.io/name": "reviews", "istio.io/rev": "stable" },
    annotations: { "mesh.garita.dev/fixture": "Istio DestinationRule detail preview" },
    owners: [{ kind: "Service", name: "reviews", controller: false }],
    finalizers: [],
    configuration_summary: {
      fields: [
        { label: "Hosts", values: ["reviews.payments.svc.cluster.local"] },
        { label: "Subsets", values: ["stable", "canary"] },
        { label: "Load balancer", values: ["LEAST_REQUEST"] },
        { label: "Traffic policy fields", values: ["Connection pool", "Load balancer", "Outlier detection"] },
      ],
    },
  },
  "gateways.networking.istio.io": {
    name: "public",
    namespace: "mesh-uat",
    api_version: "networking.istio.io/v1",
    kind: "Gateway",
    age: "2d",
    created: "2026-12-14T09:30:00Z",
    deletion_timestamp: null,
    generation: 1,
    observed_generation: 1,
    phase: "",
    conditions: [],
    labels: {},
    annotations: {},
    owners: [],
    finalizers: [],
    configuration_summary: {
      fields: [
        { label: "Selectors", values: ["istio=ingressgateway"] },
        { label: "Servers", values: ["1"] },
        { label: "Ports, protocols, and hosts", values: ["Server 1: https / 443 / HTTPS · *.example.test"] },
      ],
    },
  },
  "servers.policy.linkerd.io": {
    name: "payments-api",
    namespace: "payments",
    api_version: "policy.linkerd.io/v1beta3",
    kind: "Server",
    age: "5d",
    created: "2026-12-11T12:15:00Z",
    deletion_timestamp: null,
    generation: 1,
    observed_generation: 1,
    phase: "Ready",
    conditions: [{ type_: "Ready", status: "True", reason: "Accepted", message: "Server policy is active.", last_transition: "2026-12-11T12:15:00Z" }],
    labels: { "app.kubernetes.io/name": "payments-api", "linkerd.io/control-plane-ns": "linkerd" },
    annotations: { "mesh.garita.dev/fixture": "Linkerd Server detail preview" },
    owners: [],
    finalizers: ["policy.linkerd.io/finalizer"],
  },
};
