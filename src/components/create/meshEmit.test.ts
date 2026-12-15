import { describe, expect, it } from "vitest";
import { allWeightsZero, serialiseHttpRoute, validatePort, validateWeight, type HttpRule } from "./meshEmit";

const rule = (backendRefs: HttpRule["backendRefs"]): HttpRule => ({ pathType: "PathPrefix", pathValue: "/", backendRefs });

describe("serialiseHttpRoute, Gateway parent", () => {
  it("keeps the pre-v2.6.0 output byte for byte", () => {
    const out = serialiseHttpRoute(
      "my-route",
      "default",
      [{ key: "app", value: "web" }],
      { attach: "Gateway", refs: [{ name: "edge", sectionName: "https" }, { name: "second", sectionName: "" }] },
      ["example.com", "", "*.example.org"],
      [
        rule([{ name: "svc-a", port: "80", weight: "" }, { name: "svc-b", port: "8080", weight: "10" }]),
        { pathType: "Exact", pathValue: "/a b", backendRefs: [{ name: "svc-c", port: "9090", weight: "0" }] },
      ],
    );
    expect(out).toBe(
      [
        "apiVersion: gateway.networking.k8s.io/v1",
        "kind: HTTPRoute",
        "metadata:",
        "  name: my-route",
        "  namespace: default",
        "  labels:",
        "    app: web",
        "spec:",
        "  parentRefs:",
        "    - name: edge",
        "      sectionName: https",
        "    - name: second",
        "  hostnames:",
        "    - example.com",
        '    - "*.example.org"',
        "  rules:",
        "    - matches:",
        "        - path:",
        "            type: PathPrefix",
        "            value: /",
        "      backendRefs:",
        "        - name: svc-a",
        "          port: 80",
        "        - name: svc-b",
        "          port: 8080",
        "          weight: 10",
        "    - matches:",
        "        - path:",
        "            type: Exact",
        '            value: "/a b"',
        "      backendRefs:",
        "        - name: svc-c",
        "          port: 9090",
        "          weight: 0",
        "",
      ].join("\n"),
    );
  });
});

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
