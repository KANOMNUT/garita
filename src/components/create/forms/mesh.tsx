// Service mesh create forms (v2.6.0, UX doc 27 section 9.5). Keyed by CRD name in MESH_CREATE_FORM
// (../registry.ts); each takes MeshCreateFormProps, whose `namespace` is the picker's value with "all" as "" and whose
// `apiVersion` is what discovery reports for the kind. The YAML comes from ../meshEmit.ts.
import { useEffect, useId, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import type { MeshCreateFormProps } from "../registry";
import { validateName, validateNamespace, entryErrors, type Entry } from "../emit";
import { Section, SelectField, TextField, NumberField, KeyValueField, StringListField } from "../fields";
import {
  DR_HOST_REQUIRED,
  DR_RENAME_NOTE,
  DR_LB_MODES,
  DR_TLS_HINTS,
  DR_TLS_MODES,
  DR_TLS_MUTUAL_HINT,
  MESH_DEFAULT_OPTION,
  MTLS_HINTS,
  MTLS_MODES,
  STRICT_WARNING,
  activeSubsets,
  peerAuthEffect,
  serialiseDestinationRule,
  serialisePeerAuthentication,
  subsetProblems,
  type DrSubset,
  type PeerAuthScope,
  VS_ANY_REQUEST,
  VS_GATEWAYS_HINT,
  VS_HOSTS_REQUIRED,
  VS_MATCH_TYPES,
  activeDestinations,
  isBlankRoute,
  serialiseVirtualService,
  vsDestinationErrors,
  vsHostsOk,
  vsMatchError,
  vsRoutesValid,
  weightHint,
  type VsDestination,
  type VsRoute,
  VS_DESTINATION_HOST,
  VS_ROUTES_REQUIRED,
} from "../meshEmit";
import { useNamespaces, useServices } from "../../../hooks/useResources";

function AddButton(p: { onClick: () => void; label: string }) {
  return (
    <button
      type="button"
      onClick={p.onClick}
      className="flex items-center gap-1 mono text-[10.5px] px-1.5 py-0.5 rounded-sm text-accent hover:bg-accent/10 transition-colors"
    >
      <Plus size={11} /> {p.label}
    </button>
  );
}

function RemoveButton(p: { onClick: () => void; title: string }) {
  return (
    <button
      type="button"
      onClick={p.onClick}
      title={p.title}
      aria-label={p.title}
      className="h-6 w-6 flex items-center justify-center rounded-sm text-mute hover:text-bad transition-colors shrink-0"
    >
      <Trash2 size={12} />
    </button>
  );
}

// ── PeerAuthentication ───────────────────────────────────────────────────

/**
 * The fields the create and the edit form share: scope radios, the workload labels, the live effect line, the mode
 * select with its gloss, and the STRICT strip. `modeNote` replaces the select for a live mode the form does not offer.
 */
export function PeerAuthFields(p: {
  ns: string;
  scope: PeerAuthScope;
  onScope: (s: PeerAuthScope) => void;
  matchLabels: Entry[];
  onMatchLabels: (e: Entry[]) => void;
  mode: string;
  onMode: (m: string) => void;
  modeNote?: string;
  /** Edit only: `portLevelNote(...)` of the live `spec.portLevelMtls`, one read-only line under the mode. */
  portNote?: string;
}) {
  const group = useId();
  const noLabel = p.scope === "workloads" && !p.matchLabels.some((e) => e.key.trim() !== "");
  const effect = peerAuthEffect(p.ns, p.scope, p.matchLabels);
  return (
    <>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-[10.5px] text-mute uppercase tracking-wider mb-1">Scope</legend>
        {(
          [
            ["namespace", "Whole namespace"],
            ["workloads", "Workloads with these labels"],
          ] as const
        ).map(([s, label]) => (
          <label key={s} className="flex items-center gap-2 text-[12px] text-ink cursor-pointer select-none">
            <input
              type="radio"
              name={group}
              checked={p.scope === s}
              onChange={() => p.onScope(s)}
              className="h-3.5 w-3.5 accent-accent"
            />
            {label}
          </label>
        ))}
      </fieldset>
      {p.scope === "workloads" && (
        <div>
          <KeyValueField
            keyKind="label"
            label="Workload labels"
            entries={p.matchLabels}
            onChange={p.onMatchLabels}
            keyPlaceholder="app"
            valuePlaceholder="value"
          />
          {noLabel && <p className="text-[10.5px] text-bad mt-1">Add at least one label.</p>}
        </div>
      )}
      {effect && <p className="text-[11.5px] text-mute">{effect}</p>}
      {p.modeNote ? (
        <p className="text-[11.5px] text-mute">{p.modeNote}</p>
      ) : (
        <div>
          <SelectField label="mTLS mode" value={p.mode} onChange={p.onMode} options={[...MTLS_MODES]} />
          {MTLS_HINTS[p.mode] && <p className="text-[10.5px] text-mute mt-1">{MTLS_HINTS[p.mode]}</p>}
        </div>
      )}
      {p.portNote && <p className="text-[11.5px] text-mute">{p.portNote}</p>}
      {p.mode === "STRICT" && (
        <p className="rounded-lg bg-warn/10 ring-1 ring-warn/30 p-2.5 text-[12px] text-warn">{STRICT_WARNING}</p>
      )}
    </>
  );
}

export function PeerAuthenticationForm({ context, namespace, apiVersion, onChange }: MeshCreateFormProps) {
  const [name, setName] = useState("");
  const [ns, setNs] = useState(namespace);
  const [labels, setLabels] = useState<Entry[]>([]);
  const [scope, setScope] = useState<PeerAuthScope>("namespace");
  const [matchLabels, setMatchLabels] = useState<Entry[]>([]);
  const [mode, setMode] = useState("PERMISSIVE");

  const { data: namespaces = [], isLoading: nsLoading } = useNamespaces(context);

  const nameError = validateName(name);
  const namespaceError = validateNamespace(ns);
  const selectorOk =
    scope === "namespace" ||
    (matchLabels.some((e) => e.key.trim() !== "") && !entryErrors(matchLabels, "label").some(Boolean));
  const valid = !nameError && !namespaceError && !entryErrors(labels, "label").some(Boolean) && selectorOk;

  useEffect(() => {
    onChange(serialisePeerAuthentication(apiVersion, name, ns, labels, scope, matchLabels, mode), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, ns, labels, scope, matchLabels, mode]);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Name" value={name} onChange={setName} placeholder="default" error={name ? nameError : ""} mono />
        <div>
          <SelectField label="Namespace" value={ns} onChange={setNs} options={namespaces} loading={nsLoading} allowCustom />
          {!ns && <p className="text-[10.5px] text-mute mt-1">Pick a namespace.</p>}
        </div>
      </div>
      <KeyValueField keyKind="label" label="Labels" entries={labels} onChange={setLabels} keyPlaceholder="key" valuePlaceholder="value" />
      <PeerAuthFields
        ns={ns}
        scope={scope}
        onScope={setScope}
        matchLabels={matchLabels}
        onMatchLabels={setMatchLabels}
        mode={mode}
        onMode={setMode}
      />
    </div>
  );
}

// ── DestinationRule ──────────────────────────────────────────────────────

const newSubset = (): DrSubset => ({ origIndex: null, name: "", labels: [{ key: "", value: "" }] });

/** The fields the create and the edit form share. A `*Kept` value is one the form does not offer: shown as text, never written. */
export function DestinationRuleFields(p: {
  host: string;
  onHost: (v: string) => void;
  hostError: string;
  tls: string;
  onTls: (v: string) => void;
  tlsKept: string | null;
  lb: string;
  onLb: (v: string) => void;
  lbKept: string | null;
  subsets: DrSubset[];
  onSubsets: (s: DrSubset[]) => void;
  /** Edit only: the fixed note above the list that is rewritten whole. */
  rewriteNote?: boolean;
}) {
  const problems = subsetProblems(p.subsets);
  const update = (i: number, patch: Partial<DrSubset>) => p.onSubsets(p.subsets.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  return (
    <>
      <TextField label="Host" value={p.host} onChange={p.onHost} placeholder="reviews" error={p.hostError} mono />
      {p.tlsKept !== null ? (
        <p className="text-[11.5px] text-mute">TLS mode is {p.tlsKept}. It is kept; edit it in the YAML tab.</p>
      ) : (
        <div>
          <SelectField
            label="TLS mode"
            value={p.tls || MESH_DEFAULT_OPTION}
            onChange={(v) => p.onTls(v === MESH_DEFAULT_OPTION ? "" : v)}
            options={[MESH_DEFAULT_OPTION, ...DR_TLS_MODES]}
          />
          {DR_TLS_HINTS[p.tls] && <p className="text-[10.5px] text-mute mt-1">{DR_TLS_HINTS[p.tls]}</p>}
          <p className="text-[10.5px] text-mute mt-1">{DR_TLS_MUTUAL_HINT}</p>
        </div>
      )}
      {p.lbKept !== null ? (
        <p className="text-[11.5px] text-mute">Load balancer is {p.lbKept}. It is kept; edit it in the YAML tab.</p>
      ) : (
        <SelectField
          label="Load balancer"
          value={p.lb || MESH_DEFAULT_OPTION}
          onChange={(v) => p.onLb(v === MESH_DEFAULT_OPTION ? "" : v)}
          options={[MESH_DEFAULT_OPTION, ...DR_LB_MODES]}
        />
      )}
      <Section label="Subsets" action={<AddButton onClick={() => p.onSubsets([...p.subsets, newSubset()])} label="add subset" />}>
        {p.rewriteNote && (
          <p className="text-[10.5px] text-mute mb-1.5">
            Saving rewrites the whole subsets list. Fields this form doesn't show are kept as they are.
          </p>
        )}
        {p.subsets.map((r, i) => (
          <div key={r.origIndex ?? `new-${i}`} className="rounded-lg bg-card/50 ring-1 ring-edge p-2 mb-2 flex flex-col gap-2">
            <div className="flex items-end gap-1.5">
              <div className="flex-1">
                <TextField label="Name" value={r.name} onChange={(v) => update(i, { name: v })} placeholder="v1" error={problems[i].name} mono />
                {r.origName !== undefined && r.name.trim() !== "" && r.name.trim() !== r.origName && (
                  <p className="text-[10.5px] text-mute mt-1">{DR_RENAME_NOTE}</p>
                )}
              </div>
              <RemoveButton onClick={() => p.onSubsets(p.subsets.filter((_, idx) => idx !== i))} title="Remove subset" />
            </div>
            <KeyValueField keyKind="label" label="Labels" entries={r.labels} onChange={(e) => update(i, { labels: e })} keyPlaceholder="version" valuePlaceholder="v1" />
            {problems[i].labels && <p className="text-[10.5px] text-bad">{problems[i].labels}</p>}
          </div>
        ))}
      </Section>
    </>
  );
}

/** Valid when the host is set, every filled-in subset has a unique name and a label, and no label key is malformed. */
export function destinationRuleValid(host: string, subsets: DrSubset[]): boolean {
  return (
    host.trim() !== "" &&
    subsetProblems(subsets).every((x) => !x.name && !x.labels) &&
    activeSubsets(subsets).every((r) => !entryErrors(r.labels, "label").some(Boolean))
  );
}

export function DestinationRuleForm({ context, namespace, apiVersion, onChange }: MeshCreateFormProps) {
  const [name, setName] = useState("");
  const [ns, setNs] = useState(namespace);
  const [labels, setLabels] = useState<Entry[]>([]);
  const [host, setHost] = useState("");
  const [hostTouched, setHostTouched] = useState(false);
  const [tls, setTls] = useState("");
  const [lb, setLb] = useState("");
  const [subsets, setSubsets] = useState<DrSubset[]>([]);

  const { data: namespaces = [], isLoading: nsLoading } = useNamespaces(context);

  const nameError = validateName(name);
  const namespaceError = validateNamespace(ns);
  const valid = !nameError && !namespaceError && !entryErrors(labels, "label").some(Boolean) && destinationRuleValid(host, subsets);

  useEffect(() => {
    onChange(serialiseDestinationRule(apiVersion, name, ns, labels, host, tls, lb, subsets), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, ns, labels, host, tls, lb, subsets]);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Name" value={name} onChange={setName} placeholder="reviews" error={name ? nameError : ""} mono />
        <div>
          <SelectField label="Namespace" value={ns} onChange={setNs} options={namespaces} loading={nsLoading} allowCustom />
          {!ns && <p className="text-[10.5px] text-mute mt-1">Pick a namespace.</p>}
        </div>
      </div>
      <KeyValueField keyKind="label" label="Labels" entries={labels} onChange={setLabels} keyPlaceholder="key" valuePlaceholder="value" />
      <DestinationRuleFields
        host={host}
        onHost={(v) => { setHostTouched(true); setHost(v); }}
        hostError={hostTouched && host.trim() === "" ? DR_HOST_REQUIRED : ""}
        tls={tls}
        onTls={setTls}
        tlsKept={null}
        lb={lb}
        onLb={setLb}
        lbKept={null}
        subsets={subsets}
        onSubsets={setSubsets}
      />
    </div>
  );
}

// ── VirtualService ───────────────────────────────────────────────────────

const newDestination = (): VsDestination => ({ origIndex: null, host: "", subset: "", port: "", weight: "" });
const newRoute = (): VsRoute => ({
  origIndex: null, matchType: "", matchValue: "", matchKept: null, extras: [], destinations: [newDestination()],
});

/**
 * The fields the create and the edit form share. `touched` lets a "required" message wait for the user. A route's
 * `matchKept` and `extras` are shown as text and never written (edit).
 */
export function VirtualServiceFields(p: {
  services: string[];
  hosts: string[];
  onHosts: (h: string[]) => void;
  gateways: string[];
  onGateways: (g: string[]) => void;
  routes: VsRoute[];
  onRoutes: (r: VsRoute[]) => void;
  touched: boolean;
  /** Edit only: the live object has tcp or tls routes. */
  hasTcpTls?: boolean;
  /** Edit only: a delegate VirtualService has no host, so none is required. */
  hostsOptional?: boolean;
  /** Edit only: the fixed note above the list that is rewritten whole. */
  rewriteNote?: boolean;
}) {
  const update = (i: number, patch: Partial<VsRoute>) => p.onRoutes(p.routes.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  const updateDest = (ri: number, di: number, patch: Partial<VsDestination>) =>
    update(ri, { destinations: p.routes[ri].destinations.map((d, idx) => (idx === di ? { ...d, ...patch } : d)) });
  const shown = p.routes.filter((r) => !isBlankRoute(r));
  return (
    <>
      <div>
        <StringListField label="Hosts" values={p.hosts} onChange={p.onHosts} placeholder="reviews" />
        {p.touched && !vsHostsOk(p.hosts, p.hostsOptional) && <p className="text-[10.5px] text-bad mt-1">{VS_HOSTS_REQUIRED}</p>}
      </div>
      <div>
        <StringListField label="Gateways" values={p.gateways} onChange={p.onGateways} placeholder="mesh" />
        <p className="text-[10.5px] text-mute mt-1">{VS_GATEWAYS_HINT}</p>
      </div>
      {p.hasTcpTls && <p className="text-[11.5px] text-mute">This VirtualService also has tcp or tls routes. Edit them in YAML.</p>}
      <Section label="HTTP Routes" action={<AddButton onClick={() => p.onRoutes([...p.routes, newRoute()])} label="add route" />}>
        {p.rewriteNote && (
          <p className="text-[10.5px] text-mute mb-1.5">
            Saving rewrites the whole routes list. Fields this form doesn't show are kept as they are.
          </p>
        )}
        {p.touched && shown.length === 0 && !p.hasTcpTls && <p className="text-[10.5px] text-bad mb-1.5">{VS_ROUTES_REQUIRED}</p>}
        {p.routes.map((r, ri) => {
          const hint = weightHint(r);
          return (
            <div key={r.origIndex ?? `new-${ri}`} className="rounded-lg bg-card/50 ring-1 ring-edge p-2 mb-2 flex flex-col gap-2">
              <div className="flex items-center gap-1.5">
                <span className="flex-1 text-[10.5px] text-mute uppercase tracking-wider">Route {ri + 1}</span>
                <RemoveButton onClick={() => p.onRoutes(p.routes.filter((_, idx) => idx !== ri))} title="Remove route" />
              </div>
              {r.extras.length > 0 && (
                <p className="text-[11.5px] text-mute">This route also has {r.extras.join(", ")}. They are kept.</p>
              )}
              {r.matchKept !== null ? (
                <p className="text-[11.5px] text-mute">Match: {r.matchKept}. It is kept; edit it in the YAML tab.</p>
              ) : (
                <div className="flex items-start gap-1.5">
                  <div className="w-36">
                    <SelectField
                      label="Match URI"
                      value={r.matchType === "" ? VS_ANY_REQUEST : r.matchType}
                      onChange={(v) => update(ri, { matchType: v === VS_ANY_REQUEST ? "" : v })}
                      options={[VS_ANY_REQUEST, ...VS_MATCH_TYPES]}
                    />
                  </div>
                  {r.matchType !== "" && (
                    <div className="flex-1">
                      <TextField label="Path" value={r.matchValue} onChange={(v) => update(ri, { matchValue: v })} placeholder="/reviews" error={vsMatchError(r)} mono />
                    </div>
                  )}
                </div>
              )}
              {!r.noDestinations && <Section
                label="Destinations"
                action={<AddButton onClick={() => update(ri, { destinations: [...r.destinations, newDestination()] })} label="add destination" />}
              >
                {r.destinations.map((d, di) => {
                  const err = vsDestinationErrors(d);
                  return (
                    <div key={d.origIndex ?? `new-${di}`} className="flex items-end gap-1.5 mb-1.5">
                      <div className="flex-1">
                        <SelectField label="Host" value={d.host} onChange={(v) => updateDest(ri, di, { host: v })} options={p.services} allowCustom error={err.host} />
                      </div>
                      <div className="w-24">
                        <TextField label="Subset" value={d.subset} onChange={(v) => updateDest(ri, di, { subset: v })} placeholder="(optional)" mono />
                      </div>
                      <div className="w-20">
                        <NumberField label="Port" value={d.port} onChange={(v) => updateDest(ri, di, { port: v })} placeholder="(optional)" error={err.port} />
                      </div>
                      <div className="w-20">
                        <NumberField label="Weight" value={d.weight} onChange={(v) => updateDest(ri, di, { weight: v })} placeholder="(optional)" error={err.weight} />
                      </div>
                      <RemoveButton onClick={() => update(ri, { destinations: r.destinations.filter((_, idx) => idx !== di) })} title="Remove destination" />
                    </div>
                  );
                })}
                {p.touched && !isBlankRoute(r) && activeDestinations(r).length === 0 && (
                  <p className="text-[10.5px] text-bad">{VS_DESTINATION_HOST}</p>
                )}
                {hint && <p className="text-[10.5px] text-mute mt-1">{hint}</p>}
              </Section>}
            </div>
          );
        })}
      </Section>
    </>
  );
}

export function VirtualServiceForm({ context, namespace, apiVersion, onChange }: MeshCreateFormProps) {
  const [name, setName] = useState("");
  const [ns, setNs] = useState(namespace);
  const [labels, setLabels] = useState<Entry[]>([]);
  const [hosts, setHosts] = useState<string[]>([""]);
  const [gateways, setGateways] = useState<string[]>([]);
  const [routes, setRoutes] = useState<VsRoute[]>([newRoute()]);
  const [touched, setTouched] = useState(false);

  const { data: namespaces = [], isLoading: nsLoading } = useNamespaces(context);
  const { data: services = [] } = useServices(context, ns);

  const nameError = validateName(name);
  const namespaceError = validateNamespace(ns);
  const valid =
    !nameError && !namespaceError && !entryErrors(labels, "label").some(Boolean) && hosts.some((h) => h.trim() !== "") && vsRoutesValid(routes);

  useEffect(() => {
    onChange(serialiseVirtualService(apiVersion, name, ns, labels, hosts, gateways, routes), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [name, ns, labels, hosts, gateways, routes]);

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-2 gap-2">
        <TextField label="Name" value={name} onChange={setName} placeholder="reviews" error={name ? nameError : ""} mono />
        <div>
          <SelectField label="Namespace" value={ns} onChange={setNs} options={namespaces} loading={nsLoading} allowCustom />
          {!ns && <p className="text-[10.5px] text-mute mt-1">Pick a namespace.</p>}
        </div>
      </div>
      <KeyValueField keyKind="label" label="Labels" entries={labels} onChange={setLabels} keyPlaceholder="key" valuePlaceholder="value" />
      <VirtualServiceFields
        services={services.map((s) => s.name)}
        hosts={hosts}
        onHosts={(h) => { setTouched(true); setHosts(h); }}
        gateways={gateways}
        onGateways={setGateways}
        routes={routes}
        onRoutes={(r) => { setTouched(true); setRoutes(r); }}
        touched={touched}
      />
    </div>
  );
}
