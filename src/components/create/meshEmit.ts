// Pure YAML emission and field checks for the service mesh forms (v2.6.0).
//
// NO REACT HERE. `scripts/check-emit.ts` imports this file under Node's type
// stripper, which cannot load JSX, so the HTTPRoute serialiser lives here and
// not in forms/networking.tsx where it started. Imports only from ./emit.ts
// (itself import-free).

import { kv, kvRaw, emitList, emitMap, metadata, doc, pad, mergeDash, type Entry } from "./emit.ts";

// ── HTTPRoute ────────────────────────────────────────────────────────────

/** A Gateway parent. No `kind` or `group` is emitted: both default to Gateway. */
export type HttpParentRef = { name: string; sectionName: string };
/** A Service parent (GAMMA mesh route). */
export type HttpServiceParent = { name: string; port: string };
export type HttpBackendRef = { name: string; port: string; weight: string };
export type HttpRule = { pathType: string; pathValue: string; backendRefs: HttpBackendRef[] };

/** One route has one parent type. The Service side never carries hostnames. */
export type HttpParents =
  | { attach: "Gateway"; refs: HttpParentRef[] }
  | { attach: "Service"; refs: HttpServiceParent[] };

function emitParentRef(pr: HttpParentRef, indent: number): string[] {
  const keyCol = indent + 2;
  const lines = mergeDash(`${pad(indent)}- `, kv("name", pr.name.trim(), keyCol));
  if (pr.sectionName.trim()) lines.push(...kv("sectionName", pr.sectionName.trim(), keyCol));
  return lines;
}

// The Gateway API defaults an unset group to gateway.networking.k8s.io, so a
// core Service needs both `group: ""` and `kind: Service` written out. `port`
// is how GEP-1294 attaches to one port of a Service; `sectionName` is never
// emitted for a Service parent.
function emitServiceParent(sp: HttpServiceParent, indent: number): string[] {
  const keyCol = indent + 2;
  const lines = mergeDash(`${pad(indent)}- `, kvRaw("group", '""', keyCol));
  lines.push(...kvRaw("kind", "Service", keyCol));
  lines.push(...kv("name", sp.name.trim(), keyCol));
  if (sp.port.trim()) lines.push(...kvRaw("port", sp.port.trim(), keyCol));
  return lines;
}

function emitBackendRef(b: HttpBackendRef, indent: number): string[] {
  const keyCol = indent + 2;
  const lines = mergeDash(`${pad(indent)}- `, kv("name", b.name.trim(), keyCol));
  lines.push(...kvRaw("port", b.port.trim(), keyCol));
  if (b.weight.trim()) lines.push(...kvRaw("weight", b.weight.trim(), keyCol));
  return lines;
}

function emitHttpRule(r: HttpRule, indent: number): string[] {
  const matchesKeyCol = indent + 2;
  const pathDashCol = matchesKeyCol + 2;
  const pathKeyCol = pathDashCol + 2;
  const typeValueCol = pathKeyCol + 2;
  const lines = [`${pad(indent)}- matches:`];
  lines.push(`${pad(pathDashCol)}- path:`);
  lines.push(...kvRaw("type", r.pathType, typeValueCol));
  lines.push(...kv("value", r.pathValue.trim() || "/", typeValueCol));
  lines.push(`${pad(matchesKeyCol)}backendRefs:`);
  for (const b of r.backendRefs) lines.push(...emitBackendRef(b, matchesKeyCol + 2));
  return lines;
}

export function serialiseHttpRoute(
  name: string,
  ns: string,
  labels: Entry[],
  parents: HttpParents,
  hostnames: string[],
  rules: HttpRule[],
): string {
  const head = ["apiVersion: gateway.networking.k8s.io/v1", "kind: HTTPRoute", ...metadata(name, ns, labels), "spec:"];
  const spec: string[] = [`${pad(2)}parentRefs:`];
  if (parents.attach === "Service") for (const sp of parents.refs) spec.push(...emitServiceParent(sp, 4));
  else for (const pr of parents.refs) spec.push(...emitParentRef(pr, 4));
  // GEP-1294: a GAMMA implementation should not infer anything from hostnames.
  if (parents.attach === "Gateway") spec.push(...emitList("hostnames", hostnames.filter((h) => h.trim() !== ""), 2));
  spec.push(`${pad(2)}rules:`);
  for (const r of rules) spec.push(...emitHttpRule(r, 4));
  return doc([head, spec]);
}

// ── field checks (create and edit forms share them) ──────────────────────

/** "" when blank (the field is optional) or a whole number from 1 to 65535. */
export function validatePort(v: string): string {
  const t = v.trim();
  if (t === "") return "";
  return /^\d+$/.test(t) && Number(t) >= 1 && Number(t) <= 65535 ? "" : "Port must be a number from 1 to 65535.";
}

/** "" when blank (weight is optional) or a whole number of 0 or more. */
export function validateWeight(v: string): string {
  const t = v.trim();
  if (t === "") return "";
  return /^\d+$/.test(t) ? "" : "Weight must be a whole number of 0 or more.";
}

/**
 * Every backend of a rule carries an explicit weight of 0, so the rule sends
 * no traffic. A blank weight is the Gateway API default of 1, so one blank
 * backend is enough to keep the rule live.
 */
export function allWeightsZero(weights: string[]): boolean {
  return weights.length > 0 && weights.every((w) => /^\d+$/.test(w.trim()) && Number(w.trim()) === 0);
}

// ── PeerAuthentication (security.istio.io) ───────────────────────────────

export type PeerAuthScope = "namespace" | "workloads";
export const MTLS_MODES = ["UNSET", "DISABLE", "PERMISSIVE", "STRICT"] as const;

/** One line under the mode select. */
export const MTLS_HINTS: Record<string, string> = {
  UNSET: "Inherits the mode from the namespace or mesh policy.",
  DISABLE: "No mesh mTLS to these workloads.",
  PERMISSIVE: "Accepts both mTLS and plain text.",
  STRICT: "Accepts mTLS only.",
};

export const STRICT_WARNING = "STRICT rejects plain-text traffic to these workloads. Clients outside the mesh will fail to connect.";

/**
 * `apiVersion` is whatever discovery reports for the kind. A whole-namespace policy has no `selector`. The mode is always
 * written, so the YAML the user reads says what the policy does.
 */
export function serialisePeerAuthentication(
  apiVersion: string,
  name: string,
  ns: string,
  labels: Entry[],
  scope: PeerAuthScope,
  matchLabels: Entry[],
  mode: string,
): string {
  const head = [`apiVersion: ${apiVersion}`, "kind: PeerAuthentication", ...metadata(name, ns, labels), "spec:"];
  const spec: string[] = [];
  if (scope === "workloads") {
    spec.push(`${pad(2)}selector:`);
    spec.push(...emitMap("matchLabels", matchLabels, 4));
  }
  spec.push(`${pad(2)}mtls:`, ...kvRaw("mode", mode, 4));
  return doc([head, spec]);
}

/**
 * The live "what does this policy select" line. "" until there is a namespace. Garita cannot read the mesh config, so
 * a policy in istio-system says "may".
 */
export function peerAuthEffect(ns: string, scope: PeerAuthScope, matchLabels: Entry[]): string {
  if (!ns) return "";
  if (scope === "namespace") {
    return ns === "istio-system"
      ? "In istio-system with no labels this may apply to the whole mesh, if istio-system is your mesh root namespace."
      : `Applies to every workload in namespace ${ns}.`;
  }
  const pairs = matchLabels.filter((e) => e.key.trim() !== "").map((e) => `${e.key.trim()}=${e.value}`);
  return pairs.length > 0
    ? `Applies to workloads in ${ns} with labels ${pairs.join(", ")}.`
    : `Applies to workloads in ${ns} that match the labels you add.`;
}
