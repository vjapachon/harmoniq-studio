import { AudioTrackItem } from '../types/audio';

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

export function generateRekordboxXml(tracks: AudioTrackItem[], playlistName = 'Harmoniq Essentia Batch'): string {
  const validTracks = tracks.filter((t) => t.duration > 0 || t.analysis);

  const trackEntries = validTracks
    .map((t, idx) => {
      const trackId = idx + 1;
      const tags = t.proposedTags || t.existingTags;
      const bpm = t.analysis?.bpm ? t.analysis.bpm.toFixed(2) : tags.bpm || '120.00';
      const tonality = tags.camelotKey && tags.camelotKey !== '--' ? tags.camelotKey : tags.initialKey || '';
      const rawLocation = t.filePath || `${t.directoryPath ? t.directoryPath.replace(/\/+$/, '') + '/' : ''}${t.proposedFilename || t.originalFilename}`;
      const locationUri = `file://localhost/${encodeURI(rawLocation.replace(/^\/+/, ''))}`;

      const cueMarks = (t.analysis?.cues || [])
        .map((cue, cIdx) => {
          const num = cIdx < 8 ? cIdx : -1;
          const colorAttr =
            cue.type === 'drop'
              ? 'Red="244" Green="63" Blue="94"'
              : cue.type === 'intro'
              ? 'Red="16" Green="185" Blue="129"'
              : cue.type === 'breakdown'
              ? 'Red="56" Green="189" Blue="248"'
              : 'Red="245" Green="158" Blue="11"';
          return `      <POSITION_MARK Name="${escapeXml(cue.label)}" Type="0" Start="${cue.time.toFixed(3)}" Num="${num}" ${colorAttr} />`;
        })
        .join('\n');

      const tempoTag = `      <TEMPO Inizio="0.000" Bpm="${bpm}" Metro="4/4" Battito="1" />`;

      return `    <TRACK TrackID="${trackId}" Name="${escapeXml(tags.title || t.originalFilename)}" Artist="${escapeXml(tags.artist || 'Unknown')}" Album="${escapeXml(tags.album || '')}" Genre="${escapeXml(tags.genre || '')}" Kind="${escapeXml(t.formatLabel)}" TotalTime="${Math.round(t.duration || t.analysis?.duration || 0)}" TrackNumber="${escapeXml(tags.trackNumber || '1')}" Year="${escapeXml(tags.year || '')}" AverageBpm="${bpm}" Tonality="${escapeXml(tonality)}" Comments="${escapeXml(tags.comment || '')}" Location="${escapeXml(locationUri)}">
${tempoTag}
${cueMarks}
    </TRACK>`;
    })
    .join('\n');

  const playlistNodes = validTracks
    .map((_, idx) => `        <TRACK Key="${idx + 1}" />`)
    .join('\n');

  return `<?xml version="1.0" encoding="UTF-8"?>
<DJ_PLAYLISTS Version="1.0.0">
  <PRODUCT Name="rekordbox" Version="6.8.5" Company="Pioneer DJ" />
  <COLLECTION Entries="${validTracks.length}">
${trackEntries}
  </COLLECTION>
  <PLAYLISTS>
    <NODE Type="0" Name="ROOT" Count="1">
      <NODE Name="${escapeXml(playlistName)}" Type="1" KeyType="0" Entries="${validTracks.length}">
${playlistNodes}
      </NODE>
    </NODE>
  </PLAYLISTS>
</DJ_PLAYLISTS>
`;
}
