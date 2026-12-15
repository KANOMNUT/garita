// Pure clone-and-mutate transforms for the guided-edit forms (v1.3.0, F0).
//
// Each `build*Next` takes the frozen `live` object plus the form's own state
// and returns a MUTATED CLONE of `live`. The forms call these from their
// reporting effect; ResourceEditor diffs the result with `mergePatch`. They
// live here, React/JSX-free, so Vitest can assert through `mergePatch(base,
// next)` — the same call the host makes. NO BEHAVIOUR CHANGE vs the inline
// versions they replace: every comment about why a key is conditionally
// written still applies.
//
// Must stay React/JSX-free and import only from `../create/emit` (types).
import type { Entry, PortEntry, ResourceReq } from "../create/emit";
import type { DrSubset, VsDestination, VsRoute } from "../create/meshEmit";

type Obj = Record<string, any>;

// ─── shared ─────────────────────────────────────────────────────────────────

export function toEntries(m: Record<string, unknown> | undefined | null): Entry[] {
  return Object.entries(m ?? {}).map(([key, value]) => ({ key, value: String(value ?? "") }));
}

export function entriesToMap(entries: Entry[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const e of entries) {
    const key = e.key.trim();
    if (key) out[key] = e.value;
  }
  return out;
}

// Only writes `obj[key]` when there is something to write, OR `orig` already
// carried the key. Always assigning `{}` would make mergePatch see "absent on
// live" vs "present as {} on next" and emit a spurious patch entry.
export function setMap(obj: Obj, key: string, entries: Entry[], orig: Obj | undefined): void {
  const value: Record<string, string> = {};
  for (const e of entries) if (e.key.trim() !== "") value[e.key] = e.value;
  if (Object.keys(value).length > 0 || orig?.[key] !== undefined) obj[key] = value;
}

// ─── cm ─────────────────────────────────────────────────────────────────────

export function buildConfigMapNext(
  live: Obj,
  s: { labels: Entry[]; annotations: Entry[]; data: Entry[] },
): Obj {
  const next = structuredClone(live);
  next.metadata ??= {};
  setMap(next.metadata, "labels", s.labels, live.metadata);
  setMap(next.metadata, "annotations", s.annotations, live.metadata);
  setMap(next, "data", s.data, live);
  return next;
}

// ─── sec ────────────────────────────────────────────────────────────────────

export function decodeSecretData(data: Record<string, string> | undefined): { decoded: Entry[]; failedKeys: string[] } {
  const decoded: Entry[] = [];
  const failedKeys: string[] = [];
  for (const [key, b64] of Object.entries(data ?? {})) {
    try {
      const value = atob(b64);
      // Byte-preserving round-trip check: if it doesn't hold, treat the value
      // as opaque rather than display (and write back) a mangled copy.
      if (btoa(value) === b64) decoded.push({ key, value });
      else failedKeys.push(key);
    } catch {
      failedKeys.push(key);
    }
  }
  return { decoded, failedKeys };
}

// Secret read path (`data`, base64) and write path (`stringData`, cleartext)
// are different fields. Edits/additions -> stringData; removals -> `data`
// omission (mergePatch turns it into the null sentinel). Keys that failed to
// decode were never shown, so "absent from the editor" never means "removed".
export function buildSecretNext(
  live: Obj,
  s: { entries: Entry[]; labels: Entry[]; annotations: Entry[] },
  originalValues: Record<string, string>,
  failedKeys: string[],
): Obj {
  const next = structuredClone(live);
  next.metadata ??= {};
  setMap(next.metadata, "labels", s.labels, live.metadata);
  setMap(next.metadata, "annotations", s.annotations, live.metadata);

  const currentKeys = new Set(s.entries.filter((e) => e.key.trim() !== "").map((e) => e.key));
  const stringData: Record<string, string> = {};
  for (const e of s.entries) {
    if (!e.key.trim()) continue;
    if (originalValues[e.key] !== e.value) stringData[e.key] = e.value;
  }
  if (Object.keys(stringData).length > 0) next.stringData = stringData;
  else delete next.stringData;

  if (live.data) {
    next.data = { ...live.data };
    for (const key of Object.keys(live.data)) {
      if (!currentKeys.has(key) && !failedKeys.includes(key)) delete next.data[key];
    }
  }
  return next;
}

// ─── deploy / sts / ds ──────────────────────────────────────────────────────

// Rebuilds a metadata map (labels/annotations) wholesale from the form's own
// entries. Safe because the entries were seeded from EVERY key `live` had.
export function applyEntries(target: Obj, key: "labels" | "annotations", entries: Entry[]): void {
  const map: Record<string, string> = {};
  for (const e of entries) {
    const k = e.key.trim();
    if (k) map[k] = e.value;
  }
  const had = Object.prototype.hasOwnProperty.call(target, key);
  if (Object.keys(map).length > 0 || had) target[key] = map;
  else delete target[key];
}

export type ContainerEdit = {
  name: string; // display only — this form does not add/remove/rename containers
  image: string;
  args: string[];
  env: Entry[]; // literal (plain-value) env vars only
  resources: ResourceReq;
};

export function seedContainers(live: Obj): ContainerEdit[] {
  const containers = live.spec?.template?.spec?.containers;
  if (!Array.isArray(containers)) return [];
  return containers.map((c: any) => ({
    name: typeof c?.name === "string" ? c.name : "",
    image: typeof c?.image === "string" ? c.image : "",
    args: Array.isArray(c?.args) ? c.args.map(String) : [],
    env: Array.isArray(c?.env)
      ? c.env
          .filter((e: any) => e && typeof e === "object" && e.valueFrom === undefined)
          .map((e: any) => ({
            key: typeof e.name === "string" ? e.name : "",
            value: e.value !== undefined ? String(e.value) : "",
          }))
      : [],
    resources: {
      cpuReq: c?.resources?.requests?.cpu !== undefined ? String(c.resources.requests.cpu) : "",
      memReq: c?.resources?.requests?.memory !== undefined ? String(c.resources.requests.memory) : "",
      cpuLim: c?.resources?.limits?.cpu !== undefined ? String(c.resources.limits.cpu) : "",
      memLim: c?.resources?.limits?.memory !== undefined ? String(c.resources.limits.memory) : "",
    },
  }));
}

// Mutates one request/limit key in place — never replaces the whole map, so
// an unmodelled entry (ephemeral-storage, nvidia.com/gpu) survives.
export function setResourceKey(resources: Obj, bucket: "requests" | "limits", key: string, value: string): void {
  const v = value.trim();
  resources[bucket] ??= {};
  if (v === "") delete resources[bucket][key];
  else resources[bucket][key] = v;
  if (Object.keys(resources[bucket]).length === 0) delete resources[bucket];
}

// Entries carrying `valueFrom` are copied through in their original slot;
// plain-value entries are matched by name (edited in place), dropped if the
// row was removed, and new ones are appended.
export function reconcileEnv(origEnv: unknown, formEnv: Entry[]): any[] {
  const orig = Array.isArray(origEnv) ? origEnv : [];
  const literalByName = new Map<string, string>();
  for (const e of formEnv) {
    const k = e.key.trim();
    if (k) literalByName.set(k, e.value);
  }
  const seen = new Set<string>();
  const rebuilt: any[] = [];
  for (const e of orig) {
    if (e && typeof e === "object" && e.valueFrom !== undefined) {
      rebuilt.push(e);
      continue;
    }
    const name = e?.name;
    if (typeof name === "string" && literalByName.has(name)) {
      // Only mutate when the value actually changed — an entry with no `value`
      // key (legal: means "") must stay keyless when left alone.
      const v = literalByName.get(name)!;
      const seededValue = e.value !== undefined ? String(e.value) : "";
      if (v !== seededValue) e.value = v;
      rebuilt.push(e);
      seen.add(name);
    }
  }
  for (const [name, value] of literalByName) {
    if (!seen.has(name)) rebuilt.push({ name, value });
  }
  return rebuilt;
}

export function buildWorkloadNext(
  live: Obj,
  s: { containers: ContainerEdit[]; labels: Entry[]; annotations: Entry[] },
): Obj {
  const next = structuredClone(live);
  const cs = next.spec?.template?.spec?.containers;
  if (Array.isArray(cs)) {
    s.containers.forEach((ce, i) => {
      const c = cs[i];
      if (!c) return; // array shape changed under us — nothing safe to write
      c.image = ce.image;

      // `args`/`env` are omitempty on the wire: only touch the key when the
      // new value differs or the key was already present.
      const hadArgs = Object.prototype.hasOwnProperty.call(c, "args");
      const nextArgs = [...ce.args];
      if (nextArgs.length > 0 || hadArgs) c.args = nextArgs;
      else delete c.args;

      const hadEnv = Object.prototype.hasOwnProperty.call(c, "env");
      const nextEnv = reconcileEnv(c.env, ce.env);
      if (nextEnv.length > 0 || hadEnv) c.env = nextEnv;
      else delete c.env;

      c.resources ??= {};
      setResourceKey(c.resources, "requests", "cpu", ce.resources.cpuReq);
      setResourceKey(c.resources, "requests", "memory", ce.resources.memReq);
      setResourceKey(c.resources, "limits", "cpu", ce.resources.cpuLim);
      setResourceKey(c.resources, "limits", "memory", ce.resources.memLim);
      if (Object.keys(c.resources).length === 0) delete c.resources;
    });
  }
  // spec.template.spec.initContainers is never referenced: rides through.
  next.metadata ??= {};
  applyEntries(next.metadata, "labels", s.labels);
  applyEntries(next.metadata, "annotations", s.annotations);
  return next;
}

// ─── svc ────────────────────────────────────────────────────────────────────

// PortEntry + a hidden original-index marker (survives PortListField's
// spread/filter handlers). Rows without it are new.
export type ServicePortRow = PortEntry & { _origIndex?: number | null };

export function seedServicePorts(live: Obj): ServicePortRow[] {
  const ports = Array.isArray(live.spec?.ports) ? live.spec.ports : [];
  return ports.map((p: any, i: number) => ({
    name: p.name ?? "",
    port: p.port != null ? String(p.port) : "",
    targetPort: p.targetPort != null ? String(p.targetPort) : "",
    protocol: p.protocol ?? "TCP",
    _origIndex: i,
  }));
}

export function buildServiceNext(
  live: Obj,
  s: { type: string; sessionAffinity: string; selector: Entry[]; ports: ServicePortRow[] },
): Obj {
  const next = structuredClone(live);
  next.spec ??= {};

  // clusterIP is never read from state nor written: the clone carries it.
  next.spec.type = s.type;
  next.spec.sessionAffinity = s.sessionAffinity;
  next.spec.selector = entriesToMap(s.selector);

  const origPorts: any[] = Array.isArray(next.spec.ports) ? next.spec.ports : [];
  const rebuilt = s.ports
    .filter((row) => row.port.trim() !== "")
    .map((row) => {
      const oi = row._origIndex;
      // Existing port: mutate the SAME cloned element so nodePort/appProtocol
      // survive. New port: minimal fresh object.
      const el: Obj = oi != null && origPorts[oi] ? origPorts[oi] : {};
      el.port = Number(row.port.trim());
      el.protocol = row.protocol || "TCP";
      if (row.name.trim()) el.name = row.name.trim();
      else delete el.name;
      const tp = row.targetPort.trim();
      if (tp) el.targetPort = /^\d+$/.test(tp) ? Number(tp) : tp;
      else delete el.targetPort;
      return el;
    });
  if (rebuilt.length > 0 || origPorts.length > 0) next.spec.ports = rebuilt;
  else delete next.spec.ports;
  return next;
}

// ─── rbindings / crbindings ─────────────────────────────────────────────────

export type SubjectEntry = { kind: "ServiceAccount" | "User" | "Group"; namespace: string; name: string };

export function subjectFromLive(s: any): SubjectEntry {
  return {
    kind: s?.kind === "User" || s?.kind === "Group" ? s.kind : "ServiceAccount",
    namespace: typeof s?.namespace === "string" ? s.namespace : "",
    name: typeof s?.name === "string" ? s.name : "",
  };
}

// rbacv1.Subject is a closed field set, so index-based mutate-in-place is
// lossless. namespace is required on a ServiceAccount subject in BOTH
// RoleBinding and ClusterRoleBinding.
export function buildSubjects(cloneSubjects: unknown, subjects: SubjectEntry[]): unknown[] {
  const base = Array.isArray(cloneSubjects) ? cloneSubjects : [];
  return subjects.map((s, i) => {
    const target: Record<string, unknown> =
      i < base.length && typeof base[i] === "object" && base[i] !== null ? (base[i] as Record<string, unknown>) : {};
    target.kind = s.kind;
    target.name = s.name.trim();
    if (s.kind === "ServiceAccount") {
      target.namespace = s.namespace.trim();
      if (target.apiGroup === "rbac.authorization.k8s.io") delete target.apiGroup;
    } else {
      target.apiGroup = "rbac.authorization.k8s.io";
      delete target.namespace;
    }
    return target;
  });
}

export function buildBindingNext(live: Obj, subjects: SubjectEntry[]): Obj {
  const next = structuredClone(live);
  const built = buildSubjects(next.subjects, subjects);
  // No phantom `subjects: []` on a binding that never had any.
  if (built.length > 0) next.subjects = built;
  else delete next.subjects;
  return next;
}

// ─── httproute (mesh scope, v2.6.0) ─────────────────────────────────────────

// The edit form is scoped to the traffic split of a mesh route (A.2 T3-1):
// editable are the `name` and `port` of Service parentRefs, and the `name`,
// `port` and `weight` of core-Service backendRefs, plus adding and removing a
// backendRef. Everything else (Gateway parents, matches, filters, timeouts,
// hostnames, a backend of another kind) is shown and kept by cloning.
//
// A view is one element of the live arrays plus what the form edits of it.
// `origIndex` is the element's index in the LIVE array; null marks a row the
// user added.

export type HttpParentView = {
  origIndex: number;
  editable: boolean;
  name: string;
  port: string;
  /** Read-only rows only: "Gateway/edge (section https)". */
  label: string;
};

export type HttpBackendView = {
  origIndex: number | null;
  editable: boolean;
  name: string;
  port: string;
  weight: string;
  /** Read-only rows only: "Backend/web (example.io)". */
  label: string;
};

export type HttpRuleView = {
  origIndex: number;
  /** "Matches: PathPrefix /. Filters: none." Shown for every rule. */
  summary: string;
  /** False for a rule with only filters: nothing to edit. */
  hasBackends: boolean;
  /** Every backend of the live rule already carries an explicit weight of 0. */
  wasAllZero: boolean;
  backends: HttpBackendView[];
};

const isCoreGroup = (g: unknown) => g === undefined || g === null || g === "";

function strOf(v: unknown): string {
  return v === undefined || v === null ? "" : String(v);
}

/** A parentRef the form edits: a core Service. The API server defaults `group` and `kind`, so a live Service parent carries `group: ""`. */
function isServiceParent(p: any, routeNs: string): boolean {
  return p?.kind === "Service" && p?.group === "" && inRouteNamespace(p, routeNs);
}

/** A backendRef the form edits: a core Service (kind and group default to that). */
function isServiceBackend(b: any, routeNs: string): boolean {
  return (b?.kind === undefined || b?.kind === null || b?.kind === "Service") && isCoreGroup(b?.group) && inRouteNamespace(b, routeNs);
}

/**
 * A ref that names its own namespace points at a Service the form cannot offer (it lists the route's namespace only), so
 * it is shown and kept, never edited. An unset namespace, or the route's own, is editable.
 */
function inRouteNamespace(r: any, routeNs: string): boolean {
  const ns = strOf(r?.namespace);
  return ns === "" || ns === routeNs;
}

// An unset parentRef kind is Gateway; an unset backendRef kind is Service.
function refLabel(r: any, defaultKind: "Gateway" | "Service"): string {
  const kind = strOf(r?.kind) || defaultKind;
  const base = `${kind}/${strOf(r?.name)}`;
  const extras: string[] = [];
  if (strOf(r?.sectionName)) extras.push(`section ${r.sectionName}`);
  if (strOf(r?.namespace)) extras.push(`namespace ${r.namespace}`);
  // The API server fills in the Gateway API group on a ref whose manifest left it out: say nothing for a Gateway, but name it for any other kind.
  if (strOf(r?.group) && !(kind === "Gateway" && r.group === "gateway.networking.k8s.io")) extras.push(r.group);
  return extras.length > 0 ? `${base} (${extras.join(", ")})` : base;
}

/** One line for the parts of a rule the form does not edit: "Matches: PathPrefix /reviews. Filters: RequestHeaderModifier. Timeouts set." */
export function httpRuleSummary(rule: any): string {
  const matches: string[] = Array.isArray(rule?.matches)
    ? rule.matches.map((m: any) => {
        const parts: string[] = [];
        if (m?.path) parts.push(`${strOf(m.path.type) || "PathPrefix"} ${strOf(m.path.value) || "/"}`);
        if (Array.isArray(m?.headers) && m.headers.length > 0) parts.push("headers");
        if (Array.isArray(m?.queryParams) && m.queryParams.length > 0) parts.push("query params");
        if (m?.method) parts.push(`method ${m.method}`);
        return parts.length > 0 ? parts.join(" + ") : "any request";
      })
    : [];
  const filters: string[] = Array.isArray(rule?.filters) ? rule.filters.map((f: any) => strOf(f?.type) || "filter") : [];
  const out = [
    `Matches: ${matches.length > 0 ? matches.join(", ") : "any request"}.`,
    `Filters: ${filters.length > 0 ? filters.join(", ") : "none"}.`,
  ];
  if (rule?.timeouts && Object.keys(rule.timeouts).length > 0) out.push("Timeouts set.");
  if (rule?.sessionPersistence) out.push("Session persistence set.");
  return out.join(" ");
}

export function seedHttpRoute(live: Obj): { parents: HttpParentView[]; rules: HttpRuleView[] } {
  const parentRefs: any[] = Array.isArray(live.spec?.parentRefs) ? live.spec.parentRefs : [];
  const rules: any[] = Array.isArray(live.spec?.rules) ? live.spec.rules : [];
  const routeNs = strOf(live.metadata?.namespace);
  return {
    parents: parentRefs.map((p, i) => ({
      origIndex: i,
      editable: isServiceParent(p, routeNs),
      name: strOf(p?.name),
      port: strOf(p?.port),
      label: refLabel(p, "Gateway"),
    })),
    rules: rules.map((r, ri) => {
      const backends: any[] = Array.isArray(r?.backendRefs) ? r.backendRefs : [];
      return {
        origIndex: ri,
        summary: httpRuleSummary(r),
        hasBackends: backends.length > 0,
        // A rule that is already drained to all-zero weights is not the form's to refuse (the Gateway API accepts it).
        wasAllZero: backends.length > 0 && backends.every((b) => /^\d+$/.test(strOf(b?.weight)) && Number(b.weight) === 0),
        backends: backends.map((b, bi) => ({
          origIndex: bi,
          editable: isServiceBackend(b, routeNs),
          name: strOf(b?.name),
          port: strOf(b?.port),
          weight: strOf(b?.weight),
          label: refLabel(b, "Service"),
        })),
      };
    }),
  };
}

// Sets (or, when blank, deletes) one numeric leaf. Only that key moves, never
// a parent object that may hold fields this form does not model. A value that
// is not a whole number is left alone: the form blocks Save on it anyway.
function setWholeNumber(el: Obj, key: string, raw: string): void {
  const t = raw.trim();
  if (t === "") delete el[key];
  else if (/^\d+$/.test(t)) el[key] = Number(t);
}

/**
 * Clone `live`, mutate the modelled leaves of the elements the views point at,
 * and replace `spec.parentRefs` and each touched rule's `backendRefs` whole
 * (a merge patch has no element-wise array merge). A new backend with nothing typed
 * in it is dropped, like a blank row in the other edit forms.
 */
export function buildHttpRouteNext(live: Obj, s: { parents: HttpParentView[]; rules: HttpRuleView[] }): Obj {
  const next = structuredClone(live);
  const parentRefs: any[] | undefined = Array.isArray(next.spec?.parentRefs) ? next.spec.parentRefs : undefined;
  if (parentRefs) {
    for (const p of s.parents) {
      if (!p.editable) continue;
      const el = parentRefs[p.origIndex];
      if (!el) continue;
      el.name = p.name.trim();
      setWholeNumber(el, "port", p.port);
    }
  }
  const rules: any[] | undefined = Array.isArray(next.spec?.rules) ? next.spec.rules : undefined;
  if (rules) {
    for (const rv of s.rules) {
      const rule = rules[rv.origIndex];
      if (!rule || !Array.isArray(rule.backendRefs)) continue;
      const orig: any[] = rule.backendRefs;
      const rebuilt: any[] = [];
      for (const b of rv.backends) {
        if (!b.editable) {
          if (b.origIndex !== null && orig[b.origIndex]) rebuilt.push(orig[b.origIndex]);
          continue;
        }
        // A new row is dropped only when nothing was typed in it; one with a port or weight but no Service is the form's problem (it blocks Save).
        if (b.origIndex === null && b.name.trim() === "" && b.port.trim() === "" && b.weight.trim() === "") continue;
        const el: Obj = b.origIndex !== null && orig[b.origIndex] ? orig[b.origIndex] : {};
        el.name = b.name.trim();
        setWholeNumber(el, "port", b.port);
        setWholeNumber(el, "weight", b.weight);
        rebuilt.push(el);
      }
      rule.backendRefs = rebuilt;
    }
  }
  return next;
}

// ─── PeerAuthentication (security.istio.io, v2.6.0) ─────────────────────────

export type PeerAuthState = {
  scope: "namespace" | "workloads";
  matchLabels: Entry[];
  mode: string;
};

export function seedPeerAuthentication(live: Obj): PeerAuthState {
  const labels = toEntries(live.spec?.selector?.matchLabels);
  return {
    scope: labels.length > 0 ? "workloads" : "namespace",
    matchLabels: labels,
    mode: typeof live.spec?.mtls?.mode === "string" ? live.spec.mtls.mode : "UNSET",
  };
}

/**
 * Clone `live` and mutate the modelled leaves: `spec.selector.matchLabels` and `spec.mtls.mode`. `portLevelMtls`, any
 * other `selector` or `mtls` field and everything else rides along. Switching from workload labels to the whole
 * namespace deletes `spec.selector` (the merge patch sends `null`); a policy that never had labels is left alone, so an
 * untouched form yields no patch. The mode is written only when it differs from the live one, so a missing mode stays missing.
 */
export function buildPeerAuthenticationNext(live: Obj, s: PeerAuthState): Obj {
  const next = structuredClone(live);
  // `spec` is created only when something is written: an object with no spec must not get `spec: {}` from an untouched form.
  if (s.scope === "namespace") {
    if (toEntries(live.spec?.selector?.matchLabels).length > 0) delete next.spec.selector;
  } else {
    next.spec ??= {};
    next.spec.selector ??= {};
    next.spec.selector.matchLabels = entriesToMap(s.matchLabels);
  }
  if ((live.spec?.mtls?.mode ?? "UNSET") !== s.mode) {
    next.spec ??= {};
    next.spec.mtls ??= {};
    next.spec.mtls.mode = s.mode;
  }
  return next;
}

// ─── DestinationRule (networking.istio.io, v2.6.0) ──────────────────────────

export type DestinationRuleState = {
  host: string;
  /** "" is Default (inherit): no `tls.mode`. */
  tlsMode: string;
  /** "" is Default (inherit): no `loadBalancer.simple`. */
  lbMode: string;
  /** Set when the live value is one the form does not offer (MUTUAL, a consistentHash balancer): kept, shown as text, never written. */
  tlsKept: string | null;
  lbKept: string | null;
  subsets: DrSubset[];
};

const DR_TLS = ["ISTIO_MUTUAL", "DISABLE", "SIMPLE"];
const DR_LB = ["ROUND_ROBIN", "LEAST_REQUEST", "RANDOM", "PASSTHROUGH"];

export function seedDestinationRule(live: Obj): DestinationRuleState {
  const tls = live.spec?.trafficPolicy?.tls?.mode;
  const lb = live.spec?.trafficPolicy?.loadBalancer;
  const simple = lb?.simple;
  const subsets: any[] = Array.isArray(live.spec?.subsets) ? live.spec.subsets : [];
  return {
    host: strOf(live.spec?.host),
    tlsMode: typeof tls === "string" && DR_TLS.includes(tls) ? tls : "",
    lbMode: typeof simple === "string" && DR_LB.includes(simple) ? simple : "",
    tlsKept: tls === undefined || tls === null || DR_TLS.includes(tls) ? null : String(tls),
    // A consistentHash balancer is a different policy from `simple`: it is kept whole, whatever `simple` says.
    lbKept: lb?.consistentHash !== undefined
      ? "consistentHash"
      : simple === undefined || simple === null || DR_LB.includes(simple) ? null : String(simple),
    subsets: subsets.map((x, i) => {
      const labels = toEntries(x?.labels);
      // `labels` is optional in the API: a live subset without any is saved as it is, not blocked for lacking one.
      return { origIndex: i, name: strOf(x?.name), labels, origName: strOf(x?.name), labelsOptional: labels.length === 0 };
    }),
  };
}

/**
 * Clone `live` and mutate the modelled leaves: `spec.host`, `spec.trafficPolicy.tls.mode`,
 * `spec.trafficPolicy.loadBalancer.simple` and each subset's `name` and `labels`. A select left at Default deletes only
 * its own leaf (and a parent that the delete leaves empty); `tls.credentialName`, `loadBalancer.localityLbSetting`, a
 * subset's own `trafficPolicy` and everything else ride along. `spec.subsets` is replaced whole, its elements looked up
 * by their live index, so adding or removing a row never moves another row's unmodelled fields. A value is written only
 * when it differs from the live one, so an untouched form yields no patch.
 */
export function buildDestinationRuleNext(live: Obj, s: DestinationRuleState): Obj {
  const next = structuredClone(live);
  if (s.host.trim() !== strOf(live.spec?.host)) {
    next.spec ??= {};
    next.spec.host = s.host.trim();
  }

  if (s.tlsKept === null && s.tlsMode !== strOf(live.spec?.trafficPolicy?.tls?.mode)) {
    if (s.tlsMode === "") {
      const tp = next.spec.trafficPolicy;
      if (tp?.tls) delete tp.tls.mode;
      // A parent goes only when the delete left it empty: one that holds an unmodelled key stays.
      if (tp?.tls && Object.keys(tp.tls).length === 0) delete tp.tls;
      if (tp && Object.keys(tp).length === 0) delete next.spec.trafficPolicy;
    } else {
      next.spec ??= {};
      next.spec.trafficPolicy ??= {};
      next.spec.trafficPolicy.tls ??= {};
      next.spec.trafficPolicy.tls.mode = s.tlsMode;
    }
  }

  if (s.lbKept === null && s.lbMode !== strOf(live.spec?.trafficPolicy?.loadBalancer?.simple)) {
    if (s.lbMode === "") {
      const tp = next.spec.trafficPolicy;
      if (tp?.loadBalancer) delete tp.loadBalancer.simple;
      if (tp?.loadBalancer && Object.keys(tp.loadBalancer).length === 0) delete tp.loadBalancer;
      if (tp && Object.keys(tp).length === 0) delete next.spec.trafficPolicy;
    } else {
      next.spec ??= {};
      next.spec.trafficPolicy ??= {};
      next.spec.trafficPolicy.loadBalancer ??= {};
      next.spec.trafficPolicy.loadBalancer.simple = s.lbMode;
    }
  }

  const orig: any[] = Array.isArray(next.spec?.subsets) ? next.spec.subsets : [];
  const rebuilt = s.subsets
    // Same rule as activeSubsets (meshEmit.ts): an existing row always counts; a new row only once it has a name or a label key.
    .filter((r) => r.origIndex !== null || r.name.trim() !== "" || r.labels.some((l) => l.key.trim() !== ""))
    .map((r) => {
      const el: Obj = r.origIndex !== null && orig[r.origIndex] ? orig[r.origIndex] : {};
      el.name = r.name.trim();
      const labels = entriesToMap(r.labels);
      if (Object.keys(labels).length > 0 || el.labels !== undefined) el.labels = labels;
      return el;
    });
  if (rebuilt.length > 0) {
    next.spec ??= {};
    next.spec.subsets = rebuilt;
  } else if (orig.length > 0) delete next.spec.subsets;
  return next;
}

// ─── VirtualService (networking.istio.io, v2.6.0) ───────────────────────────

export type VirtualServiceState = {
  hosts: string[];
  gateways: string[];
  routes: VsRoute[];
  /** The live object has `tcp` or `tls` routes: the form does not touch them. */
  hasTcpTls: boolean;
  /** The live object has no host: a delegate VirtualService, which Istio requires to have none. The form then needs no host. */
  hostsOptional: boolean;
};

const VS_MATCH_KEYS = ["prefix", "exact", "regex"];

/** One line for a live match the form cannot model: "uri prefix /a; headers". */
function vsMatchSummary(match: any[]): string {
  return match
    .map((m) => {
      const parts: string[] = [];
      for (const [k, v] of Object.entries(m ?? {})) {
        if (k === "uri" && v && typeof v === "object") {
          const [t, val] = Object.entries(v as Obj)[0] ?? ["", ""];
          parts.push(t ? `uri ${t} ${strOf(val)}` : "uri");
        } else parts.push(k);
      }
      return parts.join(" + ") || "any request";
    })
    .join("; ");
}

export function seedVirtualService(live: Obj): VirtualServiceState {
  const http: any[] = Array.isArray(live.spec?.http) ? live.spec.http : [];
  return {
    hosts: Array.isArray(live.spec?.hosts) ? live.spec.hosts.map(String) : [],
    gateways: Array.isArray(live.spec?.gateways) ? live.spec.gateways.map(String) : [],
    hostsOptional: !Array.isArray(live.spec?.hosts) || live.spec.hosts.length === 0,
    hasTcpTls: Array.isArray(live.spec?.tcp) && live.spec.tcp.length > 0 || Array.isArray(live.spec?.tls) && live.spec.tls.length > 0,
    routes: http.map((h, i) => {
      const match: any[] = Array.isArray(h?.match) ? h.match : [];
      const uri = match.length === 1 && Object.keys(match[0] ?? {}).join() === "uri" ? match[0].uri : null;
      const uriKeys = uri && typeof uri === "object" ? Object.keys(uri) : [];
      const simple = uriKeys.length === 1 && VS_MATCH_KEYS.includes(uriKeys[0]) && typeof uri[uriKeys[0]] === "string";
      const dests: any[] = Array.isArray(h?.route) ? h.route : [];
      return {
        origIndex: i,
        matchType: simple ? uriKeys[0] : "",
        matchValue: simple ? uri[uriKeys[0]] : "",
        matchKept: match.length === 0 || simple ? null : vsMatchSummary(match),
        extras: Object.keys(h ?? {}).filter((k) => k !== "match" && k !== "route"),
        noDestinations: !Array.isArray(h?.route),
        destinations: dests.map((d, j): VsDestination => ({
          origIndex: j,
          host: strOf(d?.destination?.host),
          subset: strOf(d?.destination?.subset),
          port: strOf(d?.destination?.port?.number),
          weight: strOf(d?.weight),
        })),
      };
    }),
  };
}

const sameJson = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Clone `live` and mutate the modelled leaves: `spec.hosts`, `spec.gateways`, and per route the one `uri` match, each
 * destination's `host`, `subset`, `port.number` and `weight`. `spec.http` is replaced whole; every route and
 * destination is the clone's own element looked up by its live index, so retries, headers, mirrors, `tcp`, `tls` and a
 * match the form cannot model all survive, and adding or removing a row never moves another row's fields. A blank
 * subset, port or weight deletes only its own key (a `port` object only when that leaves it empty). A value is written
 * only when it differs from the live one, so an untouched form yields no patch.
 */
export function buildVirtualServiceNext(live: Obj, s: VirtualServiceState): Obj {
  const next = structuredClone(live);
  for (const [key, list] of [["hosts", s.hosts], ["gateways", s.gateways]] as const) {
    const wanted = list.map((v) => v.trim()).filter((v) => v !== "");
    if (sameJson(wanted, live.spec?.[key] ?? [])) continue;
    if (wanted.length > 0) {
      next.spec ??= {};
      next.spec[key] = wanted;
    } else delete next.spec[key];
  }

  const orig: any[] = Array.isArray(next.spec?.http) ? next.spec.http : [];
  const rebuilt = s.routes
    .filter((r) => r.origIndex !== null || r.matchType !== "" || r.destinations.some((d) => d.origIndex !== null || [d.host, d.subset, d.port, d.weight].some((v) => v.trim() !== "")))
    .map((r) => {
      const el: Obj = r.origIndex !== null && orig[r.origIndex] ? orig[r.origIndex] : {};
      if (r.matchKept === null) {
        const wanted = r.matchType === "" ? undefined : [{ uri: { [r.matchType]: r.matchValue.trim() } }];
        // A live `match: []` means the same as no match: an untouched form must not turn it into a patch.
        if (!sameJson(wanted ?? [], el.match ?? [])) {
          if (wanted) el.match = wanted;
          else delete el.match;
        }
      }
      if (r.noDestinations) return el; // a redirect must not gain `route: []`
      const origDests: any[] = Array.isArray(el.route) ? el.route : [];
      el.route = r.destinations
        .filter((d) => d.origIndex !== null || [d.host, d.subset, d.port, d.weight].some((v) => v.trim() !== ""))
        .map((d) => {
          const de: Obj = d.origIndex !== null && origDests[d.origIndex] ? origDests[d.origIndex] : {};
          de.destination ??= {};
          if (strOf(de.destination.host) !== d.host.trim()) de.destination.host = d.host.trim();
          if (strOf(de.destination.subset) !== d.subset.trim()) {
            if (d.subset.trim() === "") delete de.destination.subset;
            else de.destination.subset = d.subset.trim();
          }
          if (strOf(de.destination.port?.number) !== d.port.trim()) {
            if (d.port.trim() === "") {
              delete de.destination.port.number;
              if (Object.keys(de.destination.port).length === 0) delete de.destination.port;
            } else if (/^\d+$/.test(d.port.trim())) {
              de.destination.port ??= {};
              de.destination.port.number = Number(d.port.trim());
            }
          }
          if (strOf(de.weight) !== d.weight.trim()) {
            if (d.weight.trim() === "") delete de.weight;
            else if (/^\d+$/.test(d.weight.trim())) de.weight = Number(d.weight.trim());
          }
          return de;
        });
      return el;
    });
  if (rebuilt.length > 0) {
    next.spec ??= {};
    next.spec.http = rebuilt;
  } else if (orig.length > 0) delete next.spec.http;
  return next;
}
