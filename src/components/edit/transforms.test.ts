import { describe, it, expect } from "vitest";
import { subsetProblems, vsHostsOk, vsRoutesValid } from "../create/meshEmit";
import { mergePatch } from "./patch";
import {
  buildConfigMapNext,
  buildSecretNext,
  decodeSecretData,
  buildWorkloadNext,
  seedContainers,
  buildServiceNext,
  seedServicePorts,
  buildBindingNext,
  subjectFromLive,
  toEntries,
  seedHttpRoute,
  buildHttpRouteNext,
  seedPeerAuthentication,
  buildPeerAuthenticationNext,
  seedDestinationRule,
  buildDestinationRuleNext,
  seedVirtualService,
  buildVirtualServiceNext,
} from "./transforms";

describe("cm", () => {
  const live = { metadata: { name: "c" }, data: { a: "1", b: "2" } };

  it("untouched form yields no patch", () => {
    const next = buildConfigMapNext(live, { labels: [], annotations: [], data: toEntries(live.data) });
    expect(mergePatch(live, next)).toBeUndefined();
  });

  it("removed key becomes the null sentinel", () => {
    const next = buildConfigMapNext(live, { labels: [], annotations: [], data: [{ key: "a", value: "1" }] });
    expect(mergePatch(live, next)).toEqual({ data: { b: null } });
  });

  it("edited key emits only that key", () => {
    const next = buildConfigMapNext(live, {
      labels: [],
      annotations: [],
      data: [
        { key: "a", value: "changed" },
        { key: "b", value: "2" },
      ],
    });
    expect(mergePatch(live, next)).toEqual({ data: { a: "changed" } });
  });
});

describe("sec", () => {
  const live = {
    metadata: { name: "s" },
    type: "Opaque",
    data: { keep: btoa("same"), edit: btoa("old"), drop: btoa("gone") },
  };
  const { decoded, failedKeys } = decodeSecretData(live.data);
  const orig: Record<string, string> = {};
  for (const e of decoded) orig[e.key] = e.value;

  it("untouched form yields no patch", () => {
    const next = buildSecretNext(live, { entries: decoded, labels: [], annotations: [] }, orig, failedKeys);
    expect(mergePatch(live, next)).toBeUndefined();
  });

  it("edit and add go to stringData in cleartext", () => {
    const entries = [
      { key: "keep", value: "same" },
      { key: "edit", value: "new" },
      { key: "drop", value: "gone" },
      { key: "added", value: "x" },
    ];
    const next = buildSecretNext(live, { entries, labels: [], annotations: [] }, orig, failedKeys);
    expect(mergePatch(live, next)).toEqual({ stringData: { edit: "new", added: "x" } });
  });

  it("removal goes through data as null, not stringData", () => {
    const entries = decoded.filter((e) => e.key !== "drop");
    const next = buildSecretNext(live, { entries, labels: [], annotations: [] }, orig, failedKeys);
    expect(mergePatch(live, next)).toEqual({ data: { drop: null } });
  });

  it("both channels can appear in one patch", () => {
    const entries = [
      { key: "keep", value: "same" },
      { key: "edit", value: "new" },
    ];
    const next = buildSecretNext(live, { entries, labels: [], annotations: [] }, orig, failedKeys);
    const patch = mergePatch(live, next) as Record<string, unknown>;
    expect(patch.stringData).toEqual({ edit: "new" });
    expect(patch.data).toEqual({ drop: null });
  });

  it("an undecodable key is never deleted by omission", () => {
    const l = { ...live, data: { ...live.data, bin: "!!not base64!!" } };
    const d = decodeSecretData(l.data);
    expect(d.failedKeys).toEqual(["bin"]);
    const o: Record<string, string> = {};
    for (const e of d.decoded) o[e.key] = e.value;
    const next = buildSecretNext(l, { entries: d.decoded, labels: [], annotations: [] }, o, d.failedKeys);
    expect(mergePatch(l, next)).toBeUndefined();
  });
});

describe("deploy/sts/ds", () => {
  const live = {
    metadata: { name: "d", labels: { app: "x" } },
    spec: {
      template: {
        spec: {
          initContainers: [{ name: "init", image: "busybox" }],
          containers: [
            {
              name: "app",
              image: "app:1",
              env: [
                { name: "A", value: "1" },
                { name: "FROM", valueFrom: { secretKeyRef: { name: "s", key: "k" } } },
              ],
              volumeMounts: [{ name: "v", mountPath: "/v" }],
              livenessProbe: { httpGet: { path: "/", port: 80 } },
              futureField: { keep: true },
            },
            { name: "side", image: "side:1", securityContext: { runAsUser: 1 } },
          ],
        },
      },
    },
  };

  it("untouched form yields no patch", () => {
    const next = buildWorkloadNext(live, { containers: seedContainers(live), labels: toEntries(live.metadata.labels), annotations: [] });
    expect(mergePatch(live, next)).toBeUndefined();
  });

  it("changing one env var preserves every other field and container", () => {
    const containers = seedContainers(live);
    containers[0].env = [{ key: "A", value: "2" }];
    const next = buildWorkloadNext(live, { containers, labels: toEntries(live.metadata.labels), annotations: [] });
    const c = next.spec.template.spec.containers;
    expect(c[0].env).toEqual([
      { name: "A", value: "2" },
      { name: "FROM", valueFrom: { secretKeyRef: { name: "s", key: "k" } } },
    ]);
    expect(c[0].volumeMounts).toEqual(live.spec.template.spec.containers[0].volumeMounts);
    expect(c[0].livenessProbe).toEqual(live.spec.template.spec.containers[0].livenessProbe);
    expect(c[0].futureField).toEqual({ keep: true });
    expect(c[1]).toEqual(live.spec.template.spec.containers[1]);
    expect(next.spec.template.spec.initContainers).toEqual(live.spec.template.spec.initContainers);
    // Arrays replace wholesale: the patch carries the whole containers array.
    const patch = mergePatch(live, next) as any;
    expect(Object.keys(patch.spec.template.spec)).toEqual(["containers"]);
    expect(patch.spec.template.spec.containers).toHaveLength(2);
  });

  it("clearing a resource key keeps unmodelled resource entries", () => {
    const l = JSON.parse(JSON.stringify(live));
    l.spec.template.spec.containers[0].resources = { requests: { cpu: "1", "nvidia.com/gpu": "1" } };
    const cs = seedContainers(l);
    cs[0].resources.cpuReq = "";
    const next = buildWorkloadNext(l, { containers: cs, labels: toEntries(l.metadata.labels), annotations: [] });
    expect(next.spec.template.spec.containers[0].resources).toEqual({ requests: { "nvidia.com/gpu": "1" } });
  });
});

describe("svc ports", () => {
  const live = {
    metadata: { name: "s" },
    spec: {
      type: "NodePort",
      clusterIP: "10.0.0.1",
      sessionAffinity: "None",
      selector: { app: "x" },
      ports: [{ name: "http", port: 80, targetPort: 8080, protocol: "TCP", nodePort: 30080 }],
    },
  };
  const base = { type: "NodePort", sessionAffinity: "None", selector: toEntries(live.spec.selector) };

  it("untouched form yields no patch", () => {
    const next = buildServiceNext(live, { ...base, ports: seedServicePorts(live) });
    expect(mergePatch(live, next)).toBeUndefined();
  });

  it("editing a port keeps nodePort and never touches clusterIP", () => {
    const ports = seedServicePorts(live);
    ports[0].port = "81";
    const next = buildServiceNext(live, { ...base, ports });
    expect(next.spec.ports[0]).toEqual({ name: "http", port: 81, targetPort: 8080, protocol: "TCP", nodePort: 30080 });
    expect(next.spec.clusterIP).toBe("10.0.0.1");
  });

  it("added row is a fresh minimal object; blank rows are dropped", () => {
    const ports = [
      ...seedServicePorts(live),
      { name: "", port: "9090", targetPort: "", protocol: "UDP" },
      { name: "", port: "", targetPort: "", protocol: "TCP" },
    ];
    const next = buildServiceNext(live, { ...base, ports });
    expect(next.spec.ports).toHaveLength(2);
    expect(next.spec.ports[1]).toEqual({ port: 9090, protocol: "UDP" });
  });
});

describe("rbindings subjects", () => {
  const live = {
    metadata: { name: "b" },
    roleRef: { kind: "Role", name: "r", apiGroup: "rbac.authorization.k8s.io" },
    subjects: [
      { kind: "ServiceAccount", name: "sa", namespace: "ns" },
      { kind: "User", name: "bob", apiGroup: "rbac.authorization.k8s.io" },
    ],
  };

  it("untouched form yields no patch", () => {
    const next = buildBindingNext(live, live.subjects.map(subjectFromLive));
    expect(mergePatch(live, next)).toBeUndefined();
  });

  it("adding a subject replaces the array wholesale; roleRef untouched", () => {
    const subjects = [...live.subjects.map(subjectFromLive), { kind: "Group" as const, namespace: "", name: "devs" }];
    const next = buildBindingNext(live, subjects);
    const patch = mergePatch(live, next) as any;
    expect(Object.keys(patch)).toEqual(["subjects"]);
    expect(patch.subjects).toHaveLength(3);
    expect(patch.subjects[2]).toEqual({ kind: "Group", name: "devs", apiGroup: "rbac.authorization.k8s.io" });
  });

  it("a ServiceAccount subject gets its namespace; User/Group drop it", () => {
    const subjects = [{ kind: "User" as const, namespace: "stale", name: "bob" }];
    const next = buildBindingNext(live, subjects);
    expect(next.subjects[0].namespace).toBeUndefined();
  });
});

describe("httproute (mesh scope)", () => {
  const live: Record<string, any> = {
    metadata: { name: "reviews" },
    spec: {
      parentRefs: [
        { group: "", kind: "Service", name: "reviews", port: 9080 },
        { group: "gateway.networking.k8s.io", kind: "Gateway", name: "edge", sectionName: "https" },
      ],
      hostnames: ["shop.example.com"],
      rules: [
        {
          matches: [{ path: { type: "PathPrefix", value: "/reviews" } }],
          filters: [{ type: "RequestHeaderModifier" }],
          timeouts: { request: "5s" },
          backendRefs: [
            { name: "v1", port: 9080, weight: 90, filters: [{ type: "RequestMirror" }] },
            { name: "v2", port: 9080, weight: 10 },
            { group: "example.io", kind: "Backend", name: "legacy", port: 80 },
          ],
        },
        { filters: [{ type: "RequestRedirect" }] },
      ],
    },
  };

  it("classifies Service parents and core-Service backends as editable, the rest as read-only", () => {
    const s = seedHttpRoute(live);
    expect(s.parents.map((p) => p.editable)).toEqual([true, false]);
    expect(s.parents[1].label).toBe("Gateway/edge (section https)");
    expect(s.rules[0].backends.map((b) => b.editable)).toEqual([true, true, false]);
    expect(s.rules[0].backends[2].label).toBe("Backend/legacy (example.io)");
    expect(s.rules[1].hasBackends).toBe(false);
  });

  it("summarises what the form does not edit", () => {
    expect(seedHttpRoute(live).rules[0].summary).toBe("Matches: PathPrefix /reviews. Filters: RequestHeaderModifier. Timeouts set.");
    expect(seedHttpRoute(live).rules[1].summary).toBe("Matches: any request. Filters: RequestRedirect.");
  });

  it("untouched form yields no patch", () => {
    expect(mergePatch(live, buildHttpRouteNext(live, seedHttpRoute(live)))).toBeUndefined();
  });

  it("a weight change replaces the rules array and nothing else", () => {
    const s = seedHttpRoute(live);
    s.rules[0].backends[0].weight = "50";
    s.rules[0].backends[1].weight = "50";
    const patch = mergePatch(live, buildHttpRouteNext(live, s)) as any;
    expect(Object.keys(patch)).toEqual(["spec"]);
    expect(Object.keys(patch.spec)).toEqual(["rules"]);
    expect(patch.spec.rules[0].matches).toEqual(live.spec.rules[0].matches);
    expect(patch.spec.rules[0].backendRefs[0]).toEqual({ name: "v1", port: 9080, weight: 50, filters: [{ type: "RequestMirror" }] });
    expect(patch.spec.rules[0].backendRefs[2]).toEqual(live.spec.rules[0].backendRefs[2]);
  });

  it("blank weight and blank port delete only their own key", () => {
    const s = seedHttpRoute(live);
    s.rules[0].backends[0].weight = "";
    s.parents[0].port = "";
    const next = buildHttpRouteNext(live, s);
    expect(next.spec.rules[0].backendRefs[0]).toEqual({ name: "v1", port: 9080, filters: [{ type: "RequestMirror" }] });
    expect(next.spec.parentRefs[0]).toEqual({ group: "", kind: "Service", name: "reviews" });
  });

  it("adds a backend, drops a blank new row, and removes a backend", () => {
    const s = seedHttpRoute(live);
    s.rules[0].backends.splice(1, 1);
    s.rules[0].backends.push({ origIndex: null, editable: true, name: "v3", port: "9080", weight: "5", label: "" });
    s.rules[0].backends.push({ origIndex: null, editable: true, name: "", port: "", weight: "", label: "" });
    expect(buildHttpRouteNext(live, s).spec.rules[0].backendRefs.map((b: any) => b.name)).toEqual(["v1", "legacy", "v3"]);
  });

  it("never mutates live", () => {
    const frozen = JSON.stringify(live);
    const s = seedHttpRoute(live);
    s.rules[0].backends[0].weight = "1";
    buildHttpRouteNext(live, s);
    expect(JSON.stringify(live)).toBe(frozen);
  });
});

describe("httproute backend label", () => {
  it("falls back to Service for a backend with no kind, and to Gateway for a parent", () => {
    const s = seedHttpRoute({
      spec: {
        parentRefs: [{ group: "x.io", name: "p" }],
        rules: [{ backendRefs: [{ group: "example.io", name: "legacy", port: 80 }] }],
      },
    });
    expect(s.parents[0].label).toBe("Gateway/p (x.io)");
    expect(s.rules[0].backends[0].label).toBe("Service/legacy (example.io)");
  });
});

describe("peerauthentication", () => {
  const live: Record<string, any> = {
    metadata: { name: "reviews", namespace: "shop" },
    spec: {
      selector: { matchLabels: { app: "reviews", v: "1" } },
      mtls: { mode: "STRICT" },
      portLevelMtls: { "9080": { mode: "DISABLE" } },
    },
  };

  it("seeds scope, labels and mode", () => {
    expect(seedPeerAuthentication(live)).toEqual({
      scope: "workloads",
      matchLabels: [{ key: "app", value: "reviews" }, { key: "v", value: "1" }],
      mode: "STRICT",
    });
    expect(seedPeerAuthentication({ spec: {} })).toEqual({ scope: "namespace", matchLabels: [], mode: "UNSET" });
  });

  it("untouched form yields no patch, even without a mode or a selector", () => {
    expect(mergePatch(live, buildPeerAuthenticationNext(live, seedPeerAuthentication(live)))).toBeUndefined();
    const bare = { metadata: { name: "default" }, spec: { selector: {} } };
    expect(mergePatch(bare, buildPeerAuthenticationNext(bare, seedPeerAuthentication(bare)))).toBeUndefined();
  });

  it("a mode change touches only spec.mtls.mode", () => {
    const s = seedPeerAuthentication(live);
    s.mode = "PERMISSIVE";
    expect(mergePatch(live, buildPeerAuthenticationNext(live, s))).toEqual({ spec: { mtls: { mode: "PERMISSIVE" } } });
  });

  it("switching to the whole namespace sends null for spec.selector and keeps portLevelMtls", () => {
    const s = seedPeerAuthentication(live);
    s.scope = "namespace";
    const next = buildPeerAuthenticationNext(live, s);
    expect(mergePatch(live, next)).toEqual({ spec: { selector: null } });
    expect(next.spec.portLevelMtls).toEqual(live.spec.portLevelMtls);
  });

  it("editing a label replaces matchLabels and keeps the rest", () => {
    const s = seedPeerAuthentication(live);
    s.matchLabels = [{ key: "app", value: "ratings" }];
    expect(mergePatch(live, buildPeerAuthenticationNext(live, s))).toEqual({
      spec: { selector: { matchLabels: { app: "ratings", v: null } } },
    });
  });

  it("switching from the whole namespace to workloads adds the selector, and a first mode is written", () => {
    const ns = { metadata: { name: "default" }, spec: {} };
    const s = seedPeerAuthentication(ns);
    s.scope = "workloads";
    s.matchLabels = [{ key: "app", value: "x" }];
    s.mode = "STRICT";
    expect(mergePatch(ns, buildPeerAuthenticationNext(ns, s))).toEqual({
      spec: { selector: { matchLabels: { app: "x" } }, mtls: { mode: "STRICT" } },
    });
  });

  it("never mutates live", () => {
    const frozen = JSON.stringify(live);
    const s = seedPeerAuthentication(live);
    s.scope = "namespace";
    buildPeerAuthenticationNext(live, s);
    expect(JSON.stringify(live)).toBe(frozen);
  });
});

describe("peerauthentication without a spec", () => {
  it("an untouched form on an object with no spec yields no patch", () => {
    const bare = { metadata: { name: "default", namespace: "shop" } };
    expect(mergePatch(bare, buildPeerAuthenticationNext(bare, seedPeerAuthentication(bare)))).toBeUndefined();
  });
});

describe("destinationrule", () => {
  const live: Record<string, any> = {
    metadata: { name: "reviews", namespace: "shop" },
    spec: {
      host: "reviews",
      trafficPolicy: {
        tls: { mode: "SIMPLE", sni: "reviews.example.com" },
        loadBalancer: { simple: "ROUND_ROBIN", localityLbSetting: { enabled: true } },
        connectionPool: { tcp: { maxConnections: 10 } },
      },
      subsets: [
        { name: "v1", labels: { version: "v1" }, trafficPolicy: { loadBalancer: { simple: "RANDOM" } } },
        { name: "v2", labels: { version: "v2" }, extra: "keep" },
        { name: "v3", labels: { version: "v3" }, trafficPolicy: { tls: { mode: "DISABLE" } } },
      ],
    },
  };
  const edit = (fn: (s: ReturnType<typeof seedDestinationRule>) => void, base = live) => {
    const s = seedDestinationRule(base);
    fn(s);
    return buildDestinationRuleNext(base, s);
  };

  it("seeds the modelled fields", () => {
    const s = seedDestinationRule(live);
    expect([s.host, s.tlsMode, s.lbMode, s.tlsKept, s.lbKept]).toEqual(["reviews", "SIMPLE", "ROUND_ROBIN", null, null]);
    expect(s.subsets.map((r) => [r.origIndex, r.name, r.labels])).toEqual([
      [0, "v1", [{ key: "version", value: "v1" }]],
      [1, "v2", [{ key: "version", value: "v2" }]],
      [2, "v3", [{ key: "version", value: "v3" }]],
    ]);
  });

  it("an untouched form yields no patch, also on an object with no spec or with kept values", () => {
    expect(mergePatch(live, buildDestinationRuleNext(live, seedDestinationRule(live)))).toBeUndefined();
    const bare = { metadata: { name: "r" } };
    expect(mergePatch(bare, buildDestinationRuleNext(bare, seedDestinationRule(bare)))).toBeUndefined();
    const kept = { spec: { host: "r", trafficPolicy: { tls: { mode: "MUTUAL", clientCertificate: "/c" }, loadBalancer: { consistentHash: { useSourceIp: true } } } } };
    const s = seedDestinationRule(kept);
    expect([s.tlsKept, s.lbKept]).toEqual(["MUTUAL", "consistentHash"]);
    expect(mergePatch(kept, buildDestinationRuleNext(kept, s))).toBeUndefined();
  });

  it("Default deletes only its own leaf and keeps a parent that holds other keys", () => {
    expect(mergePatch(live, edit((s) => { s.tlsMode = ""; }))).toEqual({ spec: { trafficPolicy: { tls: { mode: null } } } });
    expect(mergePatch(live, edit((s) => { s.lbMode = ""; }))).toEqual({ spec: { trafficPolicy: { loadBalancer: { simple: null } } } });
  });

  it("Default removes a parent only when the delete left it empty", () => {
    const only = { spec: { host: "r", trafficPolicy: { tls: { mode: "SIMPLE" } } } };
    expect(mergePatch(only, edit((s) => { s.tlsMode = ""; }, only))).toEqual({ spec: { trafficPolicy: null } });
  });

  it("a kept MUTUAL or consistentHash is never written", () => {
    const kept = { spec: { host: "r", trafficPolicy: { tls: { mode: "MUTUAL" }, loadBalancer: { consistentHash: { httpHeaderName: "x" } } } } };
    const next = edit((s) => { s.host = "r2"; s.tlsMode = "SIMPLE"; s.lbMode = "RANDOM"; }, kept);
    expect(mergePatch(kept, next)).toEqual({ spec: { host: "r2" } });
  });

  it("sets a first tls mode and balancer on a rule that has none", () => {
    const plain = { spec: { host: "r" } };
    expect(mergePatch(plain, edit((s) => { s.tlsMode = "ISTIO_MUTUAL"; s.lbMode = "LEAST_REQUEST"; }, plain))).toEqual({
      spec: { trafficPolicy: { tls: { mode: "ISTIO_MUTUAL" }, loadBalancer: { simple: "LEAST_REQUEST" } } },
    });
  });

  it("a renamed subset keeps its own unmodelled fields and no other row changes", () => {
    const next = edit((s) => { s.subsets[0].name = "stable"; });
    expect(next.spec.subsets[0]).toEqual({ name: "stable", labels: { version: "v1" }, trafficPolicy: { loadBalancer: { simple: "RANDOM" } } });
    expect(next.spec.subsets.slice(1)).toEqual(live.spec.subsets.slice(1));
  });

  it("removing or adding a row never shifts another row's unmodelled fields", () => {
    const removed = edit((s) => { s.subsets.splice(0, 1); });
    expect(removed.spec.subsets).toEqual([live.spec.subsets[1], live.spec.subsets[2]]);
    const added = edit((s) => {
      s.subsets.splice(1, 1);
      s.subsets.push({ origIndex: null, name: "v4", labels: [{ key: "version", value: "v4" }] });
    });
    expect(added.spec.subsets).toEqual([live.spec.subsets[0], live.spec.subsets[2], { name: "v4", labels: { version: "v4" } }]);
  });

  it("drops a new row that was never filled in, and deletes subsets when the last row goes", () => {
    const blank = edit((s) => { s.subsets.push({ origIndex: null, name: "", labels: [{ key: "", value: "" }] }); });
    expect(mergePatch(live, blank)).toBeUndefined();
    const none = edit((s) => { s.subsets = []; });
    expect(mergePatch(live, none)).toEqual({ spec: { subsets: null } });
  });

  it("a live subset without labels is not a problem, a new row without one is (S2)", () => {
    const bare = { spec: { host: "r", subsets: [{ name: "all" }] } };
    const s = seedDestinationRule(bare);
    expect(s.subsets[0].labelsOptional).toBe(true);
    expect(subsetProblems(s.subsets)).toEqual([{ name: "", labels: "" }]);
    expect(mergePatch(bare, buildDestinationRuleNext(bare, s))).toBeUndefined();
    // A live subset that has labels, and a new row, still need one.
    const labelled = seedDestinationRule(live).subsets[0];
    labelled.labels = [{ key: "", value: "" }];
    expect(subsetProblems([labelled])[0].labels).not.toBe("");
    expect(subsetProblems([{ origIndex: null, name: "v9", labels: [{ key: "", value: "" }] }])[0].labels).not.toBe("");
  });

  it("never mutates live", () => {
    const frozen = JSON.stringify(live);
    edit((s) => { s.tlsMode = ""; s.subsets.splice(1, 1); });
    expect(JSON.stringify(live)).toBe(frozen);
  });
});

describe("httproute refs in another namespace, labels and drops (FB-TL1)", () => {
  const route = (spec: Record<string, any>): Record<string, any> => ({ metadata: { name: "r", namespace: "frontend" }, spec });

  it("shows and keeps a parentRef that names another namespace", () => {
    const live = route({
      parentRefs: [
        { group: "", kind: "Service", name: "reviews", namespace: "backend", port: 9080 },
        { group: "", kind: "Service", name: "local", namespace: "frontend" },
        { group: "", kind: "Service", name: "plain" },
      ],
    });
    const s = seedHttpRoute(live);
    expect(s.parents.map((p) => p.editable)).toEqual([false, true, true]);
    expect(s.parents[0].label).toBe("Service/reviews (namespace backend)");
    expect(mergePatch(live, buildHttpRouteNext(live, s))).toBeUndefined();
  });

  it("shows and keeps a backendRef that names another namespace", () => {
    const live = route({
      parentRefs: [{ group: "", kind: "Service", name: "p" }],
      rules: [{ backendRefs: [{ kind: "Service", name: "reviews", namespace: "backend", port: 9080, weight: 5 }, { name: "mine", port: 80 }] }],
    });
    const s = seedHttpRoute(live);
    expect(s.rules[0].backends.map((b) => b.editable)).toEqual([false, true]);
    expect(s.rules[0].backends[0].label).toBe("Service/reviews (namespace backend)");
    s.rules[0].backends[1].weight = "9";
    expect(buildHttpRouteNext(live, s).spec.rules[0].backendRefs[0]).toEqual(live.spec.rules[0].backendRefs[0]);
  });

  it("names the Gateway API group on a Service ref, and hides it on a Gateway", () => {
    const s = seedHttpRoute(route({
      parentRefs: [{ group: "gateway.networking.k8s.io", kind: "Service", name: "p" }, { group: "gateway.networking.k8s.io", kind: "Gateway", name: "edge" }],
    }));
    expect(s.parents[0].label).toBe("Service/p (gateway.networking.k8s.io)");
    expect(s.parents[1].label).toBe("Gateway/edge");
  });

  it("marks a rule that is already all-zero", () => {
    const s = seedHttpRoute(route({ rules: [{ backendRefs: [{ name: "a", port: 80, weight: 0 }, { name: "b", port: 80, weight: 0 }] }, { backendRefs: [{ name: "a", port: 80, weight: 0 }, { name: "b", port: 80 }] }] }));
    expect(s.rules.map((r) => r.wasAllZero)).toEqual([true, false]);
  });

  it("keeps a new backend with a port or weight but no Service (the form blocks Save on it)", () => {
    const live = route({ rules: [{ backendRefs: [{ name: "a", port: 80 }] }] });
    const s = seedHttpRoute(live);
    s.rules[0].backends.push({ origIndex: null, editable: true, name: "", port: "9080", weight: "20", label: "" });
    expect(buildHttpRouteNext(live, s).spec.rules[0].backendRefs).toHaveLength(2);
  });
});

describe("virtualservice", () => {
  const live: Record<string, any> = {
    metadata: { name: "reviews", namespace: "shop" },
    spec: {
      hosts: ["reviews"],
      gateways: ["mesh"],
      exportTo: ["."],
      http: [
        {
          match: [{ uri: { prefix: "/reviews" } }],
          retries: { attempts: 3 },
          route: [
            { destination: { host: "reviews", subset: "v1", port: { number: 9080 } }, weight: 90, headers: { request: { set: { x: "1" } } } },
            { destination: { host: "reviews", subset: "v2" }, weight: 10 },
          ],
        },
        { match: [{ headers: {} }], route: [{ destination: { host: "ratings" } }], timeout: "5s" },
        { match: [{ uri: { exact: "/a" } }, { uri: { exact: "/b" } }], route: [{ destination: { host: "x" } }] },
        { mirror: { host: "shadow" }, route: [{ destination: { host: "plain" } }] },
      ],
      tcp: [{ route: [{ destination: { host: "db" } }] }],
    },
  };
  live.spec.http[1].match = [{ headers: { "end-user": { exact: "jason" } } }];
  const edit = (fn: (s: ReturnType<typeof seedVirtualService>) => void, base = live) => {
    const s = seedVirtualService(base);
    fn(s);
    return buildVirtualServiceNext(base, s);
  };

  it("seeds routes, what is kept and what is shown as text", () => {
    const s = seedVirtualService(live);
    expect(s.hosts).toEqual(["reviews"]);
    expect(s.gateways).toEqual(["mesh"]);
    expect(s.hasTcpTls).toBe(true);
    expect(s.routes.map((r) => [r.matchType, r.matchValue, r.matchKept])).toEqual([
      ["prefix", "/reviews", null],
      ["", "", "headers"],
      ["", "", "uri exact /a; uri exact /b"],
      ["", "", null],
    ]);
    expect(s.routes.map((r) => r.extras)).toEqual([["retries"], ["timeout"], [], ["mirror"]]);
    expect(s.routes[0].destinations.map((d) => [d.host, d.subset, d.port, d.weight])).toEqual([
      ["reviews", "v1", "9080", "90"],
      ["reviews", "v2", "", "10"],
    ]);
  });

  it("an untouched form yields no patch, also on an object with no spec", () => {
    expect(mergePatch(live, buildVirtualServiceNext(live, seedVirtualService(live)))).toBeUndefined();
    const bare = { metadata: { name: "r" } };
    expect(mergePatch(bare, buildVirtualServiceNext(bare, seedVirtualService(bare)))).toBeUndefined();
  });

  it("a redirect route has no destinations: it never gains `route` and never blocks another change", () => {
    const redirect = { spec: { hosts: ["a"], http: [{ match: [{ port: 80 }], redirect: { scheme: "https" } }, { route: [{ destination: { host: "a" } }] }] } };
    const s = seedVirtualService(redirect);
    expect(mergePatch(redirect, buildVirtualServiceNext(redirect, s))).toBeUndefined();
    s.routes[1].destinations[0].host = "b";
    expect(vsRoutesValid(s.routes)).toBe(true);
    expect(buildVirtualServiceNext(redirect, s).spec.http[0]).toEqual(redirect.spec.http[0]);
  });

  it("an object with only tcp or tls routes needs no HTTP route", () => {
    const s = seedVirtualService({ spec: { hosts: ["db"], tcp: [{ route: [{ destination: { host: "db" } }] }] } });
    expect(vsRoutesValid(s.routes, s.hasTcpTls)).toBe(true);
    expect(vsRoutesValid(s.routes)).toBe(false);
  });

  it("a weight change keeps the route's and the destination's unmodelled fields", () => {
    const next = edit((s) => { s.routes[0].destinations[0].weight = "50"; s.routes[0].destinations[1].weight = "50"; });
    expect(next.spec.http[0].retries).toEqual({ attempts: 3 });
    expect(next.spec.http[0].route[0]).toEqual({ destination: { host: "reviews", subset: "v1", port: { number: 9080 } }, weight: 50, headers: { request: { set: { x: "1" } } } });
    expect(next.spec.http.slice(1)).toEqual(live.spec.http.slice(1));
    expect(next.spec.tcp).toEqual(live.spec.tcp);
    expect(next.spec.exportTo).toEqual(["."]);
  });

  it("a blank subset, port or weight deletes only its own key; port goes only when empty", () => {
    const next = edit((s) => { s.routes[0].destinations[0].subset = ""; s.routes[0].destinations[0].port = ""; s.routes[0].destinations[0].weight = ""; });
    expect(next.spec.http[0].route[0]).toEqual({ destination: { host: "reviews" }, headers: { request: { set: { x: "1" } } } });
  });

  it("changes a match, and clears it with Any request", () => {
    expect(edit((s) => { s.routes[0].matchType = "regex"; s.routes[0].matchValue = "/r.*"; }).spec.http[0].match).toEqual([{ uri: { regex: "/r.*" } }]);
    expect(edit((s) => { s.routes[0].matchType = ""; }).spec.http[0].match).toBeUndefined();
  });

  it("never rewrites a match the form cannot model", () => {
    const next = edit((s) => { s.routes[1].destinations[0].host = "ratings-v2"; });
    expect(next.spec.http[1].match).toEqual(live.spec.http[1].match);
    expect(next.spec.http[1].timeout).toBe("5s");
    expect(next.spec.http[2]).toEqual(live.spec.http[2]);
  });

  it("removing or adding a route or destination never shifts another row's unmodelled fields", () => {
    const removed = edit((s) => { s.routes.splice(0, 1); });
    expect(removed.spec.http).toEqual(live.spec.http.slice(1));
    const dest = edit((s) => { s.routes[0].destinations.splice(0, 1); });
    expect(dest.spec.http[0].route).toEqual([live.spec.http[0].route[1]]);
    const added = edit((s) => {
      s.routes[0].destinations.push({ origIndex: null, host: "reviews", subset: "v3", port: "", weight: "0" });
      s.routes.push({ origIndex: null, matchType: "prefix", matchValue: "/n", matchKept: null, extras: [], destinations: [{ origIndex: null, host: "n", subset: "", port: "", weight: "" }] });
    });
    expect(added.spec.http[0].route[2]).toEqual({ destination: { host: "reviews", subset: "v3" }, weight: 0 });
    expect(added.spec.http[0].route.slice(0, 2)).toEqual(live.spec.http[0].route);
    expect(added.spec.http[4]).toEqual({ match: [{ uri: { prefix: "/n" } }], route: [{ destination: { host: "n" } }] });
  });

  it("drops a new route or destination nobody filled in", () => {
    const blank = edit((s) => {
      s.routes[0].destinations.push({ origIndex: null, host: "", subset: "", port: "", weight: "" });
      s.routes.push({ origIndex: null, matchType: "", matchValue: "", matchKept: null, extras: [], destinations: [{ origIndex: null, host: "", subset: "", port: "", weight: "" }] });
    });
    expect(mergePatch(live, blank)).toBeUndefined();
  });

  it("edits hosts and gateways, and omits gateways when emptied", () => {
    const next = edit((s) => { s.hosts = ["reviews", " ", "*.example.com"]; s.gateways = []; });
    expect(mergePatch(live, next)).toEqual({ spec: { hosts: ["reviews", "*.example.com"], gateways: null } });
  });

  it("a delegate VirtualService has no host and the form does not demand one (S1)", () => {
    const delegate = { spec: { http: [{ match: [{ uri: { prefix: "/a" } }], route: [{ destination: { host: "a" } }] }] } };
    const s = seedVirtualService(delegate);
    expect(s.hostsOptional).toBe(true);
    expect(vsHostsOk(s.hosts, s.hostsOptional)).toBe(true);
    expect(mergePatch(delegate, buildVirtualServiceNext(delegate, s))).toBeUndefined();
    // An object that has a host still needs one.
    const withHost = seedVirtualService(live);
    expect(withHost.hostsOptional).toBe(false);
    withHost.hosts = [" "];
    expect(vsHostsOk(withHost.hosts, withHost.hostsOptional)).toBe(false);
  });

  it("a live `match: []` is the same as no match: an untouched form yields no patch (N1)", () => {
    const empty = { spec: { hosts: ["a"], http: [{ match: [], route: [{ destination: { host: "a" } }] }] } };
    expect(mergePatch(empty, buildVirtualServiceNext(empty, seedVirtualService(empty)))).toBeUndefined();
    // A real change still goes through.
    const next = edit((s) => { s.routes[0].matchType = "exact"; s.routes[0].matchValue = "/x"; }, empty);
    expect(mergePatch(empty, next)).toEqual({ spec: { http: [{ match: [{ uri: { exact: "/x" } }], route: [{ destination: { host: "a" } }] }] } });
  });

  it("never mutates live", () => {
    const frozen = JSON.stringify(live);
    edit((s) => { s.routes.splice(1, 1); s.hosts = ["x"]; });
    expect(JSON.stringify(live)).toBe(frozen);
  });
});
