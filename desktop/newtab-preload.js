"use strict";

const { contextBridge, ipcRenderer } = require("electron");

// The preload stays attached to the WebContents, so do not expose the bridge
// after this view navigates to a remote document. Main validates the exact
// top-level sender URL again for every IPC call.
const isInternalNewTab = window.location.protocol === "file:" && /\/newtab\.html$/i.test(window.location.pathname);
if (isInternalNewTab) {
  // Least-privilege bridge: no shop, password, history-clearing, transfer,
  // permission or arbitrary navigation API is exposed.
  contextBridge.exposeInMainWorld("neoNewTab", Object.freeze({
    getPreferences: () => ipcRenderer.invoke("preferences:get"),
    setPreferences: patch => ipcRenderer.invoke("preferences:set", patch),
    migratePreferences: patch => ipcRenderer.invoke("preferences:migrate", patch),
    buildSearchUrl: query => ipcRenderer.invoke("search:build-url", query),
    onPreferencesChanged: callback => {
      if (typeof callback !== "function") return () => {};
      const listener = (_event, state) => callback(state);
      ipcRenderer.on("preferences:changed", listener);
      return () => ipcRenderer.removeListener("preferences:changed", listener);
    }
  }));
}
