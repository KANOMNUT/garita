// Service mesh edit forms (v2.6.0, UX doc 27 section 9.5). Keyed by CRD name in MESH_EDIT_FORM (../registry.ts), the
// object read through get_custom_resource_json and written with a JSON merge patch. They follow the guided-edit
// rules: clone `live`, mutate the modelled leaves (../transforms.ts), the host diffs with mergePatch.
import { useEffect, useState } from "react";
import type { EditFormProps } from "../registry";
import { entryErrors, type Entry } from "../../create/emit";
import { MTLS_MODES, type PeerAuthScope } from "../../create/meshEmit";
import { PeerAuthFields } from "../../create/forms/mesh";
import { seedPeerAuthentication, buildPeerAuthenticationNext } from "../transforms";

// ── PeerAuthentication ───────────────────────────────────────────────────

export function PeerAuthenticationEditForm({ namespace, name: _name, context: _context, live, onChange }: EditFormProps) {
  const [scope, setScope] = useState<PeerAuthScope>(() => seedPeerAuthentication(live).scope);
  const [matchLabels, setMatchLabels] = useState<Entry[]>(() => seedPeerAuthentication(live).matchLabels);
  const [mode, setMode] = useState(() => seedPeerAuthentication(live).mode);

  // A live mode this form does not offer is kept as it is and not selectable (K1.3).
  const modeNote = (MTLS_MODES as readonly string[]).includes(mode)
    ? undefined
    : `mTLS mode is ${mode}. It is kept; edit it in the YAML tab.`;
  const valid =
    scope === "namespace" ||
    (matchLabels.some((e) => e.key.trim() !== "") && !entryErrors(matchLabels, "label").some(Boolean));

  useEffect(() => {
    onChange(buildPeerAuthenticationNext(live, { scope, matchLabels, mode }), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scope, matchLabels, mode]);

  return (
    <div className="flex flex-col gap-3">
      <PeerAuthFields
        ns={namespace}
        scope={scope}
        onScope={setScope}
        matchLabels={matchLabels}
        onMatchLabels={setMatchLabels}
        mode={mode}
        onMode={setMode}
        modeNote={modeNote}
      />
    </div>
  );
}
