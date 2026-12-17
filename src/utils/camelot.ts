const CAMELOT_MAP: Record<string, { camelot: string; openKey: string; color: string }> = {
  'Ab minor': { camelot: '1A', openKey: '6m', color: '#38BDF8' },
  'G# minor': { camelot: '1A', openKey: '6m', color: '#38BDF8' },
  'B major': { camelot: '1B', openKey: '6d', color: '#0EA5E9' },
  'Eb minor': { camelot: '2A', openKey: '7m', color: '#60A5FA' },
  'D# minor': { camelot: '2A', openKey: '7m', color: '#60A5FA' },
  'F# major': { camelot: '2B', openKey: '7d', color: '#3B82F6' },
  'Gb major': { camelot: '2B', openKey: '7d', color: '#3B82F6' },
  'Bb minor': { camelot: '3A', openKey: '8m', color: '#818CF8' },
  'A# minor': { camelot: '3A', openKey: '8m', color: '#818CF8' },
  'Db major': { camelot: '3B', openKey: '8d', color: '#6366F1' },
  'C# major': { camelot: '3B', openKey: '8d', color: '#6366F1' },
  'F minor': { camelot: '4A', openKey: '9m', color: '#A78BFA' },
  'Ab major': { camelot: '4B', openKey: '9d', color: '#8B5CF6' },
  'G# major': { camelot: '4B', openKey: '9d', color: '#8B5CF6' },
  'C minor': { camelot: '5A', openKey: '10m', color: '#C084FC' },
  'Eb major': { camelot: '5B', openKey: '10d', color: '#A855F7' },
  'D# major': { camelot: '5B', openKey: '10d', color: '#A855F7' },
  'G minor': { camelot: '6A', openKey: '11m', color: '#F472B6' },
  'Bb major': { camelot: '6B', openKey: '11d', color: '#EC4899' },
  'A# major': { camelot: '6B', openKey: '11d', color: '#EC4899' },
  'D minor': { camelot: '7A', openKey: '12m', color: '#FB7185' },
  'F major': { camelot: '7B', openKey: '12d', color: '#F43F5E' },
  'A minor': { camelot: '8A', openKey: '1m', color: '#F97316' },
  'C major': { camelot: '8B', openKey: '1d', color: '#EA580C' },
  'E minor': { camelot: '9A', openKey: '2m', color: '#F59E0B' },
  'G major': { camelot: '9B', openKey: '2d', color: '#D97706' },
  'B minor': { camelot: '10A', openKey: '3m', color: '#EAB308' },
  'D major': { camelot: '10B', openKey: '3d', color: '#CA8A04' },
  'F# minor': { camelot: '11A', openKey: '4m', color: '#84CC16' },
  'Gb minor': { camelot: '11A', openKey: '4m', color: '#84CC16' },
  'A major': { camelot: '11B', openKey: '4d', color: '#65A30D' },
  'C# minor': { camelot: '12A', openKey: '5m', color: '#10B981' },
  'Db minor': { camelot: '12A', openKey: '5m', color: '#10B981' },
  'E major': { camelot: '12B', openKey: '5d', color: '#059669' },
};

export function toCamelot(key: string, scale: string): { camelot: string; openKey: string; color: string } {
  const normalizedKey = key.trim();
  const normalizedScale = scale.trim().toLowerCase();
  const lookup = `${normalizedKey} ${normalizedScale}`;
  if (CAMELOT_MAP[lookup]) {
    return CAMELOT_MAP[lookup];
  }
  // Try parsing short forms like "Am", "C", "F#m", or already Camelot "8A"
  const upper = normalizedKey.toUpperCase();
  if (/^(1[0-2]|[1-9])[AB]$/.test(upper)) {
    return { camelot: upper, openKey: upper, color: '#F59E0B' };
  }
  const shortMatch = normalizedKey.match(/^([A-G][#b]?)(m|min|minor|maj|major)?$/i);
  if (shortMatch) {
    const note = shortMatch[1][0].toUpperCase() + (shortMatch[1][1] || '');
    const isMinor = (shortMatch[2] || normalizedScale).toLowerCase().startsWith('m') && !(shortMatch[2] || '').toLowerCase().startsWith('maj');
    const altLookup = `${note} ${isMinor ? 'minor' : 'major'}`;
    if (CAMELOT_MAP[altLookup]) return CAMELOT_MAP[altLookup];
  }
  return { camelot: '--', openKey: '--', color: '#64748B' };
}

export function hzToMidiNote(hz: number): string {
  if (!hz || hz < 20 || hz > 12000 || !Number.isFinite(hz)) return '--';
  const noteNames = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  const midi = Math.round(69 + 12 * Math.log2(hz / 440));
  const note = noteNames[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

export const HPCP_PITCH_CLASSES = ['A', 'A#', 'B', 'C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#'];
