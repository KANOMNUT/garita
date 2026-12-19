import { useState, useEffect, useCallback, useRef } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { X, Loader2 } from "lucide-react";
import { useCreateResource, useCustomResourcePermissions } from "../hooks/useResources";
import { RESOURCE_TEMPLATE, type CreatableKind } from "../utils/resourceTemplates";
import { RESOURCE_QUERY_KEY } from "../utils/resourceQueryKey";
import { CREATE_FORM, MESH_CREATE_FORM } from "./create/registry";
import type { CRD } from "../types/k8s";
import { crDeniedReason, crdReadVersion } from "../utils/crds";
import { meshKindLabel } from "../utils/mesh";
import { ClusterBadge } from "./ConfirmModal";
import { useClusterIdentity } from "../utils/clusterIdentity";
import { useModalLayer } from "../utils/modalLayer";
import { GuardrailBlock, useWriteGate } from "./GuardrailGate";
import { createFromFileEquiv } from "../utils/kubectlEquiv";

interface ResourceCreatorProps {
  open: boolean;
  onClose: () => void;
  context: string;
  resourceType: CreatableKind;
  namespace: string;
  /**
   * The CRD whose objects list opened the creator (the "crd-instances" view). With a registered mesh form it opens in
   * form mode and creates through create_resource_from_yaml; without one it stays today's blank YAML editor.
   */
  crd?: CRD;
  /** Optional entry-point default for forms that support more than one parent kind. */
  parentKind?: "Gateway" | "Service";
  /** Called after a real guided-form create succeeds, with the created object's name. */
  onCreated?: (name: string) => void;
}

type Mode = "form" | "yaml";

export function ResourceCreator({ open, onClose, context, resourceType, namespace, crd, parentKind, onCreated }: ResourceCreatorProps) {
  const tpl = RESOURCE_TEMPLATE[resourceType];
  const MeshForm = crd ? MESH_CREATE_FORM[crd.name] : undefined;
  // A creator over a custom resource list never takes a built-in kind's form.
  const Form = crd ? undefined : CREATE_FORM[resourceType];
  const hasForm = !!Form || !!MeshForm;
  // "all" isn't a real namespace to create into — fall back to "default"
  // (every real cluster has one) for template interpolation and form prefill.
  const effectiveNs = namespace === "all" ? "default" : namespace;

  const [mode, setMode] = useState<Mode>(hasForm ? "form" : "yaml");
  const [yaml, setYaml] = useState("");
  const [yamlDirty, setYamlDirty] = useState(false);
  const [formYaml, setFormYaml] = useState("");
  const [formValid, setFormValid] = useState(false);
  const [loading, setLoading] = useState(false);
  const [status, setStatus] = useState<{ msg: string; ok: boolean } | null>(null);

  const createResource = useCreateResource();
  const qc = useQueryClient();
  const identity = useClusterIdentity(context);
  const gate = useWriteGate(context, open);
  const isTopmost = useModalLayer(open);
  // The picker's "all" is not a namespace to ask about: the check fails open there, like the list's New button.
  const crPerm = useCustomResourcePermissions(context, crd ?? null, namespace);
  // Only for a guided form: the blank YAML editor can hold any kind in any namespace.
  const createDenied = crd && MeshForm && !crPerm.canCreate ? crDeniedReason("create", crd.plural, crd.scope === "Cluster" || namespace === "all" ? "" : namespace) : undefined;

  // Stable across re-renders — required so each form's own reporting
  // useEffect (registry.ts's frozen contract) can safely list only its own
  // state in its deps without this identity changing underneath it.
  const handleFormChange = useCallback((y: string, valid: boolean) => {
    setFormYaml(y);
    setFormValid(valid);
  }, []);

  // The close after a success: cleared on reopen, so it can't close a creator the user just opened again.
  const closeTimer = useRef<number>();

  useEffect(() => {
    window.clearTimeout(closeTimer.current);
    if (open) {
      setMode(hasForm ? "form" : "yaml");
      setYaml(tpl ? tpl.yaml(effectiveNs) : "");
      setYamlDirty(false);
      // The modal container itself never unmounts (App.tsx renders it
      // unconditionally), so these must be reset here — otherwise
      // reopening on a different kind can submit the previous kind's YAML
      // before the new form's first reporting effect fires.
      setFormYaml("");
      setFormValid(false);
      setStatus(null);
    }
    // resourceType/namespace included so re-opening after a page switch
    // reseeds from the new page's template rather than the previous one.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, resourceType, namespace, crd?.name]);

  useEffect(() => {
    if (!open) return;
    const handler = (e: KeyboardEvent) => {
      // Only the topmost layer reacts: a ConfirmModal opened over this dialog
      // takes Esc itself (it stops propagation) and this one stays open.
      if (e.key === "Escape" && !loading && isTopmost()) onClose();
    };
    window.addEventListener("keydown", handler);
    return () => window.removeEventListener("keydown", handler);
  }, [open, loading, onClose, isTopmost]);

  if (!open) return null;

  // Read-only blocks both buttons (the backstop refuses a dry run too); the typed guardrail
  // gates only the real create.
  const canSubmit = (mode === "form" ? formValid : yaml.trim().length > 0) && !gate.readOnly && !createDenied;
  const canApply = canSubmit && gate.typedOk;

  // R7: the ONLY place that decides what YAML submit sends — form mode
  // reads back the last value the form itself reported via onChange, never
  // re-derives it, so the Form/YAML toggle can never disagree with submit.
  const currentYaml = () => (mode === "form" ? formYaml : yaml);

  const switchToYaml = () => {
    if (mode === "form") setYaml(currentYaml());
    setMode("yaml");
  };

  const submit = async (dryRun: boolean) => {
    const submittedFromForm = mode === "form";
    setStatus(null);
    setLoading(true);
    try {
      const result = await createResource.mutateAsync({ context, yaml: currentYaml(), dryRun });
      // create_resource_from_yaml's dry_run param is additive and, until it
      // lands on the Rust side, an unrecognised invoke arg is silently
      // dropped — meaning a "Dry run" click would actually create the
      // resource for real while reporting success as a validation. The
      // frozen success string for a real dry run is "{kind}/{name} would be
      // created (dry run)", so use the response itself to detect whether the
      // backend actually honored the flag, rather than trusting the request.
      if (dryRun && !result.includes("dry run")) {
        setStatus({
          msg: `Backend does not support dry-run yet — this call created the resource for real. (${result})`,
          ok: false,
        });
        const key = resourceType === "ns" ? "namespaces" : RESOURCE_QUERY_KEY[resourceType];
        if (key) qc.invalidateQueries({ queryKey: [key, context] });
        return;
      }
      setStatus({ msg: result, ok: true });
      if (!dryRun) {
        const key = resourceType === "ns" ? "namespaces" : RESOURCE_QUERY_KEY[resourceType];
        if (key) qc.invalidateQueries({ queryKey: [key, context] });
        if (submittedFromForm) {
          const created = result.match(/^[^/]+\/([^ ]+) created$/);
          if (created) onCreated?.(created[1]);
        }
        closeTimer.current = window.setTimeout(() => onClose(), 2000);
      }
    } catch (e) {
      setStatus({ msg: (e as any)?.message ?? String(e), ok: false });
    } finally {
      setLoading(false);
    }
  };

  const title = `New ${MeshForm && crd ? meshKindLabel(crd.group, crd.kind) : (tpl?.kind ?? "Resource")}`;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-scrim/50"
      onKeyDown={(e) => {
        if (
          e.key === "Enter" &&
          !e.shiftKey &&
          (e.target as HTMLElement).tagName === "INPUT" &&
          canApply &&
          !loading
        ) {
          submit(false);
        }
      }}
    >
      <div className="max-w-3xl w-full mx-4 bg-panel rounded-xl ring-1 ring-edge shadow-2xl">
        <div className="flex items-center justify-between px-4 py-3 border-b border-edge">
          <div className="flex items-center gap-2.5 min-w-0">
            <ClusterBadge label={identity.label} color={identity.color} inline />
            <span className="text-[13px] font-semibold text-ink whitespace-nowrap shrink-0">{title}</span>
          </div>
          <div className="flex items-center gap-2">
            {hasForm && (
              <div className="flex items-center rounded-lg ring-1 ring-edge overflow-hidden">
                <button
                  onClick={() => setMode("form")}
                  disabled={yamlDirty}
                  title={yamlDirty ? "YAML has been edited — switch back would discard your changes" : undefined}
                  className={`px-2.5 py-1 text-[11px] mono transition-colors ${
                    mode === "form" ? "bg-accent/20 text-accent" : "text-dim hover:text-ink"
                  } disabled:opacity-40 disabled:cursor-not-allowed`}
                >
                  Form
                </button>
                <button
                  onClick={switchToYaml}
                  className={`px-2.5 py-1 text-[11px] mono transition-colors ${
                    mode === "yaml" ? "bg-accent/20 text-accent" : "text-dim hover:text-ink"
                  }`}
                >
                  YAML
                </button>
              </div>
            )}
            <button onClick={onClose} className="text-dim hover:text-mute transition-colors" disabled={loading}>
              <X size={15} />
            </button>
          </div>
        </div>

        <div className="p-4 max-h-[70vh] overflow-y-auto">
          {mode === "form" && MeshForm && crd ? (
            <MeshForm
              context={context}
              namespace={namespace === "all" ? "" : namespace}
              apiVersion={`${crd.group}/${crdReadVersion(crd)}`}
              onChange={handleFormChange}
            />
          ) : mode === "form" && Form ? (
            <Form
              key={`${open ? "open" : "closed"}:${parentKind ?? "Gateway"}`}
              context={context}
              namespace={effectiveNs}
              onChange={handleFormChange}
              parentKind={parentKind}
            />
          ) : (
            <textarea
              value={yaml}
              onChange={(e) => {
                setYaml(e.target.value);
                setYamlDirty(true);
              }}
              placeholder={tpl ? undefined : `Paste your YAML here...\n\napiVersion: v1\nkind: ConfigMap\nmetadata:\n  name: my-config\n  namespace: default\ndata:\n  key: value`}
              className="w-full font-mono text-[12px] min-h-[300px] bg-card/50 ring-1 ring-edge rounded-lg focus:outline-hidden focus:ring-accent/40 resize-y p-3 text-ink placeholder:text-dim"
              spellCheck={false}
            />
          )}
          {status && (
            <div className={`mt-2 font-mono text-[12px] ${status.ok ? "text-ok" : "text-bad"}`}>
              {status.msg}
            </div>
          )}
        </div>

        <div className="px-4 pt-3 border-t border-edge">
          {createDenied && (
            <p role="status" className="text-[11.5px] text-mute mb-2">{createDenied}</p>
          )}
          <GuardrailBlock gate={gate} equivalent={createFromFileEquiv({ context })} />
        </div>
        <div className="flex items-center justify-end gap-2 px-4 py-3">
          <button
            onClick={onClose}
            disabled={loading}
            className="px-4 py-1.5 rounded-lg text-[13px] text-mute hover:text-ink ring-1 ring-edge disabled:opacity-50"
          >
            Cancel
          </button>
          <button
            onClick={() => submit(true)}
            disabled={loading || !canSubmit}
            title="Validate against the API server without creating anything"
            className="px-4 py-1.5 rounded-lg text-[13px] text-mute hover:text-ink ring-1 ring-edge disabled:opacity-50"
          >
            Dry run
          </button>
          <button
            onClick={() => submit(false)}
            disabled={loading || !canApply}
            title={gate.reason}
            className="bg-accent text-on-accent px-4 py-1.5 rounded-lg text-[13px] font-medium hover:bg-accent/90 disabled:opacity-50 flex items-center gap-1.5"
          >
            {loading && <Loader2 size={13} className="animate-spin" />}
            Create
          </button>
        </div>
      </div>
    </div>
  );
}
