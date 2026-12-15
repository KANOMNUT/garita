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

/**
 * The "about 90 %" text beside each weight of a rule, one entry per backend ("" for none). Weights are relative, and a
 * blank weight is the Gateway API default of 1. Nothing with fewer than two backends, or when the total is 0.
 */
export function weightShares(weights: string[]): string[] {
  if (weights.length < 2) return weights.map(() => "");
  const w = weights.map((x) => (/^\d+$/.test(x.trim()) ? Number(x.trim()) : 1));
  const total = w.reduce((a, b) => a + b, 0);
  return total === 0 ? w.map(() => "") : w.map((n) => `about ${Math.round((n / total) * 100)} %`);
}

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
 * The line under the mTLS mode when the live object has `spec.portLevelMtls`: the mode above then does not tell the whole
 * story, and the form does not edit that map (it is kept). "" when no port is set.
 */
export function portLevelNote(ports: string[]): string {
  if (ports.length === 0) return "";
  return `Port-level mTLS is set for ${ports.length === 1 ? "port" : "ports"} ${ports.join(", ")}. It is kept; edit it in the YAML tab.`;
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

// ── DestinationRule (networking.istio.io) ────────────────────────────────

/** "Default (inherit)" is the select's no-value option: it emits no key (CP4). */
export const MESH_DEFAULT_OPTION = "Default (inherit)";

/** `MUTUAL` is not offered: it needs certificates, which the form does not model (K1.4 #8). */
export const DR_TLS_MODES = ["ISTIO_MUTUAL", "DISABLE", "SIMPLE"] as const;
export const DR_TLS_HINTS: Record<string, string> = {
  ISTIO_MUTUAL: "Mesh mTLS with Istio-managed certificates.",
  DISABLE: "No TLS to this host.",
  SIMPLE: "TLS without a client certificate.",
};
export const DR_TLS_MUTUAL_HINT = "MUTUAL needs certificates; use YAML.";
export const DR_LB_MODES = ["ROUND_ROBIN", "LEAST_REQUEST", "RANDOM", "PASSTHROUGH"] as const;

export const DR_HOST_REQUIRED = "Enter the host this rule applies to, for example reviews.";
export const DR_SUBSET_UNIQUE = "Subset names must be unique.";
export const DR_SUBSET_LABEL = "Add at least one label to each subset.";
export const DR_SUBSET_NAME = "Name each subset.";

/** One subset row. `origIndex` is the element's index in the live `spec.subsets` (edit); null for a row the user added. */
export type DrSubset = {
  origIndex: number | null;
  name: string;
  labels: Entry[];
  /** Edit only: the live name of an existing subset, for the rename note. */
  origName?: string;
  /** Edit only: the live subset has no labels (the field is optional), so the form does not demand one. */
  labelsOptional?: boolean;
};
export const DR_RENAME_NOTE = "VirtualServices that use this subset keep the old name.";

/**
 * A new row the user has not filled in (no name, no label key) is dropped, not an error. An existing row always counts:
 * blanking it is a problem to fix, never a silent delete (`buildDestinationRuleNext` applies the same rule).
 */
export function activeSubsets(rows: DrSubset[]): DrSubset[] {
  return rows.filter((r) => r.origIndex !== null || r.name.trim() !== "" || r.labels.some((l) => l.key.trim() !== ""));
}

export type SubsetProblems = { name: string; labels: string };

/** One entry per row of `rows` ("" when fine; a dropped row has none). Messages are the UX 9.5 set. */
export function subsetProblems(rows: DrSubset[]): SubsetProblems[] {
  const names = rows.map((r) => r.name.trim());
  return rows.map((r, i) => {
    const active = activeSubsets([r]).length > 0;
    if (!active) return { name: "", labels: "" };
    const name = names[i] === "" ? DR_SUBSET_NAME : names.filter((n) => n === names[i]).length > 1 ? DR_SUBSET_UNIQUE : "";
    const labels = r.labelsOptional || r.labels.some((l) => l.key.trim() !== "") ? "" : DR_SUBSET_LABEL;
    return { name, labels };
  });
}

export function serialiseDestinationRule(
  apiVersion: string,
  name: string,
  ns: string,
  labels: Entry[],
  host: string,
  tlsMode: string,
  lbMode: string,
  subsets: DrSubset[],
): string {
  const head = [`apiVersion: ${apiVersion}`, "kind: DestinationRule", ...metadata(name, ns, labels), "spec:"];
  const spec: string[] = [...kv("host", host.trim(), 2)];
  if (tlsMode || lbMode) {
    spec.push(`${pad(2)}trafficPolicy:`);
    if (tlsMode) spec.push(`${pad(4)}tls:`, ...kvRaw("mode", tlsMode, 6));
    if (lbMode) spec.push(`${pad(4)}loadBalancer:`, ...kvRaw("simple", lbMode, 6));
  }
  const active = activeSubsets(subsets);
  if (active.length > 0) {
    spec.push(`${pad(2)}subsets:`);
    for (const s of active) {
      spec.push(...mergeDash(`${pad(4)}- `, kv("name", s.name.trim(), 6)));
      spec.push(...emitMap("labels", s.labels, 6));
    }
  }
  return doc([head, spec]);
}

// ── VirtualService (networking.istio.io) ─────────────────────────────────

export const VS_MATCH_TYPES = ["prefix", "exact", "regex"] as const;
/** The match select's no-value option: a route with no `match` takes every request. */
export const VS_ANY_REQUEST = "Any request";

export const VS_HOSTS_REQUIRED = "Add at least one host, for example reviews or *.example.com.";
/** A VirtualService needs a host, except a delegate one (edit: the live object has none; Istio requires it empty there). */
export function vsHostsOk(hosts: string[], hostsOptional = false): boolean {
  return hostsOptional || hosts.some((h) => h.trim() !== "");
}
export const VS_ROUTES_REQUIRED = "Add at least one route.";
export const VS_MATCH_REQUIRED = "Enter a path or leave the match empty.";
export const VS_DESTINATION_HOST = "Pick a destination host.";
export const VS_GATEWAYS_HINT = "Empty means the mesh itself.";

/** `origIndex` is the element's index in the live `route` array (edit); null for a row the user added. */
export type VsDestination = { origIndex: number | null; host: string; subset: string; port: string; weight: string };

export type VsRoute = {
  /** Index in the live `spec.http` (edit); null for a route the user added. */
  origIndex: number | null;
  /** "" is no `match` (every request). */
  matchType: string;
  matchValue: string;
  /** A live match the form cannot model (several matches, or one on headers or a method): a summary, kept and never written. */
  matchKept: string | null;
  /** Route-level keys the form does not show (retries, headers…): named, and kept. */
  extras: string[];
  /** The live route has no `route` list (a redirect, a direct response, a delegate): it has no destinations to edit and never gets any. */
  noDestinations?: boolean;
  destinations: VsDestination[];
};

/** A new destination row nobody filled in is dropped. An existing one always counts. */
export function isBlankDestination(d: VsDestination): boolean {
  return d.origIndex === null && d.host.trim() === "" && d.subset.trim() === "" && d.port.trim() === "" && d.weight.trim() === "";
}

export function activeDestinations(r: VsRoute): VsDestination[] {
  return r.destinations.filter((d) => !isBlankDestination(d));
}

/** A new route nobody filled in is dropped. An existing one always counts. */
export function isBlankRoute(r: VsRoute): boolean {
  return r.origIndex === null && r.matchType === "" && r.destinations.every(isBlankDestination);
}

/** The sum of the set weights (a blank one counts as 0), or null with fewer than two destinations: the hint is not shown. */
export function weightSum(r: VsRoute): number | null {
  const ds = activeDestinations(r);
  if (ds.length < 2) return null;
  return ds.reduce((n, d) => n + (/^\d+$/.test(d.weight.trim()) ? Number(d.weight.trim()) : 0), 0);
}

/** The non-blocking line under a route's destinations. Garita does not encode a mesh's validation rule; the dry run shows the verdict. */
export function weightHint(r: VsRoute): string {
  const n = weightSum(r);
  return n === null || n === 100 ? "" : `Istio expects weights that add up to 100 (now ${n}).`;
}

export function vsMatchError(r: VsRoute): string {
  return r.matchKept === null && r.matchType !== "" && r.matchValue.trim() === "" ? VS_MATCH_REQUIRED : "";
}

export function vsDestinationErrors(d: VsDestination): { host: string; port: string; weight: string } {
  if (isBlankDestination(d)) return { host: "", port: "", weight: "" };
  return {
    host: d.host.trim() === "" ? VS_DESTINATION_HOST : "",
    port: validatePort(d.port),
    weight: validateWeight(d.weight),
  };
}

/**
 * Every filled-in route has a valid match and a destination with a host; the weights sum is a hint, never a block. An
 * object with `tcp` or `tls` routes needs no HTTP route.
 */
export function vsRoutesValid(routes: VsRoute[], hasTcpTls = false): boolean {
  const live = routes.filter((r) => !isBlankRoute(r));
  return (
    (live.length > 0 || hasTcpTls) &&
    live.every(
      (r) =>
        vsMatchError(r) === "" &&
        (r.noDestinations || activeDestinations(r).length > 0) &&
        activeDestinations(r).every((d) => Object.values(vsDestinationErrors(d)).every((m) => m === "")),
    )
  );
}

export function serialiseVirtualService(
  apiVersion: string,
  name: string,
  ns: string,
  labels: Entry[],
  hosts: string[],
  gateways: string[],
  routes: VsRoute[],
): string {
  const head = [`apiVersion: ${apiVersion}`, "kind: VirtualService", ...metadata(name, ns, labels), "spec:"];
  const spec: string[] = [...emitList("hosts", hosts.filter((h) => h.trim() !== "").map((h) => h.trim()), 2)];
  spec.push(...emitList("gateways", gateways.filter((g) => g.trim() !== "").map((g) => g.trim()), 2));
  spec.push(`${pad(2)}http:`);
  for (const r of routes.filter((x) => !isBlankRoute(x))) {
    const lines: string[] = [];
    if (r.matchType !== "") {
      lines.push("match:", `${pad(2)}- uri:`, ...kv(r.matchType, r.matchValue.trim(), 6));
    }
    lines.push("route:");
    for (const d of activeDestinations(r)) {
      lines.push(`${pad(2)}- destination:`, ...kv("host", d.host.trim(), 6));
      if (d.subset.trim()) lines.push(...kv("subset", d.subset.trim(), 6));
      if (d.port.trim()) lines.push(`${pad(6)}port:`, ...kvRaw("number", d.port.trim(), 8));
      if (d.weight.trim()) lines.push(...kvRaw("weight", d.weight.trim(), 4));
    }
    spec.push(...mergeDash(`${pad(4)}- `, [`${pad(6)}${lines[0]}`]), ...lines.slice(1).map((l) => `${pad(6)}${l}`));
  }
  return doc([head, spec]);
}
