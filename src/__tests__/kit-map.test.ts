import { parseProgram } from '../pattern/chain-parser';
import { evaluateProgram } from '../pattern/evaluate';
import { groupSampleEvents } from '../resolve';
import { createKitResolver } from '../kit-resolver';
import { buildKitVoices, resolveAliasToRole, trackRoleForVoice } from '../kit-map';
import type { PluginHost } from '@signalsandsorcery/plugin-sdk';

/** Fixture library: role folders with a few files each (+ a _vNNN variant). */
const LIB: Record<string, string[]> = {
  kick: ['/pack/kick/kick-a.wav', '/pack/kick/kick-b.wav', '/pack/kick/kick-c_v129.wav'],
  snare: ['/pack/snare/snare-a.wav', '/pack/snare/snare-b.wav'],
  'hat-closed': ['/pack/hat-closed/ch-a.wav'],
  'hat-open': ['/pack/hat-open/oh-a.wav'],
  clap: ['/pack/clap/clap-a.wav'],
  'tom-low': ['/pack/tom-low/tl-a.wav'],
  crash: ['/pack/crash/crash-a.wav'],
  ride: ['/pack/ride/ride-a.wav'],
  shaker: ['/pack/shaker/sh-a.wav'],
  perc: ['/pack/perc/perc-a.wav'],
};

const mockHost = (): PluginHost =>
  ({
    listAudioFiles: jest.fn(async () => Object.values(LIB).flat()),
    readTextFile: jest.fn(async () => null),
  }) as unknown as PluginHost;

const makeResolver = () =>
  createKitResolver(mockHost(), '/pack', { rng: () => 0 }); // rng 0 → first item

const groupsFor = (code: string) => {
  const program = parseProgram(code);
  return groupSampleEvents(evaluateProgram(program, 1));
};

const DISCOVERED = Object.keys(LIB).sort();

describe('resolveAliasToRole', () => {
  it('maps casual names onto discovered roles', () => {
    expect(resolveAliasToRole('bd', DISCOVERED)).toBe('kick');
    expect(resolveAliasToRole('sd', DISCOVERED)).toBe('snare');
    expect(resolveAliasToRole('hh', DISCOVERED)).toBe('hat-closed');
    expect(resolveAliasToRole('oh', DISCOVERED)).toBe('hat-open');
    expect(resolveAliasToRole('cp', DISCOVERED)).toBe('clap');
    expect(resolveAliasToRole('lt', DISCOVERED)).toBe('tom-low');
    expect(resolveAliasToRole('cr', DISCOVERED)).toBe('crash');
    expect(resolveAliasToRole('rd', DISCOVERED)).toBe('ride');
    expect(resolveAliasToRole('sh', DISCOVERED)).toBe('shaker');
  });

  it('passes discovered role names straight through', () => {
    expect(resolveAliasToRole('kick', DISCOVERED)).toBe('kick');
    expect(resolveAliasToRole('tom-low', DISCOVERED)).toBe('tom-low');
  });

  it('returns null for unknowns', () => {
    expect(resolveAliasToRole('vuvuzela', DISCOVERED)).toBeNull();
  });
});

describe('trackRoleForVoice', () => {
  it('maps voices onto the canonical drum taxonomy', () => {
    expect(trackRoleForVoice('bd', 'kick')).toBe('kicks');
    expect(trackRoleForVoice('sd', 'snare')).toBe('snares');
    expect(trackRoleForVoice('hh', 'hat-closed')).toBe('hats');
    expect(trackRoleForVoice('cr', 'crash')).toBe('cymbals');
    expect(trackRoleForVoice('cp', 'clap')).toBe('perc');
    expect(trackRoleForVoice('weird', 'unknown-role')).toBe('drums');
  });
});

describe('buildKitVoices', () => {
  it('materializes one voice per distinct name', async () => {
    const { voices, errors } = await buildKitVoices(groupsFor('s("bd sd hh sd")'), makeResolver());
    expect(errors).toEqual([]);
    expect(voices.map((v) => v.key)).toEqual(['bd', 'sd', 'hh']);
    expect(voices[0]).toMatchObject({ libraryRole: 'kick', trackRole: 'kicks' });
    expect(voices[1].events).toHaveLength(2);
  });

  it('excludes _vNNN tempo variants from pools', async () => {
    const resolver = makeResolver();
    const pool = await resolver.getPool('kick');
    expect(pool).toEqual(['/pack/kick/kick-a.wav', '/pack/kick/kick-b.wav']);
  });

  it('bd:1 picks deterministically from the sorted pool', async () => {
    const { voices } = await buildKitVoices(groupsFor('s("bd:1")'), makeResolver());
    expect(voices[0].samplePath).toBe('/pack/kick/kick-b.wav');
    // modulo wraps
    const wrapped = await buildKitVoices(groupsFor('s("bd:2")'), makeResolver());
    expect(wrapped.voices[0].samplePath).toBe('/pack/kick/kick-a.wav');
  });

  it('reuses prior assignments when still valid', async () => {
    const prior = new Map([['bd', '/pack/kick/kick-b.wav']]);
    const { voices } = await buildKitVoices(groupsFor('s("bd sd")'), makeResolver(), prior);
    expect(voices[0].samplePath).toBe('/pack/kick/kick-b.wav'); // not re-rolled
  });

  it('drops stale prior assignments and re-picks', async () => {
    const prior = new Map([['bd', '/pack/kick/deleted.wav']]);
    const { voices } = await buildKitVoices(groupsFor('s("bd")'), makeResolver(), prior);
    expect(voices[0].samplePath).toBe('/pack/kick/kick-a.wav');
  });

  it('reports unknown names with the vocabulary', async () => {
    const { voices, errors } = await buildKitVoices(groupsFor('s("bd vuvuzela")'), makeResolver());
    expect(voices).toHaveLength(1);
    expect(errors[0]).toMatch(/unknown drum "vuvuzela"/);
    expect(errors[0]).toMatch(/bd sd hh/);
  });

  it('reports an empty library as a pack problem', async () => {
    const host = {
      listAudioFiles: jest.fn(async () => []),
      readTextFile: jest.fn(async () => null),
    } as unknown as PluginHost;
    const resolver = createKitResolver(host, '/pack');
    const { voices, errors } = await buildKitVoices(groupsFor('s("bd")'), resolver);
    expect(voices).toEqual([]);
    expect(errors[0]).toMatch(/no drum samples installed/);
  });
});
