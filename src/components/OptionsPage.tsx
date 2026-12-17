import React, { useState } from 'react';
import {
  CheckCircle2,
  Database,
  FolderPlus,
  HardDrive,
  Link2,
  Loader2,
  Server,
  Trash2,
} from 'lucide-react';
import { AppSettings } from '../types/audio';

interface OptionsPageProps {
  settings: AppSettings;
  onUpdateSettings: (next: AppSettings) => void;
}

export const OptionsPage: React.FC<OptionsPageProps> = ({ settings, onUpdateSettings }) => {
  const [navUrl, setNavUrl] = useState(settings.navidrome.url);
  const [navUser, setNavUser] = useState(settings.navidrome.username);
  const [navPass, setNavPass] = useState(settings.navidrome.password);
  const [localMap, setLocalMap] = useState(settings.navidrome.localRootMapping);
  const [navStatus, setNavStatus] = useState<{ ok: boolean; msg: string } | null>(null);
  const [navTesting, setNavTesting] = useState(false);

  const [newRoot, setNewRoot] = useState('');
  const [rootMsg, setRootMsg] = useState<string | null>(null);

  const isFr = settings.language === 'fr';

  const handleConnectNavidrome = async (e: React.FormEvent) => {
    e.preventDefault();
    setNavTesting(true);
    setNavStatus(null);
    try {
      const resp = await fetch('/api/navidrome/config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: navUrl.trim(),
          username: navUser.trim(),
          password: navPass,
        }),
      });
      const data = await resp.json();
      if (!resp.ok || !data.connected) {
        throw new Error(data.error || 'Connection failed');
      }
      onUpdateSettings({
        ...settings,
        navidrome: {
          url: navUrl.trim(),
          username: navUser.trim(),
          password: '', // Keep password out of client state after verified on server
          connected: true,
          serverVersion: data.serverVersion,
          localRootMapping: localMap.trim(),
        },
      });
      setNavStatus({
        ok: true,
        msg: isFr
          ? `Connecté à Navidrome (Subsonic API ${data.serverVersion})`
          : `Connected to Navidrome (Subsonic API ${data.serverVersion})`,
      });
    } catch (err) {
      setNavStatus({
        ok: false,
        msg: err instanceof Error ? err.message : 'Navidrome connection failed',
      });
    } finally {
      setNavTesting(false);
    }
  };

  const handleAddServerRoot = async (e: React.FormEvent) => {
    e.preventDefault();
    setRootMsg(null);
    if (!newRoot.trim()) return;
    try {
      const resp = await fetch('/api/fs/roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'add', rootPath: newRoot.trim() }),
      });
      const data = await resp.json();
      if (!resp.ok) throw new Error(data.error);
      onUpdateSettings({ ...settings, serverRoots: data.roots || [] });
      setNewRoot('');
    } catch (err) {
      setRootMsg(err instanceof Error ? err.message : 'Unable to add root directory');
    }
  };

  const handleRemoveServerRoot = async (rootPath: string) => {
    try {
      const resp = await fetch('/api/fs/roots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'remove', rootPath }),
      });
      const data = await resp.json();
      if (resp.ok) {
        onUpdateSettings({ ...settings, serverRoots: data.roots || [] });
      }
    } catch {
      // Ignore
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Navidrome Integration */}
      <section className="lg:col-span-6 bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
        <div className="flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
              <Database className="w-4 h-4 text-amber-400" />
              <span>{isFr ? 'Connexion Navidrome (Subsonic API)' : 'Navidrome Connection'}</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isFr
                ? 'Authentification sécurisée côté serveur (token + salt MD5 Subsonic)'
                : 'Server-proxied Subsonic MD5 salt/token authentication'}
            </p>
          </div>
          {settings.navidrome.connected && (
            <span className="text-xs font-medium text-emerald-400 flex items-center gap-1">
              <CheckCircle2 className="w-3.5 h-3.5" />
              {isFr ? 'Connecté' : 'Connected'}
            </span>
          )}
        </div>

        <form onSubmit={handleConnectNavidrome} className="flex flex-col gap-3">
          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {isFr ? 'URL du serveur Navidrome' : 'Navidrome Server URL'}
            </label>
            <input
              type="url"
              required
              value={navUrl}
              onChange={(e) => setNavUrl(e.target.value)}
              placeholder="http://192.168.1.50:4533"
              className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {isFr ? 'Nom d’utilisateur' : 'Username'}
              </label>
              <input
                type="text"
                required
                value={navUser}
                onChange={(e) => setNavUser(e.target.value)}
                placeholder="dj_admin"
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {isFr ? 'Mot de passe' : 'Password'}
              </label>
              <input
                type="password"
                value={navPass}
                onChange={(e) => setNavPass(e.target.value)}
                placeholder={settings.navidrome.connected ? '•••••••• (saved on server)' : 'Password'}
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              {isFr
                ? 'Mappage Dossier SSD / Disque Local (pour renommer les fichiers Navidrome sur disque)'
                : 'Local SSD Root Mapping (optional — enables in-place disk rename for Navidrome tracks)'}
            </label>
            <input
              type="text"
              value={localMap}
              onChange={(e) => {
                setLocalMap(e.target.value);
                onUpdateSettings({
                  ...settings,
                  navidrome: { ...settings.navidrome, localRootMapping: e.target.value },
                });
              }}
              placeholder="/mnt/ssd/music"
              className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>

          {navStatus && (
            <div
              className={`px-3 py-2 rounded-lg text-xs border ${
                navStatus.ok
                  ? 'bg-emerald-950/40 border-emerald-800 text-emerald-300'
                  : 'bg-rose-950/40 border-rose-800 text-rose-300'
              }`}
            >
              {navStatus.msg}
            </div>
          )}

          <button
            type="submit"
            disabled={navTesting}
            className="px-4 py-2 text-xs font-semibold rounded-lg bg-amber-500 hover:bg-amber-400 text-slate-950 transition-colors self-start flex items-center gap-2"
          >
            {navTesting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
            <span>{isFr ? 'Tester & Connecter Navidrome' : 'Test & Connect Navidrome'}</span>
          </button>
        </form>
      </section>

      {/* Server Roots + DJ Pipeline Settings */}
      <section className="lg:col-span-6 flex flex-col gap-6">
        <div className="bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
              <Server className="w-4 h-4 text-sky-400" />
              <span>{isFr ? 'Disques & Dossiers Réseau Montés' : 'Mounted Server & Network Roots'}</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5">
              {isFr
                ? 'Chemins autorisés sur l’hôte serveur pour lecture, écriture de tags et renommage direct'
                : 'Allowed filesystem roots on the host machine for direct browsing, tagging, and renaming'}
            </p>
          </div>

          <form onSubmit={handleAddServerRoot} className="flex gap-2">
            <input
              type="text"
              value={newRoot}
              onChange={(e) => setNewRoot(e.target.value)}
              placeholder="/mnt/ssd/dj_library"
              className="flex-1 px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
            />
            <button
              type="submit"
              className="px-3.5 py-2 text-xs font-medium rounded-lg bg-slate-800 hover:bg-slate-700 text-slate-100 flex items-center gap-1.5 whitespace-nowrap shrink-0"
            >
              <FolderPlus className="w-3.5 h-3.5 text-amber-400" />
              <span>{isFr ? 'Ajouter' : 'Add Root'}</span>
            </button>
          </form>

          {rootMsg && <div className="text-xs text-rose-400">{rootMsg}</div>}

          <div className="divide-y divide-slate-800/70 border border-slate-800/80 rounded-lg bg-[#0B0E14]">
            {settings.serverRoots.length === 0 ? (
              <div className="p-3 text-xs text-slate-500">
                {isFr
                  ? 'Aucun chemin serveur ajouté (utilisez le sélecteur SSD du navigateur sur la Page 1).'
                  : 'No server roots added yet (or use the Browser SSD Folder Picker on Page 1).'}
              </div>
            ) : (
              settings.serverRoots.map((root) => (
                <div key={root} className="px-3 py-2 flex items-center justify-between gap-2 text-xs">
                  <span className="font-mono text-slate-300 truncate flex items-center gap-2">
                    <HardDrive className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                    {root}
                  </span>
                  <div className="flex items-center gap-1.5 shrink-0">
                    <button
                      type="button"
                      onClick={() => {
                        setLocalMap(root);
                        onUpdateSettings({
                          ...settings,
                          navidrome: { ...settings.navidrome, localRootMapping: root },
                        });
                      }}
                      className="px-2 py-0.5 text-[11px] rounded bg-slate-800 hover:bg-amber-500 hover:text-slate-950 text-slate-300 transition-colors"
                      title={
                        isFr
                          ? 'Utiliser comme dossier de mappage Navidrome'
                          : 'Use as Navidrome local root mapping'
                      }
                    >
                      {settings.navidrome.localRootMapping.toLowerCase() === root.toLowerCase()
                        ? isFr
                          ? 'Mappé ✓'
                          : 'Mapped ✓'
                        : isFr
                        ? 'Mapper Navidrome'
                        : 'Map Navidrome'}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleRemoveServerRoot(root)}
                      className="p-1 text-slate-400 hover:text-rose-400"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              ))
            )}
          </div>
        </div>

        {/* Workflow Pipeline: SSD -> Navidrome -> Essentia -> AudioMuse-AI -> Rekordbox -> CDJ */}
        <div className="bg-[#121620] border border-slate-800/80 rounded-xl p-5 flex flex-col gap-4">
          <div>
            <h2 className="text-lg font-semibold text-slate-100 flex items-center gap-2">
              <Link2 className="w-4 h-4 text-emerald-400" />
              <span>{isFr ? 'Pipeline DJ & Préférences' : 'DJ Workflow & Preferences'}</span>
            </h2>
            <p className="text-xs text-slate-400 mt-0.5 font-mono">
              SSD → Navidrome → Essentia.js → AudioMuse-AI → Rekordbox → CDJ Live
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {isFr ? 'Langue de l’interface' : 'Interface Language'}
              </label>
              <select
                value={settings.language}
                onChange={(e) =>
                  onUpdateSettings({ ...settings, language: e.target.value as 'fr' | 'en' })
                }
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100"
              >
                <option value="fr">Français</option>
                <option value="en">English</option>
              </select>
            </div>

            <div>
              <label className="block text-xs text-slate-300 mb-1">
                {isFr ? 'Compatibilité Rekordbox / CDJ' : 'Rekordbox / CDJ Compatibility'}
              </label>
              <select
                value={settings.rekordboxCompatibility}
                onChange={(e) =>
                  onUpdateSettings({
                    ...settings,
                    rekordboxCompatibility: e.target.value as AppSettings['rekordboxCompatibility'],
                  })
                }
                className="w-full px-3 py-2 text-xs rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100"
              >
                <option value="cdj-3000">CDJ-3000 / Rekordbox 6+ (ID3v2.4 UTF-8)</option>
                <option value="cdj-2000nxs2">CDJ-2000NXS2 (ID3v2.3)</option>
                <option value="standard">Standard Multi-Format</option>
              </select>
            </div>
          </div>

          <div>
            <label className="block text-xs text-slate-300 mb-1">
              AudioMuse-AI Endpoint (Optional Sonic Companion)
            </label>
            <input
              type="text"
              value={settings.audiomuseUrl}
              onChange={(e) => onUpdateSettings({ ...settings, audiomuseUrl: e.target.value })}
              placeholder="http://localhost:8000"
              className="w-full px-3 py-2 text-xs font-mono rounded-lg bg-[#0B0E14] border border-slate-800 text-slate-100 focus:outline-none focus:border-amber-500"
            />
          </div>
        </div>
      </section>
    </div>
  );
};
