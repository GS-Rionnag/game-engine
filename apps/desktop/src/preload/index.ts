import { type EngineEvent, IpcChannels, type SignInProgress } from "@ce/contracts";
import { contextBridge, ipcRenderer } from "electron";
import type { CeApi } from "../shared/ce-api";

declare const __CE_VERSION__: string;

// Only these wrappers cross the bridge; ipcRenderer itself and the IPC event object never do.
const api: CeApi = {
  version: __CE_VERSION__,

  cancelBuild: (buildId) => ipcRenderer.invoke(IpcChannels.cancelBuild, { buildId }),
  submitAnswers: (buildId, answers) =>
    ipcRenderer.invoke(IpcChannels.submitAnswers, { buildId, answers }),
  onEvent: (callback) => {
    const listener = (_event: unknown, payload: EngineEvent): void => callback(payload);
    ipcRenderer.on(IpcChannels.engineEvent, listener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.engineEvent, listener);
    };
  },
  getWorld: (worldId) => ipcRenderer.invoke(IpcChannels.getWorld, { worldId }),
  getDataset: (worldId) => ipcRenderer.invoke(IpcChannels.getDataset, { worldId }),
  getPassage: (request) => ipcRenderer.invoke(IpcChannels.getPassage, request),
  getSettings: () => ipcRenderer.invoke(IpcChannels.getSettings),
  setSettings: (settings) => ipcRenderer.invoke(IpcChannels.setSettings, settings),
  listGames: () => ipcRenderer.invoke(IpcChannels.listGames),
  getGame: (worldId, gameId) => ipcRenderer.invoke(IpcChannels.getGame, { worldId, gameId }),
  getStatus: () => ipcRenderer.invoke(IpcChannels.getStatus),
  accounts: {
    list: () => ipcRenderer.invoke(IpcChannels.accountsList),
    upsert: (account) => ipcRenderer.invoke(IpcChannels.accountsUpsert, { account }),
    remove: (id, deleteManagedDir) =>
      ipcRenderer.invoke(IpcChannels.accountsRemove, { id, deleteManagedDir }),
    setDefault: (id) => ipcRenderer.invoke(IpcChannels.accountsSetDefault, { id }),
    status: (id) => ipcRenderer.invoke(IpcChannels.accountsStatus, { id }),
    signIn: (id, method) => ipcRenderer.invoke(IpcChannels.accountsSignIn, { id, method }),
    signInCancel: (id) => ipcRenderer.invoke(IpcChannels.accountsSignInCancel, { id }),
    signOut: (id) => ipcRenderer.invoke(IpcChannels.accountsSignOut, { id }),
    pickDir: () => ipcRenderer.invoke(IpcChannels.accountsPickDir),
    rescan: () => ipcRenderer.invoke(IpcChannels.accountsRescan),
    onSignInProgress: (callback) => {
      const listener = (_event: unknown, payload: SignInProgress): void => callback(payload);
      ipcRenderer.on(IpcChannels.accountsSignInProgress, listener);
      return () => {
        ipcRenderer.removeListener(IpcChannels.accountsSignInProgress, listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld("ce", Object.freeze(api));
