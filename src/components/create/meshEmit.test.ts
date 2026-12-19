import { describe, expect, it } from "vitest";
import { allWeightsZero, weightShares, peerAuthEffect, portLevelNote, serialiseDestinationRule, serialiseVirtualService, subsetProblems, vsDestinationErrors, vsMatchError, vsRoutesValid, weightHint, type VsRoute, serialiseHttpRoute, serialisePeerAuthentication, validatePort, validateWeight, type HttpRule } from "./meshEmit";

const rule = (backendRefs: HttpRule["backendRefs"]): HttpRule => ({ pathType: "PathPrefix", pathValue: "/", backendRefs });

describe("serialiseHttpRoute, Service parent", () => {
  const out = (refs: { name: string; port: string }[], hostnames: string[] = ["shop.example.com"]) =>
    serialiseHttpRoute("reviews", "shop", [], { attach: "Service", refs }, hostnames, [
      rule([{ name: "reviews-v1", port: "9080", weight: "90" }, { name: "reviews-v2", port: "9080", weight: "10" }]),
    ]);

  it("writes group, kind, name and port, in that order", () => {
    expect(out([{ name: "reviews", port: "9080" }])).toContain(
      ["  parentRefs:", '    - group: ""', "      kind: Service", "      name: reviews", "      port: 9080", "  rules:"].join("\n"),
    );
  });

  it("omits port when it is blank", () => {
    const y = out([{ name: "reviews", port: " " }]);
    expect(y).toContain('    - group: ""\n      kind: Service\n      name: reviews\n  rules:');
    expect(y).not.toMatch(/\n\s+port: (?!9080)/);
  });

  it("never emits sectionName, and emits no hostnames in Service mode", () => {
    const y = out([{ name: "reviews", port: "9080" }]);
    expect(y).not.toContain("sectionName");
    expect(y).not.toContain("hostnames");
    expect(y).not.toContain("shop.example.com");
  });

  it("emits several Service parents", () => {
    const y = out([{ name: "a", port: "" }, { name: "b", port: "81" }]);
    expect(y).toContain('    - group: ""\n      kind: Service\n      name: a\n    - group: ""\n      kind: Service\n      name: b\n      port: 81\n');
  });
});

describe("field checks", () => {
  it("validatePort", () => {
    expect(validatePort("")).toBe("");
    expect(validatePort(" 80 ")).toBe("");
    expect(validatePort("65535")).toBe("");
    for (const bad of ["0", "65536", "-1", "1.5", "80a", "."]) {
      expect(validatePort(bad), bad).toBe("Port must be a number from 1 to 65535.");
    }
  });

  it("validateWeight", () => {
    expect(validateWeight("")).toBe("");
    expect(validateWeight("0")).toBe("");
    expect(validateWeight("90")).toBe("");
    for (const bad of ["-1", "1.5", "."]) {
      expect(validateWeight(bad), bad).toBe("Weight must be a whole number of 0 or more.");
    }
  });

  it("allWeightsZero counts a blank weight as the default of 1", () => {
    expect(allWeightsZero(["0", "0"])).toBe(true);
    expect(allWeightsZero(["0", ""])).toBe(false);
    expect(allWeightsZero(["0", "5"])).toBe(false);
    expect(allWeightsZero([])).toBe(false);
  });
});

describe("serialisePeerAuthentication", () => {
  it("emits a whole-namespace policy with no selector", () => {
    expect(serialisePeerAuthentication("security.istio.io/v1", "default", "shop", [], "namespace", [{ key: "app", value: "x" }], "STRICT")).toBe(
      [
        "apiVersion: security.istio.io/v1",
        "kind: PeerAuthentication",
        "metadata:",
        "  name: default",
        "  namespace: shop",
        "spec:",
        "  mtls:",
        "    mode: STRICT",
        "",
      ].join("\n"),
    );
  });

  it("emits the workload labels under selector.matchLabels", () => {
    const y = serialisePeerAuthentication(
      "security.istio.io/v1beta1", "reviews", "shop", [{ key: "team", value: "a" }], "workloads",
      [{ key: "app", value: "reviews" }, { key: "", value: "dropped" }], "PERMISSIVE",
    );
    expect(y).toBe(
      [
        "apiVersion: security.istio.io/v1beta1",
        "kind: PeerAuthentication",
        "metadata:",
        "  name: reviews",
        "  namespace: shop",
        "  labels:",
        "    team: a",
        "spec:",
        "  selector:",
        "    matchLabels:",
        "      app: reviews",
        "  mtls:",
        "    mode: PERMISSIVE",
        "",
      ].join("\n"),
    );
  });
});

describe("peerAuthEffect", () => {
  it("is empty without a namespace", () => {
    expect(peerAuthEffect("", "namespace", [])).toBe("");
  });
  it("describes a whole-namespace policy", () => {
    expect(peerAuthEffect("shop", "namespace", [])).toBe("Applies to every workload in namespace shop.");
  });
  it("says may for istio-system", () => {
    expect(peerAuthEffect("istio-system", "namespace", [])).toBe(
      "In istio-system with no labels this may apply to the whole mesh, if istio-system is your mesh root namespace.",
    );
  });
  it("lists the labels of a workload policy", () => {
    expect(peerAuthEffect("shop", "workloads", [{ key: "app", value: "reviews" }, { key: "v", value: "1" }])).toBe(
      "Applies to workloads in shop with labels app=reviews, v=1.",
    );
    expect(peerAuthEffect("shop", "workloads", [{ key: "", value: "" }])).toBe("Applies to workloads in shop that match the labels you add.");
  });
});

describe("serialiseDestinationRule", () => {
  const sub = (name: string, k: string, v: string) => ({ origIndex: null, name, labels: [{ key: k, value: v }] });

  it("emits only the host for Default / Default and no subsets", () => {
    expect(serialiseDestinationRule("networking.istio.io/v1", "reviews", "shop", [], "reviews", "", "", [])).toBe(
      ["apiVersion: networking.istio.io/v1", "kind: DestinationRule", "metadata:", "  name: reviews", "  namespace: shop", "spec:", "  host: reviews", ""].join("\n"),
    );
  });

  it("emits trafficPolicy keys only for the ones set, and the subsets", () => {
    const y = serialiseDestinationRule("networking.istio.io/v1", "reviews", "shop", [], "reviews", "ISTIO_MUTUAL", "", [
      sub("v1", "version", "v1"),
      { origIndex: null, name: "", labels: [{ key: "", value: "" }] },
      sub("v2", "version", "v2"),
    ]);
    expect(y).toBe(
      [
        "apiVersion: networking.istio.io/v1",
        "kind: DestinationRule",
        "metadata:",
        "  name: reviews",
        "  namespace: shop",
        "spec:",
        "  host: reviews",
        "  trafficPolicy:",
        "    tls:",
        "      mode: ISTIO_MUTUAL",
        "  subsets:",
        "    - name: v1",
        "      labels:",
        "        version: v1",
        "    - name: v2",
        "      labels:",
        "        version: v2",
        "",
      ].join("\n"),
    );
    const lb = serialiseDestinationRule("networking.istio.io/v1", "r", "shop", [], "r", "", "LEAST_REQUEST", []);
    expect(lb).toContain("  trafficPolicy:\n    loadBalancer:\n      simple: LEAST_REQUEST\n");
    expect(lb).not.toContain("tls");
  });
});

describe("subsetProblems", () => {
  const row = (name: string, key: string) => ({ origIndex: null, name, labels: [{ key, value: "x" }] });
  it("flags duplicates, a missing label and a missing name, and ignores an empty row", () => {
    const p = subsetProblems([row("v1", "a"), row("v1", "a"), row("v3", ""), row("", "a"), { origIndex: null, name: "", labels: [{ key: "", value: "" }] }]);
    expect(p[0].name).toBe("Subset names must be unique.");
    expect(p[1].name).toBe("Subset names must be unique.");
    expect(p[2]).toEqual({ name: "", labels: "Add at least one label to each subset." });
    expect(p[3].name).toBe("Name each subset.");
    expect(p[4]).toEqual({ name: "", labels: "" });
  });
});

describe("serialiseVirtualService", () => {
  const dest = (host: string, subset = "", port = "", weight = "") => ({ origIndex: null, host, subset, port, weight });
  const route = (over: Partial<VsRoute>): VsRoute => ({
    origIndex: null, matchType: "", matchValue: "", matchKept: null, extras: [], destinations: [], ...over,
  });

  it("emits hosts, gateways and routes with match, subset, port and weight", () => {
    const y = serialiseVirtualService(
      "networking.istio.io/v1", "reviews", "shop", [], ["reviews", "", "*.example.com"], ["mesh"],
      [
        route({ matchType: "prefix", matchValue: "/reviews", destinations: [dest("reviews", "v1", "9080", "90"), dest("reviews", "v2", "", "10")] }),
        route({ destinations: [dest("fallback")] }),
        route({}),
      ],
    );
    expect(y).toBe(
      [
        "apiVersion: networking.istio.io/v1",
        "kind: VirtualService",
        "metadata:",
        "  name: reviews",
        "  namespace: shop",
        "spec:",
        "  hosts:",
        "    - reviews",
        '    - "*.example.com"',
        "  gateways:",
        "    - mesh",
        "  http:",
        "    - match:",
        "        - uri:",
        "            prefix: /reviews",
        "      route:",
        "        - destination:",
        "            host: reviews",
        "            subset: v1",
        "            port:",
        "              number: 9080",
        "          weight: 90",
        "        - destination:",
        "            host: reviews",
        "            subset: v2",
        "          weight: 10",
        "    - route:",
        "        - destination:",
        "            host: fallback",
        "",
      ].join("\n"),
    );
  });

  it("omits gateways when empty and match when the route has none", () => {
    const y = serialiseVirtualService("networking.istio.io/v1", "r", "shop", [], ["r"], [" "], [route({ destinations: [dest("r")] })]);
    expect(y).not.toContain("gateways");
    expect(y).not.toContain("match");
  });
});

describe("virtualservice checks", () => {
  const dest = (host: string, weight = "") => ({ origIndex: null, host, subset: "", port: "", weight });
  const route = (over: Partial<VsRoute>): VsRoute => ({
    origIndex: null, matchType: "", matchValue: "", matchKept: null, extras: [], destinations: [], ...over,
  });

  it("hints the weight sum only with two or more destinations, and never blocks on it", () => {
    expect(weightHint(route({ destinations: [dest("a", "50")] }))).toBe("");
    expect(weightHint(route({ destinations: [dest("a", "50"), dest("b", "50")] }))).toBe("");
    expect(weightHint(route({ destinations: [dest("a", "50"), dest("b", "")] }))).toBe("Istio expects weights that add up to 100 (now 50).");
    expect(vsRoutesValid([route({ destinations: [dest("a", "50"), dest("b", "")] })])).toBe(true);
  });

  it("needs a route, a destination host, and a path when a match type is chosen", () => {
    expect(vsRoutesValid([])).toBe(false);
    expect(vsRoutesValid([route({})])).toBe(false);
    expect(vsRoutesValid([route({ destinations: [dest("")] })])).toBe(false);
    expect(vsRoutesValid([route({ destinations: [dest("a")] })])).toBe(true);
    const m = route({ matchType: "exact", destinations: [dest("a")] });
    expect(vsMatchError(m)).toBe("Enter a path or leave the match empty.");
    expect(vsRoutesValid([m])).toBe(false);
    expect(vsRoutesValid([{ ...m, matchValue: "/x" }])).toBe(true);
    expect(vsRoutesValid([{ ...m, matchKept: "headers" }])).toBe(true);
  });

  it("checks the port and weight of a filled-in destination only", () => {
    expect(vsDestinationErrors({ origIndex: null, host: "a", subset: "", port: "0", weight: "-1" })).toEqual({
      host: "", port: "Port must be a number from 1 to 65535.", weight: "Weight must be a whole number of 0 or more.",
    });
    expect(vsDestinationErrors(dest(""))).toEqual({ host: "", port: "", weight: "" });
    expect(vsDestinationErrors({ origIndex: null, host: "", subset: "", port: "80", weight: "" }).host).toBe("Pick a destination host.");
  });
});

describe("portLevelNote", () => {
  it("names the ports, and says nothing without any", () => {
    expect(portLevelNote([])).toBe("");
    expect(portLevelNote(["9080"])).toBe("Port-level mTLS is set for port 9080. It is kept; edit it in the YAML tab.");
    expect(portLevelNote(["9080", "9090"])).toBe("Port-level mTLS is set for ports 9080, 9090. It is kept; edit it in the YAML tab.");
  });
});

describe("weightShares", () => {
  it("shows the relative share, counting a blank weight as 1", () => {
    expect(weightShares(["90", "10"])).toEqual(["about 90 %", "about 10 %"]);
    expect(weightShares(["", ""])).toEqual(["about 50 %", "about 50 %"]);
    expect(weightShares(["3", ""])).toEqual(["about 75 %", "about 25 %"]);
  });
  it("says nothing with one backend or a total of 0", () => {
    expect(weightShares(["50"])).toEqual([""]);
    expect(weightShares(["0", "0"])).toEqual(["", ""]);
    expect(weightShares([])).toEqual([]);
  });
});
