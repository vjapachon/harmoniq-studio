import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Database,
  Download,
  Edit3,
  FileCheck2,
  FolderOpen,
  Loader2,
  Play,
  RefreshCw,
  Tag,
  Trash2,
  Wand2,
} from 'lucide-react';
import { AppSettings, AudioTrackItem, RenameTemplateConfig, TagApplyMode, TagMetadata } from '../types/audio';
import { evaluateTrackRenamePlan, matchesSkipRule } from '../utils/renamer';
import { applyTagsAndRenameTrack } from '../services/trackLoader';
import { generateRekordboxXml } from '../utils/rekordboxXml';
import { linkTracksFromDirectoryHandle } from '../utils/folderLinker';

interface TaggerPageProps {
  settings: AppSettings;
  tracks: AudioTrackItem[];
  activeTrackId: string | null;
  onUpdateRenameConfig: (next: RenameTemplateConfig) => void;
  onUpdateTrack: (id: string, patch: Partial<AudioTrackItem>) => void;
  onClearTracks?: () => void;
  onPlayTrack: (track: AudioTrackItem) => void;
  onSetDiskWriteLock?: (trackId: string | null) => void;
}

const TEMPLATE_TOKENS = [
  '{camelot}',
  '{bpm}',
  '{track}',
  '{id}',
  '{artist}',
  '{album}',
  '{year}',
  '{title}',
  '{genre}',
  '{mood}',
  '{energy}',
];

export const TaggerPage: React.FC<TaggerPageProps> = ({
  settings,
  tracks,
  activeTrackId,
  onUpdateRenameConfig,
  onUpdateTrack,
  onClearTracks,
  onPlayTrack,
  onSetDiskWriteLock,
}) => {
  const [editingTrackId, setEditingTrackId] = useState<string | null>(null);
  const [isApplyingAll, setIsApplyingAll] = useState(false);
  const [applyPct, setApplyPct] = useState(0);
  const [statusNotice, setStatusNotice] = useState<string | null>(null);
  const [allowDownloadFallback, setAllowDownloadFallback] = useState(false);
  const [queuePage, setQueuePage] = useState(1);
  const [queuePageSize, setQueuePageSize] = useState<100 | 250 | 500>(100);

  const isFr = settings.language === 'fr';
  const cfg = settings.renameConfig;

  const evaluatedTracks = useMemo(() => {
    return tracks.map((t) => {
      const plan = evaluateTrackRenamePlan(t, cfg);
      return { track: t, plan };
    });
  }, [tracks, cfg]);

  const totalQueuePages = Math.max(1, Math.ceil(evaluatedTracks.length / queuePageSize));
  const safeQueuePage = Math.min(queuePage, totalQueuePages);
  const pagedEvaluatedTracks = useMemo(
    () =>
      evaluatedTracks.slice(
        (safeQueuePage - 1) * queuePageSize,
        safeQueuePage * queuePageSize
      ),
    [evaluatedTracks, safeQueuePage, queuePageSize]
  );

  const actionableCount = useMemo(
    () =>
      evaluatedTracks.filter(
        ({ track, plan }) => track.renameStatus !== 'applied' && plan.status !== 'already-compliant'
      ).length,
    [evaluatedTracks]
  );

  const missingDirTracks = useMemo(
    () => evaluatedTracks.map((e) => e.track).filter((t) => t.fileHandle && !t.dirHandle && !t.filePath),
    [evaluatedTracks]
  );

  const readOnlyTracks = useMemo(
    () => evaluatedTracks.map((e) => e.track).filter((t) => !t.filePath && !t.fileHandle),
    [evaluatedTracks]
  );

  const readOnlyNavTracks = useMemo(
    () => readOnlyTracks.filter((t) => t.source === 'navidrome'),
    [readOnlyTracks]
  );

  const [isReResolving, setIsReResolving] = useState(false);

  const appendToken = (token: string) => {
    const sep = cfg.template.trim().endsWith('-') || cfg.template.trim() === '' ? ' ' : ' - ';
    onUpdateRenameConfig({
      ...cfg,
      template: `${cfg.template.trim()}${sep}${token}`.trim(),
    });
  };

  const handleEditExistingTag = (track: AudioTrackItem, field: keyof TagMetadata, value: string) => {
    onUpdateTrack(track.id, {
      existingTags: {
        ...track.existingTags,
        [field]: value,
      },
      renameStatus: 'pending',
    });
  };

  const applySingle = async (
    track: AudioTrackItem
  ): Promise<'renamed' | 'tagged' | 'already-compliant' | 'error'> => {
    const plan = evaluateTrackRenamePlan(track, cfg);
    if (plan.status === 'already-compliant') {
      onUpdateTrack(track.id, {
        renameStatus: 'already-compliant',
        proposedFilename: plan.proposedFilename,
        proposedTags: plan.proposedTags,
        applyMessage: isFr ? 'Déjà conforme — aucune modification requise' : 'Already compliant — unchanged',
      });
      return 'already-compliant';
    }

    if (track.id === activeTrackId && onSetDiskWriteLock) {
      onSetDiskWriteLock(track.id);
      await new Promise((r) => setTimeout(r, 50));
    }

    try {
      const res = await applyTagsAndRenameTrack(
        track,
        plan.proposedTags,
        plan.proposedFilename,
        cfg,
        settings.rekordboxCompatibility,
        allowDownloadFallback
      );
      const nextDirPath = res.finalFilePath
        ? res.finalFilePath.slice(
            0,
            Math.max(res.finalFilePath.lastIndexOf('/'), res.finalFilePath.lastIndexOf('\\'))
          )
        : track.directoryPath;

      if (plan.filenameChanged && !res.renamed && !allowDownloadFallback) {
        onUpdateTrack(track.id, {
          originalFilename: res.finalFilename || track.originalFilename,
          filePath: res.finalFilePath || track.filePath,
          directoryPath: nextDirPath,
          fileObject: res.updatedFile || track.fileObject,
          fileHandle: res.updatedFileHandle || track.fileHandle,
          renameStatus: 'error',
          applyMessage: isFr
            ? `Tags écrits, mais le fichier n’a pas été renommé sur disque (${res.finalFilePath || track.directoryPath}).`
            : `Tags written, but file was not renamed on disk.`,
        });
        return 'error';
      }

      onUpdateTrack(track.id, {
        originalFilename: res.finalFilename,
        filePath: res.finalFilePath || track.filePath,
        directoryPath: nextDirPath,
        fileObject: res.updatedFile || track.fileObject,
        fileHandle: res.updatedFileHandle || track.fileHandle,
        existingTags: cfg.applyMode === 'rename-only' ? track.existingTags : plan.proposedTags,
        proposedTags: plan.proposedTags,
        proposedFilename: res.finalFilename,
        renameStatus: 'applied',
        applyMessage: res.message,
      });
      return res.renamed ? 'renamed' : 'tagged';
    } catch (err) {
      let refreshedFile = track.fileObject;
      if (track.fileHandle) {
        try {
          refreshedFile = await track.fileHandle.getFile();
        } catch {
          // Ignore if handle became unreadable
        }
      }
      onUpdateTrack(track.id, {
        fileObject: refreshedFile,
        renameStatus: 'error',
        applyMessage: err instanceof Error ? err.message : 'Write failed',
      });
      return 'error';
    } finally {
      if (track.id === activeTrackId && onSetDiskWriteLock) {
        onSetDiskWriteLock(null);
      }
    }
  };

  const handleGrantParentFolderAndRename = async (
    track: AudioTrackItem,
    autoApplySingle = true
  ) => {
    const win = window as unknown as {
      showDirectoryPicker?: (opts?: {
        mode?: 'read' | 'readwrite';
        startIn?: FileSystemHandle | string;
      }) => Promise<FileSystemDirectoryHandle>;
    };
    if (!win.showDirectoryPicker || !track.fileHandle) return;

    try {
      const dirHandle = await win.showDirectoryPicker({
        mode: 'readwrite',
        startIn: track.fileHandle,
      });

      let matchedCount = 0;
      let targetChildHandle: FileSystemFileHandle | null = null;

      try {
        targetChildHandle = await dirHandle.getFileHandle(track.originalFilename);
      } catch {
        if (autoApplySingle) {
          onUpdateTrack(track.id, {
            renameStatus: 'error',
            applyMessage: isFr
              ? `Le dossier sélectionné (« ${dirHandle.name} ») ne contient pas « ${track.originalFilename} ».`
              : `Selected folder ("${dirHandle.name}") does not contain "${track.originalFilename}".`,
          });
          return;
        }
      }

      if (targetChildHandle) {
        onUpdateTrack(track.id, {
          dirHandle,
          fileHandle: targetChildHandle,
          renameStatus: track.renameStatus === 'error' ? 'pending' : track.renameStatus,
          applyMessage: undefined,
        });
        matchedCount++;
      }

      for (const other of tracks) {
        if (other.id !== track.id && other.fileHandle && !other.dirHandle && !other.filePath) {
          try {
            const childFh = await dirHandle.getFileHandle(other.originalFilename);
            onUpdateTrack(other.id, {
              dirHandle,
              fileHandle: childFh,
              renameStatus: other.renameStatus === 'error' ? 'pending' : other.renameStatus,
              applyMessage: undefined,
            });
            matchedCount++;
          } catch {
            // Not in this folder
          }
        }
      }

      if (matchedCount === 0) {
        setStatusNotice(
          isFr
            ? `Aucun des fichiers en attente n'a été trouvé dans « ${dirHandle.name} ».`
            : `None of the queued files were found in "${dirHandle.name}".`
        );
        return;
      }

      if (autoApplySingle && targetChildHandle) {
        await applySingle({ ...track, dirHandle, fileHandle: targetChildHandle });
      } else {
        setStatusNotice(
          isFr
            ? `Dossier « ${dirHandle.name} » autorisé une seule fois pour ${matchedCount} fichier(s). Cliquez maintenant sur « Appliquer Tags & Renommer ».`
            : `Granted folder "${dirHandle.name}" once for ${matchedCount} file(s).`
        );
      }
    } catch (err) {
      if ((err as { name?: string })?.name !== 'AbortError') {
        onUpdateTrack(track.id, {
          renameStatus: 'error',
          applyMessage: err instanceof Error ? err.message : 'Folder permission failed',
        });
      }
    }
  };

  const handleReResolveNavidromeTracks = async () => {
    if (isReResolving || readOnlyNavTracks.length === 0) return;
    setIsReResolving(true);
    setStatusNotice(null);
    try {
      const rootHint =
        (settings.navidrome.localRootMapping || settings.serverRoots[0] || '').trim() || undefined;
      const RESOLVE_CHUNK = 250;
      let linkedCount = 0;
      let indexedCount = 0;
      let rootsReport: string[] = [];

      for (let i = 0; i < readOnlyNavTracks.length; i += RESOLVE_CHUNK) {
        const chunk = readOnlyNavTracks.slice(i, i + RESOLVE_CHUNK);
        setStatusNotice(
          isFr
            ? `Recherche sur disque : ${Math.min(i + chunk.length, readOnlyNavTracks.length)} / ${readOnlyNavTracks.length} piste(s)...`
            : `Scanning disk roots: ${Math.min(i + chunk.length, readOnlyNavTracks.length)} / ${readOnlyNavTracks.length} track(s)...`
        );
        const resp = await fetch('/api/fs/resolve-paths', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rootHint,
            items: chunk.map((t) => ({
              id: t.id,
              navPath: t.navidromePath || t.originalFilename,
              title: t.existingTags.title || '',
              artist: t.existingTags.artist || '',
              album: t.existingTags.album || '',
            })),
          }),
        });
        const data = (await resp.json()) as {
          resolved?: Array<{ id: string; filePath: string | null; foundOnDisk: boolean }>;
          indexedCount?: number;
          rootsReport?: string[];
        };
        if (!resp.ok) throw new Error((data as { error?: string }).error || 'Resolve failed');
        indexedCount = data.indexedCount || indexedCount;
        rootsReport = data.rootsReport || rootsReport;

        for (const r of data.resolved || []) {
          if (r.foundOnDisk && r.filePath) {
            const dir = r.filePath.slice(
              0,
              Math.max(r.filePath.lastIndexOf('/'), r.filePath.lastIndexOf('\\'))
            );
            onUpdateTrack(r.id, {
              filePath: r.filePath,
              directoryPath: dir,
              renameStatus: 'pending',
              applyMessage: undefined,
            });
            linkedCount++;
          }
        }
      }

      setStatusNotice(
        isFr
          ? linkedCount > 0
            ? `${linkedCount} piste(s) reliée(s) sur disque (${indexedCount} fichiers indexés). Vous pouvez maintenant appliquer les tags & le renommage.`
            : `Aucune correspondance supplémentaire trouvée (${indexedCount} fichiers indexés dans ${rootsReport.join(', ') || 'les dossiers montés'}). Utilisez « Valider dossier SSD » pour pointer le dossier.`
          : linkedCount > 0
          ? `Linked ${linkedCount} track(s) on local disk (${indexedCount} indexed).`
          : `No additional matches found (${indexedCount} indexed). Use "Link SSD Folder" to select the folder.`
      );
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Disk resolution failed');
    } finally {
      setIsReResolving(false);
    }
  };

  const handleLinkReadOnlyTrackFolder = async (track?: AudioTrackItem) => {
    const targets = readOnlyTracks.length > 0 ? readOnlyTracks : track ? [track] : [];
    if (targets.length === 0) return;

    const win = window as unknown as {
      showDirectoryPicker?: unknown;
      showOpenFilePicker?: (opts?: {
        multiple?: boolean;
        types?: Array<{ description?: string; accept: Record<string, string[]> }>;
      }) => Promise<FileSystemFileHandle[]>;
    };

    if (typeof win.showDirectoryPicker === 'function') {
      try {
        setStatusNotice(
          isFr
            ? `Sélectionnez le dossier racine sur disque pour valider ${targets.length} piste(s) en 1 clic...`
            : `Select root music folder to link ${targets.length} track(s) in 1 click...`
        );
        const res = await linkTracksFromDirectoryHandle(targets, {
          preferredTrackId: track?.id,
          onProgress: (scanned, matched) => {
            setStatusNotice(
              isFr
                ? `Scan en cours : ${scanned} fichiers parcourus · ${matched}/${targets.length} piste(s) trouvée(s)...`
                : `Scanning folder: ${scanned} files checked · ${matched}/${targets.length} matched...`
            );
          },
        });
        if (res.cancelled) {
          setStatusNotice(null);
          return;
        }

        for (const m of res.matches) {
          onUpdateTrack(m.trackId, {
            dirHandle: m.dirHandle,
            fileHandle: m.fileHandle,
            originalFilename: m.matchedName,
            directoryPath: m.dirPath,
            renameStatus: 'pending',
            applyMessage: undefined,
          });
        }

        const primaryMatch = track ? res.matches.find((m) => m.trackId === track.id) : undefined;
        if (primaryMatch && track) {
          await applySingle({
            ...track,
            dirHandle: primaryMatch.dirHandle,
            fileHandle: primaryMatch.fileHandle,
            originalFilename: primaryMatch.matchedName,
            directoryPath: primaryMatch.dirPath,
            renameStatus: 'pending',
          });
        }

        setStatusNotice(
          res.matches.length > 0
            ? isFr
              ? `${res.matches.length}/${targets.length} piste(s) reliée(s) depuis « ${res.rootName} » (${res.scannedFiles} fichiers vérifiés). Vous pouvez maintenant lancer « Appliquer Tags & Renommer ».`
              : `Linked ${res.matches.length}/${targets.length} track(s) from "${res.rootName}" (${res.scannedFiles} checked).`
            : isFr
            ? `Aucune piste correspondante trouvée dans « ${res.rootName} » (${res.scannedFiles} fichiers vérifiés).`
            : `No matching tracks found in "${res.rootName}" (${res.scannedFiles} checked).`
        );
        return;
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') {
          setStatusNotice(null);
          return;
        }
        setStatusNotice(err instanceof Error ? err.message : 'Folder linking failed');
        return;
      }
    }

    if (track && win.showOpenFilePicker) {
      try {
        const [fh] = await win.showOpenFilePicker({
          multiple: false,
          types: [
            {
              description: 'Audio Files',
              accept: { 'audio/*': ['.mp3', '.flac', '.wav', '.aiff', '.aif', '.m4a', '.ogg', '.opus'] },
            },
          ],
        });
        if (fh) {
          const f = await fh.getFile();
          onUpdateTrack(track.id, {
            fileHandle: fh,
            fileObject: f,
            originalFilename: fh.name,
            renameStatus: 'pending',
            applyMessage: undefined,
          });
        }
      } catch {
        // Cancelled
      }
    }
  };

  const applyAll = async () => {
    if (isApplyingAll || tracks.length === 0) return;
    setIsApplyingAll(true);
    setApplyPct(0);
    setStatusNotice(null);

    const targets = evaluatedTracks.filter(
      ({ track, plan }) => track.renameStatus !== 'applied' && plan.status !== 'already-compliant'
    );

    if (targets.length === 0) {
      setStatusNotice(
        isFr
          ? 'Tous les fichiers sont déjà taggés et renommés selon votre modèle.'
          : 'All tracks already match your tags and filename template.'
      );
      setIsApplyingAll(false);
      return;
    }

    let renamedCount = 0;
    let taggedCount = 0;
    let errorCount = 0;
    let skippedCount = 0;

    for (let i = 0; i < targets.length; i++) {
      const outcome = await applySingle(targets[i].track);
      if (outcome === 'renamed') renamedCount++;
      else if (outcome === 'tagged') taggedCount++;
      else if (outcome === 'error') errorCount++;
      else skippedCount++;
      setApplyPct(Math.round(((i + 1) / targets.length) * 100));
    }

    setIsApplyingAll(false);
    setStatusNotice(
      isFr
        ? `Terminé : ${renamedCount} renommé(s), ${taggedCount} taggé(s) sans renommage${skippedCount ? `, ${skippedCount} conforme(s)` : ''}${errorCount ? `, ${errorCount} erreur(s)` : ''}.`
        : `Completed: ${renamedCount} renamed, ${taggedCount} tagged${skippedCount ? `, ${skippedCount} compliant` : ''}${errorCount ? `, ${errorCount} error(s)` : ''}.`
    );
  };

  const handleExportRekordbox = () => {
    const prepared = evaluatedTracks.map(({ track, plan }) => ({
      ...track,
      proposedTags: plan.proposedTags,
      proposedFilename: plan.proposedFilename,
    }));
    const xml = generateRekordboxXml(prepared, 'Harmoniq Essentia Batch');
    const blob = new Blob([xml], { type: 'application/xml;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = 'rekordbox_harmoniq.xml';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1500);
  };

  const handleTriggerNavidromeScan = async () => {
    setStatusNotice(null);
    try {
      const resp = await fetch('/api/navidrome/scan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      setStatusNotice(
        isFr ? 'Scan de bibliothèque Navidrome déclenché.' : 'Navidrome library rescan triggered.'
      );
    } catch (err) {
      setStatusNotice(err instanceof Error ? err.message : 'Navidrome rescan failed');
    }
  };

  const editingTrack = tracks.find((t) => t.id === editingTrackId) || null;

  return (
    <div className="flex flex-col gap-6">
      {/* Top Rule & Pattern Builder */}
      <section className="bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100">
              {isFr ? 'ID3 / FLAC / WAV Tagging & Auto-Rename' : 'Multi-Format Tagging & Auto-Rename'}
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isFr
                ? 'Préserve les tags existants, complète les champs manquants, puis renomme le fichier original dans son dossier.'
                : 'Preserves existing metadata, fills missing fields from Essentia, and renames original files in place.'}
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {tracks.length > 0 && !isApplyingAll && onClearTracks && (
              <button
                type="button"
                onClick={onClearTracks}
                className="px-3 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-rose-500/60 text-slate-300 hover:text-rose-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
              >
                <Trash2 className="w-3.5 h-3.5" />
                <span>{isFr ? 'Vider la liste' : 'Clear List'}</span>
              </button>
            )}

            <button
              type="button"
              disabled={tracks.length === 0}
              onClick={handleExportRekordbox}
              className="px-3.5 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-sky-500/60 text-slate-200 whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              <Download className="w-3.5 h-3.5 text-sky-400" />
              <span>Rekordbox XML</span>
            </button>

            {settings.navidrome.connected && (
              <button
                type="button"
                onClick={handleTriggerNavidromeScan}
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-[#0B0E14] border border-slate-700 hover:border-emerald-500/60 text-slate-200 whitespace-nowrap shrink-0 flex items-center gap-1.5"
              >
                <Database className="w-3.5 h-3.5 text-emerald-400" />
                <span>{isFr ? 'Rescan Navidrome' : 'Rescan Navidrome'}</span>
              </button>
            )}

            {readOnlyTracks.length > 0 && (
              <button
                type="button"
                onClick={() => void handleLinkReadOnlyTrackFolder()}
                title={
                  isFr
                    ? 'Valider un dossier racine sur disque en 1 seul clic pour relier toutes les pistes en lecture seule (tous sous-dossiers inclus)'
                    : 'Select a root folder once to batch-link all read-only tracks across subfolders'
                }
                className="px-3.5 py-2 text-xs font-semibold rounded-lg bg-amber-500/15 border border-amber-500/50 hover:bg-amber-500 hover:text-slate-950 text-amber-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>
                  {isFr
                    ? `Valider dossier SSD (${readOnlyTracks.length})`
                    : `Link SSD Folder (${readOnlyTracks.length})`}
                </span>
              </button>
            )}

            {readOnlyNavTracks.length > 0 && (
              <button
                type="button"
                disabled={isReResolving}
                onClick={() => void handleReResolveNavidromeTracks()}
                title={
                  isFr
                    ? 'Rechercher à nouveau ces pistes Navidrome dans vos dossiers montés sur disque'
                    : 'Re-scan mounted disk roots for unlinked Navidrome tracks'
                }
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-rose-500/10 border border-rose-500/40 hover:bg-rose-500 hover:text-slate-950 text-rose-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors disabled:opacity-50"
              >
                {isReResolving ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <RefreshCw className="w-3.5 h-3.5" />
                )}
                <span>
                  {isFr
                    ? `Re-lier disques (${readOnlyNavTracks.length})`
                    : `Re-link Disk (${readOnlyNavTracks.length})`}
                </span>
              </button>
            )}

            {missingDirTracks.length > 0 && (
              <button
                type="button"
                onClick={() => void handleGrantParentFolderAndRename(missingDirTracks[0], false)}
                title={
                  isFr
                    ? 'Autoriser le dossier parent en 1 clic pour écrire et renommer tout le lot sans popup par fichier'
                    : 'Authorize parent folder once to tag and rename all matching files without per-file popups'
                }
                className="px-3.5 py-2 text-xs font-medium rounded-lg bg-sky-500/15 border border-sky-500/40 hover:bg-sky-500 hover:text-slate-950 text-sky-300 whitespace-nowrap shrink-0 flex items-center gap-1.5 transition-colors"
              >
                <FolderOpen className="w-3.5 h-3.5" />
                <span>
                  {isFr
                    ? `Autoriser dossier (${missingDirTracks.length})`
                    : `Grant Folder (${missingDirTracks.length})`}
                </span>
              </button>
            )}

            <button
              type="button"
              disabled={isApplyingAll || tracks.length === 0}
              onClick={applyAll}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 disabled:opacity-40 text-slate-950 whitespace-nowrap shrink-0 flex items-center gap-1.5"
            >
              {isApplyingAll ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Wand2 className="w-3.5 h-3.5" />
              )}
              <span>
                {isApplyingAll
                  ? `${applyPct}%`
                  : cfg.applyMode === 'tags-only'
                  ? isFr
                    ? `Écrire Tags ID3 (${actionableCount})`
                    : `Write ID3 Tags (${actionableCount})`
                  : cfg.applyMode === 'rename-only'
                  ? isFr
                    ? `Renommer uniquement (${actionableCount})`
                    : `Rename Only (${actionableCount})`
                  : isFr
                  ? `Appliquer Tags & Renommer (${actionableCount})`
                  : `Apply Tags & Rename (${actionableCount})`}
              </span>
            </button>
          </div>
        </div>

        {/* Merge Policy & Template Input */}
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 pt-3 border-t border-slate-800/80">
          <div className="lg:col-span-7 flex flex-col gap-2">
            <label className="text-xs font-medium text-slate-300">
              {isFr ? 'Modèle de renommage du fichier original' : 'Original Filename Template'}
            </label>
            <input
              type="text"
              value={cfg.template}
              onChange={(e) => onUpdateRenameConfig({ ...cfg, template: e.target.value })}
              className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0E14] border border-slate-800 text-amber-300 focus:outline-none focus:border-amber-500"
            />
            <div className="flex flex-wrap gap-1.5">
              {TEMPLATE_TOKENS.map((tok) => (
                <button
                  key={tok}
                  type="button"
                  onClick={() => appendToken(tok)}
                  className="px-2 py-1 text-[11px] font-mono rounded bg-[#0B0E14] border border-slate-800 text-slate-300 hover:border-amber-500/60 hover:text-amber-300 transition-colors"
                >
                  +{tok}
                </button>
              ))}
            </div>
          </div>

          <div className="lg:col-span-5 flex flex-col gap-2.5">
            <label className="text-xs font-medium text-slate-300">
              {isFr ? 'Mode d’application' : 'Apply Mode'}
            </label>
            <div className="grid grid-cols-3 gap-1 p-1 bg-[#0B0E14] rounded-lg border border-slate-800">
              {(
                [
                  ['tags-and-rename', isFr ? 'Tags + Renommer' : 'Tags + Rename'],
                  ['tags-only', isFr ? 'Tags ID3 seuls' : 'ID3 Tags Only'],
                  ['rename-only', isFr ? 'Renommer seul' : 'Rename Only'],
                ] as Array<[TagApplyMode, string]>
              ).map(([mode, label]) => {
                const active = (cfg.applyMode || 'tags-and-rename') === mode;
                return (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => onUpdateRenameConfig({ ...cfg, applyMode: mode })}
                    className={`px-2 py-1.5 text-[11px] font-medium rounded-md transition-colors ${
                      active
                        ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                        : 'text-slate-400 hover:text-slate-200'
                    }`}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            <label className="text-xs font-medium text-slate-300">
              {isFr ? 'Règle de fusion des tags (ID3 / Vorbis / RIFF)' : 'Tag Merge Policy'}
            </label>
            <div className="grid grid-cols-2 gap-1 p-1 bg-[#0B0E14] rounded-lg border border-slate-800">
              <button
                type="button"
                onClick={() => onUpdateRenameConfig({ ...cfg, mergePolicy: 'fill-missing' })}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  cfg.mergePolicy === 'fill-missing'
                    ? 'bg-emerald-500/20 text-emerald-300 border border-emerald-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isFr ? 'Compléter manquants' : 'Fill Missing Only'}
              </button>
              <button
                type="button"
                onClick={() => onUpdateRenameConfig({ ...cfg, mergePolicy: 'overwrite-all' })}
                className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors ${
                  cfg.mergePolicy === 'overwrite-all'
                    ? 'bg-amber-500/20 text-amber-300 border border-amber-500/40'
                    : 'text-slate-400 hover:text-slate-200'
                }`}
              >
                {isFr ? 'Tout remplacer' : 'Overwrite All'}
              </button>
            </div>

            <div className="flex flex-wrap items-center gap-3 text-xs text-slate-400 pt-1">
              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.writeCamelotToInitialKey}
                  onChange={(e) =>
                    onUpdateRenameConfig({ ...cfg, writeCamelotToInitialKey: e.target.checked })
                  }
                  className="accent-amber-500"
                />
                <span>{isFr ? 'Camelot dans InitialKey (TKEY)' : 'Write Camelot to TKEY'}</span>
              </label>

              <label className="flex items-center gap-1.5 cursor-pointer">
                <input
                  type="checkbox"
                  checked={cfg.embedMoodInComment}
                  onChange={(e) =>
                    onUpdateRenameConfig({ ...cfg, embedMoodInComment: e.target.checked })
                  }
                  className="accent-amber-500"
                />
                <span>{isFr ? 'Mood & Discogs dans Comment' : 'Mood in Comment'}</span>
              </label>

              <label
                className="flex items-center gap-1.5 cursor-pointer"
                title={
                  isFr
                    ? 'Détecte et retire automatiquement la clé Camelot / le BPM déjà ajoutés par Mixed In Key pour éviter les doublons lors du renommage'
                    : 'Automatically strips existing Mixed In Key Camelot & BPM prefixes/suffixes so renaming never duplicates them'
                }
              >
                <input
                  type="checkbox"
                  checked={cfg.dedupeKeyBpmInName !== false}
                  onChange={(e) =>
                    onUpdateRenameConfig({ ...cfg, dedupeKeyBpmInName: e.target.checked })
                  }
                  className="accent-amber-500"
                />
                <span>
                  {isFr
                    ? 'Éviter doublon Camelot/BPM (Mixed In Key)'
                    : 'Dedupe Camelot/BPM (Mixed In Key)'}
                </span>
              </label>

              <label
                className="flex items-center gap-1.5 cursor-pointer"
                title={
                  isFr
                    ? 'Désactivé par défaut pour ne jamais créer de copies dans Téléchargements'
                    : 'Disabled by default so files are only modified in-place on disk'
                }
              >
                <input
                  type="checkbox"
                  checked={allowDownloadFallback}
                  onChange={(e) => setAllowDownloadFallback(e.target.checked)}
                  className="accent-amber-500"
                />
                <span>{isFr ? 'Exporter copie si lecture seule' : 'Allow export copy if read-only'}</span>
              </label>
            </div>
          </div>
        </div>

        {statusNotice && (
          <div className="px-3 py-2 rounded-lg bg-slate-800/70 border border-slate-700 text-xs text-slate-200 flex items-center gap-2">
            <FileCheck2 className="w-4 h-4 text-emerald-400 shrink-0" />
            <span>{statusNotice}</span>
          </div>
        )}
      </section>

      {/* Inline Editor Drawer for selected track */}
      {editingTrack && (
        <section className="bg-[#121620] border border-amber-500/40 rounded-xl p-4 flex flex-col gap-3">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-amber-300 flex items-center gap-1.5">
              <Tag className="w-3.5 h-3.5" />
              {isFr ? 'Édition manuelle des tags :' : 'Manual Tag Override:'}{' '}
              {editingTrack.originalFilename}
            </span>
            <button
              type="button"
              onClick={() => setEditingTrackId(null)}
              className="text-xs text-slate-400 hover:text-white"
            >
              {isFr ? 'Fermer' : 'Close'}
            </button>
          </div>
          <div className="grid grid-cols-2 md:grid-cols-5 gap-3">
            {(
              [
                ['camelotKey', 'Camelot'],
                ['bpm', 'BPM'],
                ['trackNumber', 'Track #'],
                ['trackId', 'Track ID'],
                ['artist', 'Artist'],
                ['album', 'Album'],
                ['year', 'Year'],
                ['title', 'Title'],
                ['genre', 'Genre'],
                ['comment', 'Comment'],
              ] as Array<[keyof TagMetadata, string]>
            ).map(([field, label]) => (
              <div key={field} className="flex flex-col gap-1">
                <label className="text-[11px] text-slate-400">{label}</label>
                <input
                  type="text"
                  value={editingTrack.existingTags[field] || ''}
                  onChange={(e) => handleEditExistingTag(editingTrack, field, e.target.value)}
                  className="px-2.5 py-1.5 text-xs rounded bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
                />
              </div>
            ))}
          </div>
        </section>
      )}

      {/* Diff & Rename Queue Table */}
      <section className="bg-[#121620] border border-slate-800/80 rounded-xl p-5">
        {tracks.length === 0 ? (
          <div className="py-12 text-center text-xs text-slate-500">
            {isFr
              ? 'Aucun fichier dans la file. Importez et scannez des tracks d’abord.'
              : 'No tracks available. Import and analyze tracks first.'}
          </div>
        ) : (
          <div className="overflow-x-auto border border-slate-800/80 rounded-xl bg-[#0B0E14]">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="border-b border-slate-800 text-[11px] font-medium text-slate-400">
                  <th className="py-2.5 px-3 w-16"></th>
                  <th className="py-2.5 px-3">{isFr ? 'Fichier Original -> Nouveau Nom' : 'Original -> Target Filename'}</th>
                  <th className="py-2.5 px-3">Key / BPM</th>
                  <th className="py-2.5 px-3">{isFr ? 'Tags fusionnés (ID3/FLAC/WAV)' : 'Merged Metadata'}</th>
                  <th className="py-2.5 px-3">{isFr ? 'État' : 'Status'}</th>
                  <th className="py-2.5 px-3 text-right">{isFr ? 'Action' : 'Apply'}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/60 text-xs">
                {pagedEvaluatedTracks.map(({ track, plan }) => {
                  const isPlaying = activeTrackId === track.id;
                  const status = track.renameStatus === 'applied' ? 'applied' : track.renameStatus === 'error' ? 'error' : plan.status;
                  const skipInfo = track.source !== 'reference' ? matchesSkipRule(track, settings.skipProcessed) : { matched: false, reason: '' };

                  return (
                    <tr
                      key={track.id}
                      className={`transition-colors ${
                        isPlaying ? 'bg-amber-500/10' : 'hover:bg-slate-800/30'
                      }`}
                    >
                      <td className="py-2.5 px-3">
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onPlayTrack(track)}
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                            title="Play"
                          >
                            <Play className="w-3 h-3" />
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              setEditingTrackId(editingTrackId === track.id ? null : track.id)
                            }
                            className="p-1.5 rounded bg-slate-800 hover:bg-slate-700 text-slate-200"
                            title="Edit tags"
                          >
                            <Edit3 className="w-3 h-3" />
                          </button>
                        </div>
                      </td>

                      <td className="py-2.5 px-3 max-w-[320px]">
                        <div className="font-mono text-[11px] text-slate-400 truncate flex items-center gap-1.5">
                          <span className="truncate">{track.originalFilename}</span>
                          {skipInfo.matched && (
                            <span
                              className="text-[10px] text-emerald-400 shrink-0"
                              title={skipInfo.reason}
                            >
                              ✓ {isFr ? 'Déjà traité' : 'Processed'}
                            </span>
                          )}
                        </div>
                        <div
                          className={`font-mono text-xs truncate mt-0.5 ${
                            plan.filenameChanged ? 'text-amber-300 font-medium' : 'text-emerald-400'
                          }`}
                        >
                          {plan.filenameChanged ? `→ ${plan.proposedFilename}` : '✓ Identical'}
                        </div>
                        <div
                          className="text-[10px] text-slate-500 truncate flex items-center gap-1.5"
                          title={track.filePath || track.directoryPath}
                        >
                          <span className="truncate">{track.filePath || track.directoryPath}</span>
                          <span
                            className={`shrink-0 ${
                              track.filePath || track.fileHandle
                                ? 'text-emerald-400'
                                : 'text-rose-400'
                            }`}
                          >
                            ·{' '}
                            {track.filePath
                              ? isFr
                                ? 'In-Place Disque'
                                : 'Disk In-Place'
                              : track.fileHandle
                              ? isFr
                                ? 'In-Place SSD'
                                : 'SSD Read/Write'
                              : isFr
                              ? 'Lecture seule'
                              : 'Read-only'}
                          </span>
                        </div>
                        {!track.filePath && !track.fileHandle && track.navidromePath && (
                          <div
                            className="text-[10px] font-mono text-rose-300/80 truncate mt-0.5"
                            title={track.navidromePath}
                          >
                            Navidrome : {track.navidromePath}
                          </div>
                        )}
                      </td>

                      <td className="py-2.5 px-3 font-mono tabular-nums whitespace-nowrap">
                        <span className="text-sky-400">{plan.proposedTags.camelotKey || '--'}</span> ·{' '}
                        <span className="text-slate-200">{plan.proposedTags.bpm || '--'} BPM</span>
                      </td>

                      <td className="py-2.5 px-3 max-w-[260px]">
                        <div className="text-slate-200 truncate">
                          {plan.proposedTags.artist
                            ? `${plan.proposedTags.artist} — ${plan.proposedTags.title || track.originalFilename}`
                            : plan.proposedTags.title || track.originalFilename}
                        </div>
                        <div className="text-[11px] text-slate-400 truncate">
                          {[
                            plan.proposedTags.album,
                            plan.proposedTags.year ? `(${plan.proposedTags.year})` : '',
                            plan.proposedTags.genre,
                          ]
                            .filter(Boolean)
                            .join(' · ') || '—'}
                        </div>
                      </td>

                      <td
                        className={`py-2.5 px-3 text-[11px] ${
                          status === 'error' ? 'max-w-[260px] whitespace-normal break-words' : 'whitespace-nowrap'
                        }`}
                      >
                        {status === 'already-compliant' && (
                          <span className="text-emerald-400">
                            {isFr ? 'Conforme (inchangé)' : 'Compliant (no-op)'}
                          </span>
                        )}
                        {status === 'ready' && (
                          <span className="text-amber-300">
                            {isFr ? 'Tags + Renommage' : 'Tag & Rename'}
                          </span>
                        )}
                        {status === 'needs-tags-only' && (
                          <span className="text-sky-300">
                            {isFr ? 'Tags uniquement' : 'Tags Only'}
                          </span>
                        )}
                        {status === 'needs-rename-only' && (
                          <span className="text-amber-300">
                            {isFr ? 'Renommage uniquement' : 'Rename Only'}
                          </span>
                        )}
                        {status === 'applied' && (
                          <div className="flex flex-col gap-0.5">
                            <span className="text-emerald-400 flex items-center gap-1">
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {isFr ? 'Appliqué' : 'Applied'}
                            </span>
                            {track.applyMessage && (
                              <span className="text-[10px] text-slate-400 truncate max-w-[220px]" title={track.applyMessage}>
                                {track.applyMessage}
                              </span>
                            )}
                          </div>
                        )}
                        {status === 'error' && (
                          <span className="text-rose-400">{track.applyMessage || 'Error'}</span>
                        )}
                      </td>

                      <td className="py-2.5 px-3 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-1.5">
                          {track.fileHandle &&
                            !track.dirHandle &&
                            !track.filePath &&
                            plan.filenameChanged &&
                            status !== 'applied' && (
                              <button
                                type="button"
                                onClick={() => void handleGrantParentFolderAndRename(track)}
                                title={
                                  isFr
                                    ? 'Autoriser le dossier parent pour renommer ce fichier sur le disque'
                                    : 'Grant parent folder permission to rename in-place'
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded bg-sky-500/15 hover:bg-sky-500 hover:text-slate-950 text-sky-300 border border-sky-500/40 transition-colors"
                              >
                                <FolderOpen className="w-3 h-3" />
                                {isFr ? 'Dossier parent' : 'Parent Folder'}
                              </button>
                            )}
                          {!track.filePath && !track.fileHandle && status !== 'applied' && (
                            <button
                              type="button"
                              onClick={() => void handleLinkReadOnlyTrackFolder(track)}
                              title={
                                isFr
                                  ? 'Sélectionner le dossier local contenant ce fichier pour écrire les tags et renommer sur disque'
                                  : 'Locate local folder containing this file to tag & rename in-place'
                              }
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-medium rounded bg-rose-500/15 hover:bg-rose-500 hover:text-slate-950 text-rose-300 border border-rose-500/40 transition-colors"
                            >
                              <FolderOpen className="w-3 h-3" />
                              {isFr ? 'Lier dossier' : 'Link Folder'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={status === 'already-compliant' || status === 'applied'}
                            onClick={() => void applySingle(track)}
                            className="px-3 py-1.5 text-[11px] font-medium rounded bg-slate-800 hover:bg-amber-500 hover:text-slate-950 disabled:opacity-40 text-slate-200 transition-colors"
                          >
                            {status === 'applied' ? (
                              <RefreshCw className="w-3 h-3 inline" />
                            ) : isFr ? (
                              'Appliquer'
                            ) : (
                              'Apply'
                            )}
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
        {evaluatedTracks.length > 100 && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-slate-400 font-mono">
            <span>
              {(safeQueuePage - 1) * queuePageSize + 1}–
              {Math.min(safeQueuePage * queuePageSize, evaluatedTracks.length)} /{' '}
              {evaluatedTracks.length} {isFr ? 'pistes affichées' : 'shown'}
            </span>
            <div className="flex items-center gap-2">
              <select
                value={queuePageSize}
                onChange={(e) => {
                  setQueuePageSize(Number(e.target.value) as 100 | 250 | 500);
                  setQueuePage(1);
                }}
                className="px-2 py-1 rounded bg-[#0B0E14] border border-slate-800 text-slate-200 text-xs"
              >
                <option value={100}>100 / page</option>
                <option value={250}>250 / page</option>
                <option value={500}>500 / page</option>
              </select>
              <button
                type="button"
                disabled={safeQueuePage <= 1}
                onClick={() => setQueuePage((p) => Math.max(1, p - 1))}
                className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
              >
                ‹
              </button>
              <span>
                {safeQueuePage} / {totalQueuePages}
              </span>
              <button
                type="button"
                disabled={safeQueuePage >= totalQueuePages}
                onClick={() => setQueuePage((p) => Math.min(totalQueuePages, p + 1))}
                className="px-2.5 py-1 rounded bg-[#0B0E14] border border-slate-800 disabled:opacity-40 hover:text-white"
              >
                ›
              </button>
            </div>
          </div>
        )}
      </section>
    </div>
  );
};
