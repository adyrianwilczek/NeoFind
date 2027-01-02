(() => {
"use strict";
const $ = (id) => document.getElementById(id);
const settingsPanel = $("settingsPanel");
const originalSetSettingsTab = window.setSettingsTab;
if (typeof originalSetSettingsTab === "function") {
  window.setSettingsTab = function(tab) {
    originalSetSettingsTab(tab);
    $("settingsDownloads").classList.toggle("hidden", tab !== "downloads");
    $("settingsPasswords").classList.toggle("hidden", tab !== "passwords");
    if (tab === "downloads") renderDownloads();
    if (tab === "passwords") openPasswordManager();
  };
}
document.querySelectorAll(".settings-tab").forEach(button => button.addEventListener("click", () => {
  if (button.dataset.settingsTab === "downloads") renderDownloads();
  if (button.dataset.settingsTab === "passwords") openPasswordManager();
}));
window.neoBrowser.onOpenPasswordSettings(() => {
  settingsPanel.classList.remove("hidden"); window.neoSetModalOpen("settings", true); window.setSettingsTab("passwords");
});
function formatDate(value) { try { return value ? new Date(value).toLocaleString() : ""; } catch { return ""; } }
async function renderDownloads(provided) {
  const host = $("downloadsList"), summary = $("downloadsSummary");
  if (!host) return;
  let items = provided;
  if (!Array.isArray(items)) { try { items = await window.neoBrowser.getDownloadHistory(); } catch { items = []; } }
  host.replaceChildren(); summary.textContent = items.length ? items.length + " downloads" : "No downloads yet.";
  items.forEach(entry => {
    const row = document.createElement("div"); row.className = "download-row";
    const main = document.createElement("div"); main.className = "download-row-main";
    const name = document.createElement("strong"); name.textContent = entry.filename || "Download";
    const source = document.createElement("small"); source.textContent = "From: " + (entry.url || "Unknown website");
    const state = document.createElement("small"); state.textContent = (entry.state || "unknown") + " · " + formatDate(entry.finishedAt || entry.startedAt);
    main.append(name, source, state); row.append(main);
    const actions = document.createElement("div"); actions.className = "download-row-actions";
    if (entry.state === "completed") {
      const open = document.createElement("button"); open.className = "secondary-button"; open.textContent = "Open"; open.addEventListener("click", () => window.neoBrowser.openDownloadedFile(entry.id)); actions.append(open);
      const folder = document.createElement("button"); folder.className = "secondary-button"; folder.textContent = "Show in folder"; folder.addEventListener("click", () => window.neoBrowser.showDownloadedFile(entry.id)); actions.append(folder);
    }
    row.append(actions); host.append(row);
  });
}
$("clearDownloadHistory").addEventListener("click", async () => { await window.neoBrowser.clearDownloadHistory(); renderDownloads([]); });
window.neoBrowser.onDownloadsChanged(items => { if (!$("settingsDownloads").classList.contains("hidden")) renderDownloads(items); });
let activePin = "";
async function openPasswordManager() {
  $("passwordVaultList").replaceChildren(); $("passwordVaultList").classList.add("hidden"); activePin = "";
  let pinState;
  try { pinState = await window.neoBrowser.hasPasswordManagerPin(); }
  catch (error) { pinState = { ok: false, message: String(error && error.message || error) }; }
  if (!pinState || pinState.ok === false) {
    $("passwordVaultSetup").classList.add("hidden");
    $("passwordVaultUnlock").classList.add("hidden");
    $("passwordVaultStatus").textContent = pinState && pinState.message ? pinState.message : "Could not read Password Manager. No changes were made.";
    return;
  }
  const hasPin = typeof pinState === "boolean" ? pinState : pinState.hasPin === true;
  $("passwordVaultSetup").classList.toggle("hidden", hasPin);
  $("passwordVaultUnlock").classList.toggle("hidden", !hasPin);
  $("passwordVaultStatus").textContent = hasPin ? "Enter your separate Password Manager PIN." : "Create a separate 4–12 digit PIN. Do not use your Windows sign-in PIN.";
}
$("createPasswordVaultPin").addEventListener("click", async () => {
  const pin = $("passwordVaultPin").value;
  const result = await window.neoBrowser.setPasswordManagerPin(pin);
  $("passwordVaultStatus").textContent = result.message || (result.ok ? "Password Manager created." : "Could not create Password Manager.");
  if (result.ok) openPasswordManager();
});
$("unlockPasswordVault").addEventListener("click", async () => {
  const pin = $("passwordVaultUnlockPin").value;
  const result = await window.neoBrowser.getSavedPasswords(pin);
  const host = $("passwordVaultList"), status = $("passwordVaultStatus"); host.replaceChildren();
  if (!result.ok) { status.textContent = result.message || "Could not unlock Password Manager."; return; }
  activePin = pin; host.classList.remove("hidden"); status.textContent = result.entries.length + " saved login(s).";
  result.entries.forEach(entry => {
    const card = document.createElement("article"); card.className = "password-entry";
    const main = document.createElement("div"); main.className = "password-entry-main";
    const title = document.createElement("strong"); title.textContent = entry.title || entry.origin;
    const site = document.createElement("small"); site.textContent = entry.origin;
    const username = document.createElement("small"); username.textContent = "Username: " + (entry.username || "(not detected)");
    const password = document.createElement("small"); password.className = "password-reveal hidden"; password.textContent = "Password: " + entry.password;
    main.append(title, site, username, password);
    const actions = document.createElement("div"); actions.className = "password-entry-actions";
    const reveal = document.createElement("button"); reveal.className = "secondary-button"; reveal.textContent = "Show password";
    reveal.addEventListener("click", () => { const hidden = password.classList.toggle("hidden"); reveal.textContent = hidden ? "Show password" : "Hide password"; });
    const copy = document.createElement("button"); copy.className = "secondary-button"; copy.textContent = "Copy password";
    copy.addEventListener("click", async () => { const result = await window.neoBrowser.copySavedPassword(activePin, entry.id); status.textContent = result.ok ? "Password copied to clipboard." : (result.message || "Could not copy password."); });
    const open = document.createElement("button"); open.className = "secondary-button"; open.textContent = "Open website"; open.addEventListener("click", () => window.neoBrowser.openPasswordSite(entry.url || entry.origin));
    const remove = document.createElement("button"); remove.className = "secondary-button"; remove.textContent = "Delete";
    remove.addEventListener("click", async () => { const result = await window.neoBrowser.deleteSavedPassword(activePin, entry.id); if (result.ok) openPasswordManager(); else status.textContent = result.message || "Could not delete password."; });
    actions.append(reveal, copy, open, remove); card.append(main, actions); host.append(card);
  });
});
window.neoBrowser.onPasswordsChanged(() => { if (activePin && !$("settingsPasswords").classList.contains("hidden")) $("unlockPasswordVault").click(); });
let downloadedVersion = "";
let shownUpdateVersion = "";
let shownUpdateStatus = "";
let dismissedAvailableVersion = "";
let dismissedDownloadedVersion = "";
function hideUpdateModal() {
  $("updateReadyModal").classList.add("hidden");
  window.neoSetModalOpen("update-ready", false);
}
function showUpdateModal() {
  $("updateReadyModal").classList.remove("hidden");
  window.neoSetModalOpen("update-ready", true);
}
$("updateNotNow").addEventListener("click", () => {
  const version = shownUpdateVersion || downloadedVersion || "new version";
  if (shownUpdateStatus === "downloaded") dismissedDownloadedVersion = version;
  else dismissedAvailableVersion = version;
  hideUpdateModal();
});
$("updateNow").addEventListener("click", async () => {
  if (shownUpdateStatus !== "downloaded" || !downloadedVersion) {
    $("updateReadyMessage").textContent = "The update has not downloaded yet. Please wait for the download to finish.";
    return;
  }
  const button = $("updateNow");
  button.disabled = true;
  button.textContent = "Installing update...";
  try {
    const result = await window.neoBrowser.installUpdate();
    if (result && result.ok === false) {
      $("updateReadyMessage").textContent = result.message || "Could not install the downloaded update.";
      button.disabled = false;
      button.textContent = "Install update";
      showUpdateModal();
      return;
    }
    hideUpdateModal();
  } catch (error) {
    $("updateReadyMessage").textContent = "Could not install update: " + String(error.message || error);
    button.disabled = false;
    button.textContent = "Install update";
    showUpdateModal();
  }
});
/* Listen to state updates emitted by the existing updater listener. */
window.addEventListener("neo-updater-state", (event) => {
  const state = event.detail || {};
  if (!["available", "downloading", "downloaded"].includes(state.status)) return;
  if (state.status === "downloaded") {
    downloadedVersion = state.version || shownUpdateVersion || "new version";
    shownUpdateVersion = downloadedVersion;
  } else {
    shownUpdateVersion = state.version || shownUpdateVersion || downloadedVersion || "new version";
  }
  shownUpdateStatus = state.status;
  const dismissedVersion = state.status === "downloaded" ? dismissedDownloadedVersion : dismissedAvailableVersion;
  if (dismissedVersion === shownUpdateVersion) return;
  const downloaded = state.status === "downloaded";
  $("updateReadyTitle").textContent = downloaded ? "Update ready" : "Update available";
  $("updateReadyMessage").textContent = downloaded
    ? "Version " + shownUpdateVersion + " has downloaded and is ready to install."
    : state.status === "downloading"
      ? "Version " + shownUpdateVersion + " is downloading."
      : "Version " + shownUpdateVersion + " is available. The download starts automatically.";
  $("updateNow").disabled = !downloaded;
  $("updateNow").textContent = downloaded ? "Install update" : "Downloading...";
  showUpdateModal();
});
if (window.__neoLastUpdaterState) window.dispatchEvent(new CustomEvent("neo-updater-state",{detail:window.__neoLastUpdaterState}));
})();