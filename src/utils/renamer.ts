import {
  AudioTrackItem,
  EssentiaAnalysisResult,
  RenameStatus,
  RenameTemplateConfig,
  SkipProcessedConfig,
  TagMetadata,
} from '../types/audio';
import { toCamelot } from './camelot';

export function sanitizeSegment(raw: string): string {
  return raw
    .replace(/[<>:"/\\|?*\x00-\x1f]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/[. ]+$/, '');
}

const PLACEHOLDER_TAG_RE =
  /^(\[?\s*(?:unknown(?:\s+(?:artist|album|title|genre))?|artiste?\s+inconnu|album\s+inconnu)\s*\]?|<unknown>)$/i;

export function isPlaceholderTagValue(raw?: string): boolean {
  const s = (raw || '').trim();
  if (!s) return true;
  return PLACEHOLDER_TAG_RE.test(s);
}

export function sanitizePlaceholderTag(raw?: string): string {
  const s = (raw || '').trim();
  if (!s || PLACEHOLDER_TAG_RE.test(s)) return '';
  return s;
}

const CAMELOT_SRC = '(?:1[0-2]|[1-9])[ABab]';
const BPM_SRC = '(?:[4-9]\\d|1\\d{2}|2[0-3]\\d)(?:[.,]\\d{1,2})?';
const ENERGY_SRC = '(?:E(?:10|[1-9])|Energy\\s*(?:10|[1-9])(?:\\s*\\/\\s*10)?)';

export interface ParsedKeyBpmResult {
  cleaned: string;
  camelot?: string;
  bpm?: string;
  energy?: string;
  trackNumber?: string;
  inferredArtist?: string;
  inferredTitle?: string;
}

function extractEnergyDigit(token: string): string | undefined {
  const m = token.match(/(10|[1-9])/);
  return m ? m[1] : undefined;
}

/**
 * Detects and strips Mixed In Key / DJ-style Camelot key, BPM, and Energy prefixes/suffixes
 * (e.g. "8A - 124 - Artist - Title", "[8A - 124 BPM] Title", "8A - 124 - E7 - Title", "Title (8A 124 E8)").
 */
export function parseKeyAndBpmFromText(raw: string): ParsedKeyBpmResult {
  const original = (raw || '').trim();
  if (!original) return { cleaned: '' };

  let text = original;
  let foundCamelot: string | undefined;
  let foundBpm: string | undefined;
  let foundEnergy: string | undefined;
  let foundTrack: string | undefined;

  const normalizeBpm = (val: string) => val.replace(',', '.').trim();
  const normalizeCam = (val: string) => val.toUpperCase().trim();

  for (let pass = 0; pass < 5; pass++) {
    const before = text;

    // 1. Optional leading track number before Key/BPM: "01 - 8A - 124 - Title"
    const leadTrackWithKey = text.match(
      new RegExp(
        `^(\\d{1,3})\\s*[-–_|]+\\s*(?=(?:\\[|\\()?${CAMELOT_SRC}\\b|${BPM_SRC}\\s*(?:bpm)?\\s*[-–_|\\s]+${CAMELOT_SRC}\\b)`,
        'i'
      )
    );
    if (leadTrackWithKey) {
      const n = parseInt(leadTrackWithKey[1], 10);
      if (!foundTrack && n > 0) foundTrack = leadTrackWithKey[1];
      text = text.slice(leadTrackWithKey[0].length).trim();
    }

    // 1b. Strip empty leading track/id placeholders like "01 - 00 - Artist - Title" or "00 - Artist - Title"
    const leadZeroSlot = text.match(/^0{1,3}\s*[-–_|]+\s*/);
    if (leadZeroSlot) {
      text = text.slice(leadZeroSlot[0].length).trim();
      continue;
    }

    // 2. Leading bracketed Key+BPM(+Energy) or Key/BPM/Energy: "[8A - 124 - E7] ", "(8A 124 BPM) ", "[8A] ", "(124 BPM) ", "[E7]"
    const leadBracketBoth = text.match(
      new RegExp(
        `^[\\[\\(]\\s*(${CAMELOT_SRC})\\s*[-–_|,/\\s]+(${BPM_SRC})(?:\\s*bpm)?(?:\\s*[-–_|,/\\s]+(${ENERGY_SRC}))?\\s*[\\]\\)]\\s*[-–_|]*\\s*`,
        'i'
      )
    );
    if (leadBracketBoth) {
      if (!foundCamelot) foundCamelot = normalizeCam(leadBracketBoth[1]);
      if (!foundBpm) foundBpm = normalizeBpm(leadBracketBoth[2]);
      if (leadBracketBoth[3] && !foundEnergy) foundEnergy = extractEnergyDigit(leadBracketBoth[3]);
      text = text.slice(leadBracketBoth[0].length).trim();
      continue;
    }

    const leadBracketBpmCam = text.match(
      new RegExp(
        `^[\\[\\(]\\s*(${BPM_SRC})(?:\\s*bpm)?\\s*[-–_|,/\\s]+(${CAMELOT_SRC})(?:\\s*[-–_|,/\\s]+(${ENERGY_SRC}))?\\s*[\\]\\)]\\s*[-–_|]*\\s*`,
        'i'
      )
    );
    if (leadBracketBpmCam) {
      if (!foundBpm) foundBpm = normalizeBpm(leadBracketBpmCam[1]);
      if (!foundCamelot) foundCamelot = normalizeCam(leadBracketBpmCam[2]);
      if (leadBracketBpmCam[3] && !foundEnergy) foundEnergy = extractEnergyDigit(leadBracketBpmCam[3]);
      text = text.slice(leadBracketBpmCam[0].length).trim();
      continue;
    }

    const leadBracketSingle = text.match(
      new RegExp(
        `^[\\[\\(]\\s*(?:(${CAMELOT_SRC})|(${BPM_SRC})\\s*bpm|(${ENERGY_SRC}))\\s*[\\]\\)]\\s*[-–_|]*\\s*`,
        'i'
      )
    );
    if (leadBracketSingle) {
      if (leadBracketSingle[1] && !foundCamelot) foundCamelot = normalizeCam(leadBracketSingle[1]);
      if (leadBracketSingle[2] && !foundBpm) foundBpm = normalizeBpm(leadBracketSingle[2]);
      if (leadBracketSingle[3] && !foundEnergy) foundEnergy = extractEnergyDigit(leadBracketSingle[3]);
      text = text.slice(leadBracketSingle[0].length).trim();
      continue;
    }

    // 3. Leading "8A - 124 - ", "8A - 124 - E7 - ", "8A 124 - ", "8A_124_"
    const leadCamBpm = text.match(
      new RegExp(
        `^(${CAMELOT_SRC})\\s*[-–_|\\s]+\\s*(${BPM_SRC})(?:\\s*bpm)?(?:\\s*[-–_|\\s]+(${ENERGY_SRC}))?(?:\\s*[-–_|]+\\s*|\\s+)`,
        'i'
      )
    );
    if (leadCamBpm) {
      if (!foundCamelot) foundCamelot = normalizeCam(leadCamBpm[1]);
      if (!foundBpm) foundBpm = normalizeBpm(leadCamBpm[2]);
      if (leadCamBpm[3] && !foundEnergy) foundEnergy = extractEnergyDigit(leadCamBpm[3]);
      text = text.slice(leadCamBpm[0].length).trim();
      continue;
    }

    // 4. Leading "124 - 8A - " or "124 BPM - 8A - "
    const leadBpmCam = text.match(
      new RegExp(
        `^(${BPM_SRC})(?:\\s*bpm)?\\s*[-–_|\\s]+\\s*(${CAMELOT_SRC})(?:\\s*[-–_|\\s]+(${ENERGY_SRC}))?(?:\\s*[-–_|]+\\s*|\\s+)`,
        'i'
      )
    );
    if (leadBpmCam) {
      if (!foundBpm) foundBpm = normalizeBpm(leadBpmCam[1]);
      if (!foundCamelot) foundCamelot = normalizeCam(leadBpmCam[2]);
      if (leadBpmCam[3] && !foundEnergy) foundEnergy = extractEnergyDigit(leadBpmCam[3]);
      text = text.slice(leadBpmCam[0].length).trim();
      continue;
    }

    // 5. Leading Camelot-only with explicit delimiter: "8A - Artist - Title"
    const leadCamOnly = text.match(new RegExp(`^(${CAMELOT_SRC})\\s*[-–_|]+\\s*`, 'i'));
    if (leadCamOnly) {
      if (!foundCamelot) foundCamelot = normalizeCam(leadCamOnly[1]);
      text = text.slice(leadCamOnly[0].length).trim();
      continue;
    }

    // 6. Leading explicit BPM-only with "BPM" unit: "124 BPM - Artist - Title"
    const leadBpmOnly = text.match(new RegExp(`^(${BPM_SRC})\\s*bpm\\s*[-–_|]+\\s*`, 'i'));
    if (leadBpmOnly) {
      if (!foundBpm) foundBpm = normalizeBpm(leadBpmOnly[1]);
      text = text.slice(leadBpmOnly[0].length).trim();
      continue;
    }

    // 6b. Leading Energy-only when already stripped Key/BPM or explicitly delimited: "E7 - Artist - Title"
    const leadEnergyOnly = text.match(new RegExp(`^(${ENERGY_SRC})\\s*[-–_|]+\\s*`, 'i'));
    if (leadEnergyOnly && (foundCamelot || foundBpm || /^Energy/i.test(leadEnergyOnly[1]))) {
      if (!foundEnergy) foundEnergy = extractEnergyDigit(leadEnergyOnly[1]);
      text = text.slice(leadEnergyOnly[0].length).trim();
      continue;
    }

    // 7. Trailing bracketed Key+BPM(+Energy): "Title [8A - 124]", "Title (8A 124 BPM E7)", "Title [8A]", "Title [E7]"
    const trailBracketBoth = text.match(
      new RegExp(
        `\\s*[-–_|]*\\s*[\\[\\(]\\s*(${CAMELOT_SRC})\\s*[-–_|,/\\s]+(${BPM_SRC})(?:\\s*bpm)?(?:\\s*[-–_|,/\\s]+(${ENERGY_SRC}))?\\s*[\\]\\)]\\s*$`,
        'i'
      )
    );
    if (trailBracketBoth) {
      if (!foundCamelot) foundCamelot = normalizeCam(trailBracketBoth[1]);
      if (!foundBpm) foundBpm = normalizeBpm(trailBracketBoth[2]);
      if (trailBracketBoth[3] && !foundEnergy) foundEnergy = extractEnergyDigit(trailBracketBoth[3]);
      text = text.slice(0, text.length - trailBracketBoth[0].length).trim();
      continue;
    }

    const trailBracketBpmCam = text.match(
      new RegExp(
        `\\s*[-–_|]*\\s*[\\[\\(]\\s*(${BPM_SRC})(?:\\s*bpm)?\\s*[-–_|,/\\s]+(${CAMELOT_SRC})(?:\\s*[-–_|,/\\s]+(${ENERGY_SRC}))?\\s*[\\]\\)]\\s*$`,
        'i'
      )
    );
    if (trailBracketBpmCam) {
      if (!foundBpm) foundBpm = normalizeBpm(trailBracketBpmCam[1]);
      if (!foundCamelot) foundCamelot = normalizeCam(trailBracketBpmCam[2]);
      if (trailBracketBpmCam[3] && !foundEnergy) foundEnergy = extractEnergyDigit(trailBracketBpmCam[3]);
      text = text.slice(0, text.length - trailBracketBpmCam[0].length).trim();
      continue;
    }

    const trailBracketSingle = text.match(
      new RegExp(`\\s*[\\[\\(]\\s*(?:(${CAMELOT_SRC})|(${BPM_SRC})\\s*bpm|(${ENERGY_SRC}))\\s*[\\]\\)]\\s*$`, 'i')
    );
    if (trailBracketSingle) {
      if (trailBracketSingle[1] && !foundCamelot) foundCamelot = normalizeCam(trailBracketSingle[1]);
      if (trailBracketSingle[2] && !foundBpm) foundBpm = normalizeBpm(trailBracketSingle[2]);
      if (trailBracketSingle[3] && !foundEnergy) foundEnergy = extractEnergyDigit(trailBracketSingle[3]);
      text = text.slice(0, text.length - trailBracketSingle[0].length).trim();
      continue;
    }

    // 8. Trailing unbracketed Key+BPM(+Energy): "Title - 8A - 124", "Title - 8A - 124 BPM - E7"
    const trailCamBpm = text.match(
      new RegExp(
        `\\s*[-–_|]+\\s*(${CAMELOT_SRC})\\s*[-–_|\\s]+(${BPM_SRC})(?:\\s*bpm)?(?:\\s*[-–_|\\s]+(${ENERGY_SRC}))?\\s*$`,
        'i'
      )
    );
    if (trailCamBpm) {
      if (!foundCamelot) foundCamelot = normalizeCam(trailCamBpm[1]);
      if (!foundBpm) foundBpm = normalizeBpm(trailCamBpm[2]);
      if (trailCamBpm[3] && !foundEnergy) foundEnergy = extractEnergyDigit(trailCamBpm[3]);
      text = text.slice(0, text.length - trailCamBpm[0].length).trim();
      continue;
    }

    const trailBpmCam = text.match(
      new RegExp(
        `\\s*[-–_|]+\\s*(${BPM_SRC})(?:\\s*bpm)?\\s*[-–_|\\s]+(${CAMELOT_SRC})(?:\\s*[-–_|\\s]+(${ENERGY_SRC}))?\\s*$`,
        'i'
      )
    );
    if (trailBpmCam) {
      if (!foundBpm) foundBpm = normalizeBpm(trailBpmCam[1]);
      if (!foundCamelot) foundCamelot = normalizeCam(trailBpmCam[2]);
      if (trailBpmCam[3] && !foundEnergy) foundEnergy = extractEnergyDigit(trailBpmCam[3]);
      text = text.slice(0, text.length - trailBpmCam[0].length).trim();
      continue;
    }

    // 9. Trailing Energy-only delimiter: "Title - E7" or "Title - Energy 7"
    const trailEnergyOnly = text.match(new RegExp(`\\s*[-–_|]+\\s*(${ENERGY_SRC})\\s*$`, 'i'));
    if (trailEnergyOnly) {
      if (!foundEnergy) foundEnergy = extractEnergyDigit(trailEnergyOnly[1]);
      text = text.slice(0, text.length - trailEnergyOnly[0].length).trim();
      continue;
    }

    // 10. Inline delimited Key+BPM+Energy inside template like "01 - 8A - 124 - E7 - Artist - Title"
    const inlineTriplet = text.match(
      new RegExp(
        `(?:^|\\s*[-–_|]+\\s*)(${CAMELOT_SRC})\\s*[-–_|]+\\s*(${BPM_SRC})(?:\\s*bpm)?(?:\\s*[-–_|]+\\s*(${ENERGY_SRC}))?(?=\\s*[-–_|]+\\s*)`,
        'i'
      )
    );
    if (inlineTriplet && inlineTriplet.index !== undefined && inlineTriplet.index > 0) {
      if (!foundCamelot) foundCamelot = normalizeCam(inlineTriplet[1]);
      if (!foundBpm) foundBpm = normalizeBpm(inlineTriplet[2]);
      if (inlineTriplet[3] && !foundEnergy) foundEnergy = extractEnergyDigit(inlineTriplet[3]);
      text = (
        text.slice(0, inlineTriplet.index) +
        text.slice(inlineTriplet.index + inlineTriplet[0].length)
      )
        .replace(/\s*[-–_|]{2,}\s*/g, ' - ')
        .trim();
      continue;
    }

    if (text === before) break;
  }

  // Also strip isolated inline Camelot/BPM/Energy segments if already parsed
  const cleaned = text.replace(/^[-–_|\s]+|[-–_|\s]+$/g, '').trim() || original;

  let inferredArtist: string | undefined;
  let inferredTitle: string | undefined;
  const dashIdx = cleaned.indexOf(' - ');
  if (dashIdx > 0 && dashIdx < cleaned.length - 3) {
    const left = cleaned.slice(0, dashIdx).trim();
    const right = cleaned.slice(dashIdx + 3).trim();
    if (left && right) {
      inferredArtist = left;
      inferredTitle = right;
    }
  }

  return {
    cleaned,
    camelot: foundCamelot,
    bpm: foundBpm,
    energy: foundEnergy,
    trackNumber: foundTrack,
    inferredArtist,
    inferredTitle,
  };
}

export function stripKeyAndBpmFromText(raw: string): string {
  return parseKeyAndBpmFromText(raw).cleaned;
}

export interface TrackLikeForDetection {
  originalFilename?: string;
  navidromePath?: string;
  existingTags?: Partial<TagMetadata>;
  analysis?: EssentiaAnalysisResult;
  // Lightweight Navidrome / Server entry fields
  filename?: string;
  path?: string;
  title?: string;
  artist?: string;
  bpm?: string | number;
  initialKey?: string;
  camelotKey?: string;
  energy?: string;
  comment?: string;
}

export interface TrackProcessingStatus {
  nameCamelot?: string;
  nameBpm?: string;
  nameEnergy?: string;
  tagCamelot?: string;
  tagBpm?: string;
  tagEnergy?: string;
  effectiveCamelot?: string;
  effectiveBpm?: string;
  effectiveEnergy?: string;
  hasNameCamelotBpm: boolean;
  hasNameCamelotBpmEnergy: boolean;
  hasTagsCamelotBpm: boolean;
  isComplete: boolean;
}

export function detectTrackProcessingStatus(input: TrackLikeForDetection): TrackProcessingStatus {
  const rawName =
    input.originalFilename ||
    input.filename ||
    (input.navidromePath || input.path || '').split(/[\\/]/).pop() ||
    '';
  const nameNoExt = rawName.replace(/\.[^.]+$/, '');
  const parsedName = parseKeyAndBpmFromText(nameNoExt);
  const parsedTitle = parseKeyAndBpmFromText(input.existingTags?.title || input.title || '');

  const nameCamelot = parsedName.camelot || parsedTitle.camelot;
  const nameBpm = parsedName.bpm || parsedTitle.bpm;
  const nameEnergy = parsedName.energy || parsedTitle.energy;

  const rawKey = input.existingTags?.camelotKey || input.camelotKey || input.existingTags?.initialKey || input.initialKey || '';
  const convKey = rawKey ? toCamelot(rawKey, '').camelot : '--';
  const tagCamelot =
    input.analysis?.camelot && input.analysis.camelot !== '--'
      ? input.analysis.camelot
      : convKey && convKey !== '--'
      ? convKey
      : undefined;

  const rawBpmNum = Number(input.analysis?.bpm || input.existingTags?.bpm || input.bpm || 0);
  const tagBpm = Number.isFinite(rawBpmNum) && rawBpmNum > 20 ? String(Math.round(rawBpmNum)) : undefined;

  const rawComment = input.existingTags?.comment || input.comment || '';
  const commentEnergyMatch = rawComment.match(/Energy\s*(10|[1-9])(?:\s*\/\s*10)?/i);
  const rawEnergy =
    (input.analysis?.energyScore ? String(input.analysis.energyScore) : '') ||
    (input.existingTags?.energy || input.energy || '').trim() ||
    (commentEnergyMatch ? commentEnergyMatch[1] : '');
  const tagEnergy = rawEnergy || undefined;

  const effectiveCamelot = tagCamelot || nameCamelot;
  const effectiveBpm = tagBpm || nameBpm;
  const effectiveEnergy = tagEnergy || nameEnergy;

  const hasNameCamelotBpm = Boolean(nameCamelot && nameBpm);
  const hasNameCamelotBpmEnergy = Boolean(nameCamelot && nameBpm && nameEnergy);
  const hasTagsCamelotBpm = Boolean(tagCamelot && tagBpm);
  const isComplete = Boolean(effectiveCamelot && effectiveBpm);

  return {
    nameCamelot,
    nameBpm,
    nameEnergy,
    tagCamelot,
    tagBpm,
    tagEnergy,
    effectiveCamelot,
    effectiveBpm,
    effectiveEnergy,
    hasNameCamelotBpm,
    hasNameCamelotBpmEnergy,
    hasTagsCamelotBpm,
    isComplete,
  };
}

export function matchesSkipRule(
  input: TrackLikeForDetection,
  rule?: SkipProcessedConfig
): { matched: boolean; reason: string; status: TrackProcessingStatus } {
  const status = detectTrackProcessingStatus(input);
  if (!rule || !rule.enabled) {
    return { matched: false, reason: '', status };
  }

  let matched = false;
  let reason = '';

  switch (rule.criteria) {
    case 'name-camelot-bpm':
      matched = status.hasNameCamelotBpm;
      if (matched) reason = `Nom: ${status.nameCamelot} · ${status.nameBpm} BPM`;
      break;
    case 'name-camelot-bpm-energy':
      matched = status.hasNameCamelotBpmEnergy;
      if (matched) reason = `Nom: ${status.nameCamelot} · ${status.nameBpm} BPM · E${status.nameEnergy}`;
      break;
    case 'tags-camelot-bpm':
      matched = status.hasTagsCamelotBpm;
      if (matched) reason = `Tags: ${status.tagCamelot} · ${status.tagBpm} BPM`;
      break;
    case 'name-or-tags-complete':
    default:
      matched = status.hasNameCamelotBpm || status.hasTagsCamelotBpm || status.isComplete;
      if (matched) {
        if (status.hasNameCamelotBpm && status.hasTagsCamelotBpm) {
          reason = `Nom + Tags: ${status.effectiveCamelot} · ${status.effectiveBpm} BPM`;
        } else if (status.hasNameCamelotBpm) {
          reason = `Nom: ${status.nameCamelot} · ${status.nameBpm} BPM`;
        } else if (status.hasTagsCamelotBpm) {
          reason = `Tags: ${status.tagCamelot} · ${status.tagBpm} BPM`;
        } else {
          reason = `${status.effectiveCamelot} · ${status.effectiveBpm} BPM`;
        }
      }
      break;
  }

  return { matched, reason, status };
}

export function computeMergedTags(
  track: AudioTrackItem,
  config: RenameTemplateConfig
): TagMetadata {
  const existing = track.existingTags;
  const a = track.analysis;
  const overwrite = config.mergePolicy === 'overwrite-all';
  const cleanMixed = config.dedupeKeyBpmInName !== false;

  const pick = (cur: string | undefined, scanned: string | undefined, fallback = ''): string => {
    const cleanCur = (cur || '').trim();
    const cleanScanned = (scanned || '').trim();
    if (overwrite) return cleanScanned || cleanCur || fallback;
    return cleanCur || cleanScanned || fallback;
  };

  const scannedBpm = a?.bpm
    ? config.bpmRound === 'decimal'
      ? a.bpm.toFixed(1)
      : String(Math.round(a.bpm))
    : '';
  const scannedKey = a ? `${a.key} ${a.scale}`.trim() : '';
  const scannedCamelot = a?.camelot || (existing.initialKey ? toCamelot(existing.initialKey, '').camelot : '');
  const moodStr = a?.primaryMood || '';
  const energyStr = a?.energyScore ? `Energy ${a.energyScore}/10` : '';
  const scannedComment = config.embedMoodInComment
    ? [moodStr, energyStr, a?.discogsTags?.[0]?.label].filter(Boolean).join(' · ')
    : existing.comment;

  const baseNameNoExt = track.originalFilename.replace(/\.[^.]+$/, '');
  const parsedFile = parseKeyAndBpmFromText(baseNameNoExt);

  const rawTitleTag = sanitizePlaceholderTag(existing.title);
  const rawArtistTag = sanitizePlaceholderTag(existing.artist);
  const rawAlbumTag = sanitizePlaceholderTag(existing.album);
  const rawGenreTag = sanitizePlaceholderTag(existing.genre);

  const rawTrackIdTag = (existing.trackId || '').trim();
  const isNavDbHash =
    Boolean(track.navidromeId && rawTrackIdTag === track.navidromeId) ||
    (track.source === 'navidrome' && /^[A-Za-z0-9]{20,24}$/.test(rawTrackIdTag));
  const cleanExistingTrackId = isNavDbHash ? '' : rawTrackIdTag;

  const rawTrackNum = (existing.trackNumber || '').trim();
  const cleanExistingTrackNum = /^0+$/.test(rawTrackNum) ? '' : rawTrackNum;

  const parsedExistingTitle = cleanMixed ? parseKeyAndBpmFromText(rawTitleTag) : null;
  const parsedExistingArtist = cleanMixed ? parseKeyAndBpmFromText(rawArtistTag) : null;

  let cleanedExistingTitle =
    cleanMixed && rawTitleTag
      ? parsedExistingTitle?.cleaned || rawTitleTag
      : rawTitleTag;

  const cleanedExistingArtist =
    cleanMixed && rawArtistTag
      ? parsedExistingArtist?.cleaned || rawArtistTag
      : rawArtistTag;

  // If title came from filename like "Phobium - Live At Sommeroya 2012" while artist was [Unknown Artist], split them cleanly
  let inferredArtistFromTitle = '';
  if (!cleanedExistingArtist && parsedExistingTitle?.inferredArtist && parsedExistingTitle?.inferredTitle) {
    inferredArtistFromTitle = sanitizePlaceholderTag(parsedExistingTitle.inferredArtist);
    if (inferredArtistFromTitle) {
      cleanedExistingTitle = parsedExistingTitle.inferredTitle;
    }
  }

  const artistMatchesInferred =
    Boolean(cleanedExistingArtist && parsedFile.inferredArtist) &&
    cleanedExistingArtist.toLowerCase() === parsedFile.inferredArtist!.toLowerCase();

  const fallbackTitle = cleanMixed
    ? ((!cleanedExistingArtist || artistMatchesInferred) && parsedFile.inferredTitle
        ? parsedFile.inferredTitle
        : parsedFile.cleaned)
    : baseNameNoExt;

  const fallbackArtist =
    cleanMixed && !cleanedExistingArtist
      ? inferredArtistFromTitle || sanitizePlaceholderTag(parsedFile.inferredArtist)
      : '';

  const merged: TagMetadata = {
    title: pick(cleanedExistingTitle, fallbackTitle),
    artist: pick(cleanedExistingArtist, fallbackArtist),
    album: pick(rawAlbumTag, ''),
    year: pick(existing.year, ''),
    trackNumber: pick(cleanExistingTrackNum, parsedFile.trackNumber || ''),
    trackId: pick(cleanExistingTrackId, ''),
    bpm: pick(existing.bpm, scannedBpm || parsedFile.bpm),
    initialKey: pick(
      existing.initialKey,
      config.writeCamelotToInitialKey
        ? scannedCamelot || parsedFile.camelot
        : scannedKey || parsedFile.camelot
    ),
    camelotKey: pick(
      existing.camelotKey,
      scannedCamelot ||
        (existing.initialKey ? toCamelot(existing.initialKey, '').camelot : '') ||
        parsedFile.camelot
    ),
    genre: pick(rawGenreTag, a?.primaryGenre || ''),
    mood: pick(existing.mood, moodStr),
    comment: pick(existing.comment, scannedComment),
    energy: pick(existing.energy, (a?.energyScore ? String(a.energyScore) : '') || parsedFile.energy || ''),
  };

  return merged;
}

export function formatFilenameFromTemplate(
  track: AudioTrackItem,
  tags: TagMetadata,
  config: RenameTemplateConfig
): string {
  const padTrack = (val: string) => {
    const n = parseInt(val, 10);
    if (!Number.isFinite(n) || n <= 0) return '';
    return String(n).padStart(config.trackPadding, '0');
  };

  const formatBpm = (val: string) => {
    const n = parseFloat(val);
    if (!Number.isFinite(n) || n <= 0) return '';
    return config.bpmRound === 'decimal' ? n.toFixed(1) : String(Math.round(n)).padStart(3, '0');
  };

  const cleanMixed = config.dedupeKeyBpmInName !== false;
  const rawTitle = sanitizePlaceholderTag(tags.title) || track.originalFilename.replace(/\.[^.]+$/, '');
  const cleanTitle = cleanMixed ? stripKeyAndBpmFromText(rawTitle) : rawTitle;
  const rawArtist = sanitizePlaceholderTag(tags.artist);
  const cleanArtist = cleanMixed && rawArtist ? stripKeyAndBpmFromText(rawArtist) : rawArtist;
  const cleanAlbum = sanitizePlaceholderTag(tags.album);

  const camStr = tags.camelotKey && tags.camelotKey !== '--' ? tags.camelotKey : tags.initialKey || '';
  const bpmStr = formatBpm(tags.bpm);
  const energyStr = tags.energy ? `E${tags.energy}` : '';

  const tokenMap: Record<string, string> = {
    '{camelot}': camStr,
    '{key}': tags.initialKey || tags.camelotKey || '',
    '{bpm}': bpmStr,
    '{track}': padTrack(tags.trackNumber),
    '{id}': (tags.trackId || '').trim(),
    '{artist}': cleanArtist,
    '{album}': cleanAlbum,
    '{year}': (tags.year || '').trim(),
    '{title}': cleanTitle || rawTitle,
    '{genre}': sanitizePlaceholderTag(tags.genre),
    '{mood}': (tags.mood || '').trim(),
    '{energy}': energyStr,
  };

  let result = config.template;
  for (const [token, replacement] of Object.entries(tokenMap)) {
    result = result.split(token).join(config.sanitizeChars ? sanitizeSegment(replacement) : replacement);
  }

  // If template places {camelot}/{bpm} in the name, remove any secondary repeated "Key - BPM" block
  if (cleanMixed && camStr && bpmStr && (config.template.includes('{camelot}') || config.template.includes('{bpm}'))) {
    const camEsc = camStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const bpmEsc = bpmStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dupPairRegex = new RegExp(
      `(?:^|\\s*[-–_|]+\\s*)(?:\\[|\\()?${camEsc}\\s*[-–_|\\s]+${bpmEsc}(?:\\s*bpm)?(?:\\]|\\))?(?=\\s*[-–_|]+\\s*|\\s|$)`,
      'gi'
    );
    let seenFirst = false;
    result = result.replace(dupPairRegex, (match) => {
      if (!seenFirst) {
        seenFirst = true;
        return match;
      }
      return '';
    });
  }

  // Dedupe repeated Energy token if {energy} is in template
  if (cleanMixed && energyStr && config.template.includes('{energy}')) {
    const energyEsc = energyStr.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const dupEnergyRegex = new RegExp(
      `(?:^|\\s*[-–_|]+\\s*)${energyEsc}(?=\\s*[-–_|]+\\s*|\\s|$)`,
      'gi'
    );
    let seenEnergy = false;
    result = result.replace(dupEnergyRegex, (match) => {
      if (!seenEnergy) {
        seenEnergy = true;
        return match;
      }
      return '';
    });
  }

  // Collapse repeated separators when optional tokens are empty
  result = result
    .replace(/(?:\s*[-–_|]\s*){2,}/g, ' - ')
    .replace(/\s+/g, ' ')
    .replace(/^[\s\-–_|.]+|[\s\-–_|.]+$/g, '')
    .trim();

  if (!result) {
    result = track.originalFilename.replace(/\.[^.]+$/, '');
  }

  return `${result}${track.extension}`;
}

export function evaluateTrackRenamePlan(
  track: AudioTrackItem,
  config: RenameTemplateConfig
): {
  proposedTags: TagMetadata;
  proposedFilename: string;
  tagsChanged: boolean;
  filenameChanged: boolean;
  status: RenameStatus;
} {
  const mode = config.applyMode || 'tags-and-rename';
  const computedTags = computeMergedTags(track, config);
  const computedFilename = formatFilenameFromTemplate(track, computedTags, config);

  const proposedTags = computedTags;
  const proposedFilename = mode === 'tags-only' ? track.originalFilename : computedFilename;

  const existing = track.existingTags;
  const rawTagsChanged =
    proposedTags.title !== (existing.title || '').trim() ||
    proposedTags.artist !== (existing.artist || '').trim() ||
    proposedTags.album !== (existing.album || '').trim() ||
    proposedTags.year !== (existing.year || '').trim() ||
    proposedTags.trackNumber !== (existing.trackNumber || '').trim() ||
    proposedTags.bpm !== (existing.bpm || '').trim() ||
    proposedTags.initialKey !== (existing.initialKey || '').trim() ||
    proposedTags.genre !== (existing.genre || '').trim() ||
    proposedTags.comment !== (existing.comment || '').trim();

  const tagsChanged = mode === 'rename-only' ? false : rawTagsChanged;
  const filenameChanged = mode === 'tags-only' ? false : proposedFilename !== track.originalFilename;

  let status: RenameStatus = 'already-compliant';
  if (tagsChanged && filenameChanged) {
    status = 'ready';
  } else if (tagsChanged && !filenameChanged) {
    status = 'needs-tags-only';
  } else if (!tagsChanged && filenameChanged) {
    status = 'needs-rename-only';
  }

  return { proposedTags, proposedFilename, tagsChanged, filenameChanged, status };
}

