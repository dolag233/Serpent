import { compareSemver, parseSemver } from '../plugins/plugin-manifest';

/** Formats a plugin archive byte count concisely for community and settings metadata. */
export function formatPluginByteSize(value: number): string {
  if (value < 1_024) return `${value} B`;
  if (value < 1_024 * 1_024) return `${(value / 1_024).toFixed(1)} KB`;
  return `${(value / (1_024 * 1_024)).toFixed(1)} MB`;
}

/** Returns true when `candidate` represents a strictly newer SemVer than `current`. */
export function isPluginVersionNewer(candidate: string, current: string): boolean {
  const parsedCandidate = parseSemver(candidate);
  const parsedCurrent = parseSemver(current);
  if (parsedCandidate !== undefined && parsedCurrent !== undefined) {
    return compareSemver(parsedCandidate, parsedCurrent) > 0;
  }
  return candidate !== current && candidate.localeCompare(current) > 0;
}
