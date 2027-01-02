"use strict";

const WEB_DATA_TYPES = Object.freeze([
  "backgroundFetch",
  "cache",
  "cookies",
  "fileSystems",
  "indexedDB",
  "localStorage",
  "serviceWorkers",
  "webSQL"
]);

const fileDataClearingSessions = new WeakSet();

function setFileDataClearingEnabled(targetSession, enabled = true) {
  if (!targetSession || !["object", "function"].includes(typeof targetSession)) return false;
  if (enabled) fileDataClearingSessions.add(targetSession);
  else fileDataClearingSessions.delete(targetSession);
  return true;
}

function shouldClearFileData(targetSession) {
  return Boolean(targetSession && fileDataClearingSessions.has(targetSession));
}

function getClearWebsiteDataOptions(targetSession = null) {
  const options = { dataTypes: [...WEB_DATA_TYPES] };
  // Regular sessions keep app-owned ui.html/newtab.html preferences. Explicitly
  // marked private partitions also clear file:// data. Downloads are never included.
  if (!shouldClearFileData(targetSession)) options.excludeOrigins = ["file://"];
  return options;
}

async function clearWebsiteData(targetSession) {
  if (!targetSession || typeof targetSession.clearData !== "function") {
    throw new Error("Electron session.clearData is required for safe website-data clearing.");
  }
  await targetSession.clearData(getClearWebsiteDataOptions(targetSession));
}

module.exports = {
  getClearWebsiteDataOptions,
  setFileDataClearingEnabled,
  shouldClearFileData,
  clearWebsiteData
};
