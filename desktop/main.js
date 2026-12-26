const { app, BrowserWindow, WebContentsView, ipcMain, dialog, shell, session, safeStorage, clipboard, Menu, Notification } = require("electron");
const crypto = require("node:crypto");
const { autoUpdater } = require("electron-updater");
const fs = require("node:fs/promises");
const fsSync = require("node:fs");
const path = require("node:path");
const tls = require("node:tls");
const { pathToFileURL } = require("node:url");
const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) app.quit();


/* NEOFIND_AD_BLOCKER_0127: always-on request filtering; intentionally no user toggle. */
const permanentBlockedHostRules = ["pornhub.com", "youporn.com", "redtube.com", "test.com"];
function isPermanentlyBlockedSite(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!/^https?:$/.test(url.protocol)) return false;
    const host = url.hostname.toLowerCase().replace(/\.$/, "");
    return permanentBlockedHostRules.some(domain => host === domain || host.endsWith("." + domain));
  } catch { return false; }
}
const adBlockHostRules = [
  /(^|\.)doubleclick\.net$/i, /(^|\.)googlesyndication\.com$/i,
  /(^|\.)googleadservices\.com$/i, /(^|\.)adservice\.google\.com$/i,
  /(^|\.)adnxs\.com$/i, /(^|\.)adsrvr\.org$/i,
  /(^|\.)adform\.net$/i, /(^|\.)taboola\.com$/i,
  /(^|\.)outbrain\.com$/i, /(^|\.)criteo\.com$/i,
  /(^|\.)casalemedia\.com$/i, /(^|\.)pubmatic\.com$/i,
  /(^|\.)rubiconproject\.com$/i, /(^|\.)openx\.net$/i,
  /(^|\.)scorecardresearch\.com$/i, /(^|\.)zedo\.com$/i,
  /(^|\.)adroll\.com$/i, /(^|\.)amazon-adsystem\.com$/i,
  /(^|\.)moatads\.com$/i, /(^|\.)adsafeprotected\.com$/i
];
const adBlockPathRules = /(?:\/pagead\/|\/ads\/(?:ads|banner|track)(?:\/|$)|\/adservice\/|\/adserver\/|\/banner-ads?(?:\/|$)|\/adsbygoogle(?:\/|$))/i;
const installedAdBlockSessions = new WeakSet();
let blockedAdRequestCount = 0;
const recentBlockedAdRequests = [];
function getAdBlockStats() {
  return {
    total: blockedAdRequestCount,
    recent: recentBlockedAdRequests.slice(0, 100)
  };
}
function isBlockedAdRequest(rawUrl) {
  try {
    const url = new URL(rawUrl);
    if (!/^https?:$/.test(url.protocol)) return false;
    if (isPermanentlyBlockedSite(rawUrl) || adBlockHostRules.some(rule => rule.test(url.hostname))) return true;
    return adBlockPathRules.test(url.pathname);
  } catch { return false; }
}
function installAlwaysOnAdBlocker(targetSession) {
  if (!targetSession || installedAdBlockSessions.has(targetSession)) return;
  installedAdBlockSessions.add(targetSession);
  targetSession.webRequest.onBeforeRequest({ urls: ["<all_urls>"] }, (details, callback) => {
    const blocked = isBlockedAdRequest(details.url);
    if (blocked) {
      blockedAdRequestCount += 1;
      let host = "";
      let pathname = "";
      try { const parsed = new URL(details.url); host = parsed.hostname; pathname = parsed.pathname; } catch {}
      const matchingTab = Array.from(tabs.values()).find(item => item.view && item.view.webContents && item.view.webContents.id === details.webContentsId);
      if (matchingTab) matchingTab.blockedAdCount = (matchingTab.blockedAdCount || 0) + 1;
      recentBlockedAdRequests.unshift({
        url: host + pathname,
        host,
        tabId: matchingTab ? matchingTab.id : null,
        time: Date.now()
      });
      if (recentBlockedAdRequests.length > 100) recentBlockedAdRequests.length = 100;
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send("adblock:state", getAdBlockStats());
        mainWindow.webContents.send("adblock:count", {
          total: blockedAdRequestCount,
          tabId: matchingTab ? matchingTab.id : null,
          tabCount: matchingTab ? matchingTab.blockedAdCount : 0
        });
      }
    }
    callback({ cancel: blocked });
  });
}
function inspectHttpsCertificate(hostname, port = 443) {
  return new Promise(resolve => {
    let settled = false;
    const finish = result => { if (settled) return; settled = true; try { socket.destroy(); } catch {} resolve(result); };
    let socket;
    const timer = setTimeout(() => finish({ status: "unknown", message: "Certificate check timed out." }), 5000);
    try {
      socket = tls.connect({ host: hostname, port, servername: hostname, rejectUnauthorized: false, timeout: 5000 });
      socket.once("secureConnect", () => {
        clearTimeout(timer);
        const cert = socket.getPeerCertificate();
        const now = Date.now();
        const from = cert && cert.valid_from ? Date.parse(cert.valid_from) : NaN;
        const to = cert && cert.valid_to ? Date.parse(cert.valid_to) : NaN;
        const datesValid = Number.isFinite(from) && Number.isFinite(to) && now >= from && now <= to;
        const valid = socket.authorized === true && datesValid;
        finish({
          status: valid ? "valid" : "invalid",
          valid,
          authorized: socket.authorized === true,
          authorizationError: socket.authorizationError ? String(socket.authorizationError) : "",
          subject: cert && cert.subject ? String(cert.subject.CN || cert.subject.O || hostname) : hostname,
          issuer: cert && cert.issuer ? String(cert.issuer.O || cert.issuer.CN || "Unknown issuer") : "Unknown issuer",
          validFrom: Number.isFinite(from) ? new Date(from).toISOString() : null,
          validTo: Number.isFinite(to) ? new Date(to).toISOString() : null
        });
      });
      socket.once("error", error => { clearTimeout(timer); finish({ status: "unknown", message: String(error.message || error) }); });
      socket.once("timeout", () => { clearTimeout(timer); finish({ status: "unknown", message: "Certificate check timed out." }); });
    } catch (error) {
      clearTimeout(timer);
      finish({ status: "unknown", message: String(error.message || error) });
    }
  });
}

const HOME_URL = "https://neofind.pl/?app=1";
let mainWindow;
let permissionCheckHandler = null;
let permissionRequestHandler = null;
let browserLanguage = "en";
// NeoFind Browser spell checker: use the interface language for page text suggestions.
function applySpellCheckerLanguage(targetSession) {
  const currentSession = targetSession || session.defaultSession;
  if (!currentSession) return;
  const languageCode = ({ pl: "pl-PL", en: "en-US", es: "es-ES" })[browserLanguage] || "en-US";
  try {
    if (typeof currentSession.setSpellCheckerEnabled === "function") currentSession.setSpellCheckerEnabled(true);
    if (typeof currentSession.setSpellCheckerLanguages === "function") currentSession.setSpellCheckerLanguages([languageCode]);
  } catch (error) {
    console.warn("NeoFind spell checker could not apply language:", error && error.message ? error.message : error);
  }
}

let nextTabId = 1;
let activeTabId = null;
function isHttpUrl(value) { return typeof value === "string" && (value.startsWith("http://") || value.startsWith("https://")); }
function isRestorableUrl(value) { return isHttpUrl(value) || (typeof value === "string" && value.startsWith("file://")) || value === "about:home" || value === "about:blank" || value === "about:newtab" || value === "about:announcements"; }
function normalizeExternalFileArgument(value) {
  if (typeof value !== "string" || !value.trim() || value.startsWith("-")) return null;
  const input = value.trim();
  try {
    if (/^file:/i.test(input)) {
      const parsed = new URL(input);
      if (parsed.protocol !== "file:") return null;
      const localPath = require("node:url").fileURLToPath(parsed);
      return fsSync.existsSync(localPath) ? pathToFileURL(localPath).href : null;
    }
    if (isHttpUrl(input) || /^[a-zA-Z][a-zA-Z\\d+.-]*:/.test(input)) return null;
    const localPath = path.resolve(input.replace(/^"|"$/g, ""));
    return fsSync.existsSync(localPath) && fsSync.statSync(localPath).isFile() ? pathToFileURL(localPath).href : null;
  } catch { return null; }
}
let pendingExternalUrl = process.argv.find(isHttpUrl) || null;
let pendingExternalFile = process.argv.map(normalizeExternalFileArgument).find(Boolean) || null;
const tabs = new Map();
let viewportBounds = { x: 0, y: 92, width: 1100, height: 650 };
let restoredSession = null;
let sessionSaveTimer = null;
const recentlyClosedTabs = [];
const downloadHistoryPath = path.join(app.getPath("userData"), "download-history.json");
const passwordVaultPath = path.join(app.getPath("userData"), "password-vault.json");
let pendingPasswordCandidate = null;
let passwordDialogOpen = false;

// NeoFind Send to other device (0.1.39).
const TRANSFER_FIREBASE_API_KEY = "AIzaSyCPqX1UsGZRuGQ2ATUzTqBh20LgrrCtXI0";
const TRANSFER_FIRESTORE_ROOT = "https://firestore.googleapis.com/v1/projects/neofind-f8213/databases/(default)/documents";
const transferIdentityPath = path.join(app.getPath("userData"), "device-identity.json");
let transferIdentityCache = null;
let transferIdentityPromise = null;
const transferAlphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const SYSTEM_DEVICE_CODE = "dv00-0000-0000-0000";
const systemNotificationSeen = new Set();
let systemNotificationPollInitialized = false;

function transferErrorMessage(error) {
  const message = String(error && error.message ? error.message : error);
  if (/OPERATION_NOT_ALLOWED|ADMIN_ONLY_OPERATION/i.test(message)) return "Anonymous sign-in is disabled. Enable Authentication → Sign-in method → Anonymous in Firebase.";
  if (/PERMISSION_DENIED|Missing or insufficient permissions/i.test(message)) return "Firebase rejected this request. Deploy the updated firestore.rules and check that Anonymous sign-in is enabled.";
  if (/API_KEY_INVALID|INVALID_API_KEY/i.test(message)) return "The Firebase API key was rejected.";
  return message.slice(0, 500);
}

async function transferFirebaseRequest(url, options = {}) {
  const response = await fetch(url, {
    method: options.method || "GET",
    headers: {
      ...(options.token ? { Authorization: "Bearer " + options.token } : {}),
      ...(options.body ? { "Content-Type": "application/json" } : {}),
      ...(options.headers || {})
    },
    ...(options.rawBody !== undefined ? { body: options.rawBody } : options.body ? { body: JSON.stringify(options.body) } : {})
  });
  const raw = await response.text();
  let data = {};
  try { data = raw ? JSON.parse(raw) : {}; } catch {}
  if (!response.ok) {
    const error = new Error(data && data.error && data.error.message ? data.error.message : "Firebase request failed (" + response.status + ").");
    error.status = response.status;
    throw error;
  }
  return data;
}

function readStoredTransferIdentity() {
  try {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable.");
    const stored = JSON.parse(fsSync.readFileSync(transferIdentityPath, "utf8"));
    if (!stored || typeof stored.encrypted !== "string") return null;
    const value = JSON.parse(safeStorage.decryptString(Buffer.from(stored.encrypted, "base64")));
    if (!value || typeof value.uid !== "string" || typeof value.refreshToken !== "string") return null;
    return value;
  } catch (error) {
    if (error && error.code === "ENOENT") return null;
    throw new Error("Could not unlock this device's saved identity: " + (error.message || error));
  }
}

function saveTransferIdentity(identity) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable. Device identity cannot be saved safely.");
  fsSync.mkdirSync(path.dirname(transferIdentityPath), { recursive: true });
  const encrypted = safeStorage.encryptString(JSON.stringify({
    uid: identity.uid,
    refreshToken: identity.refreshToken,
    deviceCode: identity.deviceCode || ""
  })).toString("base64");
  fsSync.writeFileSync(transferIdentityPath, JSON.stringify({ encrypted }), { mode: 0o600 });
}

async function getTransferAccessToken(identity) {
  if (identity.idToken && identity.expiresAt && identity.expiresAt > Date.now() + 60000) return identity.idToken;
  const body = new URLSearchParams({ grant_type: "refresh_token", refresh_token: identity.refreshToken }).toString();
  const refreshed = await transferFirebaseRequest(
    "https://securetoken.googleapis.com/v1/token?key=" + TRANSFER_FIREBASE_API_KEY,
    { method: "POST", headers: { "Content-Type": "application/x-www-form-urlencoded" }, rawBody: body }
  );
  identity.idToken = refreshed.id_token;
  identity.refreshToken = refreshed.refresh_token || identity.refreshToken;
  identity.expiresAt = Date.now() + Math.max(60, Number(refreshed.expires_in) || 3600) * 1000;
  saveTransferIdentity(identity);
  return identity.idToken;
}

function generateTransferDeviceCode() {
  let raw = "dv";
  for (let i = 0; i < 14; i++) raw += transferAlphabet[crypto.randomInt(0, transferAlphabet.length)];
  return raw.slice(0, 4) + "-" + raw.slice(4, 8) + "-" + raw.slice(8, 12) + "-" + raw.slice(12, 16);
}

async function ensureTransferIdentity() {
  if (transferIdentityCache && transferIdentityCache.deviceCode) {
    await getTransferAccessToken(transferIdentityCache);
    return transferIdentityCache;
  }
  if (transferIdentityPromise) return transferIdentityPromise;
  transferIdentityPromise = (async () => {
    if (!safeStorage.isEncryptionAvailable()) throw new Error("Windows secure storage is unavailable. Device identity cannot be saved safely.");
    let identity = transferIdentityCache || readStoredTransferIdentity();
    if (!identity) {
      const signup = await transferFirebaseRequest(
        "https://identitytoolkit.googleapis.com/v1/accounts:signUp?key=" + TRANSFER_FIREBASE_API_KEY,
        { method: "POST", body: { returnSecureToken: true } }
      );
      identity = {
        uid: signup.localId,
        refreshToken: signup.refreshToken,
        deviceCode: "",
        idToken: signup.idToken,
        expiresAt: Date.now() + Math.max(60, Number(signup.expiresIn) || 3600) * 1000
      };
      saveTransferIdentity(identity);
    } else {
      await getTransferAccessToken(identity);
    }

    if (!identity.deviceCode) {
      const token = await getTransferAccessToken(identity);
      let registered = false;
      for (let attempt = 0; attempt < 30; attempt++) {
        const candidate = generateTransferDeviceCode();
        try {
          await transferFirebaseRequest(
            TRANSFER_FIRESTORE_ROOT + "/browserDevices?documentId=" + encodeURIComponent(candidate),
            {
              method: "POST",
              token,
              body: { fields: {
                uid: { stringValue: identity.uid },
                createdAt: { timestampValue: new Date().toISOString() }
              } }
            }
          );
          identity.deviceCode = candidate;
          saveTransferIdentity(identity);
          registered = true;
          break;
        } catch (error) {
          if (error.status === 409 || /ALREADY_EXISTS|already exists/i.test(error.message)) continue;
          throw error;
        }
      }
      if (!registered) throw new Error("Could not reserve a unique device code. Please try again.");
    }
    transferIdentityCache = identity;
    return identity;
  })();
  try { return await transferIdentityPromise; }
  finally { transferIdentityPromise = null; }
}

function firestoreFieldsToObject(fields = {}) {
  const result = {};
  for (const [key, value] of Object.entries(fields)) {
    if (Object.prototype.hasOwnProperty.call(value, "stringValue")) result[key] = value.stringValue;
    else if (Object.prototype.hasOwnProperty.call(value, "timestampValue")) result[key] = value.timestampValue;
    else if (Object.prototype.hasOwnProperty.call(value, "integerValue")) result[key] = Number(value.integerValue);
    else if (Object.prototype.hasOwnProperty.call(value, "booleanValue")) result[key] = value.booleanValue;
  }
  return result;
}

async function getTransferInbox(pageSize = 50) {
  const identity = await ensureTransferIdentity();
  const token = await getTransferAccessToken(identity);
  const ownUrl = TRANSFER_FIRESTORE_ROOT + "/browserDevices/" + encodeURIComponent(identity.deviceCode) + "/inbox?pageSize=" + pageSize + "&orderBy=createdAt%20desc";
  const systemUrl = TRANSFER_FIRESTORE_ROOT + "/browserDevices/" + encodeURIComponent(SYSTEM_DEVICE_CODE) + "/inbox?pageSize=" + pageSize + "&orderBy=createdAt%20desc";
  const [ownResult, systemResult] = await Promise.all([
    transferFirebaseRequest(ownUrl, { token }),
    transferFirebaseRequest(systemUrl, { token })
  ]);
  const ownMessages = (ownResult.documents || []).map(document => {const message={id:String(document.name||"").split("/").pop(),...firestoreFieldsToObject(document.fields||{})};if(message.kind==="system")message.isSystem=true;return message;});
  const systemMessages = (systemResult.documents || []).map(document => ({
    id: String(document.name || "").split("/").pop(),
    ...firestoreFieldsToObject(document.fields || {}),
    kind: "system",
    isSystem: true,
    fromCode: SYSTEM_DEVICE_CODE
  }));
  const messages = ownMessages.concat(systemMessages);
  messages.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
  return { ok: true, deviceCode: identity.deviceCode, messages };
}

async function pollSystemNotifications() {
  try {
    const inbox = await getTransferInbox(10);
    if (!inbox.ok) return;
    const incoming = inbox.messages.filter(message => message.isSystem);
    if (!systemNotificationPollInitialized) {
      incoming.forEach(message => systemNotificationSeen.add(message.id));
      systemNotificationPollInitialized = true;
      return;
    }
    for (const message of incoming) {
      if (systemNotificationSeen.has(message.id)) continue;
      systemNotificationSeen.add(message.id);
      if (!Notification.isSupported()) continue;
      const notification = new Notification({
        title: "NeoFind · Verified",
        body: String(message.text || message.title || "New system notification").trim().slice(0, 240),
        icon: path.join(__dirname, "icon_round.png")
      });
      notification.on("click", () => {
        if (!mainWindow || mainWindow.isDestroyed()) return;
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
        mainWindow.webContents.send("announcements:open");
      });
      notification.show();
    }
  } catch (error) {
    console.warn("NeoFind system notification check failed:", error && error.message ? error.message : error);
  }
}

async function sendTransferToDevice(rawCode, rawPayload) {
  const code = String(rawCode || "").trim();
  if (!/^dv[A-Za-z0-9]{2}(?:-[A-Za-z0-9]{4}){3}$/.test(code)) return { ok: false, message: "Enter a valid device code, for example dvGR-8Hfv-h7Jk-Sfmw." };
  const allowedKinds = ["text", "link", "page", "image", "video", "audio"];
  const kind = allowedKinds.includes(rawPayload && rawPayload.kind) ? rawPayload.kind : "text";
  const text = String(rawPayload && rawPayload.text || "").slice(0, 20000);
  const url = String(rawPayload && rawPayload.url || "").slice(0, 2048);
  const title = String(rawPayload && rawPayload.title || "Shared from NeoFind Browser").slice(0, 200);
  if (!text && !url) return { ok: false, message: "There is nothing to send." };
  try {
    const identity = await ensureTransferIdentity();
    if (code === identity.deviceCode) return { ok: false, message: "This is already the current device." };
    const token = await getTransferAccessToken(identity);
    const recipient = await transferFirebaseRequest(TRANSFER_FIRESTORE_ROOT + "/browserDevices/" + encodeURIComponent(code), { token });
    const recipientUid = recipient.fields && recipient.fields.uid && recipient.fields.uid.stringValue;
    if (!recipientUid) return { ok: false, message: "This device code is not registered." };
    await transferFirebaseRequest(
      TRANSFER_FIRESTORE_ROOT + "/browserDevices/" + encodeURIComponent(code) + "/inbox?documentId=" + crypto.randomUUID(),
      {
        method: "POST",
        token,
        body: { fields: {
          fromUid: { stringValue: identity.uid },
          fromCode: { stringValue: identity.deviceCode },
          toUid: { stringValue: recipientUid },
          toCode: { stringValue: code },
          kind: { stringValue: kind },
          title: { stringValue: title },
          text: { stringValue: text },
          url: { stringValue: url },
          createdAt: { timestampValue: new Date().toISOString() }
        } }
      }
    );
    return { ok: true };
  } catch (error) {
    return { ok: false, message: transferErrorMessage(error) };
  }
}

async function renderAnnouncementsInTab(tab) {
  if (!tab || !tab.internalAnnouncements || !tab.view || tab.view.webContents.isDestroyed()) return;
  let result;
  try { result = await getTransferInbox(); }
  catch (error) { result = { ok: false, message: transferErrorMessage(error), messages: [] }; }
  const serialized = JSON.stringify(result).replace(/</g, "\\u003c");
  try { await tab.view.webContents.executeJavaScript("if (typeof window.renderNeoAnnouncements === 'function') window.renderNeoAnnouncements(" + serialized + ");"); } catch {}
}

async function refreshOpenAnnouncementTabs() {
  const open = Array.from(tabs.values()).filter(tab => tab.internalAnnouncements && tab.view && !tab.view.webContents.isDestroyed());
  if (!open.length) return;
  for (const tab of open) await renderAnnouncementsInTab(tab);
}

function readDownloadHistory() {
  try { const value = JSON.parse(fsSync.readFileSync(downloadHistoryPath, "utf8")); return Array.isArray(value) ? value : []; }
  catch { return []; }
}
function writeDownloadHistory(items) {
  try { fsSync.mkdirSync(path.dirname(downloadHistoryPath), { recursive: true }); fsSync.writeFileSync(downloadHistoryPath, JSON.stringify(items.slice(0, 1000), null, 2), "utf8"); return true; }
  catch (error) { console.error("Could not save download history:", error); return false; }
}
function sendDownloadHistory() { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("downloads:state", readDownloadHistory()); }
function readPasswordVault() { try { return JSON.parse(fsSync.readFileSync(passwordVaultPath, "utf8")); } catch { return null; } }
function writePasswordVault(vault) {
  try { fsSync.mkdirSync(path.dirname(passwordVaultPath), { recursive: true }); fsSync.writeFileSync(passwordVaultPath, JSON.stringify(vault, null, 2), { mode: 0o600 }); return true; }
  catch (error) { console.error("Could not save password vault:", error); return false; }
}
let passwordPinFailureCount = 0;
let passwordPinLockedUntil = 0;
function verifyVaultPin(pin, vault = readPasswordVault()) {
  if (Date.now() < passwordPinLockedUntil) return false;
  if (!vault || !vault.pinSalt || !vault.pinHash || typeof pin !== "string") return false;
  const actual = crypto.scryptSync(pin, vault.pinSalt, 32);
  const expected = Buffer.from(vault.pinHash, "hex");
  const valid = expected.length === actual.length && crypto.timingSafeEqual(actual, expected);
  if (valid) {
    passwordPinFailureCount = 0;
    passwordPinLockedUntil = 0;
    return true;
  }
  passwordPinFailureCount++;
  if (passwordPinFailureCount >= 5) {
    passwordPinLockedUntil = Date.now() + Math.min(15 * 60 * 1000, 60 * 1000 * (2 ** Math.floor((passwordPinFailureCount - 5) / 5)));
  }
  return false;
}
function getPasswordPinLockMessage() {
  const remaining = Math.max(0, passwordPinLockedUntil - Date.now());
  return remaining > 0
    ? "Too many incorrect PIN attempts. Try again in " + Math.ceil(remaining / 1000) + " seconds."
    : "Incorrect Password Manager PIN.";
}
function readVaultEntries(vault = readPasswordVault()) {
  if (!vault || !vault.encryptedEntries || !safeStorage.isEncryptionAvailable()) return [];
  try { return JSON.parse(safeStorage.decryptString(Buffer.from(vault.encryptedEntries, "base64"))); } catch { return []; }
}
function writeVaultEntries(entries, vault = readPasswordVault()) {
  if (!vault || !safeStorage.isEncryptionAvailable()) return false;
  try { vault.encryptedEntries = safeStorage.encryptString(JSON.stringify(entries)).toString("base64"); return writePasswordVault(vault); } catch { return false; }
}
function saveCredentialEntry(candidate) {
  const vault = readPasswordVault();
  if (!vault || !safeStorage.isEncryptionAvailable()) return false;
  const entries = readVaultEntries(vault);
  const origin = String(candidate.origin || "");
  const username = String(candidate.username || "");
  const existing = entries.findIndex(entry => entry.origin === origin && entry.username === username);
  const entry = { id: crypto.randomUUID(), origin, url: String(candidate.url || origin), title: String(candidate.title || origin), username, password: String(candidate.password || ""), savedAt: new Date().toISOString() };
  if (existing >= 0) { entry.id = entries[existing].id; entries[existing] = entry; } else entries.unshift(entry);
  return writeVaultEntries(entries, vault);
}
function sendPasswordVaultChanged() { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("passwords:changed"); }
function handleCredentialCandidate(candidate) {
  if (!candidate || typeof candidate.origin !== "string" || !/^https?:\/\//i.test(candidate.origin) || typeof candidate.password !== "string" || !candidate.password || typeof candidate.username !== "string" || !mainWindow || mainWindow.isDestroyed()) return;
  if (passwordDialogOpen) return;
  passwordDialogOpen = true;
  if (!readPasswordVault()) {
    pendingPasswordCandidate = candidate;
    dialog.showMessageBox(mainWindow, { type: "info", title: "Password Manager", message: "Set up Password Manager before saving this login.", detail: "Create a separate NeoFind Password Manager PIN in Settings. This is not your Windows PIN.", buttons: ["Open Password Manager", "Not now"], defaultId: 0, cancelId: 1 }).then(({ response }) => {
      if (response === 0 && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("passwords:open-settings");
      else pendingPasswordCandidate = null;
    }).catch(() => { pendingPasswordCandidate = null; }).finally(() => { passwordDialogOpen = false; });
    return;
  }
  dialog.showMessageBox(mainWindow, { type: "question", title: "Save password?", message: "Save login for " + candidate.origin + "?", detail: "Username: " + (candidate.username || "(not detected)") + "\nThe password will be encrypted in your local vault.", buttons: ["Don't save", "Save password"], defaultId: 1, cancelId: 0 }).then(({ response }) => {
    if (response === 1 && saveCredentialEntry(candidate)) sendPasswordVaultChanged();
  }).catch(() => {}).finally(() => { passwordDialogOpen = false; });
}
function installCredentialCapture(wc) {
  if (!wc || wc.isDestroyed()) return;
  wc.executeJavaScript(`(() => {
    if (window.__neoFindCredentialCaptureInstalled) return;
    window.__neoFindCredentialCaptureInstalled = true;
    document.addEventListener("submit", (event) => {
      const form = event.target;
      if (!(form instanceof HTMLFormElement)) return;
      const passwordInput = form.querySelector('input[type="password"]');
      if (!passwordInput || !passwordInput.value) return;
      const userInput = form.querySelector('input[autocomplete="username"], input[type="email"], input[name*="user" i], input[name*="email" i], input[name*="login" i], input[type="text"]');
      const candidate = { origin: location.origin, url: location.href, title: document.title, username: userInput ? userInput.value : "", password: passwordInput.value };
      console.info("__NEOFIND_PASSWORD_CANDIDATE__" + JSON.stringify(candidate));
    }, true);
  })()`).catch(() => {});
}

const blockedNotificationsPath = path.join(app.getPath("userData"), "blocked-notifications.json");
const permissionDecisionsPath = path.join(app.getPath("userData"), "permission-decisions.json");
function readPermissionDecisions() { try { const value = JSON.parse(fsSync.readFileSync(permissionDecisionsPath, "utf8")); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; } }
function savePermissionDecision(origin, permission, decision) {
  const decisions = readPermissionDecisions(); decisions[origin + "|" + permission] = decision;
  try { fsSync.mkdirSync(path.dirname(permissionDecisionsPath), { recursive: true }); fsSync.writeFileSync(permissionDecisionsPath, JSON.stringify(decisions, null, 2), "utf8"); return true; }
  catch (error) { console.error("Could not save website permission:", error); return false; }
}
function getPermissionDecision(origin, permission) { return readPermissionDecisions()[origin + "|" + permission] || null; }
function getRiskReason(rawUrl) {
  try {
    const url = new URL(rawUrl);
    const host = url.hostname.toLowerCase();
    if (url.username || url.password) return "credentials";
    if (host.startsWith("xn--") || host.split(".").some(part => part.startsWith("xn--"))) return "encoded-domain";
    if (url.protocol === "http:" && /^\d{1,3}(\.\d{1,3}){3}$/.test(host)) return "http-ip";
    const officialGoogle = host === "google.com" || host.endsWith(".google.com") || /(^|\.)google\.(co\.[a-z]{2}|[a-z]{2})$/.test(host);
    const lookalike = /(^|\.)(paypa[l1]|micros0ft|g[o0]{2}gle|app1e)\./i.test(host);
    if (lookalike && !(officialGoogle && /(^|\.)google\./i.test(host))) {
      if (/(^|\.)paypal\.com$/i.test(host) || /(^|\.)microsoft\.com$/i.test(host) || /(^|\.)apple\.com$/i.test(host)) return "";
      return "lookalike";
    }
  } catch {}
  return "";
}
function makePermanentBlockedPage(target) {
  const lang = ["en", "pl", "es"].includes(browserLanguage) ? browserLanguage : "en";
  const words = {
    en: { title: "This site is blocked", detail: "This website is permanently blocked by NeoFind Browser.", address: "Address:", eyebrow: "NEOFIND BROWSER · SITE BLOCKED" },
    pl: { title: "Ta strona jest zablokowana", detail: "Ta witryna jest na stałe zablokowana w NeoFind Browser.", address: "Adres:", eyebrow: "NEOFIND BROWSER · STRONA ZABLOKOWANA" },
    es: { title: "Este sitio está bloqueado", detail: "Este sitio web está bloqueado permanentemente en NeoFind Browser.", address: "Dirección:", eyebrow: "NEOFIND BROWSER · SITIO BLOQUEADO" }
  }[lang];
  const esc = value => String(value).replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
  const html = "<!doctype html><html lang='" + lang + "'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + words.title + "</title><style>body{margin:0;background:#09111f;color:#eaf2ff;font:16px system-ui;display:grid;place-items:center;min-height:100vh}.card{max-width:660px;margin:24px;padding:32px;border:1px solid #314765;border-radius:22px;background:#111e30;box-shadow:0 20px 70px #0008}h1{font-size:28px}p{line-height:1.6;color:#b9c9dd;overflow-wrap:anywhere}.badge{display:inline-block;padding:7px 10px;border-radius:8px;background:#55252d;color:#ffd9dd;font-size:12px;font-weight:700;letter-spacing:.04em}</style></head><body><main class='card'><span class='badge'>" + words.eyebrow + "</span><h1>" + words.title + "</h1><p>" + words.detail + "</p><p><b>" + words.address + "</b> " + esc(target) + "</p></main></body></html>";
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}
function makeBlockedPage(target, reason) {
  const lang = ["en", "pl", "es"].includes(browserLanguage) ? browserLanguage : "en";
  const words = {
    en: { title:"This site is blocked", credentials:"The address contains hidden login credentials.", encoded:"The domain uses encoded characters that can disguise its real name.", ip:"This page uses an unencrypted connection to a numeric IP address.", lookalike:"The domain resembles a well-known site but may be a look-alike.", generic:"NeoFind Browser could not verify this page.", detail:"NeoFind Browser cannot guarantee that this page is safe. Open it only if you trust its source.", address:"Address:", ok:"OK", open:"Open page !HIGH RISK!", eyebrow:"NEOFIND BROWSER · SAFETY CHECK" },
    pl: { title:"Ta strona jest zablokowana", credentials:"Adres zawiera ukryte dane logowania.", encoded:"Domena używa zakodowanych znaków, które mogą ukrywać jej prawdziwą nazwę.", ip:"Ta strona używa nieszyfrowanego połączenia z adresem IP.", lookalike:"Domena przypomina znaną stronę, ale może być jej podróbką.", generic:"NeoFind Browser nie może zweryfikować tej strony.", detail:"NeoFind Browser nie może zagwarantować bezpieczeństwa tej strony. Otwieraj ją tylko wtedy, gdy ufasz jej źródłu.", address:"Adres:", ok:"OK", open:"Otwórz stronę !WYSOKIE RYZYKO!", eyebrow:"NEOFIND BROWSER · KONTROLA BEZPIECZEŃSTWA" },
    es: { title:"Este sitio está bloqueado", credentials:"La dirección contiene credenciales de inicio de sesión ocultas.", encoded:"El dominio usa caracteres codificados que pueden ocultar su nombre real.", ip:"Esta página usa una conexión sin cifrar a una dirección IP.", lookalike:"El dominio se parece a un sitio conocido, pero podría ser una imitación.", generic:"NeoFind Browser no pudo verificar esta página.", detail:"NeoFind Browser no puede garantizar que esta página sea segura. Ábrela solo si confías en su origen.", address:"Dirección:", ok:"Aceptar", open:"Abrir página ¡ALTO RIESGO!", eyebrow:"NEOFIND BROWSER · COMPROBACIÓN DE SEGURIDAD" }
  }[lang];
  const esc = value => String(value).replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
  const targetText = esc(target);
  const reasonText = esc(words[reason] || words.generic);
  const targetScript = JSON.stringify(String(target)).replace(/</g, "\\u003c").replace(/>/g, "\\u003e");
  const html = "<!doctype html><html lang='" + lang + "'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + words.title + "</title><style>body{margin:0;background:#09111f;color:#eaf2ff;font:16px system-ui;display:grid;place-items:center;min-height:100vh}.card{max-width:660px;margin:24px;padding:32px;border:1px solid #314765;border-radius:22px;background:#111e30;box-shadow:0 20px 70px #0008}h1{font-size:28px}p{line-height:1.6;color:#b9c9dd;overflow-wrap:anywhere}.buttons{display:flex;gap:12px;flex-wrap:wrap;margin-top:24px}button{border:0;border-radius:10px;padding:12px 16px;font-weight:700;cursor:pointer;background:#273c55;color:white}.danger{background:#a92f39;color:white}</style></head><body><main class='card'><p>" + words.eyebrow + "</p><h1>" + words.title + "</h1><p>" + reasonText + "</p><p><b>" + words.address + "</b> " + targetText + "</p><p>" + words.detail + "</p><div class='buttons'><button onclick='history.back()'>" + words.ok + "</button><button class='danger' id='openRisk'>" + words.open + "</button></div></main><script>document.getElementById('openRisk').addEventListener('click',()=>{location.href=" + targetScript + "})</script></body></html>";
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}
function installPictureInPictureControls(wc) {
  if (!wc || wc.isDestroyed()) return;
  wc.executeJavaScript(`(() => {
    if (window.__neoFindPiPInstalled) return;
    window.__neoFindPiPInstalled = true;

    const style = document.createElement("style");
    style.id = "neofind-pip-style";
    style.textContent = \`
      #neofind-pip-control {
        position: fixed;
        z-index: 2147483647;
        display: none;
        align-items: center;
        gap: 7px;
        padding: 8px 11px;
        border: 1px solid rgba(255,255,255,.22);
        border-radius: 9px;
        color: #f5fbff;
        background: linear-gradient(110deg, rgba(8,125,186,.97), rgba(86,82,200,.97));
        box-shadow: 0 5px 22px rgba(0,0,0,.38);
        font: 700 12px/1.1 Inter, "Segoe UI", Arial, sans-serif;
        cursor: pointer;
        pointer-events: auto;
        user-select: none;
      }
      #neofind-pip-control:hover { filter: brightness(1.15); transform: translateY(-1px); }
      #neofind-pip-control svg { width: 16px; height: 16px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    \`;
    (document.head || document.documentElement).appendChild(style);

    const button = document.createElement("button");
    button.id = "neofind-pip-control";
    button.type = "button";
    button.setAttribute("aria-label", "Open video in Picture-in-Picture");
    button.innerHTML = '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/><path d="M13 12h6v5h-6z"/></svg><span>PiP</span>';
    (document.body || document.documentElement).appendChild(button);

    let activeVideo = null;
    let hideTimer = null;
    const attachedVideos = new WeakSet();

    const hideButton = () => {
      button.style.display = "none";
      activeVideo = null;
    };

    const positionButton = video => {
      if (!video || !video.isConnected || document.pictureInPictureElement) {
        hideButton();
        return;
      }
      const rect = video.getBoundingClientRect();
      if (rect.width < 120 || rect.height < 70 || rect.bottom < 0 || rect.right < 0 || rect.top > innerHeight || rect.left > innerWidth) {
        hideButton();
        return;
      }
      activeVideo = video;
      button.style.display = "inline-flex";
      button.style.top = Math.max(6, Math.min(innerHeight - 44, rect.top + 10)) + "px";
      button.style.left = Math.max(6, Math.min(innerWidth - 82, rect.right - 76)) + "px";
    };

    const showFor = video => {
      if (hideTimer) clearTimeout(hideTimer);
      positionButton(video);
    };

    const attachVideo = video => {
      if (!(video instanceof HTMLVideoElement) || attachedVideos.has(video)) return;
      attachedVideos.add(video);
      video.addEventListener("pointerenter", () => showFor(video), { passive: true });
      video.addEventListener("pointermove", () => showFor(video), { passive: true });
      video.addEventListener("pointerleave", () => {
        if (hideTimer) clearTimeout(hideTimer);
        hideTimer = setTimeout(() => {
          if (!button.matches(":hover")) hideButton();
        }, 850);
      }, { passive: true });
      video.addEventListener("play", () => {
        if (video.matches(":hover")) showFor(video);
      });
    };

    button.addEventListener("pointerenter", () => {
      if (hideTimer) clearTimeout(hideTimer);
    });
    button.addEventListener("pointerleave", () => {
      if (hideTimer) clearTimeout(hideTimer);
      hideTimer = setTimeout(hideButton, 500);
    });
    button.addEventListener("click", async event => {
      event.preventDefault();
      event.stopPropagation();
      const video = activeVideo;
      if (!video || !video.isConnected) {
        hideButton();
        return;
      }
      try {
        if (document.pictureInPictureElement === video) {
          await document.exitPictureInPicture();
        } else if (document.pictureInPictureEnabled && typeof video.requestPictureInPicture === "function") {
          await video.requestPictureInPicture();
        } else {
          button.querySelector("span").textContent = "PiP unavailable";
          setTimeout(() => { button.querySelector("span").textContent = "PiP"; }, 1600);
        }
      } catch (error) {
        button.querySelector("span").textContent = "Unavailable";
        setTimeout(() => { button.querySelector("span").textContent = "PiP"; }, 1600);
      }
    });

    document.addEventListener("enterpictureinpicture", () => { button.style.display = "none"; }, true);
    document.addEventListener("leavepictureinpicture", () => {
      if (activeVideo && activeVideo.matches(":hover")) showFor(activeVideo);
      else hideButton();
    }, true);
    window.addEventListener("scroll", () => {
      if (activeVideo) positionButton(activeVideo);
    }, true);
    window.addEventListener("resize", () => {
      if (activeVideo) positionButton(activeVideo);
    });

    document.querySelectorAll("video").forEach(attachVideo);
    const observer = new MutationObserver(records => {
      for (const record of records) {
        for (const node of record.addedNodes) {
          if (node.nodeType !== 1) continue;
          if (node.matches && node.matches("video")) attachVideo(node);
          if (node.querySelectorAll) node.querySelectorAll("video").forEach(attachVideo);
        }
      }
    });
    observer.observe(document.documentElement, { childList: true, subtree: true });
  })()`).catch(() => {});
}

function loadAddressInTab(tab, address) {
  const targetUrl = normalizeAddress(address);
  if (isPermanentlyBlockedSite(targetUrl)) {
    tab.pendingRiskUrl = targetUrl; tab.errorUrl = null; tab.title = "Page blocked by NeoFind"; tab.url = targetUrl;
    return tab.view.webContents.loadURL(makePermanentBlockedPage(targetUrl));
  }
  return loadAddressInTabAfterBlockCheck(tab, targetUrl);
}
function loadAddressInTabAfterBlockCheck(tab, targetUrl) {
  if (targetUrl.startsWith("https://ulululu.neofind.local/")) {
    let query = "";
    try { query = new URL(targetUrl).searchParams.get("q") || ""; } catch {}
    const safeQuery = query.replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
    const fakeHtml = "<!doctype html><html lang='en'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>ulululu Search</title><style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#111827;color:#f9fafb;font:16px system-ui}.card{max-width:620px;margin:24px;padding:32px;border:1px solid #ffcf5a66;border-radius:20px;background:#1f2937;box-shadow:0 20px 70px #0006}h1{color:#ffcf5a}p{line-height:1.6}.query{padding:10px 12px;border-radius:9px;background:#111827;overflow-wrap:anywhere}</style></head><body><main class='card'><h1>ulululu Search</h1><p>Search query:</p><div class='query'>" + safeQuery + "</div><p>this is fake search engine soo</p></main></body></html>";
    tab.pendingRiskUrl = null; tab.errorUrl = null; tab.url = targetUrl; tab.title = "ulululu Search";
    return tab.view.webContents.loadURL("data:text/html;charset=utf-8," + encodeURIComponent(fakeHtml));
  }
  if (isHttpUrl(targetUrl)) {
    const reason = getRiskReason(targetUrl);
    if (reason) {
      tab.pendingRiskUrl = targetUrl; tab.errorUrl = null; tab.title = "Page blocked by NeoFind"; tab.url = targetUrl;
      return tab.view.webContents.loadURL(makeBlockedPage(targetUrl, reason));
    }
  }
  tab.pendingRiskUrl = null; tab.errorUrl = null;
  tab.internalAnnouncements = targetUrl === "about:announcements";
  if (tab.customNewTab) return tab.view.webContents.loadFile(path.join(__dirname, "newtab.html"));
  if (tab.internalAnnouncements) return tab.view.webContents.loadFile(path.join(__dirname, "newtab.html"), { query: { view: "announcements" } });
  return tab.view.webContents.loadURL(targetUrl);
}
function makeNavigationErrorPage(target) {
  const lang = ["en", "pl", "es"].includes(browserLanguage) ? browserLanguage : "en";
  const words = {
    en: { title:"NeoFind: page not found", heading:"NeoFind can't find that page", intro:"Check whether there is a typo in", suffix:".", detail:"Check the address spelling and your internet connection, or try again.", back:"Go back" },
    pl: { title:"NeoFind: nie znaleziono strony", heading:"Neo nie może odnaleźć strony", intro:"Sprawdź, czy w adresie", suffix:" nie ma błędu.", detail:"Sprawdź pisownię adresu i połączenie z internetem albo spróbuj ponownie.", back:"Wstecz" },
    es: { title:"NeoFind: página no encontrada", heading:"NeoFind no encuentra esta página", intro:"Comprueba si hay un error en", suffix:".", detail:"Comprueba la dirección y tu conexión a internet, o inténtalo de nuevo.", back:"Volver" }
  }[lang];
  const safeTarget = String(target).replace(/[&<>"]/g, c => ({ "&":"&amp;", "<":"&lt;", ">":"&gt;", '"':"&quot;" }[c]));
  const html = "<!doctype html><html lang='" + lang + "'><head><meta charset='utf-8'><meta name='viewport' content='width=device-width,initial-scale=1'><title>" + words.title + "</title><style>body{margin:0;background:#09111f;color:#eaf2ff;font:16px system-ui;display:grid;place-items:center;min-height:100vh}.card{max-width:680px;margin:24px;padding:32px;border:1px solid #314765;border-radius:22px;background:#111e30}h1{font-size:28px}p{line-height:1.6;color:#b9c9dd;overflow-wrap:anywhere}button{border:0;border-radius:10px;padding:12px 16px;font-weight:700;background:#273c55;color:white;cursor:pointer}</style></head><body><main class='card'><p>NEOFIND BROWSER</p><h1>" + words.heading + "</h1><p>" + words.intro + " <b>" + safeTarget + "</b>" + words.suffix + "</p><p>" + words.detail + "</p><button onclick='history.back()'>" + words.back + "</button></main></body></html>";
  return "data:text/html;charset=utf-8," + encodeURIComponent(html);
}
function getBlockedNotificationOrigins() {
  try { const data = JSON.parse(fsSync.readFileSync(blockedNotificationsPath, "utf8")); return Array.isArray(data) ? Array.from(new Set(data.filter(value => typeof value === "string"))) : []; }
  catch { return []; }
}
function saveBlockedNotificationOrigins(origins) {
  try { fsSync.writeFileSync(blockedNotificationsPath, JSON.stringify(Array.from(new Set(origins)), null, 2), "utf8"); return true; }
  catch (error) { console.error("Could not save blocked notification sites:", error); return false; }
}

function getSessionSnapshot() {
  const orderedTabs = Array.from(tabs.values());
  const savedTabs = [];
  let activeIndex = 0;
  orderedTabs.forEach((tab, index) => {
    if (tab.isPrivate) return;
    let currentUrl = tab.internalAnnouncements ? "about:announcements" : tab.customNewTab ? "about:newtab" : tab.isHomeTab ? (tab.homePage ? "about:home" : "about:blank") : (tab.url || HOME_URL);
    let currentTitle = tab.internalAnnouncements ? "Announcements" : (tab.title || "New Tab");
    try {
      if (tab.view && tab.view.webContents && !tab.view.webContents.isDestroyed()) {
        if (!tab.isHomeTab && !tab.customNewTab && !tab.internalAnnouncements) currentUrl = tab.view.webContents.getURL() || currentUrl;
        currentTitle = tab.isHomeTab ? "New Tab" : (tab.view.webContents.getTitle() || currentTitle);
      }
    } catch (error) {
      // Use the last URL/title recorded by navigation events if the view is closing.
    }
    if (isRestorableUrl(currentUrl)) {
      if (tab.id === activeTabId) activeIndex = savedTabs.length;
      savedTabs.push({ url: currentUrl, title: currentTitle, isHomeTab: tab.isHomeTab === true, pinned: tab.pinned === true });
    }
  });
  return { tabs: savedTabs, activeIndex };
}

function sessionFilePath() {
  return path.join(app.getPath("userData"), "browser-session.json");
}

function saveSessionSync() {
  try {
    const file = sessionFilePath();
    fsSync.mkdirSync(path.dirname(file), { recursive: true });
    const tempFile = file + ".tmp";
    fsSync.writeFileSync(tempFile, JSON.stringify(getSessionSnapshot(), null, 2), "utf8");
    fsSync.renameSync(tempFile, file);
  } catch (error) {
    console.error("Could not synchronously save NeoFind Browser session:", error);
  }
}

function queueSessionSave() {
  if (sessionSaveTimer) clearTimeout(sessionSaveTimer);
  sessionSaveTimer = setTimeout(() => {
    sessionSaveTimer = null;
    saveSessionSync();
  }, 200);
}

async function loadSavedSession() {
  try {
    const file = sessionFilePath();
    const data = JSON.parse(await fs.readFile(file, "utf8"));
    if (data && Array.isArray(data.tabs)) {
      restoredSession = {
        tabs: data.tabs.filter((tab) => tab && isRestorableUrl(tab.url)).slice(0, 100),
        activeIndex: Number.isInteger(data.activeIndex) ? data.activeIndex : 0
      };
    }
  } catch {
    restoredSession = null;
  }
}

function restoreSessionOrHome() {
  const saved = restoredSession;
  restoredSession = null;
  if (saved && saved.tabs.length) {
    const activeIndex = Math.max(0, Math.min(saved.activeIndex, saved.tabs.length - 1));
    saved.tabs.forEach((tab, index) => openTab(tab.url || (tab.isHomeTab ? "about:home" : HOME_URL), index === activeIndex, { pinned: tab.pinned === true }));
    return;
  }
  openTab(HOME_URL, true);
}

function normalizeAddress(input) {
  const value = String(input || "").trim();
  if (/^ulululu:\/\//i.test(value)) { try { const u = new URL(value); return "https://ulululu.neofind.local/?q=" + encodeURIComponent(u.searchParams.get("q") || ""); } catch {} }
  if (/^about:announcements$/i.test(value)) return "about:announcements";
  if (!value || /^about:(blank|home)$/i.test(value)) return "about:blank";
  if (/^(profile|link)$/i.test(value)) return HOME_URL + "&p=profile";
  if (/^file:/i.test(value)) { try { const url = new URL(value); if (url.protocol === "file:") return url.href; } catch {} }
  if (/^(?:[a-zA-Z]:[\\/]|\\\\)/.test(value) || /^\.\.?[\\/]/.test(value)) {
    try { return pathToFileURL(path.resolve(value)).href; } catch {}
  }
  if (/^[a-zA-Z][a-zA-Z\d+.-]*:/.test(value)) {
    try {
      const url = new URL(value);
      if (url.protocol === "http:" || url.protocol === "https:") return url.href;
      if (url.protocol === "file:") return url.href;
    } catch {}
    return "https://www.google.com/search?q=" + encodeURIComponent(value);
  }

  if (value.includes(" ") || !value.includes(".")) {
    return "https://www.google.com/search?q=" + encodeURIComponent(value);
  }
  return "https://" + value;
}

function sendState() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const list = Array.from(tabs.values()).map((tab) => ({
    id: tab.id,
    title: tab.title || "New Tab",
    url: tab.url || "",
    isHomeTab: tab.isHomeTab === true,
    isPrivate: tab.isPrivate === true,
    pinned: tab.pinned === true,
    blockedAdCount: tab.blockedAdCount || 0,
    loading: tab.loading,
    canGoBack: tab.view.webContents.navigationHistory.canGoBack(),
    canGoForward: tab.view.webContents.navigationHistory.canGoForward()
  }));
  mainWindow.webContents.send("tabs:state", { tabs: list, activeTabId });
}

function updateActiveBounds() {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const active = tabs.get(activeTabId);
  if (!active) return;
  const size = mainWindow.getContentBounds();
  active.view.setBounds({
    x: Math.max(0, Math.round(viewportBounds.x)),
    y: Math.max(0, Math.round(viewportBounds.y)),
    width: Math.max(1, Math.min(Math.round(viewportBounds.width), size.width)),
    height: Math.max(1, Math.min(Math.round(viewportBounds.height), size.height))
  });
}

function showActiveTab() {
  if (!mainWindow) return;
  for (const tab of tabs.values()) {
    try { mainWindow.contentView.removeChildView(tab.view); } catch {}
  }
  const tab = tabs.get(activeTabId);
  if (tab) {
    mainWindow.contentView.addChildView(tab.view);
    updateActiveBounds();
  }
  sendState();
}

function getTransferPayloadFromContext(params, pageUrl, pageTitle) {
  const selectedText = String(params.selectionText || "").trim();
  const sourceUrl = isHttpUrl(pageUrl) ? pageUrl : "";
  const mediaKind = ["image", "video", "audio"].includes(params.mediaType) ? params.mediaType : "";
  if (mediaKind && isHttpUrl(params.srcURL || "")) return { kind: mediaKind, title: pageTitle || mediaKind, text: "", url: params.srcURL, sourceUrl };
  if (isHttpUrl(params.linkURL || "")) return { kind: "link", title: String(params.linkText || params.linkURL).slice(0, 200), text: String(params.linkText || params.linkURL).slice(0, 20000), url: params.linkURL, sourceUrl };
  if (selectedText) return { kind: "text", title: "Selected text", text: selectedText.slice(0, 20000), url: sourceUrl, sourceUrl };
  if (sourceUrl) return { kind: "page", title: pageTitle || "Shared page", text: sourceUrl, url: sourceUrl, sourceUrl };
  return { kind: "text", title: "Shared text", text: "", url: "", sourceUrl: "" };
}

function requestSendToDevice(payload) {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  mainWindow.webContents.send("transfer:compose", payload);
}

function openTab(address = HOME_URL, activate = true, options = {}) {
  const id = nextTabId++;
  const isPrivate = options.private === true;
  const view = new WebContentsView({
    webPreferences: {
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
      ...(isPrivate ? { partition: "neofind-private-" + id } : {})
    }
  });
  const internalAnnouncements = String(address || "").toLowerCase() === "about:announcements";
  const isHomeTab = /^about:(blank|home|newtab)$/i.test(String(address || ""));
  const homePage = options.homePage === true || String(address || "").toLowerCase() === "about:home";
  const customNewTab = String(address || "").toLowerCase() === "about:newtab";
  const tab = { id, view, title: internalAnnouncements ? "Announcements" : "New Tab", url: internalAnnouncements ? "about:announcements" : customNewTab ? "about:newtab" : isHomeTab ? (homePage ? "about:home" : "about:blank") : "", loading: true, isHomeTab, homePage, customNewTab, internalAnnouncements, isPrivate, pinned: options.pinned === true, blockedAdCount: 0 };
  tabs.set(id, tab);
  if (!isPrivate) setTimeout(() => { awardNativeXp("browser_daily_open"); }, 2800);
  const wc = view.webContents;
  installAlwaysOnAdBlocker(wc.session);
  if (isPrivate) {
    wc.session.setPermissionCheckHandler(permissionCheckHandler);
    wc.session.setPermissionRequestHandler(permissionRequestHandler);
  }
  // NEOFIND_011_KEYBOARD_SHORTCUTS: keep browser shortcuts active while a web page has focus.
  wc.on("before-input-event", (event, input) => {
    if (input.type !== "keyDown") return;
    const key = String(input.key || "").toLowerCase();
    const control = input.control || input.meta;
    if (key === "f12") {
      event.preventDefault();
      if (!wc.isDestroyed()) wc.openDevTools({ mode: "detach" });
    } else if (control && input.shift && key === "c") {
      event.preventDefault();
      const point = wc.__neoLastContextPoint || { x: 0, y: 0 };
      if (!wc.isDestroyed()) {
        wc.openDevTools({ mode: "detach" });
        setTimeout(() => { if (!wc.isDestroyed() && wc.isDevToolsOpened()) wc.inspectElement(point.x, point.y); }, 300);
      }
    } else if (control && key === "u") {
      event.preventDefault();
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browser:shortcut", "settings");
    } else if (control && key === "r") {
      event.preventDefault();
      activeContents()?.reload();
    } else if (control && key === "f5") {
      event.preventDefault();
      activeContents()?.reloadIgnoringCache();
    } else if (control && key === "w") {
      event.preventDefault();
      if (activeTabId !== null) closeTab(activeTabId);
    }
  });

  applySpellCheckerLanguage(wc.session);
  wc.on("context-menu", (_event, params) => {
    if (!mainWindow || mainWindow.isDestroyed() || wc.isDestroyed()) return;
    const point = { x: Number(params.x) || 0, y: Number(params.y) || 0 };
    wc.__neoLastContextPoint = point;
    const pageUrl = wc.getURL();
    const selectedText = String(params.selectionText || "").trim();
    const imageContext = params.mediaType === "image" || Boolean(params.srcURL);
    const items = [];
    const spellingWords = {
      pl: { heading: "Propozycje pisowni", none: "Brak podpowiedzi", add: "Dodaj do słownika" },
      en: { heading: "Spelling suggestions", none: "No suggestions", add: "Add to dictionary" },
      es: { heading: "Sugerencias ortográficas", none: "Sin sugerencias", add: "Añadir al diccionario" }
    }[browserLanguage] || { heading: "Spelling suggestions", none: "No suggestions", add: "Add to dictionary" };
    const misspelledWord = String(params.misspelledWord || "").trim();
    if (misspelledWord && params.isEditable) {
      const suggestions = Array.isArray(params.dictionarySuggestions) ? params.dictionarySuggestions.slice(0, 6) : [];
      items.push({ label: spellingWords.heading, enabled: false });
      if (suggestions.length) {
        for (const suggestion of suggestions) {
          items.push({ label: suggestion, click: () => { if (!wc.isDestroyed()) wc.replaceMisspelling(suggestion); } });
        }
      } else {
        items.push({ label: spellingWords.none, enabled: false });
      }
      items.push({ label: spellingWords.add, click: () => { try { wc.session.addWordToSpellCheckerDictionary(misspelledWord); } catch {} } });
      items.push({ type: "separator" });
    }
    if (imageContext) {
      items.push(
        { label: "Copy image", click: () => { try { wc.copyImageAt(point.x, point.y); } catch {} } },
        { label: "Copy image address", click: () => { if (params.srcURL) clipboard.writeText(params.srcURL); } }
      );
      if (params.linkURL) items.push({ label: "Copy link", click: () => clipboard.writeText(params.linkURL) });
      items.push({ label: "Save image", click: () => { if (params.srcURL && /^https?:\/\//i.test(params.srcURL)) wc.downloadURL(params.srcURL); } });
      items.push({ type: "separator" });
    }
    if (selectedText) {
      items.push(
        { label: "Copy", click: () => clipboard.writeText(selectedText) },
        { label: "Ask NeoAI", click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("context:ask-neoai", selectedText); } },
        { label: "Search", click: () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("context:search-selection", selectedText); } },
        { type: "separator" }
      );
    }
    items.push(
      { type: "separator" },
      { label: "Send to other device", click: () => requestSendToDevice(getTransferPayloadFromContext(params, pageUrl, wc.getTitle())) },
      { type: "separator" },
      { label: "Select all", click: () => { if (!wc.isDestroyed()) wc.selectAll(); } },
      { label: "Copy address", click: () => { if (pageUrl) clipboard.writeText(pageUrl); } },
      { label: "Inspect element", click: () => {
        if (wc.isDestroyed()) return;
        wc.openDevTools({ mode: "detach" });
        setTimeout(() => { if (!wc.isDestroyed() && wc.isDevToolsOpened()) wc.inspectElement(point.x, point.y); }, 300);
      } }
    );
    Menu.buildFromTemplate(items).popup({ window: mainWindow });
  });

  wc.setWindowOpenHandler(({ url }) => {
    // Firebase/Google sign-in relies on a real popup with its opener relationship.
    // Only allow HTTPS auth popups opened by the official NeoFind website.
    let openerHost = "";
    let target;
    try {
      openerHost = new URL(wc.getURL()).hostname.toLowerCase();
      target = new URL(url);
    } catch {}
    const trustedOpener = ["neofind.pl", "www.neofind.pl", "app.neofind.pl"].includes(openerHost);
    const targetHost = target ? target.hostname.toLowerCase() : "";
    const trustedAuthTarget = target && target.protocol === "https:" && (
      targetHost === "accounts.google.com" ||
      targetHost === "google.com" || targetHost.endsWith(".google.com") ||
      targetHost === "neofind-f8213.firebaseapp.com" ||
      targetHost.endsWith(".neofind-f8213.firebaseapp.com")
    );
    if (trustedOpener && trustedAuthTarget) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          autoHideMenuBar: true,
          webPreferences: {
            nodeIntegration: false,
            contextIsolation: true,
            sandbox: true,
            webSecurity: true
          }
        }
      };
    }
    if (isHttpUrl(url)) openTab(url, true);
    return { action: "deny" };
  });
  wc.on("will-redirect", (event, targetUrl) => {
    if (!isPermanentlyBlockedSite(targetUrl)) return;
    event.preventDefault();
    tab.pendingRiskUrl = targetUrl; tab.errorUrl = null; tab.title = "Page blocked by NeoFind"; tab.url = targetUrl;
    wc.loadURL(makePermanentBlockedPage(targetUrl)).catch(() => {});
  });
  wc.on("will-navigate", (event, targetUrl) => {
    if (!isHttpUrl(targetUrl)) return;
    if (isPermanentlyBlockedSite(targetUrl)) {
      event.preventDefault();
      tab.pendingRiskUrl = targetUrl; tab.errorUrl = null; tab.title = "Page blocked by NeoFind"; tab.url = targetUrl;
      wc.loadURL(makePermanentBlockedPage(targetUrl)).catch(() => {});
      return;
    }
    if (tab.pendingRiskUrl === targetUrl) { tab.pendingRiskUrl = null; return; }
    const reason = getRiskReason(targetUrl);
    if (!reason) return;
    event.preventDefault();
    tab.pendingRiskUrl = targetUrl;
    tab.title = "Page blocked by NeoFind";
    tab.url = targetUrl;
    wc.loadURL(makeBlockedPage(targetUrl, reason)).catch(() => {});
  });
  wc.on("did-fail-load", (event, errorCode, errorDescription, validatedURL, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !validatedURL || (!isHttpUrl(validatedURL) && !validatedURL.startsWith("file://"))) return;
    tab.loading = false;
    tab.errorUrl = validatedURL;
    tab.title = "NeoFind: page not found";
    tab.url = validatedURL;
    wc.loadURL(makeNavigationErrorPage(validatedURL)).catch(() => {});
  });
  wc.on("console-message", (event) => {
    const message = event.message;
    if (typeof message !== "string" || !message.startsWith("__NEOFIND_PASSWORD_CANDIDATE__")) return;
    try {
      const candidate = JSON.parse(message.slice("__NEOFIND_PASSWORD_CANDIDATE__".length));
      if (!candidate || event.frame !== wc.mainFrame || candidate.origin !== new URL(wc.mainFrame.url).origin) return;
      handleCredentialCandidate(candidate);
    } catch {}
  });
  wc.on("dom-ready", () => { installCredentialCapture(wc); installPictureInPictureControls(wc); });
  wc.on("did-finish-load", () => { if (tab.internalAnnouncements) renderAnnouncementsInTab(tab); });
  wc.on("page-title-updated", (_event, title) => {
    tab.title = tab.isHomeTab ? "New Tab" : (title || "New Tab");
    sendState();
  });
  wc.on("did-start-loading", () => {
    tab.loading = true;
    sendState();
  });
  wc.on("did-stop-loading", () => {
    tab.loading = false;
    if (tab.pendingRiskUrl || tab.errorUrl) {
      tab.url = tab.pendingRiskUrl || tab.errorUrl;
      tab.title = tab.pendingRiskUrl ? "Page blocked by NeoFind" : "NeoFind: page not found";
    } else if (tab.internalAnnouncements) {
      tab.url = "about:announcements";
      tab.title = "Announcements";
    } else {
      tab.url = tab.customNewTab ? "about:newtab" : tab.isHomeTab ? (tab.homePage ? "about:home" : "about:blank") : wc.getURL();
      tab.title = wc.getTitle() || tab.title || "New Tab";
      if (!tab.isHomeTab && !tab.customNewTab) tab.url = wc.getURL() || tab.url || HOME_URL;
    }
    sendState();
    saveSessionSync();
  });
  wc.on("did-navigate", (_event, url) => {
    if (url.startsWith("data:text/html") && (tab.pendingRiskUrl || tab.errorUrl)) { sendState(); return; }
    tab.pendingRiskUrl = null; tab.errorUrl = null;
    if (tab.internalAnnouncements && url.startsWith("file:")) { tab.url = "about:announcements"; tab.title = "Announcements"; }
    else if (tab.customNewTab && url.startsWith("file:")) { tab.isHomeTab = true; tab.url = "about:newtab"; tab.title = "New Tab"; }
    else {
      tab.customNewTab = false;
      if (tab.homePage && url === HOME_URL) { tab.isHomeTab = true; tab.url = "about:home"; }
      else { tab.isHomeTab = false; tab.homePage = false; tab.url = url; }
      if (!tab.isPrivate && (url.startsWith("http://") || url.startsWith("https://"))) {
        try { const host = new URL(url).hostname.toLowerCase(); awardNativeXp("browser_new_domain", "domain_" + new Date().toISOString().slice(0, 10) + "_" + host.replace(/[^a-z0-9_-]/g, "_").slice(0, 80)); } catch {}
      }
    }
    sendState();
    saveSessionSync();
  });
  wc.on("did-navigate-in-page", (_event, url) => {
    if (url.startsWith("data:text/html") && (tab.pendingRiskUrl || tab.errorUrl)) { sendState(); return; }
    tab.pendingRiskUrl = null; tab.errorUrl = null;
    if (tab.internalAnnouncements && url.startsWith("file:")) { tab.url = "about:announcements"; tab.title = "Announcements"; }
    else if (tab.customNewTab && url.startsWith("file:")) { tab.isHomeTab = true; tab.url = "about:newtab"; tab.title = "New Tab"; }
    else {
      tab.customNewTab = false;
      if (tab.homePage && url === HOME_URL) { tab.isHomeTab = true; tab.url = "about:home"; }
      else { tab.isHomeTab = false; tab.homePage = false; tab.url = url; }
    }
    sendState();
    saveSessionSync();
  });
  wc.on("render-process-gone", () => {
    tab.title = "Page crashed";
    tab.loading = false;
    sendState();
  });

  if (activate) {
    activeTabId = id;
    showActiveTab();
  } else {
    sendState();
  }

  const targetUrl = internalAnnouncements
    ? pathToFileURL(path.join(__dirname, "newtab.html")).href + "?view=announcements"
    : customNewTab ? "about:newtab" : homePage ? HOME_URL : (isHomeTab ? "about:blank" : normalizeAddress(address));
  loadAddressInTab(tab, targetUrl).catch(() => {
    if (tab.pendingRiskUrl || tab.errorUrl) return;
    tab.loading = false;
    tab.title = "Unable to load page";
    sendState();
  });
  return id;
}

function closeTab(id) {
  const tab = tabs.get(Number(id));
  if (!tab) return;
  if (!tab.isPrivate && tab.url && isRestorableUrl(tab.url)) {
    recentlyClosedTabs.unshift({ url: tab.isHomeTab ? (tab.homePage ? "about:home" : "about:blank") : tab.url, title: tab.title || "New Tab", isHomeTab: tab.isHomeTab === true, pinned: tab.pinned === true });
    if (recentlyClosedTabs.length > 10) recentlyClosedTabs.length = 10;
  }
  try { mainWindow.contentView.removeChildView(tab.view); } catch {}
  try { tab.view.webContents.close(); } catch {}
  tabs.delete(tab.id);
  if (tab.isPrivate) { try { tab.view.webContents.session.clearStorageData(); tab.view.webContents.session.clearCache(); } catch {} }
  saveSessionSync();

  if (activeTabId === tab.id) {
    const ids = Array.from(tabs.keys());
    activeTabId = ids.length ? ids[ids.length - 1] : null;
    if (activeTabId === null) {
      openTab(HOME_URL, true);
      return;
    }
    showActiveTab();
  } else {
    sendState();
  }
  queueSessionSave();
}

function activeContents() {
  return tabs.get(activeTabId)?.view.webContents;
}

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 760,
    minHeight: 520,
    title: "NeoFind Browser",
    icon: path.join(__dirname, "icon.ico"),
    backgroundColor: "#080d18",
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(__dirname, "preload.js"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true
    }
  });

  mainWindow.loadFile(path.join(__dirname, "ui.html"));
  mainWindow.webContents.on("will-navigate", (event) => event.preventDefault());
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isHttpUrl(url)) openTab(url, true);
    return { action: "deny" };
  });
  session.defaultSession.on("will-download", (_event, item) => {
    const sourceUrl = item.getURL();
    const originalName = item.getFilename() || "download";
    const downloadsDir = app.getPath("downloads");
    let targetPath = item.getSavePath();
    const executable = /\.(exe|msi|msix|appx|bat|cmd|com|scr|ps1|vbs|vbe|js|jse|wsf|hta|lnk|reg|jar)$/i.test(originalName);
    const safeType = /\.(png|jpe?g|gif|webp|avif|bmp|ico|pdf|txt|csv|md|json|zip|7z|rar|mp3|wav|ogg|flac|m4a|mp4|webm|mkv|mov|docx|xlsx|pptx|odt|ods|odp|nbt|schem|schematic|litematic|mcworld|mcpack|mcaddon|mrpack)$/i.test(originalName);
    if (!targetPath && !safeType) {
      const site = (() => { try { return new URL(sourceUrl).hostname; } catch { return "this site"; } })();
      item.setSaveDialogOptions({
        title: executable ? "Save program file?" : "Save this file?",
        defaultPath: path.join(downloadsDir, originalName),
        message: (executable ? "This file can run programs on your computer." : "NeoFind does not know this file type.") + " Save it only if you trust " + site + "."
      });
      targetPath = path.join(downloadsDir, originalName);
    } else if (!targetPath) {
      const parsed = path.parse(originalName);
      let candidatePath = path.join(downloadsDir, originalName);
      let suffix = 1;
      while (fsSync.existsSync(candidatePath)) candidatePath = path.join(downloadsDir, parsed.name + " (" + suffix++ + ")" + parsed.ext);
      targetPath = candidatePath;
      item.setSavePath(targetPath);
    }
    const entry = { id: crypto.randomUUID(), filename: path.basename(targetPath), url: sourceUrl, path: targetPath, startedAt: new Date().toISOString(), finishedAt: null, state: "downloading", receivedBytes: 0, totalBytes: item.getTotalBytes() };
    const history = readDownloadHistory(); history.unshift(entry); writeDownloadHistory(history); sendDownloadHistory();
    item.on("updated", (_updateEvent, state) => {
      const list = readDownloadHistory(); const current = list.find(row => row.id === entry.id);
      if (current) { current.state = state === "interrupted" ? "interrupted" : "downloading"; current.receivedBytes = item.getReceivedBytes(); current.totalBytes = item.getTotalBytes(); writeDownloadHistory(list); sendDownloadHistory(); }
    });
    item.once("done", (_doneEvent, state) => {
      const list = readDownloadHistory(); const current = list.find(row => row.id === entry.id);
      if (current) { current.state = state === "completed" ? "completed" : state === "cancelled" ? "cancelled" : "interrupted"; current.receivedBytes = item.getReceivedBytes(); current.totalBytes = item.getTotalBytes(); current.finishedAt = new Date().toISOString(); current.path = item.getSavePath() || current.path; current.filename = path.basename(current.path); writeDownloadHistory(list); sendDownloadHistory(); }
    });
  });
  const allowedPermissions = new Set(["notifications", "geolocation", "media", "clipboard-read", "midi", "fullscreen", "pointerLock"]);
  function permissionKeysForRequest(permission, details) {
    if (permission !== "media") return [permission];
    const mediaTypes = details && Array.isArray(details.mediaTypes) ? details.mediaTypes : [];
    const keys = [];
    if (mediaTypes.includes("video")) keys.push("camera");
    if (mediaTypes.includes("audio")) keys.push("microphone");
    return keys.length ? keys : ["camera", "microphone"];
  }
  permissionCheckHandler = (_webContents, permission, requestingOrigin, details) => {
    if (!allowedPermissions.has(permission)) return false;
    const origin = (() => { try { return new URL(requestingOrigin).origin; } catch { return ""; } })();
    if (!origin) return false;
    if (permission === "notifications" && getBlockedNotificationOrigins().includes(origin)) return false;
    const keys = permissionKeysForRequest(permission, details);
    return keys.every(key => getPermissionDecision(origin, key) === "allow");
  };
  permissionRequestHandler = (webContents, permission, callback, details) => {
    const origin = details && details.requestingUrl ? (() => { try { return new URL(details.requestingUrl).origin; } catch { return ""; } })() : "";
    if (!allowedPermissions.has(permission) || !origin || !mainWindow || mainWindow.isDestroyed()) { callback(false); return; }
    if (permission === "notifications" && getBlockedNotificationOrigins().includes(origin)) { callback(false); return; }
    const permissionKeys = permissionKeysForRequest(permission, details);
    const previous = permissionKeys.map(key => getPermissionDecision(origin, key));
    if (previous.every(value => value === "allow")) { callback(true); return; }
    if (previous.some(value => value === "deny")) { callback(false); return; }
    const isNotificationRequest = permission === "notifications";
    const isMediaRequest = permission === "media";
    const requestedLabel = isMediaRequest
      ? permissionKeys.map(key => key === "camera" ? "camera" : "microphone").join(" and ")
      : permission === "geolocation" ? "your location" : permission;
    const buttons = isNotificationRequest ? ["Deny", "Allow", "Block notifications for this site"] : ["Deny", "Allow"];
    const detail = isNotificationRequest
      ? "Allow notifications only if you trust this website. Blocked sites can be unblocked in Settings → General."
      : "Allow only if you trust this website. You can change saved permissions using the site-permissions button beside the address.";
    dialog.showMessageBox(mainWindow, { type: "question", title: "Website permission", message: origin + " wants to access " + requestedLabel + ".", detail, buttons, defaultId: 0, cancelId: 0, checkboxLabel: "Always remember for this site", checkboxChecked: false }).then(({ response, checkboxChecked }) => {
      if (isNotificationRequest && response === 2) {
        const origins = getBlockedNotificationOrigins(); if (!origins.includes(origin)) origins.push(origin);
        saveBlockedNotificationOrigins(origins); savePermissionDecision(origin, permission, "deny"); callback(false);
        if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browser:blocked-notifications-changed");
        return;
      }
      const allow = response === 1;
      if (checkboxChecked) permissionKeys.forEach(key => savePermissionDecision(origin, key, allow ? "allow" : "deny"));
      callback(allow);
    }).catch(() => callback(false));
  };
  session.defaultSession.setPermissionCheckHandler(permissionCheckHandler);
  session.defaultSession.setPermissionRequestHandler(permissionRequestHandler);
  mainWindow.webContents.once("did-finish-load", () => {
    const externalTarget = pendingExternalUrl || pendingExternalFile;
    if (externalTarget) {
      pendingExternalUrl = null;
      pendingExternalFile = null;
      restoredSession = null;
      openTab(externalTarget, true);
    } else {
      restoreSessionOrHome();
    }
  });
  mainWindow.on("resize", updateActiveBounds);
  mainWindow.on("close", () => { saveSessionSync(); });
  mainWindow.on("closed", () => {
    mainWindow = null;
    if (shopAuthWindow && !shopAuthWindow.isDestroyed()) shopAuthWindow.close();
    shopAuthWindow = null;
    shopBridgeReady = null;
    for (const tab of tabs.values()) {
      try { tab.view.webContents.close(); } catch {}
    }
    tabs.clear();
  });
}

function getActivePermissionOrigin() {
  const tab = tabs.get(activeTabId);
  if (!tab || !tab.view || tab.view.webContents.isDestroyed()) return { tab: null, origin: "", url: "" };
  let url = "";
  try { url = tab.view.webContents.getURL(); } catch {}
  try { return { tab, origin: new URL(url).origin, url }; } catch { return { tab, origin: "", url }; }
}
const UI_PAGE_URL = pathToFileURL(path.join(__dirname, "ui.html")).href;
function isUiSender(event) {
  return Boolean(mainWindow && !mainWindow.isDestroyed()
    && event.sender === mainWindow.webContents
    && event.senderFrame === mainWindow.webContents.mainFrame
    && event.senderFrame.url.split(/[?#]/)[0] === UI_PAGE_URL);
}
for (const method of ["handle", "on"]) {
  const register = ipcMain[method].bind(ipcMain);
  ipcMain[method] = (channel, listener) => register(channel, (event, ...args) => {
    if (isUiSender(event)) return listener(event, ...args);
    console.warn("Blocked IPC call from outside the browser window:", channel);
    if (method === "handle") throw new Error("Blocked IPC call: " + channel);
  });
}

ipcMain.handle("browser:get-site-permissions", () => {
  const { origin, url } = getActivePermissionOrigin();
  if (!origin || origin === "null") return { ok: false, message: "Open a website first." };
  const permissions = {};
  for (const key of ["camera", "microphone", "geolocation", "notifications"]) {
    permissions[key] = getPermissionDecision(origin, key) || "ask";
  }
  return { ok: true, origin, url, secure: url.startsWith("https://") || url.startsWith("http://localhost") || url.startsWith("http://127.0.0.1"), permissions };
});

function recentSitesFilePath() { return path.join(app.getPath("userData"), "recent-sites.json"); }
function readRecentSites() {
  try { const rows = JSON.parse(fsSync.readFileSync(recentSitesFilePath(), "utf8")); return Array.isArray(rows) ? rows : []; }
  catch { return []; }
}
function writeRecentSites(rows) {
  try { fsSync.mkdirSync(path.dirname(recentSitesFilePath()), { recursive: true }); fsSync.writeFileSync(recentSitesFilePath(), JSON.stringify(rows.slice(0, 100), null, 2), "utf8"); }
  catch (error) { console.error("Could not save recent websites:", error); }
}
ipcMain.handle("browser:get-recent-sites", () => readRecentSites().slice(0, 10));
ipcMain.handle("browser:record-recent-site", (_event, site) => {
  if (!site || typeof site.url !== "string" || !/^https?:\/\//i.test(site.url)) return false;
  const rows = readRecentSites().filter(row => row && row.url !== site.url);
  rows.unshift({ url: site.url, title: String(site.title || site.url).slice(0, 250), visitedAt: Date.now() });
  writeRecentSites(rows);
  return true;
});
ipcMain.handle("browser:get-adblock-stats", () => getAdBlockStats());
ipcMain.handle("browser:get-site-security", async () => {
  const { url } = getActivePermissionOrigin();
  let parsed;
  try { parsed = new URL(url); } catch { return { ok: false, message: "Open a website first." }; }
  if (parsed.protocol !== "https:") {
    return { ok: true, url, secure: false, connection: "not-secure", certificate: "not-applicable", message: "This page does not use HTTPS. A trusted HTTPS certificate is not present for this connection." };
  }
  const certificate = await inspectHttpsCertificate(parsed.hostname, Number(parsed.port || 443));
  return {
    ok: true, url, secure: certificate.valid === true,
    connection: certificate.valid === true ? "secure" : certificate.valid === false ? "warning" : "unknown",
    certificate: certificate.status,
    details: certificate
  };
});
ipcMain.handle("browser:set-site-permissions", async (_event, values) => {
  const { tab, origin, url } = getActivePermissionOrigin();
  if (!tab || !origin || origin === "null") return { ok: false, message: "Open a website first." };
  if (!values || typeof values !== "object") return { ok: false, message: "Invalid permission settings." };
  const secure = url.startsWith("https://") || url.startsWith("http://localhost") || url.startsWith("http://127.0.0.1");
  const keys = ["camera", "microphone", "geolocation", "notifications"];
  for (const key of keys) {
    if (typeof values[key] !== "boolean") continue;
    if ((key === "camera" || key === "microphone") && values[key] && !secure) {
      return { ok: false, message: "Camera and microphone require HTTPS (or localhost)." };
    }
  }
  const decisions = readPermissionDecisions();
  for (const key of keys) {
    if (values[key] === true || values[key] === false) {
      decisions[origin + "|" + key] = values[key] ? "allow" : "deny";
    } else if (values[key] === null || values[key] === "ask") {
      delete decisions[origin + "|" + key];
    }
  }
  try {
    fsSync.mkdirSync(path.dirname(permissionDecisionsPath), { recursive: true });
    fsSync.writeFileSync(permissionDecisionsPath, JSON.stringify(decisions, null, 2), "utf8");
  } catch (error) {
    console.error("Could not save website permissions:", error);
    return { ok: false, message: "Could not save permissions to disk." };
  }
  try { await tab.view.webContents.reload(); } catch {}
  return { ok: true, origin, permissions: Object.fromEntries(keys.map(key => [key, getPermissionDecision(origin, key) || "ask"])) };
});
ipcMain.handle("transfer:get-device-info", async () => {
  try { const identity = await ensureTransferIdentity(); return { ok: true, deviceCode: identity.deviceCode }; }
  catch (error) { return { ok: false, message: transferErrorMessage(error) }; }
});
ipcMain.handle("transfer:send", async (_event, code, payload) => sendTransferToDevice(code, payload));
ipcMain.handle("transfer:get-inbox", async () => {
  try { return await getTransferInbox(); }
  catch (error) { return { ok: false, message: transferErrorMessage(error), messages: [] }; }
});
ipcMain.handle("transfer:copy-code", async () => {
  try { const identity = await ensureTransferIdentity(); clipboard.writeText(identity.deviceCode); return { ok: true }; }
  catch (error) { return { ok: false, message: transferErrorMessage(error) }; }
});

/* Native Shop bridge: reuse the Firebase session from an already-open NeoFind tab.
   It never creates a window, opens a login page, or signs the user in. */
async function ensureShopBridge() {
  const candidates = Array.from(tabs.values()).filter(tab => {
    try {
      // The account Shop must use the normal shared browser session, never a private tab.
      if (!tab || tab.isPrivate || !tab.view || tab.view.webContents.isDestroyed()) return false;
      const rawUrl = tab.view.webContents.getURL();
      const url = new URL(rawUrl);
      return url.protocol === "https:" &&
        ["neofind.pl","www.neofind.pl","app.neofind.pl"].includes(url.hostname.toLowerCase());
    } catch { return false; }
  });
  let signedOutFallback = null;
  for (const tab of candidates) {
    const wc = tab.view.webContents;
    for (let attempt = 0; attempt < 40; attempt++) {
      if (wc.isDestroyed()) break;
      try {
        const ready = await wc.executeJavaScript(`(() => !!window.auth && !!window.db &&
          typeof window.auth.onAuthStateChanged === "function" &&
          typeof window.db.collection === "function")()`);
        if (ready) {
          const signedIn = await wc.executeJavaScript(`(() => new Promise(resolve => {
            const auth = window.auth;
            if (!auth || typeof auth.onAuthStateChanged !== "function") return resolve(false);
            let finished = false, unsubscribe = null;
            const finish = user => {
              if (finished) return;
              finished = true;
              clearTimeout(timer);
              try { if (unsubscribe) unsubscribe(); } catch (_) {}
              resolve(!!user);
            };
            const timer = setTimeout(() => finish(auth.currentUser), 12000);
            try { unsubscribe = auth.onAuthStateChanged(user => finish(user)); }
            catch (_) { finish(auth.currentUser); }
          }))()`);
          if (signedIn) return wc;
          if (!signedOutFallback) signedOutFallback = wc;
          break;
        }
        // Wczytana strona bez Firebase, np. awards.html, nigdy nie będzie gotowa.
        if (await wc.executeJavaScript(`document.readyState === "complete" && !window.firebase`)) break;
      } catch (_) {}
      await new Promise(resolve => setTimeout(resolve, 250));
    }
  }
  return signedOutFallback;
}
async function executeShopBridge(source) {
  const wc = await ensureShopBridge();
  if (!wc) throw new Error("No open NeoFind tab with an initialized account session was found.");
  // Expose the exact page instances as local bindings for every Shop operation.
  // This avoids relying on top-level lexical const bindings from the website's scripts.
  const wrappedSource = `(async () => {
    const auth = window.auth;
    const db = window.db;
    const firebase = window.firebase;
    if (!auth || !db || !firebase) throw new Error("NeoFind account services are not ready in the signed-in tab.");
    return await (${source});
  })()`;
  return wc.executeJavaScript(wrappedSource);
}
async function awardNativeXp(event, customEventId) {
  const rewards = {
    browser_new_domain:2,browser_daily_open:5,browser_install_extension:3,
    browser_slot_spin:2,browser_chest_normal:10,browser_chest_rare:25,
    browser_chest_epic:50,browser_chest_neofind:100,browser_premium_purchase:5000,browser_gold_purchase:5000,
    browser_bookmark_add:2,browser_theme_create:15,browser_wallpaper_change:2,
    browser_translator_use:2,browser_calculator_use:1,browser_new_tab:1,
    browser_picture_in_picture:3,browser_first_sync:25,browser_update:5,
    arcade_play:3,arcade_first_game:10,report_submit:2,rating_submit:10,
    friend_add:5,message_send:1,web_theme_create:15,daily_mission_complete:10,
    weekly_mission_complete:50,neoai_first_open:25
  };
  if (!Object.prototype.hasOwnProperty.call(rewards, event)) return {awarded:false,reason:"UNKNOWN_XP_EVENT"};
  try {
    const oneTime = ["browser_first_sync","arcade_first_game","neoai_first_open","browser_premium_purchase","browser_gold_purchase","browser_theme_create","web_theme_create"];
    const daily = ["browser_daily_open"];
    const eventId = customEventId || (oneTime.includes(event) ? event + "_once" : daily.includes(event) ? event + "_" + new Date().toISOString().slice(0,10) : event + "_" + crypto.randomUUID());
    const source = `(async () => {
      try {
        if (typeof auth === "undefined" || !auth.currentUser) return {awarded:false,reason:"NOT_SIGNED_IN"};
        const user = auth.currentUser;
        const token = await user.getIdToken();
        const response = await fetch("https://us-central1-neofind-f8213.cloudfunctions.net/awardXp", {
          method:"POST", headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},
          body:JSON.stringify({event:${JSON.stringify(event)},eventId:${JSON.stringify(eventId)}})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) return {awarded:false,reason:data.error || "XP_REQUEST_FAILED"};
        return {awarded:data.awarded===true,gained:Number(data.gained||0),totalXp:Number(data.totalXp||0),level:Number(data.level||0),reason:data.reason||""};
      } catch(error) {
        console.warn("NeoFind XP Cloud Function failed:",error && error.message || error);
        return {awarded:false,reason:"XP_SERVICE_UNAVAILABLE"};
      }
    })()`;
    const result = await executeShopBridge(source);
    if (!result || result.awarded !== true) console.info("NeoFind XP:",event,result && result.reason || "NO_RESULT");
    else console.info("NeoFind XP awarded:",event,result.gained,"total:",result.totalXp,"level:",result.level);
    return result;
  } catch(error) {
    console.warn("NeoFind XP award failed:",error && error.message || error);
    return {awarded:false,reason:"XP_SERVICE_ERROR"};
  }
}
async function getNativeShopState() {
  try {
    const existingWc = await ensureShopBridge();
    if (!existingWc) return { ok:true, signedIn:false };
    return await executeShopBridge(`(async () => {
      const user = auth.currentUser;
      if (!user) return { ok:true, signedIn:false };
      const snap = await db.collection("users").doc(user.uid).get();
      const data = snap.exists ? snap.data() : {};
      const premiumUntil = Number(data.premiumUntil || 0);
      const goldUntil = Number(data.goldUntil || 0);
      const premium = data.plan === "premium" ? premiumUntil > Date.now() : (data.plan !== "gold" && (data.premium === true || premiumUntil > Date.now()));
      const gold = data.plan === "gold" ? goldUntil > Date.now() : (data.plan !== "premium" && goldUntil > Date.now());
      const totalXp = Math.max(0, Math.floor(Number(data.totalXp || 0)));
      let level = 0, spentXp = 0, nextLevelXp = 25;
      while (totalXp >= spentXp + nextLevelXp && level < 100001) { spentXp += nextLevelXp; level++; nextLevelXp *= 2; }
      const levelRank = (level >= 100001 ? "Infinity" : level >= 25001 ? "Impossible" : level >= 10001 ? "Multiverse" : level >= 5001 ? "Insane" : level >= 2001 ? "Godly" : level >= 1501 ? "Hyper" : level >= 1001 ? "Legendary" : level >= 751 ? "Super" : level >= 501 ? "Diamond" : level >= 251 ? "Obsidian" : level >= 101 ? "Platinum" : level >= 51 ? "Gold" : level >= 31 ? "Pearl" : level >= 21 ? "Amethyst" : level >= 16 ? "Ruby" : level >= 11 ? "Emerald" : level >= 7 ? "Silver" : level >= 4 ? "Bronze" : "Unranked");
      return {
        ok:true, signedIn:true, email:String(user.email || "NeoFind account"),
        levelData:{level,xp:totalXp-spentXp,nextLevelXp,totalXp,rank:levelRank},
        orbs:Math.max(0, Math.floor(Number(data.orbs || 0))),
        premium, gold, plan:gold ? "gold" : premium ? "premium" : "free", premiumUntil, goldUntil, goldPrice:2500,
        slotMachineUses:Number(data.slotMachineDay || -1) === Math.floor(Date.now()/86400000) ? Math.max(0,Math.floor(Number(data.slotMachineUses || 0))) : 0,
        slotMachineLimit:Math.max((premium || gold) ? 5 : 1, Number(data.slotMachineDay || -1) === Math.floor(Date.now()/86400000) ? Math.max(0,Math.floor(Number(data.slotMachineUses || 0))) : 0) + Math.max(0,Math.floor(Number(data.bonusSlotSpins || 0))),
        bonusSlotSpins:Math.max(0,Math.floor(Number(data.bonusSlotSpins || 0))),
        premiumPrice:typeof getNeoFindPremiumOrbPrice === "function" ? getNeoFindPremiumOrbPrice() : 1000,
        tickets:Math.max(0, Math.floor(Number(data.shopTicketUses || 0))),
        discountPercent:Math.max(0, Math.min(90, Math.floor(Number(data.shopDiscountPercent || 0)))),
        discountUses:Math.max(0, Math.floor(Number(data.shopDiscountUses || 0))),
        inventory:{
          normal:Math.max(0, Math.floor(Number(data.chestInventory && data.chestInventory.normal || 0))),
          rare:Math.max(0, Math.floor(Number(data.chestInventory && data.chestInventory.rare || 0))),
          epic:Math.max(0, Math.floor(Number(data.chestInventory && data.chestInventory.epic || 0))),
          neofind:Math.max(0, Math.floor(Number(data.chestInventory && data.chestInventory.neofind || 0)))
        }
      };
    })()`);
  } catch (error) {
    return { ok:false, message:String(error && error.message || error).slice(0,300) };
  }
}
async function buyNativeShopChest(type) {
  const allowed = new Set(["normal","rare","epic","neofind"]);
  if (!allowed.has(String(type))) return {ok:false,message:"Unknown chest type."};
  try {
    const result = await executeShopBridge(`(async () => {
      const user=auth.currentUser;
      if(!user)return {ok:false,signedIn:false,message:"Sign in to NeoFind first."};
      const prices={normal:25,rare:50,epic:100,neofind:200};
      const labels={normal:"Normal Chest",rare:"Rare Chest",epic:"Epic Chest",neofind:"NeoFind Chest"};
      const userRef=db.collection("users").doc(user.uid);
      const receiptRef=userRef.collection("purchaseReceipts").doc();
      const now=Date.now();
      return await db.runTransaction(async tx=>{
        const snap=await tx.get(userRef);
        if(!snap.exists)throw new Error("USER_PROFILE_MISSING");
        const data=snap.data()||{};
        const balance=Math.max(0,Math.floor(Number(data.orbs||0)));
        const tickets=Math.max(0,Math.floor(Number(data.shopTicketUses||0)));
        const discountUses=Math.max(0,Math.floor(Number(data.shopDiscountUses||0)));
        const storedDiscount=Math.max(0,Math.min(90,Math.floor(Number(data.shopDiscountPercent||0))));
        const premiumActive=data.plan==="premium"?Number(data.premiumUntil||0)>now:data.plan==="gold"?Number(data.goldUntil||0)>now:(data.premium===true||Number(data.premiumUntil||0)>now||Number(data.goldUntil||0)>now);
        const blackFriday=(now>=Date.UTC(2026,10,27)&&now<Date.UTC(2026,11,1))?20:0;
        const premiumDiscount=premiumActive?50:0;
        const useGiftDiscount=discountUses>0&&storedDiscount>Math.max(premiumDiscount,blackFriday);
        const ticketUsed=tickets>0;
        const discountPercent=ticketUsed?0:Math.max(premiumDiscount,blackFriday,useGiftDiscount?storedDiscount:0);
        const chestType=${JSON.stringify(type)};
        const costOrbs=ticketUsed?0:Math.ceil(prices[chestType]*(100-discountPercent)/100);
        if(balance<costOrbs)throw new Error("NOT_ENOUGH_ORBS");
        const inventory=Object.assign({normal:0,rare:0,epic:0,neofind:0},data.chestInventory||{});
        inventory[chestType]=Math.max(0,Math.floor(Number(inventory[chestType]||0)))+1;
        tx.set(userRef,{orbs:balance-costOrbs,chestInventory:inventory,lastShopPurchaseId:receiptRef.id,...(ticketUsed?{shopTicketUses:tickets-1}:{}),...(!ticketUsed&&useGiftDiscount?{shopDiscountUses:discountUses-1}:{})},{merge:true});
        tx.set(receiptRef,{purchaseId:receiptRef.id,uid:user.uid,email:String(user.email||""),item:labels[chestType],itemType:"chest",costOrbs,originalCostOrbs:prices[chestType],ticketUsed,discountPercent,purchasedAt:firebase.firestore.FieldValue.serverTimestamp(),purchasedAtMs:now});
        return {ok:true,item:labels[chestType],costOrbs,originalCostOrbs:prices[chestType],ticketUsed,discountPercent,purchaseId:receiptRef.id,orbs:balance-costOrbs,inventory};
      });
    })()`);
    if(result&&result.ok)await awardNativeXp("browser_chest_"+type);
    return result;
  }catch(error){
    const message=String(error&&error.message||error);
    return {ok:false,message:message.includes("NOT_ENOUGH_ORBS")?"Not enough Orbs for this chest.":message.slice(0,300)};
  }
}



async function sendNativeShopChestGift(type, recipientEmail, message) {
  const prices={normal:25,rare:50,epic:100,neofind:200};
  const labels={normal:"Normal Chest",rare:"Rare Chest",epic:"Epic Chest",neofind:"NeoFind Chest"};
  if(!Object.prototype.hasOwnProperty.call(prices,String(type)))return {ok:false,message:"Unknown chest type."};
  const recipient=String(recipientEmail||"").trim().toLowerCase();
  const note=String(message||"").trim().slice(0,240);
  if(!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient))return {ok:false,message:"Enter a valid recipient e-mail."};
  try{return await executeShopBridge(`(async()=>{
    const user=auth.currentUser;if(!user)return {ok:false,signedIn:false,message:"Sign in first."};
    if(String(user.email||"").toLowerCase()===${JSON.stringify(recipient)})return {ok:false,message:"You cannot send a gift to yourself."};
    const price=${prices[type]},giftRef=db.collection("shopGifts").doc(),userRef=db.collection("users").doc(user.uid);
    return await db.runTransaction(async tx=>{
      const snap=await tx.get(userRef);if(!snap.exists)throw new Error("USER_PROFILE_MISSING");
      const data=snap.data()||{},balance=Math.max(0,Math.floor(Number(data.orbs||0)));
      if(balance<price)throw new Error("NOT_ENOUGH_ORBS");
      tx.update(userRef,{orbs:balance-price,lastShopGiftId:giftRef.id});
      tx.set(giftRef,{giftId:giftRef.id,senderUid:user.uid,senderEmail:String(user.email||""),recipientEmail:${JSON.stringify(recipient)},chestType:${JSON.stringify(type)},item:${JSON.stringify(labels[type])},costOrbs:price,message:${JSON.stringify(note)},status:"pending",createdAt:firebase.firestore.FieldValue.serverTimestamp()});
      return {ok:true,giftId:giftRef.id,item:${JSON.stringify(labels[type])},costOrbs:price};
    });
  })()`);}catch(error){const msg=String(error&&error.message||error);return {ok:false,message:msg.includes("NOT_ENOUGH_ORBS")?"Not enough Orbs.":msg.slice(0,240)};}
}
async function getNativeShopGifts(){
  try{return await executeShopBridge(`(async()=>{
    const user=auth.currentUser;if(!user)return {ok:true,signedIn:false,gifts:[]};
    const snap=await db.collection("shopGifts").where("recipientEmail","==",String(user.email||"").toLowerCase()).limit(50).get();
    const gifts=snap.docs.map(doc=>({id:doc.id,...doc.data()})).filter(g=>g.status==="pending").sort((a,b)=>(b.createdAt&&b.createdAt.toMillis?b.createdAt.toMillis():0)-(a.createdAt&&a.createdAt.toMillis?a.createdAt.toMillis():0));
    return {ok:true,signedIn:true,gifts:gifts.map(g=>({id:g.id,item:g.item,senderEmail:g.senderEmail,message:g.message||"",createdAt:g.createdAt&&g.createdAt.toDate?g.createdAt.toDate().toLocaleString():""}))};
  })()`);}catch(error){return {ok:false,message:String(error&&error.message||error).slice(0,240),gifts:[]};}
}
async function claimNativeShopGift(giftId){
  const id=String(giftId||"").trim();if(!/^[A-Za-z0-9_-]{10,40}$/.test(id))return {ok:false,message:"Invalid gift."};
  try{return await executeShopBridge(`(async()=>{
    const user=auth.currentUser;if(!user)return {ok:false,signedIn:false,message:"Sign in first."};
    const giftRef=db.collection("shopGifts").doc(${JSON.stringify(id)}),userRef=db.collection("users").doc(user.uid);
    return await db.runTransaction(async tx=>{
      const giftSnap=await tx.get(giftRef);if(!giftSnap.exists)throw new Error("GIFT_NOT_FOUND");
      const gift=giftSnap.data()||{};
      if(gift.status!=="pending"||String(gift.recipientEmail||"").toLowerCase()!==String(user.email||"").toLowerCase())throw new Error("GIFT_UNAVAILABLE");
      const profileSnap=await tx.get(userRef);if(!profileSnap.exists)throw new Error("USER_PROFILE_MISSING");
      const data=profileSnap.data()||{},inventory=Object.assign({normal:0,rare:0,epic:0,neofind:0},data.chestInventory||{});
      if(!Object.prototype.hasOwnProperty.call(inventory,gift.chestType))throw new Error("INVALID_GIFT_TYPE");
      inventory[gift.chestType]=Math.max(0,Math.floor(Number(inventory[gift.chestType]||0)))+1;
      tx.update(userRef,{chestInventory:inventory,lastShopGiftClaimId:id});
      tx.update(giftRef,{status:"claimed",claimedByUid:user.uid,claimedAt:firebase.firestore.FieldValue.serverTimestamp()});
      return {ok:true,item:gift.item||"Chest"};
    });
  })()`);}catch(error){return {ok:false,message:String(error&&error.message||error).slice(0,240)};}
}
async function spinNativeShopSlotMachine() {
  const symbols = ["orbs","normal","rare","epic","neofind","blank"];
  try {
    const result = await executeShopBridge(`(async () => {
      const user = auth.currentUser;
      if (!user) return {ok:false,signedIn:false,message:"Sign in to NeoFind first."};
      const symbols = ["orbs","normal","rare","epic","neofind","blank"];
      const userRef = db.collection("users").doc(user.uid);
      const spinDay = Math.floor(Date.now()/86400000);
      const reels = [0,1,2].map(() => symbols[Math.floor(Math.random()*symbols.length)]);
      const win = reels.every(symbol => symbol === reels[0]) && reels[0] !== "blank";
      const reward = win ? reels[0] : "none";
      const result = await db.runTransaction(async transaction => {
        const snap = await transaction.get(userRef);
        const data = snap.exists ? snap.data() : {};
        const premium = data.plan === "premium" ? Number(data.premiumUntil || 0) > Date.now() : data.plan === "gold" ? Number(data.goldUntil || 0) > Date.now() : (data.premium === true || Number(data.premiumUntil || 0) > Date.now() || Number(data.goldUntil || 0) > Date.now());
        const oldUses = Number(data.slotMachineDay || -1) === spinDay ? Math.max(0,Math.floor(Number(data.slotMachineUses || 0))) : 0;
        const baseLimit = premium ? 5 : 1;
        const bonusSpins = Math.max(0,Math.floor(Number(data.bonusSlotSpins || 0)));
        const useBonusSpin = oldUses >= baseLimit;
        const limit = Math.max(baseLimit,oldUses) + bonusSpins;
        if (oldUses >= limit || (useBonusSpin && bonusSpins < 1)) throw new Error("DAILY_LIMIT");
        const currentOrbs = Math.max(0,Math.floor(Number(data.orbs || 0)));
        const inventory = Object.assign({normal:0,rare:0,epic:0,neofind:0},data.chestInventory || {});
        let newOrbs = currentOrbs;
        if (reward === "orbs") newOrbs += 15000;
        if (["normal","rare","epic","neofind"].includes(reward)) inventory[reward] = Math.max(0,Math.floor(Number(inventory[reward] || 0))) + 1;
        transaction.set(userRef,{
          slotMachineDay:spinDay,
          slotMachineUses:oldUses+1,
          ...(useBonusSpin ? {bonusSlotSpins:bonusSpins-1} : {}),
          lastSlotMachineReward:reward,
          ...(reward === "orbs" ? {orbs:newOrbs} : {}),
          ...( ["normal","rare","epic","neofind"].includes(reward) ? {chestInventory:inventory} : {})
        },{merge:true});
        return {uses:oldUses+1,limit,reward,orbs:newOrbs,inventory};
      });
      return {ok:true,reels,reward,uses:result.uses,limit:result.limit};
    })()`);
    if (result && result.ok) await awardNativeXp("browser_slot_spin");
    return result;
  } catch (error) {
    const message=String(error && error.message || error);
    return {ok:false,message:message.includes("DAILY_LIMIT") ? "You have used all your slot machine spins for today." : message.slice(0,300)};
  }
}

async function buyNativeShopPremium() {
  try {
    const result = await executeShopBridge(`(async () => {
      const user = auth.currentUser;
      if (!user) return {ok:false,signedIn:false,message:"Sign in to NeoFind first."};
      const price = 1000;
      const ownerEmail = "adrian.wilczek@hotmail.com";
      const ownerShare = Math.floor(price * 0.25);
      const ownerConfigRef = db.collection("config").doc("owner");
      const initialOwner = await ownerConfigRef.get();
      const ownerUid = initialOwner.exists ? String(initialOwner.data().uid || "") : "";
      if (!ownerUid) return {ok:false,message:"NeoFind owner account is not initialized."};
      if (ownerUid === user.uid) return {ok:false,message:"The owner account already has Premium privileges."};
      const userRef = db.collection("users").doc(user.uid);
      const ownerRef = db.collection("users").doc(ownerUid);
      const receiptRef = userRef.collection("purchaseReceipts").doc();
      const purchasedAtMs = Date.now();
      const result = await db.runTransaction(async transaction => {
        const userSnap = await transaction.get(userRef);
        const configSnap = await transaction.get(ownerConfigRef);
        const ownerSnap = await transaction.get(ownerRef);
        if (!userSnap.exists) throw new Error("USER_PROFILE_MISSING");
        if (!ownerSnap.exists) throw new Error("OWNER_PROFILE_MISSING");
        const verifiedOwnerUid = configSnap.exists ? String(configSnap.data().uid || "") : "";
        if (!verifiedOwnerUid || verifiedOwnerUid !== ownerUid) throw new Error("OWNER_ACCOUNT_NOT_INITIALIZED");
        const data = userSnap.exists ? userSnap.data() : {};
        if (data.plan === "gold" ? Number(data.goldUntil || 0) > Date.now() : (data.gold === true || Number(data.goldUntil || 0) > Date.now())) throw new Error("GOLD_ACTIVE");
        if (data.plan === "premium" ? Number(data.premiumUntil || 0) > Date.now() : (data.premium === true || Number(data.premiumUntil || 0) > Date.now())) throw new Error("PREMIUM_ACTIVE");
        const current = Math.max(0,Math.floor(Number(data.orbs || 0)));
        if (current < price) throw new Error("NOT_ENOUGH_ORBS");
        const until = Math.max(Date.now(),Number(data.premiumUntil || 0)) + 30*86400000;
        transaction.set(userRef,{orbs:current-price,premium:true,plan:"premium",premiumUntil:until,gold:false,goldUntil:0},{merge:true});
        transaction.update(ownerRef,{orbs:firebase.firestore.FieldValue.increment(ownerShare)});
        transaction.set(receiptRef,{
          purchaseId:receiptRef.id,uid:user.uid,email:String(user.email||""),
          item:"Premium (30 days)",itemType:"premium",costOrbs:price,
          ownerShareOrbs:ownerShare,ownerEmail,
          purchasedAt:firebase.firestore.FieldValue.serverTimestamp(),purchasedAtMs
        });
        return {until};
      });
      try { if (typeof addAnnouncementToUser === "function") await addAnnouncementToUser(user,"Premium activated","Your Premium is active until "+new Date(result.until).toLocaleDateString()+".","premium_purchase"); } catch {}
      return {ok:true,costOrbs:price,ownerShareOrbs:ownerShare,premiumUntil:result.until};
    })()`);
    if (result && result.ok) await awardNativeXp("browser_premium_purchase");
    return result;
  } catch (error) {
    const message=String(error && error.message || error);
    const known={
      NOT_ENOUGH_ORBS:"Not enough Orbs for Premium.",
      PREMIUM_ACTIVE:"You already have active Premium.",
      GOLD_ACTIVE:"You already have active Gold.",
      OWNER_ACCOUNT_NOT_INITIALIZED:"NeoFind owner account is not initialized.",
      OWNER_PROFILE_MISSING:"NeoFind owner profile is missing. Contact support.",
      USER_PROFILE_MISSING:"Your NeoFind account profile is not ready yet. Refresh and try again.",
      OWNER_CANNOT_BUY_PREMIUM:"The owner account already has Premium privileges."
    };
    return {ok:false,message:known[message] || message.slice(0,300)};
  }
}
async function buyNativeShopGold() {
  try {
    const result = await executeShopBridge(`(async () => {
      const user = auth.currentUser;
      if (!user) return {ok:false,signedIn:false,message:"Sign in to NeoFind first."};
      const price = 2500;
      const ownerEmail = "adrian.wilczek@hotmail.com";
      const ownerShare = 625;
      const ownerConfigRef = db.collection("config").doc("owner");
      const initialOwner = await ownerConfigRef.get();
      const ownerUid = initialOwner.exists ? String(initialOwner.data().uid || "") : "";
      if (!ownerUid) return {ok:false,message:"NeoFind owner account is not initialized."};
      if (ownerUid === user.uid) return {ok:false,message:"The owner account already has Gold privileges."};
      const userRef = db.collection("users").doc(user.uid);
      const ownerRef = db.collection("users").doc(ownerUid);
      const receiptRef = userRef.collection("purchaseReceipts").doc();
      const purchasedAtMs = Date.now();
      const result = await db.runTransaction(async transaction => {
        const userSnap = await transaction.get(userRef);
        const configSnap = await transaction.get(ownerConfigRef);
        const ownerSnap = await transaction.get(ownerRef);
        if (!userSnap.exists) throw new Error("USER_PROFILE_MISSING");
        if (!ownerSnap.exists) throw new Error("OWNER_PROFILE_MISSING");
        const verifiedOwnerUid = configSnap.exists ? String(configSnap.data().uid || "") : "";
        if (!verifiedOwnerUid || verifiedOwnerUid !== ownerUid) throw new Error("OWNER_ACCOUNT_NOT_INITIALIZED");
        const data = userSnap.exists ? userSnap.data() : {};
        if (data.plan === "gold" ? Number(data.goldUntil || 0) > Date.now() : (data.gold === true || Number(data.goldUntil || 0) > Date.now())) throw new Error("GOLD_ACTIVE");
        if (data.plan === "premium" ? Number(data.premiumUntil || 0) > Date.now() : (data.premium === true || Number(data.premiumUntil || 0) > Date.now())) throw new Error("PREMIUM_ACTIVE");
        const current = Math.max(0,Math.floor(Number(data.orbs || 0)));
        if (current < price) throw new Error("NOT_ENOUGH_ORBS");
        const until = Date.now() + 30*86400000;
        transaction.set(userRef,{orbs:current-price,premium:false,premiumUntil:0,gold:true,plan:"gold",goldUntil:until},{merge:true});
        transaction.update(ownerRef,{orbs:firebase.firestore.FieldValue.increment(ownerShare)});
        transaction.set(receiptRef,{
          purchaseId:receiptRef.id,uid:user.uid,email:String(user.email||""),
          item:"Gold (30 days)",itemType:"gold",costOrbs:price,
          ownerShareOrbs:ownerShare,ownerEmail,
          purchasedAt:firebase.firestore.FieldValue.serverTimestamp(),purchasedAtMs
        });
        return {until};
      });
      try { if (typeof addAnnouncementToUser === "function") await addAnnouncementToUser(user,"Gold activated","Your Gold is active until "+new Date(result.until).toLocaleDateString()+".","gold_purchase"); } catch {}
      return {ok:true,costOrbs:price,ownerShareOrbs:ownerShare,goldUntil:result.until};
    })()`);
    if (result && result.ok) await awardNativeXp("browser_gold_purchase");
    return result;
  } catch (error) {
    const message=String(error && error.message || error);
    const known={
      NOT_ENOUGH_ORBS:"Not enough Orbs for Gold.",
      PREMIUM_ACTIVE:"You already have active Premium.",
      GOLD_ACTIVE:"You already have active Gold.",
      OWNER_ACCOUNT_NOT_INITIALIZED:"NeoFind owner account is not initialized.",
      OWNER_PROFILE_MISSING:"NeoFind owner profile is missing. Contact support.",
      USER_PROFILE_MISSING:"Your NeoFind account profile is not ready yet. Refresh and try again.",
      OWNER_CANNOT_BUY_PREMIUM:"The owner account already has Gold privileges."
    };
    return {ok:false,message:known[message] || message.slice(0,300)};
  }
}
async function redeemNativeShopCode(code) {
  const normalized = String(code || "").trim();
  if (!normalized || normalized.length > 100) return { status:"invalid" };
  try {
    if (normalized.toLowerCase() === "checkmate26") {
      return await executeShopBridge(`(async () => {
        const user = auth.currentUser;
        if (!user) return {status:"not_logged"};
        const token = await user.getIdToken();
        const response = await fetch("https://us-central1-neofind-f8213.cloudfunctions.net/shopAction", {
          method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},
          body:JSON.stringify({action:"redeem_coupon",code:"checkmate26"})
        });
        const data = await response.json().catch(() => ({}));
        if (!response.ok || data.ok !== true) return {status:data.error==="COUPON_ALREADY_USED"?"already":data.error==="INVALID_COUPON"?"invalid":"error",message:data.error||"Coupon could not be redeemed."};
        return {status:"redeemed",discountPercent:25};
      })()`);
    }
    const normalizedGift = normalized.toUpperCase();
    return await executeShopBridge(`(async () => {
      if (!auth.currentUser) return {status:"not_logged"};
      if (typeof redeemCode !== "function") return {status:"unavailable"};
      const result = await redeemCode(${JSON.stringify(normalizedGift)});
      return {status:result.status,orbs:result.orbs||0,premiumDays:result.premiumDays||0,shopTicketUses:result.shopTicketUses||0,discountPercent:result.discountPercent||0};
    })()`);
  } catch (error) {
    return { status:"error", message:String(error && error.message || error).slice(0,300) };
  }
}


async function runNativeAdventCalendar(action,day){
 try{return await executeShopBridge(`(async()=>{
  const user=auth.currentUser;if(!user)return {ok:false,signedIn:false,error:"NOT_SIGNED_IN"};
  const token=await user.getIdToken(),response=await fetch("https://us-central1-neofind-f8213.cloudfunctions.net/adventCalendar",{method:"POST",headers:{"Content-Type":"application/json","Authorization":"Bearer "+token},body:JSON.stringify({action:${JSON.stringify(action)},day:${JSON.stringify(day)}})});
  const data=await response.json().catch(()=>({}));if(!response.ok||data.ok!==true)return {ok:false,error:data.error||"REQUEST_FAILED"};return data;
 })()`);}catch(e){return {ok:false,error:String(e&&e.message||e).slice(0,240)};}
}

ipcMain.handle("shop:advent-calendar",(_event,action,day)=>runNativeAdventCalendar(action,day));
ipcMain.handle("tabs:create", (_event, url, options) => { const id = openTab(url || HOME_URL, true, options || {}); if (!(options && options.private === true)) awardNativeXp("browser_new_tab"); return id; });
ipcMain.handle("shop:get-state", () => getNativeShopState());
ipcMain.handle("xp:award-browser-action", (_event, xpEvent) => {
  const allowed = new Set(["browser_bookmark_add","browser_wallpaper_change","browser_theme_create","browser_translator_use","browser_calculator_use","browser_picture_in_picture","browser_install_extension","browser_first_sync","browser_update"]);
  return allowed.has(String(xpEvent)) ? awardNativeXp(String(xpEvent)) : {awarded:false,reason:"INVALID_EVENT"};
});
ipcMain.handle("shop:buy-chest", (_event, type) => buyNativeShopChest(type));
ipcMain.handle("shop:spin-slot-machine", () => spinNativeShopSlotMachine());
ipcMain.handle("shop:buy-premium", () => buyNativeShopPremium());
ipcMain.handle("shop:buy-gold", () => buyNativeShopGold());
ipcMain.handle("shop:redeem-code", (_event, code) => redeemNativeShopCode(code));
ipcMain.handle("shop:open-sign-in", () => {
  const existing = Array.from(tabs.values()).find(tab => {
    if (!tab || tab.isPrivate || !tab.view || tab.view.webContents.isDestroyed()) return false;
    try {
      const url = new URL(tab.view.webContents.getURL());
      return url.protocol === "https:" &&
        ["neofind.pl", "www.neofind.pl", "app.neofind.pl"].includes(url.hostname.toLowerCase()) &&
        (url.pathname.startsWith("/app") || url.searchParams.get("app") === "1");
    } catch { return false; }
  });
  if (existing) {
    activeTabId = existing.id;
    showActiveTab();
    return { ok:true, tabId:existing.id, reused:true };
  }
  return { ok:true, tabId:openTab(HOME_URL, true), reused:false };
});
ipcMain.handle("shop:send-gift", (_event,type,email,message) => sendNativeShopChestGift(type,email,message));
ipcMain.handle("shop:get-gifts", () => getNativeShopGifts());
ipcMain.handle("shop:claim-gift", (_event,id) => claimNativeShopGift(id));
ipcMain.handle("shop:open-custom-shop", () => ({ok:true,tabId:openTab("https://neofind.pl/?p=shops",true)}));
ipcMain.handle("tabs:duplicate", (_event, id) => { const tab = tabs.get(Number(id)) || tabs.get(activeTabId); if (!tab) return null; const duplicateId = openTab(tab.isHomeTab ? (tab.homePage ? "about:home" : "about:blank") : (tab.url || HOME_URL), true, { private: tab.isPrivate, pinned: false }); if (!tab.isPrivate) awardNativeXp("browser_new_tab"); return duplicateId; });
ipcMain.handle("tabs:toggle-pin", (_event, id) => { const tab = tabs.get(Number(id)); if (!tab) return { ok: false }; tab.pinned = !tab.pinned; sendState(); queueSessionSave(); return { ok: true, pinned: tab.pinned }; });
ipcMain.handle("browser:clear-data", async () => { try { await session.defaultSession.clearStorageData(); await session.defaultSession.clearCache(); return { ok: true }; } catch (error) { return { ok: false, message: error.message }; } });
ipcMain.handle("downloads:get", () => readDownloadHistory());
ipcMain.handle("downloads:open", async (_event, id) => {
  const entry = readDownloadHistory().find(row => row.id === id);
  if (!entry || entry.state !== "completed" || !entry.path) return { ok: false, message: "File is not available." };
  const error = await shell.openPath(entry.path); return error ? { ok: false, message: error } : { ok: true };
});
ipcMain.handle("downloads:show-in-folder", (_event, id) => {
  const entry = readDownloadHistory().find(row => row.id === id); if (!entry || !entry.path) return { ok: false };
  shell.showItemInFolder(entry.path); return { ok: true };
});
ipcMain.handle("downloads:clear-history", () => { const ok = writeDownloadHistory([]); sendDownloadHistory(); return { ok }; });
ipcMain.handle("browser:open-risk-page", async (event, targetUrl) => {
  if (!isHttpUrl(targetUrl)) return { ok: false };
  const tab = Array.from(tabs.values()).find(item => item.view.webContents === event.sender);
  if (!tab) return { ok: false };
  if (isPermanentlyBlockedSite(targetUrl)) {
    tab.pendingRiskUrl = targetUrl; tab.errorUrl = null; tab.title = "Page blocked by NeoFind"; tab.url = targetUrl;
    await tab.view.webContents.loadURL(makePermanentBlockedPage(targetUrl)).catch(() => {});
    return { ok: true, blocked: true };
  }
  tab.pendingRiskUrl = null; tab.errorUrl = null;
  await tab.view.webContents.loadURL(targetUrl).catch(() => {});
  return { ok: true };
});
ipcMain.handle("passwords:has-pin", () => !!readPasswordVault());
ipcMain.handle("passwords:set-pin", (_event, pin) => {
  if (typeof pin !== "string" || !/^\d{4,12}$/.test(pin)) return { ok: false, message: "Use a separate 4–12 digit Password Manager PIN." };
  if (!safeStorage.isEncryptionAvailable()) return { ok: false, message: "Windows secure storage is not available." };
  if (readPasswordVault()) return { ok: false, message: "The Password Manager is already set up." };
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(pin, salt, 32).toString("hex");
  const ok = writePasswordVault({ version: 1, pinSalt: salt, pinHash: hash, encryptedEntries: safeStorage.encryptString("[]").toString("base64") });
  if (ok) { if (pendingPasswordCandidate) { const candidate = pendingPasswordCandidate; pendingPasswordCandidate = null; setTimeout(() => handleCredentialCandidate(candidate), 150); } return { ok: true }; }
  return { ok: false, message: "Could not create the encrypted password vault." };
});
ipcMain.handle("passwords:get", (_event, pin) => {
  const vault = readPasswordVault();
  if (Date.now() < passwordPinLockedUntil) return { ok: false, message: getPasswordPinLockMessage(), locked: true };
  if (!verifyVaultPin(pin, vault)) return { ok: false, message: getPasswordPinLockMessage(), locked: Date.now() < passwordPinLockedUntil };
  return { ok: true, entries: readVaultEntries(vault) };
});
ipcMain.handle("passwords:delete", (_event, pin, id) => {
  const vault = readPasswordVault();
  if (Date.now() < passwordPinLockedUntil) return { ok: false, message: getPasswordPinLockMessage(), locked: true };
  if (!verifyVaultPin(pin, vault)) return { ok: false, message: getPasswordPinLockMessage(), locked: Date.now() < passwordPinLockedUntil };
  const ok = writeVaultEntries(readVaultEntries(vault).filter(entry => entry.id !== id), vault); if (ok) sendPasswordVaultChanged(); return { ok };
});
ipcMain.handle("passwords:copy", (_event, pin, id) => {
  const vault = readPasswordVault();
  if (Date.now() < passwordPinLockedUntil) return { ok: false, message: getPasswordPinLockMessage(), locked: true };
  if (!verifyVaultPin(pin, vault)) return { ok: false, message: getPasswordPinLockMessage(), locked: Date.now() < passwordPinLockedUntil };
  const entry = readVaultEntries(vault).find(row => row.id === id); if (!entry) return { ok: false, message: "Password not found." };
  clipboard.writeText(entry.password); return { ok: true };
});
ipcMain.handle("passwords:open-url", async (_event, url) => {
  try { const parsed = new URL(url); if (!["http:", "https:"].includes(parsed.protocol)) return { ok: false }; return { ok: true, tabId: openTab(parsed.href, true) }; }
  catch { return { ok: false }; }
});
ipcMain.handle("browser:blocked-notifications:get", () => getBlockedNotificationOrigins());
ipcMain.handle("browser:blocked-notifications:unblock", (_event, origin) => {
  if (typeof origin !== "string") return { ok: false };
  const ok = saveBlockedNotificationOrigins(getBlockedNotificationOrigins().filter(value => value !== origin));
  if (ok && mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browser:blocked-notifications-changed");
  return { ok };
});
function openNeoAIWithPrompt(promptText = "") {
  const id = openTab(HOME_URL, true);
  const tab = tabs.get(id);
  if (tab) {
    const wc = tab.view.webContents;
    wc.once("did-finish-load", () => {
      setTimeout(() => {
        if (wc.isDestroyed()) return;
        const prompt = String(promptText || "").slice(0, 12000);
        wc.executeJavaScript(`(() => {
          document.getElementById("neoAiFloatBtn")?.click();
          const promptText = ${JSON.stringify(prompt)};
          if (!promptText) return;
          setTimeout(() => {
            const exactInput = document.getElementById("neoAiInput");
            const candidates = Array.from(document.querySelectorAll("textarea, [contenteditable='true'], input:not([type='password']):not([type='hidden'])"))
              .filter(el => el.getClientRects().length && !["search","url"].includes(String(el.type || "").toLowerCase()));
            const target = exactInput && exactInput.getClientRects().length ? exactInput : candidates[candidates.length - 1];
            if (!target) return;
            if (target.isContentEditable) target.textContent = promptText;
            else { const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), "value")?.set; if (setter) setter.call(target, promptText); else target.value = promptText; }
            target.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: promptText }));
            target.focus();
          }, 450);
        })()`).catch(() => {});
      }, 500);
    });
  }
  return { ok: true };
}
ipcMain.handle("sidebar:open-neoai", () => openNeoAIWithPrompt(""));
ipcMain.handle("sidebar:open-neoai-prompt", (_event, prompt) => openNeoAIWithPrompt(typeof prompt === "string" ? prompt : ""));
ipcMain.on("tabs:switch", (_event, id) => {
  if (!tabs.has(Number(id))) return;
  activeTabId = Number(id);
  showActiveTab();
  queueSessionSave();
});
ipcMain.on("tabs:close", (_event, id) => closeTab(id));
ipcMain.on("tabs:reorder", (_event, fromId, toId) => {
  const from = Number(fromId), to = Number(toId);
  const ids = Array.from(tabs.keys());
  const fromIndex = ids.indexOf(from), toIndex = ids.indexOf(to);
  if (fromIndex < 0 || toIndex < 0 || from === to) return;
  if (tabs.get(from)?.pinned) return;
  ids.splice(fromIndex, 1);
  ids.splice(toIndex, 0, from);
  const ordered = new Map();
  ids.forEach((id) => { if (tabs.has(id)) ordered.set(id, tabs.get(id)); });
  tabs.clear();
  ordered.forEach((tab, id) => tabs.set(id, tab));
  sendState();
  queueSessionSave();
});
ipcMain.on("tabs:navigate", (_event, address) => {
  const tab = tabs.get(activeTabId);
  if (tab) loadAddressInTab(tab, address).catch(() => {});
});
ipcMain.on("browser:back", () => {
  const wc = activeContents();
  if (wc && wc.navigationHistory.canGoBack()) wc.navigationHistory.goBack();
});
ipcMain.on("browser:forward", () => {
  const wc = activeContents();
  if (wc && wc.navigationHistory.canGoForward()) wc.navigationHistory.goForward();
});
ipcMain.on("browser:reload", () => activeContents()?.reload());
ipcMain.on("browser:focus-address", () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("browser:focus-address"); });
ipcMain.on("browser:close-active-tab", () => { if (activeTabId !== null) closeTab(activeTabId); });
ipcMain.on("browser:home", () => activeContents()?.loadURL(HOME_URL));
ipcMain.on("browser:hide-content", () => {
  const tab = tabs.get(activeTabId);
  if (tab && mainWindow) { try { mainWindow.contentView.removeChildView(tab.view); } catch {} }
});
ipcMain.on("browser:show-content", () => showActiveTab());
ipcMain.on("browser:set-bounds", (_event, bounds) => {
  if (!bounds || !["x", "y", "width", "height"].every((key) => Number.isFinite(bounds[key]))) return;
  viewportBounds = bounds;
  updateActiveBounds();
});

ipcMain.handle("apps:open-spotify", async () => {
  if (app.getApplicationNameForProtocol("spotify://")) {
    await shell.openExternal("spotify:");
    return { ok: true, app: true };
  }
  openTab("https://www.spotify.com/download/windows/", true);
  return { ok: true, app: false };
});
ipcMain.handle("browser:open-default-apps", async () => {
  if (process.platform !== "win32") return { ok: false };
  try { await shell.openExternal("ms-settings:defaultapps"); return { ok: true }; }
  catch { return { ok: false }; }
});
ipcMain.handle("import:choose-source-profile", async (_event, sourceBrowser) => {
  if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
  const local = process.env.LOCALAPPDATA || path.join(require("node:os").homedir(), "AppData", "Local");
  const roaming = app.getPath("appData");
  const defaults = {
    "Google Chrome": path.join(local, "Google", "Chrome", "User Data", "Default"),
    "Microsoft Edge": path.join(local, "Microsoft", "Edge", "User Data", "Default"),
    "Brave": path.join(local, "BraveSoftware", "Brave-Browser", "User Data", "Default"),
    "Opera": path.join(roaming, "Opera Software", "Opera Stable"),
    "Opera GX": path.join(roaming, "Opera Software", "Opera GX Stable"),
    "Mozilla Firefox": path.join(roaming, "Mozilla", "Firefox", "Profiles")
  };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Choose " + String(sourceBrowser || "browser") + " profile folder",
    properties: ["openDirectory"],
    ...(defaults[sourceBrowser] ? { defaultPath: defaults[sourceBrowser] } : {})
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  return { canceled: false, profilePath: result.filePaths[0] };
});

ipcMain.handle("import:source-profile", async (_event, sourceBrowser, profilePath, selected) => {
  if (typeof profilePath !== "string" || !path.isAbsolute(profilePath) || !selected || typeof selected !== "object") {
    throw new Error("Invalid browser import selection.");
  }
  const profile = path.resolve(profilePath);
  const firefox = sourceBrowser === "Mozilla Firefox";
  const result = { bookmarks: [], history: [], settingsFound: false, extensionsFound: 0, cookiesFound: false, notes: [] };

  if (selected.bookmarks) {
    let tempFile;
    try {
      if (firefox) {
        tempFile = path.join(app.getPath("temp"), "neofind-firefox-bookmarks-" + Date.now() + ".sqlite");
        await fs.copyFile(path.join(profile, "places.sqlite"), tempFile);
        const { DatabaseSync } = require("node:sqlite");
        const db = new DatabaseSync(tempFile, { readOnly: true });
        try {
          result.bookmarks = db.prepare("SELECT p.url AS url, COALESCE(b.title,p.title,p.url) AS title FROM moz_bookmarks b JOIN moz_places p ON p.id=b.fk WHERE b.type=1 AND (p.url LIKE 'http://%' OR p.url LIKE 'https://%') LIMIT 50000").all().map((row) => ({ url: String(row.url), title: String(row.title || row.url).slice(0, 300) }));
        } finally { db.close(); }
      } else {
        const data = JSON.parse(await fs.readFile(path.join(profile, "Bookmarks"), "utf8"));
        const walk = (node) => {
          if (!node || typeof node !== "object") return;
          if (node.type === "url" && typeof node.url === "string") {
            try { const u = new URL(node.url); if (["http:", "https:"].includes(u.protocol)) result.bookmarks.push({ title: String(node.name || u.href).slice(0, 300), url: u.href }); } catch {}
          }
          if (Array.isArray(node.children)) node.children.forEach(walk);
          else Object.values(node).forEach((value) => { if (value && typeof value === "object") walk(value); });
        };
        walk(data.roots);
      }
    } catch { result.notes.push("Bookmarks file could not be read. Close the source browser and select its actual profile folder."); }
    finally { if (tempFile) await fs.rm(tempFile, { force: true }).catch(() => {}); }
  }
  if (selected.history) {
    let tempFile;
    try {
      const source = path.join(profile, firefox ? "places.sqlite" : "History");
      await fs.access(source);
      tempFile = path.join(app.getPath("temp"), "neofind-history-" + Date.now() + ".sqlite");
      await fs.copyFile(source, tempFile);
      const { DatabaseSync } = require("node:sqlite");
      const db = new DatabaseSync(tempFile, { readOnly: true });
      try {
        const rows = firefox
          ? db.prepare("SELECT url,title,visit_count,last_visit_date AS last_visit_time FROM moz_places WHERE (url LIKE 'http://%' OR url LIKE 'https://%') AND visit_count>0 ORDER BY last_visit_date DESC LIMIT 20000").all()
          : db.prepare("SELECT url, title, last_visit_time, visit_count FROM urls WHERE url LIKE 'http://%' OR url LIKE 'https://%' ORDER BY last_visit_time DESC LIMIT 20000").all();
        result.history = rows.map((row) => ({ url: String(row.url || ""), title: String(row.title || row.url || "").slice(0, 300), visitCount: Number(row.visit_count || 1), lastVisitTime: Number(row.last_visit_time || 0) }));
      } finally { db.close(); }
    } catch {
      result.notes.push("History could not be read. Close the source browser and try again; this feature needs a compatible SQLite runtime.");
    } finally { if (tempFile) await fs.rm(tempFile, { force: true }).catch(() => {}); }
  }
  if (selected.settings) { try { await fs.access(path.join(profile, firefox ? "prefs.js" : "Preferences")); result.settingsFound = true; } catch {} }
  if (selected.extensions) { try { result.extensionsFound = (await fs.readdir(path.join(profile, firefox ? "extensions" : "Extensions"), { withFileTypes: true })).filter((entry) => entry.isDirectory() || entry.isFile()).length; } catch {} }
  if (selected.cookies) {
    try { await fs.access(firefox ? path.join(profile, "cookies.sqlite") : path.join(profile, "Network", "Cookies")); result.cookiesFound = true; }
    catch { try { await fs.access(path.join(profile, "Cookies")); result.cookiesFound = true; } catch {} }
    if (result.cookiesFound) result.notes.push("Cookies were detected but not copied: their encryption and session format are browser-specific.");
  }
  if (selected.passwords) result.notes.push("Saved passwords are not copied directly because the source browser protects them with OS/browser encryption. Use its password export and a trusted password manager or a supported browser-import flow.");
  if (selected.autofill) result.notes.push("Autofill data is not copied in this version because it is stored in the encrypted browser profile database.");
  if (selected.settings && result.settingsFound) result.notes.push("Browser preferences were detected but not applied because NeoFind Browser uses different settings.");
  if (selected.extensions && result.extensionsFound) result.notes.push("Found " + result.extensionsFound + " extension folder(s); review and install compatible extensions individually.");
  return result;
});

ipcMain.handle("import:choose-bookmarks", async () => {
  if (!mainWindow || mainWindow.isDestroyed()) return { canceled: true };
  const result = await dialog.showOpenDialog(mainWindow, {
    title: "Select exported bookmarks",
    properties: ["openFile"],
    filters: [{ name: "Bookmarks HTML", extensions: ["html", "htm"] }]
  });
  if (result.canceled || !result.filePaths[0]) return { canceled: true };
  const content = await fs.readFile(result.filePaths[0], "utf8");
  return { canceled: false, content };
});
function sendUpdaterState(state) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send("updater:state", state);
}

autoUpdater.autoDownload = true;
autoUpdater.autoInstallOnAppQuit = true;
autoUpdater.allowPrerelease = true; // NeoFind publishes the 0.1.x channel as prereleases.
autoUpdater.allowDowngrade = false;
autoUpdater.on("checking-for-update", () => sendUpdaterState({ status: "checking", message: "Checking for updates..." }));
autoUpdater.on("update-available", (info) => sendUpdaterState({ status: "available", version: info.version, message: "Update found. Downloading in the background..." }));
autoUpdater.on("update-not-available", (info) => sendUpdaterState({ status: "current", version: info.version, message: "NeoFind Browser is up to date." }));
autoUpdater.on("download-progress", (progress) => sendUpdaterState({ status: "downloading", percent: Math.round(progress.percent), message: "Downloading update: " + Math.round(progress.percent) + "%" }));
autoUpdater.on("update-downloaded", (info) => {
  sendUpdaterState({ status: "downloaded", version: info.version, message: "Update downloaded. Ready to install." });
});
ipcMain.handle("updater:install", () => {
  if (!app.isPackaged) return { ok: false, message: "Updates can be installed from the packaged app." };
  setTimeout(() => autoUpdater.quitAndInstall(), 150);
  return { ok: true };
});
autoUpdater.on("error", (error) => sendUpdaterState({ status: "error", message: "Update check failed: " + (error && error.message ? error.message : "unknown error") }));

ipcMain.handle("browser:set-language", (_event, language) => { browserLanguage = ["en", "pl", "es"].includes(language) ? language : "en"; applySpellCheckerLanguage(session.defaultSession); for (const tab of tabs.values()) { try { applySpellCheckerLanguage(tab.view.webContents.session); } catch {} } return true; });
ipcMain.handle("updater:check", async () => {
  if (!app.isPackaged) return { status: "development", message: "Updates are available in the installed version." };
  try { await autoUpdater.checkForUpdates(); return { status: "checking", message: "Checking GitHub Releases..." }; }
  catch (error) { return { status: "error", message: "Update check failed: " + (error && error.message ? error.message : "unknown error") }; }
});
ipcMain.handle("browser:open-devtools", () => {
  const wc = activeContents();
  if (!wc || wc.isDestroyed()) return { ok: false };
  wc.openDevTools({ mode: "detach" });
  return { ok: true };
});
ipcMain.handle("updater:version", () => app.getVersion());
app.whenReady().then(async () => {
  if (!gotSingleInstanceLock) return;
  await loadSavedSession();
  createWindow();
  const announcementPoll = setInterval(() => refreshOpenAnnouncementTabs().catch(() => {}), 15000);
  announcementPoll.unref();
  const systemNotificationPoll = setInterval(() => pollSystemNotifications().catch(() => {}), 120000);
  systemNotificationPoll.unref();
  setTimeout(() => pollSystemNotifications().catch(() => {}), 4000);
  if (app.isPackaged) setTimeout(() => autoUpdater.checkForUpdates().catch(() => {}), 5000);
});
app.on("open-file", (event, filePath) => {
  event.preventDefault();
  const target = normalizeExternalFileArgument(filePath);
  if (!target) return;
  if (mainWindow && !mainWindow.isDestroyed()) openTab(target, true);
  else pendingExternalFile = target;
});
app.on("second-instance", (_event, commandLine) => {
  const externalUrl = commandLine.find(isHttpUrl);
  const externalFile = commandLine.map(normalizeExternalFileArgument).find(Boolean);
  const externalTarget = externalUrl || externalFile;
  if (externalTarget) {
    if (mainWindow && !mainWindow.isDestroyed()) {
      openTab(externalTarget, true);
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    } else {
      pendingExternalUrl = externalUrl || null;
      pendingExternalFile = externalFile || null;
      createWindow();
    }
  } else if (mainWindow && !mainWindow.isDestroyed()) {
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  }
});
app.on("before-quit", () => { if (sessionSaveTimer) clearTimeout(sessionSaveTimer); if (tabs.size > 0) saveSessionSync(); });
app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
app.on("activate", () => { if (BrowserWindow.getAllWindows().length === 0) createWindow(); });
