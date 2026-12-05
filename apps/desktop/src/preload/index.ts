import { contextBridge } from "electron";

declare const __CE_VERSION__: string;

const api = Object.freeze({ version: __CE_VERSION__ });

contextBridge.exposeInMainWorld("ce", api);
