// Service mesh create forms (v2.6.0, UX doc 27 section 9.5). Keyed by CRD name in MESH_CREATE_FORM
// (../registry.ts); each takes MeshCreateFormProps, whose `namespace` is the picker's value with "all" as "" and whose
// `apiVersion` is what discovery reports for the kind. The YAML comes from ../meshEmit.ts.
import { useEffect, useId, useState } from "react";
import type { MeshCreateFormProps } from "../registry";
import { validateName, validateNamespace, entryErrors, type Entry } from "../emit";
import { SelectField, TextField, KeyValueField } from "../fields";
import {
  MTLS_HINTS,
  MTLS_MODES,
  STRICT_WARNING,
  peerAuthEffect,
  serialisePeerAuthentication,
  type PeerAuthScope,
} from "../meshEmit";
import { useNamespaces } from "../../../hooks/useResources";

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
}) {
  const group = useId();
  const noLabel = p.scope === "workloads" && !p.matchLabels.some((e) => e.key.trim() !== "");
  const effect = peerAuthEffect(p.ns, p.scope, p.matchLabels);
  return (
    <>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-[10.5px] text-dim uppercase tracking-wider mb-1">Scope</legend>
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
