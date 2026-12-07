import {
  type EngineEvent,
  IpcChannels,
  type SignInProgress,
  UsageIpcChannels,
  type UsageSnapshot,
} from "@ce/contracts";
import { contextBridge, ipcRenderer } from "electron";
import type { CeApi } from "../shared/ce-api";

declare const __CE_VERSION__: string;

// Only these wrappers cross the bridge; ipcRenderer itself and the IPC event object never do.
const api: CeApi = {
  version: __CE_VERSION__,
  startBuild: (request) => ipcRenderer.invoke(IpcChannels.startBuild, request),
  cancelBuild: (buildId) => ipcRenderer.invoke(IpcChannels.cancelBuild, { buildId }),
  studio: {
    answerRound: (request) => ipcRenderer.invoke(IpcChannels.answerRound, request),
    approveBrief: (request) => ipcRenderer.invoke(IpcChannels.approveBrief, request),
    crewControl: (request) => ipcRenderer.invoke(IpcChannels.crewControl, request),
    readProjectFile: (request) => ipcRenderer.invoke(IpcChannels.readProjectFile, request),
    listProjectFiles: (request) => ipcRenderer.invoke(IpcChannels.listProjectFiles, request),
    sendMessage: (request) => ipcRenderer.invoke(IpcChannels.sendMessage, request),
  },
  onEvent: (callback) => {
    const listener = (_event: unknown, payload: EngineEvent): void => callback(payload);
    ipcRenderer.on(IpcChannels.engineEvent, listener);
    return () => {
      ipcRenderer.removeListener(IpcChannels.engineEvent, listener);
    };
  },
  getDataset: (worldId) => ipcRenderer.invoke(IpcChannels.getDataset, { worldId }),
  getPassage: (request) => ipcRenderer.invoke(IpcChannels.getPassage, request),
  getSettings: () => ipcRenderer.invoke(IpcChannels.getSettings),
  setSettings: (settings) => ipcRenderer.invoke(IpcChannels.setSettings, settings),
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
  usage: {
    get: () => ipcRenderer.invoke(UsageIpcChannels.get),
    refresh: (request) => ipcRenderer.invoke(UsageIpcChannels.refresh, request),
    onChange: (callback) => {
      const listener = (_event: unknown, payload: UsageSnapshot): void => callback(payload);
      ipcRenderer.on(UsageIpcChannels.changed, listener);
      return () => {
        ipcRenderer.removeListener(UsageIpcChannels.changed, listener);
      };
    },
  },
};

contextBridge.exposeInMainWorld("ce", Object.freeze(api));
