// Service mesh edit forms (v2.6.0, UX doc 27 section 9.5). Keyed by CRD name in MESH_EDIT_FORM (../registry.ts), the
// object read through get_custom_resource_json and written with a JSON merge patch. They follow the guided-edit
// rules: clone `live`, mutate the modelled leaves (../transforms.ts), the host diffs with mergePatch.
import { useEffect, useState } from "react";
import type { EditFormProps } from "../registry";
import { entryErrors, type Entry } from "../../create/emit";
import { DR_HOST_REQUIRED, MTLS_MODES, portLevelNote, vsHostsOk, vsRoutesValid, type DrSubset, type PeerAuthScope, type VsRoute } from "../../create/meshEmit";
import { DestinationRuleFields, PeerAuthFields, VirtualServiceFields, destinationRuleValid } from "../../create/forms/mesh";
import { useServices } from "../../../hooks/useResources";
import {
  seedPeerAuthentication,
  buildPeerAuthenticationNext,
  seedDestinationRule,
  buildDestinationRuleNext,
  seedVirtualService,
  buildVirtualServiceNext,
} from "../transforms";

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
        portNote={portLevelNote(Object.keys(live.spec?.portLevelMtls ?? {}))}
      />
    </div>
  );
}

// ── DestinationRule ──────────────────────────────────────────────────────

export function DestinationRuleEditForm({ live, onChange }: EditFormProps) {
  const [host, setHost] = useState(() => seedDestinationRule(live).host);
  const [tls, setTls] = useState(() => seedDestinationRule(live).tlsMode);
  const [lb, setLb] = useState(() => seedDestinationRule(live).lbMode);
  const [subsets, setSubsets] = useState<DrSubset[]>(() => seedDestinationRule(live).subsets);
  // The values the form does not offer are decided once, from the live object (the form's own state never holds them).
  const [kept] = useState(() => {
    const s = seedDestinationRule(live);
    return { tls: s.tlsKept, lb: s.lbKept };
  });

  const valid = destinationRuleValid(host, subsets);

  useEffect(() => {
    onChange(buildDestinationRuleNext(live, { host, tlsMode: tls, lbMode: lb, tlsKept: kept.tls, lbKept: kept.lb, subsets }), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [host, tls, lb, subsets]);

  return (
    <div className="flex flex-col gap-3">
      <DestinationRuleFields
        host={host}
        onHost={setHost}
        hostError={host.trim() === "" ? DR_HOST_REQUIRED : ""}
        tls={tls}
        onTls={setTls}
        tlsKept={kept.tls}
        lb={lb}
        onLb={setLb}
        lbKept={kept.lb}
        subsets={subsets}
        onSubsets={setSubsets}
        rewriteNote
      />
    </div>
  );
}

// ── VirtualService ───────────────────────────────────────────────────────

export function VirtualServiceEditForm({ context, namespace, live, onChange }: EditFormProps) {
  const [hosts, setHosts] = useState<string[]>(() => seedVirtualService(live).hosts);
  const [gateways, setGateways] = useState<string[]>(() => seedVirtualService(live).gateways);
  const [routes, setRoutes] = useState<VsRoute[]>(() => seedVirtualService(live).routes);
  const [hasTcpTls] = useState(() => seedVirtualService(live).hasTcpTls);
  const [hostsOptional] = useState(() => seedVirtualService(live).hostsOptional);

  const { data: services = [] } = useServices(context, namespace);
  const valid = vsHostsOk(hosts, hostsOptional) && vsRoutesValid(routes, hasTcpTls);

  useEffect(() => {
    onChange(buildVirtualServiceNext(live, { hosts, gateways, routes, hasTcpTls, hostsOptional }), valid);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [hosts, gateways, routes]);

  return (
    <div className="flex flex-col gap-3">
      <VirtualServiceFields
        services={services.map((s) => s.name)}
        hosts={hosts}
        onHosts={setHosts}
        gateways={gateways}
        onGateways={setGateways}
        routes={routes}
        onRoutes={setRoutes}
        touched
        hasTcpTls={hasTcpTls}
        hostsOptional={hostsOptional}
        rewriteNote
      />
    </div>
  );
}
