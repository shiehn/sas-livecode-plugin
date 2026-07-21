/**
 * PrereqGate — forced prerequisites, rendered INSTEAD of the panel body until
 * both pass (user decision: "annoying but better than a frustrated user"):
 *
 * 1. Surge XT installed (synth layers) — install button over the app's
 *    SurgeManager flow via the SDK 2.45.0 host trio.
 * 2. Drum pack present (s() layers) — the drum panel's gate verbatim:
 *    stock pack current OR ≥1 user-imported drum pack; otherwise the
 *    SamplePackCTACard + an "import your own" path.
 */

import React, { useCallback, useEffect, useState } from 'react';
import type { PluginHost, SamplePackCardInfo, SurgeXtStatus } from '@signalsandsorcery/plugin-sdk';
import { SamplePackCTACard, SorceryProgressBar } from '@signalsandsorcery/plugin-sdk';

/** Static fallback — overwritten by host.getSamplePackInfo when available. */
const DRUM_PACK: SamplePackCardInfo = {
  packId: 'sas-drum-pack',
  displayName: 'Drum Sample Library',
  description: '24 roles — kicks, snares, hats, 808s, toms, cymbals, percussion & FX one-shots',
  sizeBytes: 1_386_775_319,
};

type PackStatus = 'checking' | 'current' | 'missing' | 'stale';

export interface PrereqState {
  surge: SurgeXtStatus | null; // null = still checking
  packStatus: PackStatus;
  userPackCount: number;
}

export function prereqsSatisfied(state: PrereqState): boolean {
  const surgeOk = state.surge?.installed === true;
  const drumsOk = state.packStatus === 'current' || state.userPackCount > 0;
  return surgeOk && drumsOk;
}

export function usePrereqs(host: PluginHost): PrereqState & { refresh(): void } {
  const [surge, setSurge] = useState<SurgeXtStatus | null>(null);
  const [packStatus, setPackStatus] = useState<PackStatus>('checking');
  const [userPackCount, setUserPackCount] = useState(0);

  const refreshSurge = useCallback((): void => {
    if (typeof host.getSurgeXtStatus !== 'function') {
      // Older host without the gate trio — do not block the panel on it.
      setSurge({ installed: true, installing: false });
      return;
    }
    host
      .getSurgeXtStatus()
      .then(setSurge)
      .catch(() => setSurge({ installed: true, installing: false }));
  }, [host]);

  const refreshPack = useCallback((): void => {
    host
      .isSamplePackCurrent(DRUM_PACK.packId)
      .then(async (isCurrent) => {
        if (isCurrent) {
          setPackStatus('current');
          return;
        }
        const installed = await host
          .getSamplePackInstalledVersion(DRUM_PACK.packId)
          .catch(() => null);
        setPackStatus(installed === null ? 'missing' : 'stale');
      })
      .catch(() => setPackStatus('missing'));
    void host
      .getUserSampleRoots?.('drums')
      ?.then((roots) => setUserPackCount(roots.length))
      .catch(() => {});
  }, [host]);

  useEffect(() => {
    refreshSurge();
    refreshPack();
    const offSurge = host.onSurgeXtStatus?.((status) => setSurge(status));
    const offPack = host.onSamplePackProgress(DRUM_PACK.packId, (p) => {
      if (p.status === 'complete') refreshPack();
    });
    return () => {
      offSurge?.();
      offPack();
    };
  }, [host, refreshSurge, refreshPack]);

  const refresh = useCallback((): void => {
    refreshSurge();
    refreshPack();
  }, [refreshSurge, refreshPack]);

  return { surge, packStatus, userPackCount, refresh };
}

export interface PrereqGateProps {
  host: PluginHost;
  state: PrereqState & { refresh(): void };
}

export function PrereqGate(props: PrereqGateProps): React.ReactElement {
  const { host, state } = props;
  const [packInfo, setPackInfo] = useState<SamplePackCardInfo>(DRUM_PACK);
  const [installError, setInstallError] = useState<string | null>(null);

  useEffect(() => {
    void host.getSamplePackInfo?.(DRUM_PACK.packId)?.then(
      (info) => {
        if (info) setPackInfo(info);
      },
      () => {},
    );
  }, [host]);

  const surgeMissing = state.surge !== null && !state.surge.installed;
  const surgeInstalling = state.surge?.installing === true;
  const drumsMissing = state.packStatus !== 'current' && state.userPackCount === 0;

  const startInstall = (): void => {
    setInstallError(null);
    void host
      .installSurgeXt?.()
      .then((result) => {
        if (!result.success) setInstallError(result.error ?? 'install failed');
        state.refresh();
      })
      .catch((err) => setInstallError(err instanceof Error ? err.message : String(err)));
  };

  return (
    <div className="space-y-2 p-2" data-testid="livecode-prereq-gate">
      {surgeMissing && (
        <div
          className="rounded-sm border border-sas-border bg-black/25 p-3"
          data-testid="livecode-surge-gate"
        >
          <div className="text-xs font-semibold text-sas-text">Surge XT required</div>
          <div className="mt-1 text-[11px] text-sas-muted">
            Synth layers play through Surge XT — a free, open-source synth. One click installs it.
          </div>
          {surgeInstalling ? (
            <div className="mt-2">
              <SorceryProgressBar
                isLoading={true}
                statusText={state.surge?.progressMessage ?? 'INSTALLING SURGE XT…'}
                heightClass="h-8"
              />
            </div>
          ) : (
            <button
              onClick={startInstall}
              data-testid="livecode-install-surge"
              className="mt-2 rounded-sm border border-sas-accent px-2 py-1 text-[11px] text-sas-accent hover:bg-sas-accent/10 transition-colors"
            >
              Install Surge XT
            </button>
          )}
          {installError && <div className="mt-1 text-[10px] text-red-400">{installError}</div>}
        </div>
      )}

      {drumsMissing && (
        <div className="space-y-2" data-testid="livecode-pack-gate">
          <SamplePackCTACard
            host={host}
            pack={packInfo}
            status={state.packStatus === 'stale' ? 'stale' : 'missing'}
            onDownloadComplete={state.refresh}
          />
          {host.openSampleImportWizard && (
            <div className="text-center">
              <button
                data-testid="import-own-samples-cta-livecode"
                onClick={() => host.openSampleImportWizard?.('drums')}
                className="text-sas-muted text-xs hover:text-sas-accent transition-colors underline underline-offset-2"
              >
                …or import your own drum samples
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
