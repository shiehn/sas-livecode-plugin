/**
 * Kit map — resolves Strudel-style short drum names (`bd`, `sd`, `hh`, …)
 * onto the factory library's DISCOVERED role folders, and materializes one
 * "kit voice" (→ one engine track) per distinct sample name in a pattern.
 *
 * Design points:
 * - The alias table maps casual vocabulary onto ordered candidate roles;
 *   matching happens against the roles that actually exist on disk, so the
 *   map adapts to the installed pack. A name that IS a discovered role
 *   passes straight through (`s("kick tom-low")` works).
 * - `bd:2` picks deterministically from the role's SORTED pool.
 * - Prior sample assignments (from the layer's meta) are reused when still
 *   valid, so re-applying an edited pattern never silently re-rolls sounds.
 */

import type { SampleEventGroup } from './resolve';
import type { KitResolver } from './kit-resolver';

/** Ordered candidate library roles per casual name. */
const ALIASES: Record<string, string[]> = {
  bd: ['kick', '808'],
  kick: ['kick'],
  sd: ['snare'],
  sn: ['snare'],
  snare: ['snare'],
  hh: ['hat-closed', 'closed-hat', 'hihat', 'hat'],
  ch: ['hat-closed', 'closed-hat', 'hihat', 'hat'],
  oh: ['hat-open', 'open-hat', 'hat'],
  cp: ['clap'],
  clap: ['clap'],
  rim: ['rim', 'rimshot'],
  lt: ['tom-low', 'tom'],
  mt: ['tom-mid', 'tom'],
  ht: ['tom-high', 'tom'],
  tom: ['tom', 'tom-low', 'tom-mid', 'tom-high'],
  cr: ['crash', 'cymbal'],
  crash: ['crash', 'cymbal'],
  rd: ['ride', 'cymbal'],
  ride: ['ride', 'cymbal'],
  sh: ['shaker'],
  shaker: ['shaker'],
  cb: ['cowbell'],
  perc: ['perc', 'percussion'],
};

/** Canonical track role (instrument taxonomy) per resolved voice. */
const TRACK_ROLES: Array<{ match: RegExp; role: string }> = [
  { match: /kick|808|^bd$/, role: 'kicks' },
  { match: /snare|rim|^sd$|^sn$/, role: 'snares' },
  { match: /hat|^hh$|^ch$|^oh$/, role: 'hats' },
  { match: /crash|ride|cymbal|^cr$|^rd$/, role: 'cymbals' },
  { match: /clap|shaker|cowbell|perc|conga|bongo|tamb/, role: 'perc' },
];

export function trackRoleForVoice(name: string, libraryRole: string): string {
  for (const { match, role } of TRACK_ROLES) {
    if (match.test(name.toLowerCase()) || match.test(libraryRole.toLowerCase())) return role;
  }
  return 'drums';
}

/** The short vocabulary shown in errors/cheat sheet (stable, curated order). */
export const DRUM_NAME_HELP = 'bd sd hh oh cp rim lt mt ht cr rd sh perc';

/** One drum voice = one engine track. */
export interface KitVoice {
  /** Stable voice key from the pattern ('bd', 'bd:2'). */
  key: string;
  name: string;
  index?: number;
  /** Resolved library role (folder name). */
  libraryRole: string;
  /** Chosen sample path. */
  samplePath: string;
  /** Canonical track role for setTrackRole. */
  trackRole: string;
  events: SampleEventGroup['events'];
}

export interface KitVoicePlan {
  voices: KitVoice[];
  errors: string[];
}

/** Resolve a casual name onto a discovered role; null when nothing matches. */
export function resolveAliasToRole(name: string, discovered: readonly string[]): string | null {
  const lower = name.toLowerCase();
  const discoveredLower = discovered.map((d) => d.toLowerCase());
  const exact = discoveredLower.indexOf(lower);
  if (exact >= 0) return discovered[exact];

  const candidates = ALIASES[lower] ?? [lower];
  for (const candidate of candidates) {
    const i = discoveredLower.indexOf(candidate);
    if (i >= 0) return discovered[i];
  }
  for (const candidate of candidates) {
    const i = discoveredLower.findIndex((d) => d.includes(candidate) || candidate.includes(d));
    if (i >= 0) return discovered[i];
  }
  return null;
}

/**
 * Materialize kit voices for a drum layer's sample groups. `prior` maps a
 * voice key to its previously-assigned sample path — reused when the file
 * still exists in the pool so re-applies don't re-roll sounds.
 */
export async function buildKitVoices(
  groups: readonly SampleEventGroup[],
  resolver: KitResolver,
  prior?: ReadonlyMap<string, string>,
): Promise<KitVoicePlan> {
  const voices: KitVoice[] = [];
  const errors: string[] = [];
  const discovered = await resolver.getDiscoveredRoles();

  if (discovered.length === 0) {
    return {
      voices: [],
      errors: ['no drum samples installed — download the drum pack (or import your own samples)'],
    };
  }

  for (const group of groups) {
    const libraryRole = resolveAliasToRole(group.name, discovered);
    if (!libraryRole) {
      errors.push(
        `unknown drum "${group.name}" — try ${DRUM_NAME_HELP}, or one of: ${discovered.join(' ')}`,
      );
      continue;
    }

    let samplePath: string | null = null;
    const priorPath = prior?.get(group.key);
    if (group.index !== undefined) {
      const pool = await resolver.getPool(libraryRole);
      if (pool.length > 0) samplePath = pool[group.index % pool.length];
    } else if (priorPath) {
      const pool = await resolver.getPool(libraryRole);
      if (pool.includes(priorPath)) samplePath = priorPath;
    }
    if (!samplePath) {
      samplePath = await resolver.pick(libraryRole, { query: group.name });
    }
    if (!samplePath) {
      errors.push(`no samples found for "${group.name}" (library role "${libraryRole}")`);
      continue;
    }

    voices.push({
      key: group.key,
      name: group.name,
      index: group.index,
      libraryRole,
      samplePath,
      trackRole: trackRoleForVoice(group.name, libraryRole),
      events: group.events,
    });
  }

  return { voices, errors };
}
