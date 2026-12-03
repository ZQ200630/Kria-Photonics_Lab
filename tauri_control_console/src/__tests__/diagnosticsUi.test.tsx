import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import StatusBar from '../components/StatusBar';
import { CapabilityPanel } from '../components/CapabilityPanel';
import type { CapabilityResult, CapabilitySnapshot } from '../api/capabilities';
import type { AppState } from '../state/store';
import type { ApiClient } from '../api/client';

const snapshot: CapabilitySnapshot = { schema: 1, generation: 2, graph_sha256: null, identity: null,
  bindings: {}, causes: [{ id: 'dac.buffered', paths: [['feature.pam', 'dac.buffered']] }], nodes: [
    { id: 'feature.pam', expected: null, observation: null, availability: 'blocked', prerequisites: ['dac.buffered'], source: 'startup' },
    { id: 'feature.ada', expected: null, observation: null, availability: 'ready', prerequisites: [], source: 'startup' },
    { id: 'dac.buffered', expected: 'fitted', observation: { status: 'probe_failed', code: 'spi_timeout' }, availability: 'unavailable', prerequisites: [], source: 'probe' },
  ] };
const report: CapabilityResult = { status: 'available', source: 'primary', snapshot,
  system: { schema: 1, protocol: 1, compatibility: 'compatible', device: { service: 'private-service', app: 'demo1013-fmc-pa', id: 'FMC01-PAM', version: '1.0.1', build_sha256: null } } };

describe('hardware diagnostics presentation', () => {
  it('keeps the status bar focused on connection and emergency stop', () => {
    const html = renderToStaticMarkup(<StatusBar state={{ backendUrl:'http://board', connected:true } as AppState}
      client={{} as ApiClient} command={async () => {}} setBackendUrl={async () => {}} disconnectBackend={async () => {}} boardReport={report} />);
    expect(html).toContain('Connected'); expect(html).toContain('Emergency Stop');
    expect(html).not.toContain('demo1013-fmc-pa'); expect(html).not.toContain('FMC01-PAM');
  });
  it('presents readable feature status while retaining original IDs and causes', () => {
    const html = renderToStaticMarkup(<CapabilityPanel result={report} />);
    expect(html).toContain('hardware-overview'); expect(html).toContain('hardware-feature-list');
    expect(html).toContain('PAM scan'); expect(html).toContain('Available'); expect(html).toContain('Unavailable');
    expect(html).toContain('feature.pam'); expect(html).toContain('spi_timeout');
    expect(html).toContain('hardware-linked-cause'); expect(html).toContain('Reported cause');
    expect(html).toContain('FMC01-PAM'); expect(html).toContain('1.0.1');
    expect(html).toContain('Export report');
  });
});
