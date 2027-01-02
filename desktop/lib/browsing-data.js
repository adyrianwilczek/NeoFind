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

function getClearWebsiteDataOptions() {
  return {
    dataTypes: [...WEB_DATA_TYPES],
    // file:// is used by ui.html/newtab.html for app-owned preferences.
    // Downloaded files are deliberately not included in dataTypes.
    excludeOrigins: ["file://"]
  };
}

async function clearWebsiteData(targetSession) {
  if (!targetSession || typeof targetSession.clearData !== "function") {
    throw new Error("Electron session.clearData is required for safe website-data clearing.");
  }
  await targetSession.clearData(getClearWebsiteDataOptions());
}

module.exports = {
  getClearWebsiteDataOptions,
  clearWebsiteData
};
