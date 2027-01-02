const tabsElement = document.getElementById("tabs");
const addressInput = document.getElementById("address");
const viewport = document.getElementById("pageViewport");

// Native page content is a separate Electron WebContentsView. CSS overlays cannot cover it,
// so every app-owned modal must hide that view while open.
const neoOpenOverlays = new Set();
const neoFocusReturnTargets = new Map();
let currentBrowserLanguage = (() => {
  try {
    const saved = localStorage.getItem("neofind.browserLanguage");
    return ["en", "pl", "es", "fr"].includes(saved) ? saved : "en";
  } catch { return "en"; }
})();
let historySavingDisabled = true;
let historyPreferencesReady = false;
let personalizationPreferences = null;
let currentNewTabBackground = "classic";
function neoPrefersReducedMotion() {
  return typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}
function getVisibleNeoModal() {
  const modals = Array.from(document.querySelectorAll('[role="dialog"][aria-modal="true"]'));
  return modals.filter(modal => !modal.classList.contains("hidden") && !modal.hidden && modal.getClientRects().length).pop() || null;
}
function getNeoModalFocusable(modal) {
  return Array.from(modal.querySelectorAll('a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'))
    .filter(element => element.getClientRects().length && element.getAttribute("aria-hidden") !== "true");
}
function trapModalFocus(event) {
  if (event.key !== "Tab") return;
  const modal = getVisibleNeoModal();
  if (!modal) return;
  const focusable = getNeoModalFocusable(modal);
  if (!focusable.length) {
    event.preventDefault();
    modal.tabIndex = -1;
    modal.focus();
    return;
  }
  const first = focusable[0];
  const last = focusable[focusable.length - 1];
  const active = document.activeElement;
  if (event.shiftKey && (active === first || !modal.contains(active))) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && (active === last || !modal.contains(active))) {
    event.preventDefault();
    first.focus();
  }
}
document.addEventListener("keydown", trapModalFocus, true);
window.neoSetModalOpen = (key, isOpen) => {
  const wasOpen = neoOpenOverlays.has(key);
  if (isOpen && !wasOpen) neoFocusReturnTargets.set(key, document.activeElement);
  if (isOpen) neoOpenOverlays.add(key);
  else neoOpenOverlays.delete(key);
  if (neoOpenOverlays.size) window.neoBrowser.hideContent();
  else window.neoBrowser.showContent();
  if (isOpen) {
    requestAnimationFrame(() => {
      const modal = getVisibleNeoModal();
      if (modal && !modal.contains(document.activeElement)) {
        const focusable = getNeoModalFocusable(modal);
        if (focusable.length) focusable[0].focus();
        else { modal.tabIndex = -1; modal.focus(); }
      }
    });
  } else if (!neoOpenOverlays.size) {
    const targets = Array.from(neoFocusReturnTargets.values()).reverse();
    neoFocusReturnTargets.clear();
    requestAnimationFrame(() => {
      const target = targets.find(element => element && document.contains(element) && element.getClientRects().length);
      if (target && typeof target.focus === "function") target.focus();
    });
  }
};

const neoRecommendationBar=document.getElementById("neoRecommendationBar");
const neoRecommendationButton=document.getElementById("neoRecommendationButton");
const neoRecommendationDetails=document.getElementById("neoRecommendationDetails");
const neoRecommendationSites=[
  {match:h=>h==="cyrber.com"||h==="app.cyrber.com",category:{en:"Cybersecurity",pl:"Cyberbezpieczeństwo",es:"Ciberseguridad",fr:"Cybersécurité"}},
  {match:h=>h==="metalpro.com.pl",category:{en:"Transport",pl:"Transport",es:"Transporte",fr:"Transport"}},
  {match:h=>/(^|\.)allegro\.[a-z.]+$/i.test(h),category:{en:"Online shopping",pl:"Zakupy online",es:"Compras online",fr:"Achats en ligne"}},
  {match:h=>/(^|\.)spotify\.[a-z.]+$/i.test(h),category:{en:"Music",pl:"Muzyka",es:"Música",fr:"Musique"}},
  {match:h=>/(^|\.)netflix\.[a-z.]+$/i.test(h),category:{en:"Movies",pl:"Filmy",es:"Películas",fr:"Films"}},
  {match:h=>h==="citihandlowy.pl"||h.endsWith(".citihandlowy.pl"),category:{en:"Finance",pl:"Finanse",es:"Finanzas",fr:"Finance"}},
  {match:h=>h==="r.pl"||h.endsWith(".r.pl"),category:{en:"Travel",pl:"Podróże",es:"Viajes",fr:"Voyages"}}
];
const neoRecommendationWords={
  en:{label:"Recommended by NeoFind",for:"Recommended for: "},
  pl:{label:"Polecane przez NeoFind",for:"Polecane do: "},
  es:{label:"Recomendado por NeoFind",for:"Recomendado para: "},
  fr:{label:"Recommandé par NeoFind",for:"Recommandé pour : "}
};
function normalizeNeoRecommendationHost(url) {
  try { return new URL(url).hostname.toLowerCase().replace(/^www\./, ""); }
  catch { return ""; }
}
function renderNeoRecommendation(url){
  const host=normalizeNeoRecommendationHost(url);
  const site=neoRecommendationSites.find(item=>item.match(host));
  if(!site){neoRecommendationBar.hidden=true;neoRecommendationDetails.hidden=true;neoRecommendationButton.setAttribute("aria-expanded","false");return;}
  const lang=neoRecommendationWords[currentBrowserLanguage]?currentBrowserLanguage:"en";
  const words=neoRecommendationWords[lang];
  neoRecommendationButton.textContent=words.label;
  neoRecommendationDetails.textContent=words.for+(site.category[lang]||site.category.en);
  neoRecommendationBar.hidden=false;
  neoRecommendationDetails.hidden=true;
  neoRecommendationButton.setAttribute("aria-expanded","false");
}
neoRecommendationButton.addEventListener("click",()=>{
  const opening=neoRecommendationDetails.hidden;
  neoRecommendationDetails.hidden=!opening;
  neoRecommendationButton.setAttribute("aria-expanded",String(opening));
});

function renderTabs(state) {
  const focusedTab = document.activeElement && document.activeElement.closest ? document.activeElement.closest(".tab") : null;
  const focusedTabId = focusedTab && tabsElement.contains(focusedTab) ? focusedTab.dataset.tabId : null;
  tabsElement.replaceChildren();
  for (const tab of state.tabs) {
    const item = document.createElement("div");
    item.className = "tab" + (tab.id === state.activeTabId ? " active" : "") + (tab.pinned ? " pinned" : "") + (tab.isPrivate ? " private-tab" : "");
    item.title = (tab.isPrivate ? "Private tab · " : "") + (tab.url || "about:blank");
    item.draggable = true;
    item.dataset.tabId = String(tab.id);
    item.id = "neo-browser-tab-" + tab.id;
    item.setAttribute("role", "tab");
    item.setAttribute("aria-selected", String(tab.id === state.activeTabId));
    item.tabIndex = -1;
    if (tab.id === state.activeTabId) item.tabIndex = 0;
    item.addEventListener("click", () => { item.focus(); window.neoBrowser.switchTab(tab.id); });
    item.addEventListener("keydown", event => {
      if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
      event.preventDefault();
      const current = state.tabs.findIndex(candidate => candidate.id === tab.id);
      const nextIndex = event.key === "Home" ? 0
        : event.key === "End" ? state.tabs.length - 1
        : event.key === "ArrowLeft" ? (current - 1 + state.tabs.length) % state.tabs.length
        : (current + 1) % state.tabs.length;
      const next = state.tabs[nextIndex];
      if (next) window.neoBrowser.switchTab(next.id);
    });
    item.addEventListener("contextmenu", (event) => { event.preventDefault(); showTabContextMenu(event.clientX, event.clientY, tab); });
    item.addEventListener("dragstart", (event) => { event.dataTransfer.setData("text/plain", String(tab.id)); event.dataTransfer.effectAllowed = "move"; item.classList.add("dragging"); });
    item.addEventListener("dragend", () => { item.classList.remove("dragging"); tabsElement.querySelectorAll(".drag-over").forEach((el) => el.classList.remove("drag-over")); });
    item.addEventListener("dragover", (event) => { event.preventDefault(); item.classList.add("drag-over"); });
    item.addEventListener("dragleave", () => item.classList.remove("drag-over"));
    item.addEventListener("drop", (event) => { event.preventDefault(); item.classList.remove("drag-over"); const from = Number(event.dataTransfer.getData("text/plain")); const to = Number(item.dataset.tabId); if (from && to && from !== to) window.neoBrowser.reorderTabs(from, to); });

    const title = document.createElement("span");
    title.className = "tab-title";
    title.textContent = tab.isHomeTab ? "New Tab" : (tab.loading ? (tab.title || "Loading") + " ·" : (tab.title || "New Tab"));

    const close = document.createElement("button");
    close.className = "tab-close";
    close.type = "button";
    close.tabIndex = tab.id === state.activeTabId ? 0 : -1;
    close.textContent = "×";
    close.title = "Close tab";
    close.setAttribute("aria-label", "Close " + (tab.title || "tab"));
    close.addEventListener("click", (event) => {
      event.stopPropagation();
      window.neoBrowser.closeTab(tab.id);
    });
    item.append(title, close);
    tabsElement.append(item);
  }
  if (focusedTabId) {
    const replacement = Array.from(tabsElement.querySelectorAll(".tab")).find(item => item.dataset.tabId === focusedTabId);
    if (replacement) replacement.focus();
  }

  const active = state.tabs.find((tab) => tab.id === state.activeTabId);
  if (active && document.activeElement !== addressInput) addressInput.value = active.url || "";
  renderNeoRecommendation(active ? active.url : "");
  document.getElementById("back").disabled = !active || !active.canGoBack;
  document.getElementById("forward").disabled = !active || !active.canGoForward;
}


// One core bookmark store. Legacy stores are merged without deleting their backups.
const pageBookmarksKey = "neofind.pageBookmarks";
const BOOKMARK_LIMIT = 200;
const bookmarkButton = document.getElementById("bookmarkCurrent");
const bookmarksBar = document.getElementById("bookmarksBar");
function normalizeBookmark(entry) {
  if (!entry || typeof entry.url !== "string") return null;
  try {
    const url = new URL(entry.url);
    if (!["http:", "https:"].includes(url.protocol)) return null;
    return { url: url.href, title: String(entry.title || url.hostname).slice(0, 300) };
  } catch { return null; }
}
function readBookmarkStore(key) {
  try {
    const items = JSON.parse(localStorage.getItem(key) || "[]");
    return Array.isArray(items) ? items.map(normalizeBookmark).filter(Boolean) : [];
  } catch { return []; }
}
function readPageBookmarks() {
  return readBookmarkStore(pageBookmarksKey);
}
function readBookmarkDeletions() {
  try {
    const value = JSON.parse(localStorage.getItem("neofind.bookmarkDeletions") || "[]");
    return Array.isArray(value) ? value.filter(item => typeof item === "string") : [];
  } catch { return []; }
}
function rememberBookmarkDeletion(url) {
  const deleted = new Set(readBookmarkDeletions());
  deleted.add(url);
  localStorage.setItem("neofind.bookmarkDeletions", JSON.stringify(Array.from(deleted).slice(-1000)));
}
function clearBookmarkDeletion(url) {
  const deleted = readBookmarkDeletions().filter(item => item !== url);
  localStorage.setItem("neofind.bookmarkDeletions", JSON.stringify(deleted));
}
function migrateBookmarkStores() {
  const merged = new Map();
  const deleted = new Set(readBookmarkDeletions());
  for (const key of [pageBookmarksKey, "neofind.importedBookmarks", "neofind.bookmarks"]) {
    for (const bookmark of readBookmarkStore(key)) {
      if (!deleted.has(bookmark.url) && !merged.has(bookmark.url)) merged.set(bookmark.url, bookmark);
    }
  }
  const items = Array.from(merged.values()).slice(0, BOOKMARK_LIMIT);
  localStorage.setItem(pageBookmarksKey, JSON.stringify(items));
  localStorage.setItem("neofind.bookmarksMigratedV1", "true");
  return items;
}
function removePageBookmark(index) {
  const items = readPageBookmarks();
  if (index < 0 || index >= items.length) return;
  const removed = items.splice(index, 1)[0];
  rememberBookmarkDeletion(removed.url);
  localStorage.setItem(pageBookmarksKey, JSON.stringify(items));
  renderPageBookmarks();
  updateBookmarkButton(lastTabsState);
}
function renderPageBookmarks() {
  if (!bookmarksBar) return;
  bookmarksBar.replaceChildren();
  readPageBookmarks().forEach((entry, index) => {
    const link = document.createElement("button");
    link.type = "button";
    link.className = "bookmark-chip";
    link.title = entry.url + " · Right-click or press Delete to remove";
    link.setAttribute("aria-label", "Open bookmark " + (entry.title || entry.url));
    const favicon = document.createElement("img");
    favicon.alt = "";
    favicon.src = "icon_round.png";
    favicon.onerror = () => { favicon.style.display = "none"; };
    const label = document.createElement("span");
    label.textContent = entry.title || entry.url;
    link.append(favicon, label);
    link.addEventListener("click", () => window.neoBrowser.navigate(entry.url));
    link.addEventListener("contextmenu", event => {
      event.preventDefault();
      removePageBookmark(index);
    });
    link.addEventListener("keydown", event => {
      if (event.key === "Delete" || event.key === "Backspace") {
        event.preventDefault();
        removePageBookmark(index);
      }
    });
    bookmarksBar.append(link);
  });
  requestAnimationFrame(updateViewportBounds);
}
function updateBookmarkButton(state) {
  if (!bookmarkButton) return;
  const active = state && (state.tabs || []).find(tab => tab.id === state.activeTabId);
  const url = active && !active.isPrivate && /^https?:\/\//i.test(active.url || "") ? active.url : "";
  const saved = url && readPageBookmarks().some(item => item.url === url);
  bookmarkButton.disabled = !url;
  bookmarkButton.textContent = saved ? "★" : "☆";
  bookmarkButton.classList.toggle("is-bookmarked", !!saved);
  bookmarkButton.setAttribute("aria-pressed", String(!!saved));
  bookmarkButton.title = url ? (saved ? "Remove bookmark" : "Bookmark this page") : "Bookmarks are unavailable on this page";
}
bookmarkButton?.addEventListener("click", () => {
  const active = lastTabsState && (lastTabsState.tabs || []).find(tab => tab.id === lastTabsState.activeTabId);
  if (!active || active.isPrivate || !/^https?:\/\//i.test(active.url || "")) return;
  const items = readPageBookmarks();
  const existing = items.findIndex(item => item.url === active.url);
  if (existing >= 0) {
    const removed = items.splice(existing, 1)[0];
    rememberBookmarkDeletion(removed.url);
  } else {
    clearBookmarkDeletion(active.url);
    items.unshift({ url: active.url, title: active.title || new URL(active.url).hostname });
    window.neoBrowser.awardBrowserXp("browser_bookmark_add").catch(()=>{});
    completeGtaMission("vice-city-tour");
  }
  localStorage.setItem(pageBookmarksKey, JSON.stringify(items.slice(0, BOOKMARK_LIMIT)));
  renderPageBookmarks();
  updateBookmarkButton(lastTabsState);
});
migrateBookmarkStores();
renderPageBookmarks();

// Tab context menu: duplicate and pin actions live on right-click.
let tabContextTarget = null;
let tabContextMenu = document.getElementById("tabContextMenu");
if (!tabContextMenu) {
  tabContextMenu = document.createElement("div");
  tabContextMenu.id = "tabContextMenu";
  tabContextMenu.className = "tab-context-menu hidden";
  tabContextMenu.setAttribute("role", "menu");
  tabContextMenu.innerHTML = '<button type="button" data-tab-action="duplicate" role="menuitem">Duplicate tab</button><button type="button" data-tab-action="pin" role="menuitem">Pin tab</button>';
  document.body.append(tabContextMenu);
}
function showTabContextMenu(x, y, tab) {
  tabContextTarget = tab;
  const pinAction = tabContextMenu.querySelector('[data-tab-action="pin"]');
  pinAction.textContent = tab.pinned ? "Unpin tab" : "Pin tab";
  tabContextMenu.classList.remove("hidden");
  const width = tabContextMenu.offsetWidth || 180, height = tabContextMenu.offsetHeight || 80;
  tabContextMenu.style.left = Math.max(6, Math.min(x, window.innerWidth - width - 6)) + "px";
  tabContextMenu.style.top = Math.max(6, Math.min(y, window.innerHeight - height - 6)) + "px";
}
tabContextMenu.addEventListener("click", async (event) => {
  const button = event.target.closest("[data-tab-action]");
  if (!button || !tabContextTarget) return;
  const target = tabContextTarget;
  tabContextMenu.classList.add("hidden");
  if (button.dataset.tabAction === "duplicate") await window.neoBrowser.duplicateTab(target.id);
  if (button.dataset.tabAction === "pin") await window.neoBrowser.togglePinTab(target.id);
});
document.addEventListener("click", (event) => { if (!tabContextMenu.contains(event.target)) tabContextMenu.classList.add("hidden"); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape") tabContextMenu.classList.add("hidden"); });
window.addEventListener("blur", () => tabContextMenu.classList.add("hidden"));

function updateViewportBounds() {
  const rect = viewport.getBoundingClientRect();
  window.neoBrowser.setBounds({ x: rect.left, y: rect.top, width: rect.width, height: rect.height });
}

document.getElementById("addressForm").addEventListener("submit", (event) => {
  event.preventDefault();
  // Main owns address-vs-query classification and the selected search provider.
  window.neoBrowser.navigate(addressInput.value);
  addressInput.blur();
});

const adBlockCounterButton = document.getElementById("adBlockCounter");
const adBlockCounterValue = document.getElementById("adBlockCounterValue");
const adBlockStatsOverlay = document.getElementById("adBlockStatsOverlay");
function renderCurrentTabAdCount(count) {
  const value = Math.max(0, Number(count) || 0);
  adBlockCounterValue.textContent = value > 999 ? "999+" : String(value);
  adBlockCounterValue.dataset.tabCount = String(value);
  const sessionTotal = Number(adBlockCounterValue.dataset.sessionTotal) || 0;
  adBlockCounterButton.title = value + " requests blocked on this tab; " + sessionTotal + " blocked this session. Click for details.";
  const tabTotal = document.getElementById("adBlockCurrentTab");
  if (tabTotal) tabTotal.textContent = value.toLocaleString();
}
function renderAdBlockStats(stats) {
  const value = stats && Number.isFinite(Number(stats.total)) ? Math.max(0, Number(stats.total)) : 0;
  adBlockCounterValue.dataset.sessionTotal = String(value);
  document.getElementById("adBlockTotal").textContent = value.toLocaleString();
  const sessionTotal = document.getElementById("adBlockSessionSummary");
  if (sessionTotal) sessionTotal.textContent = value.toLocaleString();
  const current = lastTabsState && (lastTabsState.tabs || []).find(tab => tab.id === lastTabsState.activeTabId);
  renderCurrentTabAdCount(current ? current.blockedAdCount : 0);
  const list = document.getElementById("adBlockRecentList");
  list.replaceChildren();
  const recent = stats && Array.isArray(stats.recent) ? stats.recent : [];
  if (!recent.length) {
    const empty = document.createElement("p");
    empty.className = "empty-list";
    empty.textContent = "No blocked requests yet. Visit a page that loads known ad or tracker services.";
    list.append(empty);
    return;
  }
  for (const item of recent) {
    const row = document.createElement("div");
    row.className = "adblock-recent-row";
    const details = document.createElement("div");
    const host = document.createElement("strong");
    host.textContent = item.host || item.url || "Unknown request";
    const path = document.createElement("small");
    path.textContent = item.url || "";
    details.append(host, path);
    const time = document.createElement("time");
    time.dateTime = new Date(Number(item.time) || Date.now()).toISOString();
    time.textContent = new Date(Number(item.time) || Date.now()).toLocaleTimeString();
    row.append(details, time);
    list.append(row);
  }
}
async function refreshAdBlockStats() {
  try { renderAdBlockStats(await window.neoBrowser.getAdBlockStats()); }
  catch { renderAdBlockStats({ total: 0, recent: [] }); }
}
function openAdBlockStats() {
  adBlockStatsOverlay.classList.remove("hidden");
  window.neoSetModalOpen("adblock-stats", true);
  refreshAdBlockStats();
}
function closeAdBlockStats() {
  adBlockStatsOverlay.classList.add("hidden");
  window.neoSetModalOpen("adblock-stats", false);
}
adBlockCounterButton.addEventListener("click", openAdBlockStats);
document.getElementById("closeAdBlockStats").addEventListener("click", closeAdBlockStats);
adBlockStatsOverlay.addEventListener("click", event => { if (event.target === adBlockStatsOverlay) closeAdBlockStats(); });
window.neoBrowser.onAdBlockState(renderAdBlockStats);
window.neoBrowser.onAdBlockCount(stats => {
  if (lastTabsState && stats && stats.tabId === lastTabsState.activeTabId) {
    renderCurrentTabAdCount(stats.tabCount);
  }
});
refreshAdBlockStats();

const sitePermissionsButton = document.getElementById("sitePermissionsButton");
const sitePermissionsOverlay = document.getElementById("sitePermissionsOverlay");
const sitePermissionFields = {
  camera: document.getElementById("permissionCamera"),
  microphone: document.getElementById("permissionMicrophone"),
  geolocation: document.getElementById("permissionGeolocation"),
  notifications: document.getElementById("permissionNotifications")
};
let activeSitePermissionOrigin = "";
let siteSecurityGeneration = 0;
function closeSitePermissions() { siteSecurityGeneration++; sitePermissionsOverlay.classList.add("hidden"); window.neoSetModalOpen("site-permissions", false); }

async function refreshSiteSecurityStatus() {
  const generation = ++siteSecurityGeneration;
  const requestTabId = lastTabsState && lastTabsState.activeTabId;
  const connection = document.getElementById("siteSecurityConnection");
  const message = document.getElementById("siteSecurityMessage");
  const certificate = document.getElementById("siteSecurityCertificate");
  const subject = document.getElementById("siteSecuritySubject");
  const expiry = document.getElementById("siteSecurityExpiry");
  connection.className = "security-pill unknown";
  connection.textContent = "Checking…";
  message.textContent = "Checking HTTPS and certificate status…";
  certificate.textContent = "Checking…";
  subject.textContent = "Not checked";
  expiry.textContent = "Not checked";
  try {
    const result = await window.neoBrowser.getSiteSecurityForActiveSite();
    if (generation !== siteSecurityGeneration || requestTabId !== (lastTabsState && lastTabsState.activeTabId)) return;
    if (result && result.stale) {
      connection.className = "security-pill unknown";
      connection.textContent = "Unknown";
      message.textContent = result.message;
      certificate.textContent = "Not checked";
      subject.textContent = "Not checked";
      expiry.textContent = "Not checked";
      return;
    }
    if (result && result.tabId !== undefined && result.tabId !== requestTabId) return;
    if (!result || !result.ok) {
      connection.className = "security-pill unknown";
      connection.textContent = "Unknown";
      message.textContent = result && result.message ? result.message : "Open a website to inspect its connection.";
      certificate.textContent = "Not checked";
      return;
    }
    if (result.certificate === "not-applicable") {
      connection.className = "security-pill warning";
      connection.textContent = "Not secure";
      certificate.textContent = "Not applicable";
      message.textContent = result.message;
      subject.textContent = "No HTTPS certificate";
      expiry.textContent = "Not applicable";
      return;
    }
    const details = result.details || {};
    if (result.certificate === "valid") {
      connection.className = "security-pill secure";
      connection.textContent = "Secure";
      certificate.textContent = "Valid";
      message.textContent = "HTTPS is active and the certificate passed the browser's trust and date checks.";
    } else if (result.certificate === "invalid") {
      connection.className = "security-pill warning";
      connection.textContent = "Check needed";
      certificate.textContent = "INVALID";
      message.textContent = "The certificate did not pass trust or validity-date checks. Avoid entering sensitive information.";
    } else {
      connection.className = "security-pill unknown";
      connection.textContent = "Unknown";
      certificate.textContent = "Could not verify";
      message.textContent = details.message || "The certificate could not be checked right now.";
    }
    subject.textContent = details.subject || "Unknown";
    expiry.textContent = details.validTo ? new Date(details.validTo).toLocaleDateString() : "Unknown";
  } catch (error) {
    if (generation !== siteSecurityGeneration || requestTabId !== (lastTabsState && lastTabsState.activeTabId)) return;
    connection.className = "security-pill unknown";
    connection.textContent = "Unknown";
    message.textContent = "Could not check the certificate: " + String(error.message || error);
    certificate.textContent = "Could not verify";
  }
}

async function openSitePermissions() {
  const status = document.getElementById("sitePermissionsStatus");
  status.textContent = "Loading permissions…";
  sitePermissionsOverlay.classList.remove("hidden"); window.neoSetModalOpen("site-permissions", true);
  refreshSiteSecurityStatus();
  try {
    const result = await window.neoBrowser.getSitePermissionsForActiveSite();
    if (!result || !result.ok) {
      activeSitePermissionOrigin = "";
      document.getElementById("sitePermissionsOrigin").textContent = result && result.message ? result.message : "Open a website first.";
      Object.values(sitePermissionFields).forEach(field => { field.value = "ask"; });
      status.textContent = "Navigate to a website to manage its permissions.";
      document.getElementById("saveSitePermissions").disabled = true;
      return;
    }
    activeSitePermissionOrigin = result.origin;
    document.getElementById("sitePermissionsOrigin").textContent = result.origin;
    for (const [key, field] of Object.entries(sitePermissionFields)) field.value = result.permissions[key] || "ask";
    const secure = result.secure;
    sitePermissionFields.camera.disabled = !secure;
    sitePermissionFields.microphone.disabled = !secure;
    status.textContent = secure ? "Changes apply only to this site and reload the current page." : "Camera and microphone can only be allowed on HTTPS or localhost.";
    document.getElementById("saveSitePermissions").disabled = false;
  } catch (error) {
    status.textContent = "Could not load permissions: " + String(error.message || error);
  }
}
sitePermissionsButton.addEventListener("click", openSitePermissions);
document.getElementById("closeSitePermissions").addEventListener("click", closeSitePermissions);
sitePermissionsOverlay.addEventListener("click", event => { if (event.target === sitePermissionsOverlay) closeSitePermissions(); });
document.getElementById("saveSitePermissions").addEventListener("click", async () => {
  const status = document.getElementById("sitePermissionsStatus");
  if (!activeSitePermissionOrigin) return;
  const values = Object.fromEntries(Object.entries(sitePermissionFields).map(([key, field]) => [key, field.value === "ask" ? null : field.value === "allow"]));
  status.textContent = "Saving permissions…";
  const result = await window.neoBrowser.setSitePermissionsForActiveSite(values);
  if (!result || !result.ok) { status.textContent = result && result.message ? result.message : "Could not save permissions."; return; }
  status.textContent = "Saved for " + result.origin + ". Reloading the page…";
  closeSitePermissions();
});
document.getElementById("resetSitePermissions").addEventListener("click", async () => {
  Object.values(sitePermissionFields).forEach(field => { field.value = "ask"; });
  const status = document.getElementById("sitePermissionsStatus");
  if (!activeSitePermissionOrigin) { status.textContent = "Open a website first."; return; }
  const result = await window.neoBrowser.setSitePermissionsForActiveSite({ camera: null, microphone: null, geolocation: null, notifications: null });
  if (!result || !result.ok) status.textContent = result && result.message ? result.message : "Could not reset permissions.";
  else { status.textContent = "Reset to ask."; closeSitePermissions(); }
});
document.getElementById("go").addEventListener("click", () => window.neoBrowser.navigate(addressInput.value));
document.getElementById("newTab").addEventListener("click", () => { const destination = localStorage.getItem("neofind.newTabDestination") || (localStorage.getItem("neofind.newTabOpensNeoFind") === "true" ? "neofind" : "newtab"); window.neoBrowser.createTab(destination === "neofind" ? "about:home" : destination === "blank" ? "about:blank" : "about:newtab"); });
let lastTabsState = null;
document.getElementById("back").addEventListener("click", () => window.neoBrowser.back());
document.getElementById("forward").addEventListener("click", () => window.neoBrowser.forward());
document.getElementById("reload").addEventListener("click", () => window.neoBrowser.reload());
document.getElementById("home").addEventListener("click", () => window.neoBrowser.home());
document.getElementById("brandHome").addEventListener("click", () => window.neoBrowser.home());

window.neoBrowser.onTabsState((state)=>{
  lastTabsState = state;
  renderTabs(state);
  updateBookmarkButton(state);
  const activeRecommendationTab=(state.tabs||[]).find(tab=>tab.id===state.activeTabId);
  renderNeoRecommendation(activeRecommendationTab ? activeRecommendationTab.url : "");
  const activeForAdCount = (state.tabs || []).find(tab => tab.id === state.activeTabId);
  renderCurrentTabAdCount(activeForAdCount ? activeForAdCount.blockedAdCount : 0);
  if (historyPreferencesReady && !isHistorySavingDisabled() && activeForAdCount && !activeForAdCount.isPrivate && /^https?:/i.test(activeForAdCount.url || "")) {
    window.neoBrowser.recordRecentSite({ url: activeForAdCount.url, title: activeForAdCount.title || activeForAdCount.url }).catch(() => {});
  }
  if (state.activeTabId !== nativeShopTabId) {
    selectNativeShopTab(state.activeTabId);
    refreshNativeShop();
  }
  updateGtaMissionsFromTabs(state);
});
window.addEventListener("resize", updateViewportBounds);
if (typeof ResizeObserver === "function") {
  const viewportObserver = new ResizeObserver(() => updateViewportBounds());
  viewportObserver.observe(viewport);
  const chrome = document.querySelector(".chrome");
  if (chrome) viewportObserver.observe(chrome);
}
requestAnimationFrame(updateViewportBounds);
setTimeout(updateViewportBounds, 250);


const settingsPanel = document.getElementById("settingsPanel");
const importStatus = document.getElementById("importStatus");
const bookmarkStoreKey = "neofind.importedBookmarks";
const historyStoreKey = "neofind.importedHistory";
const browserThemeKey = "neofind.browserTheme";
const themeSelect = document.getElementById("browserTheme");
const newTabBackgroundKey = "neofind.newTabBackground";
const premiumOnlyBrowserThemes = new Set(["prism","neon","candy","galaxy","lava","ice"]);
const goldOnlyBrowserThemes = new Set(["gold","oceanic","dream","hologram"]);
let browserPremiumThemeAccess = false;
let browserGoldThemeAccess = false;
let preferredBrowserTheme = localStorage.getItem(browserThemeKey) || "midnight";
function isBrowserThemeLocked(theme) {
  return (premiumOnlyBrowserThemes.has(theme) && !browserPremiumThemeAccess)
    || (goldOnlyBrowserThemes.has(theme) && !browserGoldThemeAccess);
}
function refreshBrowserThemeOptions() {
  Array.from(themeSelect.options).forEach(option => {
    option.disabled = isBrowserThemeLocked(option.value);
  });
}
function applyBrowserTheme(theme, persist = true) {
  const allowed = ["midnight","ocean","purple","light","aurora","nord","lavender","rose","sunset","ember","forest","sakura","paper","cyber","space","matrix","prism","neon","candy","galaxy","lava","ice","gold","oceanic","dream","hologram","gta6"];
  const requested = allowed.includes(theme) ? theme : "midnight";
  const locked = isBrowserThemeLocked(requested);
  const value = locked ? "midnight" : requested;
  document.body.dataset.theme = value;
  themeSelect.value = value;
  refreshBrowserThemeOptions();
  if (persist && !locked) {
    preferredBrowserTheme = value;
    try { localStorage.setItem(browserThemeKey, value); } catch {}
  }
  return value;
}
function refreshBrowserThemeAccess() {
  refreshBrowserThemeOptions();
  if (!isBrowserThemeLocked(preferredBrowserTheme)) {
    applyBrowserTheme(preferredBrowserTheme, false);
  } else if (isBrowserThemeLocked(themeSelect.value)) {
    applyBrowserTheme("midnight", false);
  }
}
function setBrowserPremiumThemeAccess(active) {
  browserPremiumThemeAccess = active === true;
  refreshBrowserThemeAccess();
}
function setBrowserGoldThemeAccess(active) {
  browserGoldThemeAccess = active === true;
  refreshBrowserThemeAccess();
}
applyBrowserTheme(preferredBrowserTheme, false);
themeSelect.addEventListener("change", () => {
  const applied = applyBrowserTheme(themeSelect.value);
  if (applied === "gta6") completeGtaMission("new-look");
});
const backgroundChoiceButtons = Array.from(document.querySelectorAll("[data-bg-choice]"));
function applyNewTabBackground(name) {
  const allowed = ["classic", "mountains", "sunset", "beach", "snow", "sky"];
  const selected = allowed.includes(name) ? name : "classic";
  currentNewTabBackground = selected;
  backgroundChoiceButtons.forEach(button => {
    const selectedButton = button.dataset.bgChoice === selected;
    button.classList.toggle("selected", selectedButton);
    button.setAttribute("aria-pressed", String(selectedButton));
  });
  return selected;
}
applyNewTabBackground(localStorage.getItem(newTabBackgroundKey) || "classic");
backgroundChoiceButtons.forEach(button => button.addEventListener("click", async () => {
  const previous = currentNewTabBackground;
  const next = applyNewTabBackground(button.dataset.bgChoice);
  if (next === previous) return;
  backgroundChoiceButtons.forEach(item => { item.disabled = true; });
  document.getElementById("personalizationStatus").textContent = "";
  try {
    const state = await window.neoBrowser.setPreferences({ newTabBackground: next });
    applyNewTabBackground(state.newTabBackground);
    try { localStorage.setItem(newTabBackgroundKey, state.newTabBackground); } catch {}
    window.neoBrowser.awardBrowserXp("browser_wallpaper_change").catch(() => {});
  } catch (error) {
    applyNewTabBackground(previous);
    document.getElementById("personalizationStatus").textContent = "Could not save the New Tab background: " + String(error.message || error);
  } finally { backgroundChoiceButtons.forEach(item => { item.disabled = false; }); }
}));

const gtaMissionStorageKey = "neofind.gta6Missions.v1";
const gtaMissions = [
  { id:"first-drive", title:"First Drive", objective:"Open 3 different websites in separate tabs." },
  { id:"vice-city-tour", title:"Vice City Tour", objective:"Visit a website and add it to bookmarks." },
  { id:"new-look", title:"New Look", objective:"Equip the GTA VI: Vice City browser theme." },
  { id:"night-shift", title:"Night Shift", objective:"Open NeoFind settings and explore Personalize." },
  { id:"full-garage", title:"Full Garage", objective:"Keep 5 browser tabs open at the same time." }
];
const gtaVisitedSites = new Set();
function readGtaMissionState() {
  try {
    const state = JSON.parse(localStorage.getItem(gtaMissionStorageKey) || "{}");
    return state && typeof state === "object" && !Array.isArray(state) ? state : {};
  } catch { return {}; }
}
function completeGtaMission(id) {
  if (!gtaMissions.some(mission => mission.id === id)) return;
  const state = readGtaMissionState();
  if (state[id] === true) return;
  state[id] = true;
  localStorage.setItem(gtaMissionStorageKey, JSON.stringify(state));
  renderGtaMissions();
}
function updateGtaMissionsFromTabs(state) {
  for (const tab of state.tabs || []) {
    if (!tab.isPrivate && /^https?:/i.test(tab.url || "")) gtaVisitedSites.add(tab.url);
  }
  if (gtaVisitedSites.size >= 3) completeGtaMission("first-drive");
  if ((state.tabs || []).filter(tab => !tab.isPrivate).length >= 5) completeGtaMission("full-garage");
}
function renderGtaMissions(){
  const host=document.getElementById("gtaMissionBoard"); if(!host)return;
  const state=readGtaMissionState();
  host.replaceChildren();
  gtaMissions.forEach(mission=>{
    const row=document.createElement("article"); row.className="gta-mission";
    const info=document.createElement("div");
    const title=document.createElement("strong"); title.textContent=mission.title;
    const desc=document.createElement("small"); desc.textContent=mission.objective;
    info.append(title,desc);
    const status=document.createElement("span");
    status.className="gta-mission-reward";
    status.textContent=state[mission.id] === true ? "Completed" : "In progress";
    row.append(info,status); host.append(row);
  });
  const note=document.createElement("p");
  note.className="gta-mission-note";
  note.textContent="Local objectives only — no XP is awarded in this version.";
  host.append(note);
}
renderGtaMissions();


async function renderBlockedNotifications() {
  const host = document.getElementById("blockedNotificationsList");
  const status = document.getElementById("blockedNotificationsStatus");
  if (!host) return;
  host.replaceChildren();
  let origins = [];
  try { origins = await window.neoBrowser.getBlockedNotificationOrigins(); } catch {}
  if (!Array.isArray(origins) || origins.length === 0) {
    const empty = document.createElement("p"); empty.className = "empty-list";
    empty.textContent = "No websites are blocked from showing notifications."; host.append(empty);
    if (status) status.textContent = ""; return;
  }
  origins.forEach((origin) => {
    const row = document.createElement("div"); row.className = "blocked-notification-row";
    const label = document.createElement("span"); label.textContent = origin;
    const button = document.createElement("button"); button.type = "button"; button.className = "secondary-button"; button.textContent = "Unblock";
    button.addEventListener("click", async () => { button.disabled = true; const result = await window.neoBrowser.unblockNotificationOrigin(origin); if (result && result.ok) await renderBlockedNotifications(); else { button.disabled = false; if (status) status.textContent = "Could not unblock this website."; } });
    row.append(label, button); host.append(row);
  });
  if (status) status.textContent = "Blocked websites cannot show notification prompts until unblocked here.";
}
window.neoBrowser.onBlockedNotificationsChanged(() => renderBlockedNotifications());

function setSettingsTab(tab) {
  document.querySelectorAll(".settings-tab").forEach((button) => {
    const selected = button.dataset.settingsTab === tab;
    button.classList.toggle("selected", selected);
    button.setAttribute("role", "tab");
    button.setAttribute("aria-selected", String(selected));
    button.tabIndex = selected ? 0 : -1;
  });
  const sections = {
    general: "settingsGeneral", personalize: "settingsPersonalize", downloads: "settingsDownloads",
    passwords: "settingsPasswords", import: "settingsImport", integrations: "settingsIntegrations",
    history: "settingsHistory", privacy: "settingsPrivacy"
  };
  for (const [name, id] of Object.entries(sections)) {
    const section = document.getElementById(id);
    if (!section) continue;
    const hidden = name !== tab;
    section.classList.toggle("hidden", hidden);
    section.setAttribute("aria-hidden", String(hidden));
  }
  if (tab === "personalize") completeGtaMission("night-shift");
  if (tab === "general") {
    renderBlockedNotifications();
    renderTransferDeviceCode();
  }
}
document.querySelector(".settings-tabs")?.addEventListener("keydown", event => {
  if (!["ArrowLeft", "ArrowRight", "Home", "End"].includes(event.key)) return;
  const tabs = Array.from(document.querySelectorAll(".settings-tab:not([disabled])"));
  if (!tabs.length) return;
  event.preventDefault();
  const current = Math.max(0, tabs.indexOf(document.activeElement));
  const nextIndex = event.key === "Home" ? 0
    : event.key === "End" ? tabs.length - 1
    : event.key === "ArrowLeft" ? (current - 1 + tabs.length) % tabs.length
    : (current + 1) % tabs.length;
  const next = tabs[nextIndex];
  next.focus();
  window.setSettingsTab(next.dataset.settingsTab);
});

async function renderTransferDeviceCode() {
  const codeNode = document.getElementById("transferDeviceCode");
  const statusNode = document.getElementById("transferDeviceStatus");
  if (!codeNode || !statusNode) return;
  codeNode.textContent = "Connecting…";
  statusNode.textContent = "Creating or loading this device's secure identity.";
  try {
    const result = await window.neoBrowser.getTransferDeviceInfo();
    if (!result || !result.ok) throw new Error(result && result.message || "Could not load this device's code.");
    codeNode.textContent = result.deviceCode;
    statusNode.textContent = "This code is unique to this NeoFind Browser installation.";
  } catch (error) {
    codeNode.textContent = "Unavailable";
    statusNode.textContent = String(error.message || error);
  }
}


const browserHistoryKey = "neofind.browserHistory";
const disableHistorySavingKey = "neofind.disableHistorySaving";
function isHistorySavingDisabled() { return !historyPreferencesReady || historySavingDisabled; }
function readLegacyBrowserHistory() {
  try {
    const value = JSON.parse(localStorage.getItem(browserHistoryKey) || "[]");
    if (!Array.isArray(value)) return [];
    return value.filter(entry => {
      try { return ["http:", "https:"].includes(new URL(entry && entry.url).protocol); }
      catch { return false; }
    });
  } catch { return []; }
}
let browserHistoryRenderVersion = 0;
async function renderBrowserHistory() {
  const host = document.getElementById("browserHistoryList");
  if (!host) return;
  const version = ++browserHistoryRenderVersion;
  host.replaceChildren();
  if (isHistorySavingDisabled()) { host.textContent = "Browsing history saving is off."; return; }
  host.textContent = "Loading browsing history…";
  let recent = [];
  try { recent = await window.neoBrowser.getRecentSites(); }
  catch { recent = []; }
  if (version !== browserHistoryRenderVersion) return;
  const merged = new Map();
  for (const entry of [...(Array.isArray(recent) ? recent : []), ...readLegacyBrowserHistory()]) {
    try {
      const url = new URL(entry.url);
      if (["http:", "https:"].includes(url.protocol) && !merged.has(url.href)) {
        merged.set(url.href, { url: url.href, title: String(entry.title || url.hostname).slice(0, 250), visitedAt: Number(entry.visitedAt) || 0 });
      }
    } catch {}
  }
  const items = Array.from(merged.values()).sort((a, b) => b.visitedAt - a.visitedAt);
  host.replaceChildren();
  if (!items.length) { host.textContent = "No browsing history yet."; return; }
  items.slice(0, 300).forEach(entry => {
    const link = document.createElement("a");
    link.href = entry.url;
    link.textContent = entry.title || entry.url;
    link.title = entry.url;
    link.addEventListener("click", event => { event.preventDefault(); window.neoBrowser.createTab(entry.url); closeSettingsPanel(); });
    host.append(link);
  });
}
document.getElementById("clearBrowserHistory").addEventListener("click", async () => {
  const button = document.getElementById("clearBrowserHistory");
  button.disabled = true;
  try {
    const result = await window.neoBrowser.clearRecentSites();
    if (!result || result.ok === false) throw new Error(result && result.message || "Could not clear recent sites.");
    localStorage.removeItem(browserHistoryKey);
    localStorage.removeItem(historyStoreKey);
    if (personalizationPreferences) personalizationPreferences.recentSites = [];
    await renderBrowserHistory();
  } catch (error) {
    document.getElementById("privacyStatus").textContent = "Could not clear browsing history: " + String(error.message || error);
  } finally { button.disabled = false; }
});
const disableHistorySavingToggle = document.getElementById("disableHistorySaving");
disableHistorySavingToggle.checked = true;
disableHistorySavingToggle.disabled = true;
disableHistorySavingToggle.addEventListener("change", async () => {
  const next = disableHistorySavingToggle.checked;
  historySavingDisabled = next;
  disableHistorySavingToggle.disabled = true;
  if (next) localStorage.removeItem(browserHistoryKey);
  try {
    const state = await window.neoBrowser.setPreferences({ historySavingDisabled: next });
    applyPersonalizationState(state);
    try { localStorage.setItem(disableHistorySavingKey, String(next)); } catch {}
    await migrateLegacyRecentSites();
    document.getElementById("privacyStatus").textContent = next
      ? "Browsing history saving is off. Existing local browsing history was cleared."
      : "Browsing history saving is on for regular tabs.";
  } catch (error) {
    historySavingDisabled = true;
    disableHistorySavingToggle.checked = true;
    try { await window.neoBrowser.setPreferences({ historySavingDisabled: true }); } catch {}
    document.getElementById("privacyStatus").textContent = "Could not save the history preference. History saving remains off: " + String(error.message || error);
  } finally {
    disableHistorySavingToggle.disabled = false;
    await renderBrowserHistory();
  }
});
document.getElementById("openIncognito").addEventListener("click", () => {
  window.neoBrowser.createTab("about:home", { private: true });
  document.getElementById("privacyStatus").textContent = "An incognito tab was opened. Close that tab when finished to clear its temporary site data.";
  closeSettingsPanel();
});
document.getElementById("clearBrowserData").addEventListener("click", async () => {
  const status = document.getElementById("privacyStatus");
  const button = document.getElementById("clearBrowserData");
  button.disabled = true;
  status.textContent = "Clearing website storage and cache…";
  try {
    const result = await window.neoBrowser.clearBrowserData();
    if (result.ok) {
      localStorage.removeItem(browserHistoryKey);
      localStorage.removeItem(historyStoreKey);
      if (personalizationPreferences) personalizationPreferences.recentSites = [];
      status.textContent = "Cookies, cache, website storage and local browsing history cleared. App preferences and downloaded files were preserved.";
      await renderBrowserHistory();
    } else status.textContent = "Could not clear all data: " + (result.message || "unknown error");
  } catch (error) { status.textContent = "Could not clear browsing data: " + String(error.message || error); }
  finally { button.disabled = false; }
});

const sidebarApps = {
  spotify: {label:"Spotify",icon:"♫",url:"https://open.spotify.com/"},
  x: {label:"X",icon:"𝕏",url:"https://x.com/"},
  discord: {label:"Discord",icon:"◉",url:"https://discord.com/app"},
  cyrber: {label:"Cyrber",icon:"C",url:"https://cyrber.com/"},
  github: {label:"GitHub",icon:"⌘",url:"https://github.com/"}
};
const sidebarAppsKey = "neofind.sidebarApps";
function getEnabledSidebarApps() {
  try { const value=JSON.parse(localStorage.getItem(sidebarAppsKey)||"null"); if(value&&typeof value==="object") return value; } catch {}
  return {spotify:true,x:true,discord:true,cyrber:true,github:true};
}
function renderSidebarApps() {
  const host=document.getElementById("sidebarLinks"), enabled=getEnabledSidebarApps();
  host.replaceChildren();
  Object.entries(sidebarApps).forEach(([key,app])=>{
    if(!enabled[key]) return;
    const button=document.createElement("button"); button.type="button"; button.className="side-icon";
    button.title=app.label; button.setAttribute("aria-label","Open "+app.label);
    const icon=document.createElement("span"); icon.className="side-app-letter"; icon.textContent=app.icon||app.label[0]; icon.setAttribute("aria-hidden","true"); button.append(icon);
    button.addEventListener("click",()=>key==="spotify"?window.neoBrowser.openSpotify():window.neoBrowser.createTab(app.url)); host.append(button);
  });
}
document.querySelectorAll("[data-sidebar-app]").forEach(input=>{
  input.checked=!!getEnabledSidebarApps()[input.dataset.sidebarApp];
  input.addEventListener("change",()=>{
    const enabled=getEnabledSidebarApps(); enabled[input.dataset.sidebarApp]=input.checked;
    localStorage.setItem(sidebarAppsKey,JSON.stringify(enabled)); renderSidebarApps();
  });
});
renderSidebarApps();
const newTabDestination = document.getElementById("newTabDestination");
if (newTabDestination) {
  newTabDestination.value = localStorage.getItem("neofind.newTabDestination") || (localStorage.getItem("neofind.newTabOpensNeoFind") === "true" ? "neofind" : "newtab");
  newTabDestination.addEventListener("change", () => { localStorage.setItem("neofind.newTabDestination", newTabDestination.value); localStorage.setItem("neofind.newTabOpensNeoFind", newTabDestination.value === "neofind" ? "true" : "false"); });
}
document.getElementById("sideNeoAI").addEventListener("click",()=>window.neoBrowser.openNeoAI());
document.getElementById("sideHistory").addEventListener("click",()=>{ renderBrowserHistory(); settingsPanel.classList.remove("hidden"); window.neoSetModalOpen("settings", true); setSettingsTab("history"); });
const neoFindConnectOverlay = document.getElementById("neoFindConnectOverlay");
function openNeoFindConnect() {
  neoFindConnectOverlay.classList.remove("hidden");
  window.neoSetModalOpen("neofind-connect", true);
}
function closeNeoFindConnect() {
  neoFindConnectOverlay.classList.add("hidden");
  window.neoSetModalOpen("neofind-connect", false);
}
document.getElementById("sideAccount").addEventListener("click", openNeoFindConnect);
document.getElementById("closeNeoFindConnect").addEventListener("click", closeNeoFindConnect);
neoFindConnectOverlay.addEventListener("click", (event) => { if (event.target === neoFindConnectOverlay) closeNeoFindConnect(); });
document.addEventListener("keydown", (event) => { if (event.key === "Escape" && !neoFindConnectOverlay.classList.contains("hidden")) closeNeoFindConnect(); });
document.getElementById("connectOpenProfile").addEventListener("click", async () => {
  closeNeoFindConnect();
  await window.neoBrowser.createTab("https://neofind.pl/app/?p=profile");
});
document.getElementById("connectOpenNeoAI").addEventListener("click", () => {
  closeNeoFindConnect();
  window.neoBrowser.openNeoAI();
});

function setImportPreset(preset) {
  document.getElementById("importEverything").classList.toggle("selected", preset === "everything");
  document.getElementById("importNoCookies").classList.toggle("selected", preset === "no-cookies");
  document.querySelectorAll('input[name="importData"]').forEach((input) => {
    input.checked = preset === "everything" || (preset === "no-cookies" && input.value !== "cookies");
  });
  importStatus.textContent = preset === "everything"
    ? "All categories selected, including cookies. Selected data will be imported only where supported."
    : "All categories except cookies selected. Selected data will be imported only where supported.";
}

/* Native NeoFind Shop. It never creates a tab or embeds the website. */
const nativeShopOverlay = document.getElementById("nativeShopOverlay");
const nativeShopStatus = document.getElementById("nativeShopStatus");
const nativeShopSignIn = document.getElementById("nativeShopSignIn");
const NATIVE_SHOP_MUTATIONS_DISABLED = true;
const NATIVE_SHOP_DISABLED_MESSAGE = "Purchases, gifts, slot machine, codes, shop editing and XP awards are temporarily unavailable. Account balance and inventory are read-only.";
const nativeShopPrices = {
  normal:document.getElementById("nativeShopPriceNormal"),
  rare:document.getElementById("nativeShopPriceRare"),
  epic:document.getElementById("nativeShopPriceEpic"),
  neofind:document.getElementById("nativeShopPriceNeofind")
};
const slotChestSvg={normal:'<svg viewBox="0 0 64 64"><path d="M9 25 14 12h36l5 13v27H9Z" fill="#aab8c8" stroke="#e2eaf2" stroke-width="2.5"/><path d="M9 27h46v10H9z" fill="#8295aa" stroke="#e2eaf2" stroke-width="2"/><path d="M27 27h10v15H27z" fill="#172235" stroke="#e2eaf2" stroke-width="2"/></svg>',rare:'<svg viewBox="0 0 64 64"><path d="M9 25 14 12h36l5 13v27H9Z" fill="#38a8e8" stroke="#a6edff" stroke-width="2.5"/><path d="M9 27h46v10H9z" fill="#187dbb" stroke="#a6edff" stroke-width="2"/><path d="M27 27h10v15H27z" fill="#172235" stroke="#a6edff" stroke-width="2"/></svg>',epic:'<svg viewBox="0 0 64 64"><path d="M9 25 14 12h36l5 13v27H9Z" fill="#9560e8" stroke="#e1c3ff" stroke-width="2.5"/><path d="M9 27h46v10H9z" fill="#7041c4" stroke="#e1c3ff" stroke-width="2"/><path d="M27 27h10v15H27z" fill="#172235" stroke="#e1c3ff" stroke-width="2"/></svg>',neofind:'<svg viewBox="0 0 64 64"><path d="M9 25 14 12h36l5 13v27H9Z" fill="#08c9c9" stroke="#a6ffff" stroke-width="2.5"/><path d="M9 27h46v10H9z" fill="#087f91" stroke="#a6ffff" stroke-width="2"/><path d="M27 27h10v15H27z" fill="#172235" stroke="#a6ffff" stroke-width="2"/></svg>'};
const slotOrbSvg='<svg viewBox="0 0 100 100"><defs><radialGradient id="slotOrbGradient" cx="30%" cy="25%"><stop stop-color="#fff"/><stop offset=".2" stop-color="#b9faff"/><stop offset=".6" stop-color="#438cff"/><stop offset="1" stop-color="#172caa"/></radialGradient></defs><circle cx="50" cy="50" r="39" fill="url(#slotOrbGradient)" stroke="#8ceaff" stroke-width="3"/><ellipse cx="37" cy="31" rx="12" ry="7" fill="#fff" opacity=".75"/></svg>';
const slotMachineSymbols={orbs:{svg:slotOrbSvg,label:"ORBS"},normal:{svg:slotChestSvg.normal,label:"NORMAL"},rare:{svg:slotChestSvg.rare,label:"RARE"},epic:{svg:slotChestSvg.epic,label:"EPIC"},neofind:{svg:slotChestSvg.neofind,label:"NEOFIND"},blank:{svg:'<span class="slot-empty-mark">?</span>',label:"EMPTY"}};
let nativeShopState = null;
let nativeShopTabId = null;
let nativeShopExpectedUid = "";
let nativeShopRequestGeneration = 0;
let nativeShopLoginPoll = null;
function selectNativeShopTab(tabId) {
  const numeric = Number(tabId);
  const normalized = Number.isSafeInteger(numeric) && numeric > 0 ? numeric : null;
  if (nativeShopTabId === normalized) return;
  nativeShopTabId = normalized;
  nativeShopExpectedUid = "";
  nativeShopRequestGeneration++;
  nativeShopState = null;
  setBrowserPremiumThemeAccess(false);
  setBrowserGoldThemeAccess(false);
}
function requestNativeShopState() {
  return window.neoBrowser.getShopState(nativeShopTabId, nativeShopExpectedUid);
}
const initialShopGeneration = ++nativeShopRequestGeneration;
requestNativeShopState().then(state => {
  if (initialShopGeneration !== nativeShopRequestGeneration) return;
  setBrowserPremiumThemeAccess(!!(state && state.ok && state.signedIn && (state.premium || state.gold)));
  setBrowserGoldThemeAccess(!!(state && state.ok && state.signedIn && state.gold));
}).catch(() => {
  setBrowserPremiumThemeAccess(false);
  setBrowserGoldThemeAccess(false);
});
function setNativeShopStatus(message, error=false) {
  nativeShopStatus.textContent = message;
  nativeShopStatus.style.color = error ? "#ff9292" : "";
}
function stopNativeShopLoginPoll() {
  if (nativeShopLoginPoll) clearInterval(nativeShopLoginPoll);
  nativeShopLoginPoll = null;
}
function closeNativeShop() {
  stopNativeShopLoginPoll();
  nativeShopOverlay.classList.add("hidden");
  window.neoSetModalOpen("native-shop", false);
}

function renderNativeLevel(data){
  const level=Math.max(0,Math.floor(Number(data&&data.level||0)));
  const xp=Math.max(0,Math.floor(Number(data&&data.xp||0)));
  const next=Math.max(25,Math.floor(Number(data&&data.nextLevelXp||25)));
  const total=Math.max(0,Math.floor(Number(data&&data.totalXp||0)));
  const rank=String(data&&data.rank||"Unranked");
  const shield=document.getElementById("nativeLevelShield");
  const fill=document.getElementById("nativeLevelProgressFill");
  const bar=document.getElementById("nativeLevelProgress");
  if(!shield||!fill||!bar)return;
  shield.dataset.rank=rank.toLowerCase();
  document.getElementById("nativeLevelShieldNumber").textContent=level.toLocaleString();
  document.getElementById("nativeLevelTitle").textContent="Level "+level.toLocaleString();
  document.getElementById("nativeLevelRank").textContent=rank;
  document.getElementById("nativeLevelXpText").textContent=xp.toLocaleString()+" / "+next.toLocaleString()+" XP";
  document.getElementById("nativeLevelTotalXp").textContent=total.toLocaleString()+" total XP earned";
  const percent=Math.max(0,Math.min(100,xp/next*100));
  fill.style.width=percent+"%";
  bar.setAttribute("aria-valuemax",String(next));
  bar.setAttribute("aria-valuenow",String(xp));
}
function renderNativeShop(state) {
  nativeShopState = state;
  setBrowserPremiumThemeAccess(!!(state && state.ok && state.signedIn && (state.premium || state.gold)));
  setBrowserGoldThemeAccess(!!(state && state.ok && state.signedIn && state.gold));
  renderNativeLevel(state && state.levelData);
  nativeShopSignIn.classList.toggle("hidden", !!(state && state.signedIn));
  document.getElementById("nativeShopAccount").textContent = state && state.signedIn ? state.email : "Not signed in";
  document.getElementById("nativeShopOrbs").textContent = state && state.signedIn ? Number(state.orbs || 0).toLocaleString() + " Orbs" : "— Orbs";
  document.getElementById("nativeShopTickets").textContent = state && state.signedIn ? String(state.tickets || 0) : "—";
  const slotLimit = Number(state && state.slotMachineLimit || 1);
  const slotUses = Number(state && state.slotMachineUses || 0);
  document.getElementById("slotMachineUses").textContent = state && state.signedIn ? slotUses + " / " + slotLimit + " used today" : "Sign in to spin";
  document.getElementById("slotMachineSpin").disabled = NATIVE_SHOP_MUTATIONS_DISABLED || !(state && state.ok && state.signedIn) || slotUses >= slotLimit;
  document.getElementById("nativeShopPremium").classList.toggle("hidden", !(state && state.premium));
  document.getElementById("nativeShopPremiumPrice").textContent = state && state.premiumPrice ? Number(state.premiumPrice).toLocaleString() + " Orbs" : "1000 Orbs";
  const premiumButton = document.getElementById("nativeShopBuyPremium");
  premiumButton.disabled = NATIVE_SHOP_MUTATIONS_DISABLED || !(state && state.ok && state.signedIn) || !!(state && (state.premium || state.gold));
  premiumButton.textContent = state && state.premium ? "Already active" : state && state.gold ? "Gold active" : "Buy Premium";
  document.getElementById("nativeShopPlan").textContent = "Current plan: " + (state && state.plan === "gold" ? "◆ Gold" : state && state.plan === "premium" ? "◆ Premium" : "Free");
  document.body.classList.toggle("neo-gold-active", !!(state && state.gold));
  const goldButton = document.getElementById("nativeShopBuyGold");
  goldButton.disabled = NATIVE_SHOP_MUTATIONS_DISABLED || !(state && state.ok && state.signedIn) || !!(state && (state.premium || state.gold));
  goldButton.textContent = state && state.gold ? "Already active" : state && state.premium ? "Premium active" : "Buy Gold";
  document.getElementById("nativeShopGoldPrice").textContent = "2500 Orbs";
  const discount = state && (state.premium || state.gold) ? 50 : (state && state.discountUses > 0 ? state.discountPercent : 0);
  const prices = {normal:25,rare:50,epic:100,neofind:200};
  Object.entries(nativeShopPrices).forEach(([type,node]) => {
    if (!node) return;
    const price = Math.ceil(prices[type] * (100-discount)/100);
    node.textContent = state && state.tickets > 0 ? "0 Orbs · Shop Ticket" : price.toLocaleString() + " Orbs" + (discount ? " · -" + discount + "%" : "");
  });
  const inventory = state && state.signedIn ? state.inventory || {} : {};
  document.getElementById("nativeShopInventory").textContent = state && state.signedIn
    ? ["Normal: "+(inventory.normal||0),"Rare: "+(inventory.rare||0),"Epic: "+(inventory.epic||0),"NeoFind: "+(inventory.neofind||0)].join(" · ")
    : "Sign in to view your inventory.";
  document.querySelectorAll("[data-shop-buy]").forEach(button => {
    button.disabled = NATIVE_SHOP_MUTATIONS_DISABLED || !(state && state.ok && state.signedIn);
    button.textContent = state && state.tickets > 0 ? "Use ticket" : "Buy";
  });
  document.querySelectorAll("[data-shop-gift]").forEach(button => {
    button.disabled = NATIVE_SHOP_MUTATIONS_DISABLED;
  });
  if (!state || !state.ok) setNativeShopStatus(state && state.message || "Could not connect to NeoFind.", true);
  else if (!state.signedIn) setNativeShopStatus("Sign in to your NeoFind account to load your Orbs and inventory.");
  else setNativeShopStatus(NATIVE_SHOP_DISABLED_MESSAGE);
}

async function refreshNativeShopGifts() {
  const target = document.getElementById("nativeShopGiftsList");
  if (!target) return;
  if (NATIVE_SHOP_MUTATIONS_DISABLED) {
    target.textContent = NATIVE_SHOP_DISABLED_MESSAGE;
    return;
  }
  if (!nativeShopState || !nativeShopState.signedIn) {
    target.textContent = "Sign in to view received gifts.";
    return;
  }
  target.textContent = "Loading gifts…";
  try {
    const result = await window.neoBrowser.getShopGifts();
    if (!result || !result.ok) {
      target.textContent = result && result.message || "Could not load gifts.";
      return;
    }
    if (!result.signedIn) {
      target.textContent = "Sign in to view received gifts.";
      return;
    }
    const gifts = Array.isArray(result.gifts) ? result.gifts : [];
    target.replaceChildren();
    if (!gifts.length) {
      target.textContent = "No pending gifts.";
      return;
    }
    gifts.forEach(gift => {
      const row = document.createElement("article");
      row.className = "native-shop-gift-row";
      const info = document.createElement("div");
      const title = document.createElement("strong");
      const note = document.createElement("small");
      title.textContent = (gift.item || "Gift") + " from " + (gift.senderEmail || "NeoFind user");
      note.textContent = (gift.message ? gift.message + " · " : "") + (gift.createdAt || "");
      info.append(title, note);
      const claim = document.createElement("button");
      claim.className = "primary-button";
      claim.type = "button";
      claim.textContent = "Claim";
      claim.addEventListener("click", async () => {
        claim.disabled = true;
        try {
          const res = await window.neoBrowser.claimShopGift(gift.id);
          if (res && res.ok) {
            setNativeShopStatus("Gift claimed: " + res.item);
            await refreshNativeShop();
          } else {
            setNativeShopStatus(res && res.message || "Could not claim gift.", true);
            claim.disabled = false;
          }
        } catch (error) {
          setNativeShopStatus(String(error && error.message || error), true);
          claim.disabled = false;
        }
      });
      row.append(info, claim);
      target.append(row);
    });
  } catch (error) {
    target.textContent = String(error && error.message || error || "Could not load gifts.");
  }
}

document.querySelectorAll("[data-shop-gift]").forEach(button => button.addEventListener("click", async () => {
  if (!nativeShopState || !nativeShopState.signedIn) {
    setNativeShopStatus("Sign in before sending a gift.", true);
    return;
  }
  const email = window.prompt("Recipient's NeoFind account e-mail:");
  if (email === null) return;
  const message = window.prompt("Optional message (leave empty for no message):") || "";
  button.disabled = true;
  setNativeShopStatus("Sending gift…");
  try {
    const res = await window.neoBrowser.sendShopGift(button.dataset.shopGift, email, message);
    if (res && res.ok) {
      setNativeShopStatus("Gift sent: " + res.item + " for " + res.costOrbs + " Orbs.");
      await refreshNativeShop();
    } else {
      setNativeShopStatus(res && res.message || "Could not send gift.", true);
    }
  } catch (error) {
    setNativeShopStatus(String(error && error.message || error), true);
  } finally {
    button.disabled = false;
  }
}));
document.getElementById("nativeShopGiftsRefresh")?.addEventListener("click", refreshNativeShopGifts);
document.getElementById("nativeShopManageStore")?.addEventListener("click", () => window.neoBrowser.openCustomShopManager());

const slotMachineSpinButton=document.getElementById("slotMachineSpin");
const slotMachineReels=Array.from(document.querySelectorAll(".slot-reel"));
function launchSlotJackpotConfetti(){
  if (neoPrefersReducedMotion()) return;
  const machine=document.getElementById("slotMachine");
  if(!machine)return;
  machine.querySelector(".slot-confetti-burst")?.remove();
  const burst=document.createElement("div");
  burst.className="slot-confetti-burst";
  burst.setAttribute("aria-hidden","true");
  const pieces=90;
  for(let i=0;i<pieces;i++){
    const piece=document.createElement("i");
    piece.style.setProperty("--confetti-x",(Math.random()*100)+"%");
    piece.style.setProperty("--confetti-delay",(Math.random()*420)+"ms");
    piece.style.setProperty("--confetti-duration",(1800+Math.random()*1500)+"ms");
    piece.style.setProperty("--confetti-rotation",(Math.random()*900-450)+"deg");
    piece.style.setProperty("--confetti-drift",(Math.random()*240-120)+"px");
    piece.style.setProperty("--confetti-hue",Math.floor(Math.random()*360));
    piece.className="slot-confetti-piece";
    burst.appendChild(piece);
  }
  machine.appendChild(burst);
  window.setTimeout(()=>burst.remove(),4000);
}
function setSlotReel(node,symbol){
  const item=slotMachineSymbols[symbol]||slotMachineSymbols.blank;
  node.innerHTML='<span class="slot-reel-art">'+item.svg+'</span><span class="slot-reel-label">'+item.label+'</span>';
  node.dataset.symbol=symbol;
}
slotMachineReels.forEach(node=>setSlotReel(node,"blank"));
slotMachineSpinButton.addEventListener("click",async()=>{
  if(slotMachineSpinButton.disabled)return;
  slotMachineSpinButton.disabled=true;
  const machine=document.getElementById("slotMachine");
  machine.classList.add("lever-pulled");
  setNativeShopStatus("The lever is engaged. Reels are spinning…");
  let result;
  try{result=await window.neoBrowser.spinShopSlotMachine();}catch(error){result={ok:false,message:String(error&&error.message||error)};}
  if(result&&result.ok){
    if (!neoPrefersReducedMotion()) {
      machine.classList.add("spinning");
      const symbols=Object.keys(slotMachineSymbols);
      const shuffle=setInterval(()=>slotMachineReels.forEach(node=>setSlotReel(node,symbols[Math.floor(Math.random()*symbols.length)])),65);
      await new Promise(resolve=>setTimeout(resolve,700));clearInterval(shuffle);
      for(let i=0;i<slotMachineReels.length;i++){setSlotReel(slotMachineReels[i],result.reels[i]);slotMachineReels[i].classList.add("reel-stopped");await new Promise(resolve=>setTimeout(resolve,260));}
      machine.classList.remove("spinning");
    } else {
      slotMachineReels.forEach((node, index) => setSlotReel(node, result.reels[index]));
    }
    const rewards={orbs:"JACKPOT! You won 15,000 Orbs!",normal:"You won a Normal Chest!",rare:"You won a Rare Chest!",epic:"You won an Epic Chest!",neofind:"You won a NeoFind Chest!",none:"No match. Better luck next time."};
    setNativeShopStatus(rewards[result.reward]||"Spin complete.");
    if(result.reward==="orbs")launchSlotJackpotConfetti();
    document.getElementById("slotMachineUses").textContent=result.uses+" / "+result.limit+" used today";
    await refreshNativeShop();
  }else{machine.classList.remove("spinning");setNativeShopStatus(result&&result.message||"The slot machine could not spin.",true);await refreshNativeShop();}
  machine.classList.remove("lever-pulled");slotMachineReels.forEach(node=>node.classList.remove("reel-stopped"));
});

async function refreshNativeShop() {
  const generation = ++nativeShopRequestGeneration;
  const tabId = nativeShopTabId;
  const expectedUid = nativeShopExpectedUid;
  setNativeShopStatus("Syncing your NeoFind account…");
  try {
    const state = await requestNativeShopState();
    if (generation !== nativeShopRequestGeneration || tabId !== nativeShopTabId) return null;
    if (state && state.error === "AUTH_CHANGED") {
      selectNativeShopTab(null);
      renderNativeShop(state);
      return state;
    }
    if (state && state.ok && state.signedIn) {
      if (state.tabId !== tabId || !state.uid || (expectedUid && state.uid !== expectedUid)) {
        const mismatch = { ok:false, signedIn:false, error:"AUTH_CHANGED", message:"NeoFind account changed. Reopen Shop sign-in." };
        selectNativeShopTab(null);
        renderNativeShop(mismatch);
        return mismatch;
      }
      nativeShopExpectedUid = state.uid;
    } else if (state && state.ok) {
      nativeShopExpectedUid = "";
    }
    renderNativeShop(state);
    if (state && state.signedIn) stopNativeShopLoginPoll();
    await refreshNativeShopGifts();
    return state;
  } catch (error) {
    if (generation !== nativeShopRequestGeneration || tabId !== nativeShopTabId) return null;
    const state = { ok:false, signedIn:false, message:String(error && error.message || error) };
    renderNativeShop(state);
    return state;
  }
}
function startNativeShopLoginPoll() {
  stopNativeShopLoginPoll();
  let checking = false;
  nativeShopLoginPoll = setInterval(async () => {
    if (checking) return;
    if (nativeShopTabId === null || nativeShopOverlay.classList.contains("hidden")) { stopNativeShopLoginPoll(); return; }
    checking = true;
    try {
      const state = await refreshNativeShop();
      if (state && state.signedIn) {
        stopNativeShopLoginPoll();
        setNativeShopStatus("Connected to your NeoFind account.");
      }
    } catch (_) {}
    checking = false;
  }, 2200);
}
async function openNativeShop() {
  const activeId = lastTabsState && lastTabsState.activeTabId;
  if (activeId) selectNativeShopTab(activeId);
  nativeShopOverlay.classList.remove("hidden");
  window.neoSetModalOpen("native-shop", true);
  const state = await refreshNativeShop();
  if (state && !state.signedIn && !state.needsTab) startNativeShopLoginPoll();
}
document.getElementById("sideShop").addEventListener("click", openNativeShop);
document.getElementById("closeNativeShop").addEventListener("click", closeNativeShop);
document.getElementById("nativeShopRefresh").addEventListener("click", refreshNativeShop);
nativeShopOverlay.addEventListener("click", event => { if (event.target === nativeShopOverlay) closeNativeShop(); });
document.getElementById("nativeShopSignInButton").addEventListener("click", async () => {
  setNativeShopStatus("Sign in in the NeoFind tab that just opened. This Shop will connect automatically.");
  const result = await window.neoBrowser.openShopSignIn();
  if (!result || !result.ok) setNativeShopStatus("Could not open NeoFind sign-in. Try again.", true);
  else {
    selectNativeShopTab(result.tabId);
    startNativeShopLoginPoll();
    await refreshNativeShop();
  }
});
document.querySelectorAll("[data-shop-buy]").forEach(button => button.addEventListener("click", async () => {
  const type = button.dataset.shopBuy;
  button.disabled = true;
  setNativeShopStatus("Processing purchase…");
  const result = await window.neoBrowser.buyShopChest(type);
  if (result && result.ok) {
    setNativeShopStatus("Purchased " + result.item + " for " + result.costOrbs + " Orbs" + (result.ticketUsed ? " using a Shop Ticket." : result.discountPercent ? " with -" + result.discountPercent + "% discount." : "."));
    await refreshNativeShop();
  } else {
    setNativeShopStatus(result && result.message || "Purchase failed.", true);
    await refreshNativeShop();
  }
}));

document.getElementById("nativeShopBuyPremium").addEventListener("click", async () => {
  const button=document.getElementById("nativeShopBuyPremium");
  button.disabled=true;
  setNativeShopStatus("Processing Premium purchase…");
  const result=await window.neoBrowser.buyShopPremium();
  if(result&&result.ok){
    setNativeShopStatus("Premium activated for 30 days. "+result.ownerShareOrbs+" Orbs were credited to the NeoFind owner.");
    await refreshNativeShop();
  }else{
    setNativeShopStatus(result&&result.message||"Premium purchase failed.",true);
    await refreshNativeShop();
  }
});
document.getElementById("nativeShopBuyGold").addEventListener("click",async()=>{const button=document.getElementById("nativeShopBuyGold");button.disabled=true;setNativeShopStatus("Processing Gold purchase…");const result=await window.neoBrowser.buyShopGold();if(result&&result.ok){setNativeShopStatus("Gold activated for 30 days. "+result.ownerShareOrbs+" Orbs were credited to the NeoFind owner.");await refreshNativeShop();}else{setNativeShopStatus(result&&result.message||"Gold purchase failed.",true);await refreshNativeShop();}});
document.getElementById("nativeShopRedeem").addEventListener("click", async () => {
  const input = document.getElementById("nativeShopCode");
  const button = document.getElementById("nativeShopRedeem");
  const code = input.value.trim();
  if (!code) { setNativeShopStatus("Enter a gift code.", true); return; }
  button.disabled = true;
  setNativeShopStatus("Checking gift code…");
  const result = await window.neoBrowser.redeemShopCode(code);
  button.disabled = false;
  if (result && result.status === "redeemed") {
    const rewards = [];
    if (result.orbs) rewards.push("+" + result.orbs + " Orbs");
    if (result.premiumDays) rewards.push("+" + result.premiumDays + " days Premium");
    if (result.shopTicketUses) rewards.push("Shop Ticket ×" + result.shopTicketUses);
    if (result.discountPercent) rewards.push(result.discountPercent + "% discount");
    setNativeShopStatus("Code redeemed! " + (rewards.join(" · ") || "Reward claimed."));
    input.value = "";
    await refreshNativeShop();
  } else {
    const messages = {already:"This code has already been redeemed.",invalid:"Invalid or inactive code.",not_logged:"Sign in to NeoFind first.",unavailable:"Gift code service is unavailable."};
    setNativeShopStatus(messages[result && result.status] || (result && result.message) || "Could not redeem this code.", true);
  }
});
document.addEventListener("keydown", event => {
  if (event.key === "Escape" && !nativeShopOverlay.classList.contains("hidden")) closeNativeShop();
});

/* Announcements are a native Browser panel, separate from the Shop. */
const nativeAnnouncementsOverlay = document.getElementById("nativeAnnouncementsOverlay");
function closeNativeAnnouncements() {
  nativeAnnouncementsOverlay.classList.add("hidden");
  window.neoSetModalOpen("native-announcements", false);
}
function renderNativeAnnouncements(result) {
  const host = document.getElementById("nativeAnnouncementsList");
  host.replaceChildren();
  if (!result || !result.ok) {
    const message = document.createElement("p"); message.className="announcements-empty";
    message.textContent = result && result.message || "Could not connect to the device inbox."; host.append(message); return;
  }
  const messages = Array.isArray(result.messages) ? result.messages : [];
  if (!messages.length) {
    const empty=document.createElement("p");empty.className="announcements-empty";empty.textContent="No announcements yet. Items sent to this device will appear here.";host.append(empty);return;
  }
  messages.forEach(message => {
    const card=document.createElement("article");card.className="announcement-card";
    if(message.isSystem){
      const brand=document.createElement("div");brand.className="system-announcement-brand";
      const logo=document.createElement("img");logo.src="icon_round.png";logo.alt="NeoFind";
      const title=document.createElement("strong");title.textContent="NeoFind";
      const badge=document.createElement("span");badge.className="system-verified-badge";badge.textContent="✓ Verified";
      const label=document.createElement("div");label.append(title,badge);brand.append(logo,label);card.append(brand);
    }
    const top=document.createElement("div");top.className="announcement-card-top";
    const kind=document.createElement("span");kind.className="announcement-kind";kind.textContent=String(message.kind||"item").toUpperCase();
    const date=document.createElement("time");date.className="announcement-date";
    const timestamp=message.createdAt?new Date(message.createdAt):null;
    date.textContent=timestamp&&!Number.isNaN(timestamp.getTime())?timestamp.toLocaleString():"";
    top.append(kind,date);card.append(top);
    const heading=document.createElement("h2");heading.className="announcement-title";heading.textContent=message.title||"Shared item";card.append(heading);
    if(message.kind==="text"){
      const body=document.createElement("pre");body.className="announcement-text";body.textContent=message.text||"";card.append(body);
    }else{
      const target=String(message.url||message.text||"");let safe="";
      try{const parsed=new URL(target);if(["https:","http:"].includes(parsed.protocol))safe=parsed.href;}catch{}
      if(["image","video","audio"].includes(message.kind)){const desc=document.createElement("p");desc.className="announcement-description";desc.textContent=message.kind[0].toUpperCase()+message.kind.slice(1)+" shared from another device.";card.append(desc);}
      if(safe){const link=document.createElement("a");link.className="announcement-link";link.href=safe;link.textContent=message.kind==="page"?"Open shared page":"Open shared item";link.addEventListener("click",event=>{event.preventDefault();closeNativeAnnouncements();window.neoBrowser.createTab(safe);});card.append(link);}
      else{const body=document.createElement("pre");body.className="announcement-text";body.textContent=message.text||"No preview available.";card.append(body);}
    }
    const from=document.createElement("p");from.className="announcement-from";from.textContent=message.isSystem?"From NeoFind":"From device "+String(message.fromCode||"unknown");card.append(from);
    host.append(card);
  });
}
async function refreshNativeAnnouncements() {
  const host=document.getElementById("nativeAnnouncementsList");
  host.innerHTML='<p class="announcements-empty">Loading announcements…</p>';
  try{renderNativeAnnouncements(await window.neoBrowser.getTransferInbox());}
  catch(error){renderNativeAnnouncements({ok:false,message:String(error.message||error)});}
}
async function openNativeAnnouncements() {
  nativeAnnouncementsOverlay.classList.remove("hidden");
  window.neoSetModalOpen("native-announcements",true);
  await refreshNativeAnnouncements();
}
document.getElementById("sideAnnouncements").addEventListener("click",openNativeAnnouncements);
document.getElementById("closeNativeAnnouncements").addEventListener("click",closeNativeAnnouncements);
document.getElementById("nativeAnnouncementsRefresh").addEventListener("click",refreshNativeAnnouncements);
nativeAnnouncementsOverlay.addEventListener("click",event=>{if(event.target===nativeAnnouncementsOverlay)closeNativeAnnouncements();});
document.addEventListener("keydown",event=>{if(event.key==="Escape"&&!nativeAnnouncementsOverlay.classList.contains("hidden"))closeNativeAnnouncements();});
window.neoBrowser.onOpenAnnouncements(openNativeAnnouncements);
document.getElementById("copyTransferDeviceCode").addEventListener("click", async () => {
  const status = document.getElementById("transferDeviceStatus");
  const result = await window.neoBrowser.copyTransferDeviceCode();
  status.textContent = result && result.ok ? "Device code copied to clipboard." : (result && result.message || "Could not copy device code.");
});
document.getElementById("sideSettings").addEventListener("click", () => { settingsPanel.classList.remove("hidden"); window.neoSetModalOpen("settings", true); setSettingsTab("general"); });
function closeSettingsPanel() { settingsPanel.classList.add("hidden"); window.neoSetModalOpen("settings", false); }
document.getElementById("closeSettings").addEventListener("click", closeSettingsPanel);
settingsPanel.addEventListener("click", (event) => { if (event.target === settingsPanel) closeSettingsPanel(); });
document.addEventListener("keydown", (event) => {
  if (event.key === "Escape") {
    const sitePermissions = document.getElementById("sitePermissionsOverlay");
    if (sitePermissions && !sitePermissions.classList.contains("hidden")) { closeSitePermissions(); return; }
    if (transferOverlay && !transferOverlay.classList.contains("hidden")) { closeTransferCompose(); return; }
    const toolClose = document.querySelector(".neo-tool-backdrop .settings-heading .tool");
    if (toolClose) { toolClose.click(); return; }
    const updateModal = document.getElementById("updateReadyModal");
    if (updateModal && !updateModal.classList.contains("hidden")) { document.getElementById("updateNotNow")?.click(); return; }
    const permissionModal = document.getElementById("sitePermissionModal");
    if (permissionModal && !permissionModal.classList.contains("hidden")) { document.getElementById("sitePermissionDeny")?.click(); return; }
    if (!settingsPanel.classList.contains("hidden")) { closeSettingsPanel(); return; }
  }
  const key = event.key.toLowerCase();
  // NEOFIND_011_KEYBOARD_SHORTCUTS: shortcuts while the browser toolbar has focus.
  if (event.ctrlKey || event.metaKey) {
    if (event.shiftKey && key === "c") { event.preventDefault(); window.neoBrowser.openDevTools(); return; }
    if (key === "u") { event.preventDefault(); settingsPanel.classList.remove("hidden"); window.neoSetModalOpen("settings", true); setSettingsTab("general"); return; }
    if (key === "r") { event.preventDefault(); window.neoBrowser.reload(); return; }
    if (key === "f5") { event.preventDefault(); window.neoBrowser.reload(); return; }
  }
  if (!(event.ctrlKey || event.metaKey)) return;
  if (key === "t" && !event.shiftKey) { event.preventDefault(); document.getElementById("newTab").click(); }
  else if (key === "w") { event.preventDefault(); window.neoBrowser.closeActiveTab(); }
  else if (key === "l") { event.preventDefault(); addressInput.focus(); addressInput.select(); }
  else if (key === "d") { event.preventDefault(); const active = lastTabsState && lastTabsState.tabs.find(tab => tab.id === lastTabsState.activeTabId); if (active) window.neoBrowser.duplicateTab(active.id); }
});
window.neoBrowser.onContextSearchSelection((text) => {
  addressInput.value = String(text || "");
  addressInput.focus();
  addressInput.select();
});
window.neoBrowser.onContextAskNeoAI((text) => { window.neoBrowser.openNeoAIWithPrompt(String(text || "")); });

// Native webpage context menu opens this transfer dialog in the browser chrome.
const transferOverlay = document.getElementById("transferComposeOverlay");
const transferCodeInput = document.getElementById("transferDestinationCode");
const transferPreview = document.getElementById("transferComposePreview");
const transferTextInput = document.getElementById("transferMessageText");
const transferStatus = document.getElementById("transferComposeStatus");
const transferSendButton = document.getElementById("sendTransferButton");
let pendingTransferPayload = null;
function closeTransferCompose() {
  transferOverlay.classList.add("hidden");
  window.neoSetModalOpen("transfer", false);
  pendingTransferPayload = null;
}
function openTransferCompose(payload) {
  pendingTransferPayload = payload && typeof payload === "object" ? payload : { kind: "text", text: "", url: "" };
  const label = { text: "Selected text", link: "Link", page: "Web page", image: "Image", video: "Video", audio: "Audio" }[pendingTransferPayload.kind] || "Item";
  transferPreview.textContent = label + ": " + String(pendingTransferPayload.text || pendingTransferPayload.url || "Ready to send").slice(0, 260);
  transferCodeInput.value = "";
  transferTextInput.value = String(pendingTransferPayload.text || "");
  transferStatus.textContent = "The destination device must have NeoFind Browser and its own device code.";
  transferSendButton.disabled = false;
  transferSendButton.textContent = "Send";
  transferOverlay.classList.remove("hidden");
  window.neoSetModalOpen("transfer", true);
  setTimeout(() => transferCodeInput.focus(), 30);
}
window.neoBrowser.onTransferCompose(openTransferCompose);
document.getElementById("closeTransferCompose").addEventListener("click", closeTransferCompose);
document.getElementById("cancelTransferCompose").addEventListener("click", closeTransferCompose);
transferOverlay.addEventListener("click", event => { if (event.target === transferOverlay) closeTransferCompose(); });
transferCodeInput.addEventListener("input", () => { transferCodeInput.value = transferCodeInput.value.replace(/[^A-Za-z0-9-]/g, "").slice(0, 22); });
async function submitTransfer() {
  if (!pendingTransferPayload) return;
  transferSendButton.disabled = true;
  transferSendButton.textContent = "Sending…";
  transferStatus.textContent = "Connecting to the receiving device…";
  const outgoingPayload = { ...pendingTransferPayload };
  const originalText = String(pendingTransferPayload.text || "");
  const editedText = transferTextInput.value;
  if (editedText !== originalText) {
    const normalizedText = editedText.trim();
    if (!normalizedText) {
      transferStatus.textContent = "Enter a message or restore the original text before sending.";
      transferSendButton.disabled = false;
      transferSendButton.textContent = "Send";
      return;
    }
    outgoingPayload.kind = "text";
    outgoingPayload.text = normalizedText;
    outgoingPayload.url = "";
    outgoingPayload.title = "Message from this NeoFind device";
  }
  const result = await window.neoBrowser.sendToOtherDevice(transferCodeInput.value.trim(), outgoingPayload);
  if (result && result.ok) {
    transferStatus.textContent = "Sent successfully. It will appear in Announcements on the other device.";
    transferSendButton.textContent = "Sent";
    setTimeout(closeTransferCompose, 900);
  } else {
    transferStatus.textContent = result && result.message || "Could not send this item.";
    transferSendButton.disabled = false;
    transferSendButton.textContent = "Try again";
  }
}
transferSendButton.addEventListener("click", submitTransfer);
transferCodeInput.addEventListener("keydown", event => { if (event.key === "Enter") submitTransfer(); });
window.neoBrowser.onFocusAddress(() => { addressInput.focus(); addressInput.select(); });
window.neoBrowser.onShortcut((action) => {
  if (action === "settings") {
    settingsPanel.classList.remove("hidden");
    window.neoSetModalOpen("settings", true);
    setSettingsTab("general");
  }
});
document.querySelectorAll(".settings-tab").forEach((button) => button.addEventListener("click", () => { setSettingsTab(button.dataset.settingsTab); if (button.dataset.settingsTab === "history") renderBrowserHistory(); }));
document.getElementById("importEverything").addEventListener("click", () => setImportPreset("everything"));
document.getElementById("importNoCookies").addEventListener("click", () => setImportPreset("no-cookies"));
document.querySelectorAll('input[name="importData"]').forEach((input) => input.addEventListener("change", () => {
  document.getElementById("importEverything").classList.remove("selected");
  document.getElementById("importNoCookies").classList.remove("selected");
  importStatus.textContent = "Custom selection updated. Only supported data types will be imported.";
}));
document.getElementById("setDefaultBrowser").addEventListener("click", async () => {
  const status = document.getElementById("defaultBrowserStatus");
  status.textContent = "Opening Windows Default apps settings…";
  try {
    const result = await window.neoBrowser.openDefaultApps();
    status.textContent = result && result.ok
      ? "Windows Settings opened. Find NeoFind Browser and select it as the default for HTTP and HTTPS."
      : "Could not open Windows Settings. Open Settings → Apps → Default apps and search for NeoFind Browser.";
  } catch {
    status.textContent = "Open Windows Settings → Apps → Default apps and search for NeoFind Browser.";
  }
});
function getImportedBookmarks() {
  try { const value = JSON.parse(localStorage.getItem(bookmarkStoreKey) || "[]"); return Array.isArray(value) ? value : []; }
  catch { return []; }
}
function renderImportedBookmarks() {
  const container = document.getElementById("importedBookmarksList");
  const bookmarks = getImportedBookmarks();
  container.replaceChildren(); container.classList.remove("hidden");
  if (!bookmarks.length) { container.textContent = "No imported bookmarks yet."; return; }
  const heading = document.createElement("h3"); heading.textContent = "Imported bookmarks (" + bookmarks.length + ")"; container.append(heading);
  bookmarks.slice(0, 300).forEach((bookmark) => {
    const link = document.createElement("a"); link.href = bookmark.url; link.textContent = bookmark.title || bookmark.url; link.title = bookmark.url;
    link.addEventListener("click", (event) => { event.preventDefault(); window.neoBrowser.navigate(bookmark.url); closeSettingsPanel(); });
    container.append(link);
  });
}
document.getElementById("chooseBookmarksFile").addEventListener("click", async () => {
  try {
    const result = await window.neoBrowser.chooseBookmarksFile();
    if (result.canceled) return;
    const doc = new DOMParser().parseFromString(result.content, "text/html");
    const imported = [];
    doc.querySelectorAll("a[href]").forEach((anchor) => {
      let url; try { url = new URL(anchor.getAttribute("href")); } catch { return; }
      if (!["http:", "https:"].includes(url.protocol)) return;
      imported.push({ title: (anchor.textContent || url.href).trim().slice(0, 300), url: url.href });
    });
    if (!imported.length) { importStatus.textContent = "No valid bookmarks found. Export bookmarks as HTML from your source browser and try again."; return; }
    const merged = new Map(getImportedBookmarks().map((bookmark) => [bookmark.url, bookmark]));
    imported.forEach((bookmark) => merged.set(bookmark.url, bookmark));
    localStorage.setItem(bookmarkStoreKey, JSON.stringify(Array.from(merged.values())));
    migrateBookmarkStores();
    renderPageBookmarks();
    importStatus.textContent = "Imported " + imported.length + " bookmarks from " + document.getElementById("sourceBrowser").value + ". Total saved: " + merged.size + ".";
    renderImportedBookmarks();
  } catch (error) { importStatus.textContent = "Could not import bookmarks: " + String(error.message || error); }
});
document.getElementById("showImportedBookmarks").addEventListener("click", renderImportedBookmarks);
document.getElementById("chooseOperaProfile").addEventListener("click", async () => {
  const sourceBrowser = document.getElementById("sourceBrowser").value;
  try {
    const picked = await window.neoBrowser.chooseSourceProfile(sourceBrowser);
    if (picked.canceled) return;
    const selected = {};
    document.querySelectorAll('input[name="importData"]').forEach((input) => { selected[input.value] = input.checked; });
    importStatus.textContent = "Reading " + sourceBrowser + " profile…";
    const result = await window.neoBrowser.importSourceProfile(sourceBrowser, picked.profilePath, selected);
    if (selected.bookmarks && result.bookmarks.length) {
      const merged = new Map(getImportedBookmarks().map((bookmark) => [bookmark.url, bookmark]));
      result.bookmarks.forEach((bookmark) => merged.set(bookmark.url, bookmark));
      localStorage.setItem(bookmarkStoreKey, JSON.stringify(Array.from(merged.values())));
      migrateBookmarkStores();
      renderPageBookmarks();
    }
    if (selected.history && result.history.length) {
      let existing = [];
      try { existing = JSON.parse(localStorage.getItem(historyStoreKey) || "[]"); } catch {}
      const merged = new Map(existing.map((item) => [item.url, item]));
      result.history.forEach((item) => merged.set(item.url, item));
      localStorage.setItem(historyStoreKey, JSON.stringify(Array.from(merged.values()).slice(0, 20000)));
    }
    const summary = [];
    if (selected.bookmarks) summary.push("bookmarks: " + result.bookmarks.length);
    if (selected.history) summary.push("history: " + result.history.length);
    if (selected.settings && result.settingsFound) summary.push("settings detected, not applied");
    if (selected.extensions && result.extensionsFound) summary.push("extensions found: " + result.extensionsFound + " (not installed)");
    if (selected.cookies && result.cookiesFound) summary.push("cookies detected but not copied");
    importStatus.textContent = sourceBrowser + " import finished. " + summary.join(" · ") + (result.notes.length ? " | " + result.notes.join(" ") : "");
    renderImportedBookmarks();
    renderImportedHistory();
  } catch (error) { importStatus.textContent = sourceBrowser + " import failed: " + String(error.message || error); }
});
function renderImportedHistory() {
  const container = document.getElementById("importedHistoryList");
  if (!container) return;
  let history = [];
  try { history = JSON.parse(localStorage.getItem(historyStoreKey) || "[]"); } catch {}
  container.replaceChildren();
  container.classList.remove("hidden");
  const heading = document.createElement("h3");
  heading.textContent = "Imported browsing history (" + history.length + ")";
  container.append(heading);
  if (!history.length) { container.append(document.createTextNode("No imported history yet.")); return; }
  history.slice(0, 100).forEach((entry) => {
    const link = document.createElement("a");
    link.href = entry.url;
    link.textContent = entry.title || entry.url;
    link.title = entry.url;
    link.addEventListener("click", (event) => {
      event.preventDefault();
      window.neoBrowser.navigate(entry.url);
      closeSettingsPanel();
    });
    container.append(link);
  });
}

setImportPreset("no-cookies");


const updateStatusElement = document.getElementById("updateStatus");
const checkUpdatesButton = document.getElementById("checkUpdatesButton");
let latestUpdaterState = window.__neoLastUpdaterState || null;
function renderUpdateAction(state) {
  const status = state && state.status;
  checkUpdatesButton.disabled = ["checking", "downloading"].includes(status);
  checkUpdatesButton.textContent = status === "downloaded" ? "Install update" : status === "downloading" ? "Downloading..." : status === "checking" ? "Checking..." : "Check for updates";
}
window.neoBrowser.getVersion().then((version) => { document.getElementById("appVersion").textContent = "Installed version: " + version; }).catch(() => {});
window.neoBrowser.onUpdaterState((state) => {
  latestUpdaterState = state;
  window.__neoLastUpdaterState = state;
  updateStatusElement.textContent = state.message || "Update status changed.";
  if (state.status === "current" && state.version) updateStatusElement.textContent = "Version " + state.version + " is already installed.";
  renderUpdateAction(state);
  window.dispatchEvent(new CustomEvent("neo-updater-state", { detail: state }));
});
checkUpdatesButton.addEventListener("click", async () => {
  const installDownloaded = latestUpdaterState && latestUpdaterState.status === "downloaded";
  checkUpdatesButton.disabled = true;
  checkUpdatesButton.textContent = installDownloaded ? "Installing update..." : "Checking...";
  updateStatusElement.textContent = installDownloaded ? "Installing downloaded update..." : "Checking GitHub Releases...";
  try {
    const result = installDownloaded ? await window.neoBrowser.installUpdate() : await window.neoBrowser.checkForUpdates();
    if (result && result.message && (installDownloaded || result.status !== "checking")) updateStatusElement.textContent = result.message;
  } catch (error) {
    updateStatusElement.textContent = (installDownloaded ? "Could not install update: " : "Could not check for updates: ") + String(error.message || error);
  } finally { renderUpdateAction(latestUpdaterState); }
});


/* NeoFind Browser: built-in interface languages EN / PL / ES / FR. */
const browserLanguageKey = "neofind.browserLanguage";
const languageSelect = document.getElementById("browserLanguage");
const languageText = {
  "Open NeoFind home": ["Otwórz stronę główną NeoFind", "Abrir inicio de NeoFind"],
  "New tab": ["Nowa karta", "Nueva pestaña"],
  "Back": ["Wstecz", "Atrás"],
  "Forward": ["Dalej", "Adelante"],
  "Reload": ["Odśwież", "Recargar"],
  "NeoFind home": ["Strona główna NeoFind", "Inicio de NeoFind"],
  "Search NeoFind or enter an address": ["Szukaj w NeoFind lub wpisz adres", "Busca en NeoFind o escribe una dirección"],
  "Go": ["Przejdź", "Ir"],
  "NeoFind sidebar": ["Panel boczny NeoFind", "Barra lateral de NeoFind"],
  "History": ["Historia", "Historial"],
  "Account": ["Konto", "Cuenta"],
  "Settings": ["Ustawienia", "Configuración"],
  "Close settings": ["Zamknij ustawienia", "Cerrar configuración"],
  "General": ["Ogólne", "General"],
  "Import": ["Importuj", "Importar"],
  "Sidebar apps": ["Aplikacje panelu bocznego", "Aplicaciones de la barra lateral"],
  "Privacy & security": ["Prywatność i bezpieczeństwo", "Privacidad y seguridad"],
  "Manage your NeoFind Browser preferences.": ["Zarządzaj ustawieniami NeoFind Browser.", "Administra las preferencias de NeoFind Browser."],
  "Interface language": ["Język interfejsu", "Idioma de la interfaz"],
  "Choose the language used by NeoFind Browser.": ["Wybierz język interfejsu NeoFind Browser.", "Elige el idioma de NeoFind Browser."],
  "English (EN)": ["English (EN)", "English (EN)"],
  "Polski (PL)": ["Polski (PL)", "Polski (PL)"],
  "Español (ES)": ["Español (ES)", "Español (ES)"],
  "Browser updates": ["Aktualizacje przeglądarki", "Actualizaciones del navegador"],
  "Checking installed version...": ["Sprawdzanie zainstalowanej wersji...", "Comprobando la versión instalada..."],
  "Updates are checked automatically when the app starts.": ["Aktualizacje są sprawdzane automatycznie po uruchomieniu aplikacji.", "Las actualizaciones se comprueban automáticamente al iniciar la aplicación."],
  "Check for updates": ["Sprawdź aktualizacje", "Buscar actualizaciones"],
  "Default browser": ["Domyślna przeglądarka", "Navegador predeterminado"],
  "Set NeoFind Browser as the app that opens web links in Windows.": ["Ustaw NeoFind Browser jako aplikację otwierającą linki w systemie Windows.", "Configura NeoFind Browser como la aplicación que abre enlaces en Windows."],
  "Set as default": ["Ustaw jako domyślną", "Establecer como predeterminado"],
  "Personalize": ["Personalizacja", "Personalizar"],
  "Make NeoFind Browser feel like yours. These choices are saved on this device.": ["Dostosuj NeoFind Browser do siebie. Ustawienia są zapisywane na tym urządzeniu.", "Personaliza NeoFind Browser. Estas opciones se guardan en este dispositivo."],
  "New Tab background": ["Tło nowej karty", "Fondo de nueva pestaña"],
  "Choose the backdrop shown on the New Tab page. Your selection is saved automatically.": ["Wybierz tło wyświetlane na stronie nowej karty. Wybór zapisuje się automatycznie.", "Elige el fondo de la página de nueva pestaña. La selección se guarda automáticamente."],
  "Classic": ["Klasyczne", "Clásico"], "Current NeoFind look": ["Obecny wygląd NeoFind", "Aspecto actual de NeoFind"],
  "Mountains": ["Góry", "Montañas"], "Cool alpine landscape": ["Chłodny górski krajobraz", "Paisaje alpino"],
  "Sunset": ["Zachód słońca", "Atardecer"], "Warm evening colors": ["Ciepłe wieczorne kolory", "Colores cálidos del atardecer"],
  "Beach": ["Plaża", "Playa"], "Sea and sand": ["Morze i piasek", "Mar y arena"],
  "Snow": ["Śnieg", "Nieve"], "Snow and cold": ["Śnieg i chłód", "Nieve y frío"],
  "Sky": ["Niebo", "Cielo"], "Open blue sky": ["Błękitne niebo", "Cielo azul abierto"],
  "Custom background": ["Własne tło", "Fondo personalizado"],
  "Importing your own image is a NeoFind Premium feature. Premium account verification is not connected to this browser build yet.": ["Import własnego obrazu będzie funkcją NeoFind Premium. Weryfikacja konta Premium nie jest jeszcze podłączona w tej wersji przeglądarki.", "Importar tu propia imagen será una función de NeoFind Premium. La verificación Premium aún no está conectada en esta versión del navegador."],
  "Background images are stored in desktop/backgrounds/. This version uses mountains.svg, sunset.svg, beach.svg, sky.svg and snow.jpg. Keep the same file names when replacing an image.": ["Obrazy teł znajdują się w desktop/backgrounds/. Ta wersja używa mountains.svg, sunset.svg, beach.svg, sky.svg i snow.jpg. Przy wymianie obrazu zachowaj tę samą nazwę pliku.", "Las imágenes de fondo están en desktop/backgrounds/. Esta versión usa mountains.svg, sunset.svg, beach.svg, sky.svg y snow.jpg. Conserva el mismo nombre de archivo al sustituir una imagen."],
  "Browser theme": ["Motyw przeglądarki", "Tema del navegador"],
  "Choose a theme for the browser chrome and tabs.": ["Wybierz motyw interfejsu i kart przeglądarki.", "Elige un tema para la interfaz y las pestañas del navegador."],
  "New tab": ["Nowa karta", "Nueva pestaña"],
  "Choose whether a new tab stays blank (tooltip: about:home) or opens NeoFind.": ["Wybierz, czy nowa karta ma być pusta (about:home), czy otwierać NeoFind.", "Elige si una pestaña nueva queda vacía (about:home) o abre NeoFind."],
  "Blank tab (about:home)": ["Pusta karta (about:home)", "Pestaña vacía (about:home)"],
  "NeoFind (neofind.pl)": ["NeoFind (neofind.pl)", "NeoFind (neofind.pl)"],
  "Choose which icons appear on the left. Clicking an icon opens that website in a new tab.": ["Wybierz ikony wyświetlane po lewej stronie. Kliknięcie ikony otwiera stronę w nowej karcie.", "Elige qué iconos aparecen a la izquierda. Al pulsar un icono, el sitio se abre en una pestaña nueva."],
  "Control what NeoFind Browser stores on this device.": ["Kontroluj, jakie dane NeoFind Browser zapisuje na tym urządzeniu.", "Controla qué datos guarda NeoFind Browser en este dispositivo."],
  "Do not save browsing history": ["Nie zapisuj historii przeglądania", "No guardar el historial de navegación"],
  "When enabled, new visits are not added to NeoFind Browser history. This does not erase history imported from another browser.": ["Po włączeniu nowe odwiedziny nie są dodawane do historii NeoFind Browser. Nie usuwa to historii zaimportowanej z innej przeglądarki.", "Al activarlo, las nuevas visitas no se añaden al historial de NeoFind Browser. No elimina el historial importado de otro navegador."],
  "Enabled": ["Włączone", "Activado"],
  "Incognito mode": ["Tryb incognito", "Modo incógnito"],
  "Open a private tab. Its browsing history, cookies and site data are not kept after you close the tab. Websites, your network administrator and your internet provider may still see activity.": ["Otwórz kartę prywatną. Po jej zamknięciu historia, pliki cookie i dane stron nie zostaną zachowane. Strony, administrator sieci i dostawca internetu mogą nadal widzieć aktywność.", "Abre una pestaña privada. Al cerrarla, no se conservan el historial, las cookies ni los datos de los sitios. Las páginas, el administrador de red y el proveedor de internet aún podrían ver la actividad."],
  "Open incognito tab": ["Otwórz kartę incognito", "Abrir pestaña de incógnito"],
  "Clear browsing data": ["Wyczyść dane przeglądania", "Borrar datos de navegación"],
  "Clear cookies, cache, website storage and recent history for the regular browser session. App preferences, bookmarks, saved passwords and downloaded files are preserved.": ["Wyczyść pliki cookie, pamięć podręczną, dane stron i ostatnią historię zwykłej sesji. Preferencje aplikacji, zakładki, zapisane hasła i pobrane pliki zostaną zachowane.", "Borra las cookies, la caché, los datos de sitios y el historial reciente de la sesión normal. Se conservan las preferencias, los marcadores, las contraseñas guardadas y los archivos descargados."],
  "Clear data": ["Wyczyść dane", "Borrar datos"],
  "Permission requests from supported websites are shown for approval.": ["Prośby o uprawnienia obsługiwanych stron są wyświetlane do zatwierdzenia.", "Las solicitudes de permisos de sitios compatibles se muestran para su aprobación."],
  "Connection safety": ["Bezpieczeństwo połączenia", "Seguridad de la conexión"],
  "Use HTTPS for websites that support it. A secure connection does not guarantee that a website itself is trustworthy.": ["Korzystaj z HTTPS, gdy strona go obsługuje. Bezpieczne połączenie nie gwarantuje, że sama strona jest godna zaufania.", "Usa HTTPS cuando el sitio lo admita. Una conexión segura no garantiza que el sitio sea fiable."],
  "Pages visited in NeoFind Browser on this device.": ["Strony odwiedzone w NeoFind Browser na tym urządzeniu.", "Páginas visitadas en NeoFind Browser en este dispositivo."],
  "Clear history": ["Wyczyść historię", "Borrar historial"],
  "Import browser data": ["Importuj dane przeglądarki", "Importar datos del navegador"],
  "Move selected information from another browser into NeoFind Browser.": ["Przenieś wybrane informacje z innej przeglądarki do NeoFind Browser.", "Transfiere información seleccionada desde otro navegador a NeoFind Browser."],
  "Source browser": ["Przeglądarka źródłowa", "Navegador de origen"],
  "Everything": ["Wszystko", "Todo"],
  "Select all categories, including cookies.": ["Zaznacz wszystkie kategorie, w tym pliki cookie.", "Selecciona todas las categorías, incluidas las cookies."],
  "Everything except cookies": ["Wszystko oprócz plików cookie", "Todo excepto las cookies"],
  "Select all categories except cookies.": ["Zaznacz wszystkie kategorie oprócz plików cookie.", "Selecciona todas las categorías excepto las cookies."],
  "Bookmarks": ["Zakładki", "Marcadores"],
  "Saved websites and folders": ["Zapisane strony i foldery", "Sitios y carpetas guardados"],
  "Browsing history": ["Historia przeglądania", "Historial de navegación"],
  "Previously visited pages": ["Wcześniej odwiedzone strony", "Páginas visitadas anteriormente"],
  "Saved passwords": ["Zapisane hasła", "Contraseñas guardadas"],
  "Sensitive login information": ["Poufne dane logowania", "Información de inicio de sesión confidencial"],
  "Autofill data": ["Dane autouzupełniania", "Datos de autocompletado"],
  "Addresses and form details": ["Adresy i dane formularzy", "Direcciones y datos de formularios"],
  "Browser settings": ["Ustawienia przeglądarki", "Configuración del navegador"],
  "Preferences, where supported": ["Preferencje, jeśli obsługiwane", "Preferencias, si son compatibles"],
  "Extensions": ["Rozszerzenia", "Extensiones"],
  "May need to be installed again": ["Może być konieczna ponowna instalacja", "Puede que deban instalarse de nuevo"],
  "Cookies and website sessions": ["Pliki cookie i sesje stron", "Cookies y sesiones de sitios web"],
  "Can transfer active sign-in sessions. Only select if you trust this device.": ["Mogą przenieść aktywne sesje logowania. Zaznacz tylko, jeśli ufasz temu urządzeniu.", "Pueden transferir sesiones activas. Selecciónalo solo si confías en este dispositivo."],
  "Import availability in this version": ["Dostępność importu w tej wersji", "Disponibilidad de importación en esta versión"],
  "Chrome, Edge, Brave, Opera, Opera GX and Firefox profiles can import bookmarks and history. Passwords, autofill, browser preferences, extensions and active cookies are detected where possible but are not automatically migrated.": ["Z profili Chrome, Edge, Brave, Opera, Opera GX i Firefox można importować zakładki i historię. Hasła, autouzupełnianie, preferencje, rozszerzenia i aktywne pliki cookie mogą zostać wykryte, ale nie są automatycznie przenoszone.", "Desde los perfiles de Chrome, Edge, Brave, Opera, Opera GX y Firefox se pueden importar marcadores e historial. Las contraseñas, el autocompletado, las preferencias, las extensiones y las cookies activas pueden detectarse, pero no se migran automáticamente."],
  "Import selected browser profile…": ["Importuj wybrany profil przeglądarki…", "Importar perfil del navegador…"],
  "Choose bookmarks HTML…": ["Wybierz plik HTML zakładek…", "Elegir HTML de marcadores…"],
  "View imported bookmarks": ["Wyświetl zaimportowane zakładki", "Ver marcadores importados"],
  "Choose a preset or customize the categories.": ["Wybierz ustawienie lub dostosuj kategorie.", "Elige una opción predefinida o personaliza las categorías."],
  "Open NeoFind home": ["Otwórz stronę główną NeoFind", "Abrir inicio de NeoFind"],
  "Duplicate tab": ["Duplikuj kartę", "Duplicar pestaña"],
  "Pin tab": ["Przypnij kartę", "Fijar pestaña"],
  "Unpin tab": ["Odepnij kartę", "Desfijar pestaña"],
  "Close tab": ["Zamknij kartę", "Cerrar pestaña"],
  "New Tab": ["Nowa karta", "Nueva pestaña"],
  "Loading": ["Ładowanie", "Cargando"],
  "No browsing history yet.": ["Brak historii przeglądania.", "Aún no hay historial de navegación."],
  "Browsing history saving is off.": ["Zapisywanie historii jest wyłączone.", "El guardado del historial está desactivado."],
  "Loading browsing history…": ["Wczytywanie historii przeglądania…", "Cargando el historial de navegación…"],
  "Français (FR)": ["Français (FR)", "Français (FR)"],
  "Local objectives only — no XP is awarded in this version.": ["Tylko cele lokalne — ta wersja nie przyznaje XP.", "Solo objetivos locales: esta versión no otorga XP."],
  "Completed": ["Ukończono", "Completado"],
  "In progress": ["W trakcie", "En curso"],
  "Browsing history saving is off. Existing local browsing history was cleared.": ["Zapisywanie historii jest wyłączone. Lokalna historia została wyczyszczona.", "El guardado del historial está desactivado. Se borró el historial local existente."],
  "Browsing history saving is on for regular tabs.": ["Zapisywanie historii jest włączone dla zwykłych kart.", "El guardado del historial está activado para pestañas normales."],
  "An incognito tab was opened. Close that tab when finished to clear its temporary site data.": ["Otwarto kartę incognito. Zamknij ją po zakończeniu, aby usunąć tymczasowe dane stron.", "Se abrió una pestaña de incógnito. Ciérrala al terminar para borrar los datos temporales de los sitios."],
  "Clearing website storage and cache…": ["Czyszczenie danych stron i pamięci podręcznej…", "Borrando el almacenamiento de sitios y la caché…"],
  "Cookies, cache, website storage and local browsing history cleared. App preferences and downloaded files were preserved.": ["Wyczyszczono pliki cookie, pamięć podręczną, dane stron i lokalną historię. Preferencje aplikacji i pobrane pliki zostały zachowane.", "Se borraron las cookies, la caché, los datos de sitios y el historial local. Se conservaron las preferencias de la aplicación y los archivos descargados."],
  "Could not clear browsing data: ": ["Nie udało się wyczyścić danych przeglądania: ", "No se pudieron borrar los datos de navegación: "],
  "Could not clear all data: ": ["Nie udało się wyczyścić wszystkich danych: ", "No se pudieron borrar todos los datos: "],
  "Custom selection updated. Only supported data types will be imported.": ["Zmieniono wybór. Zostaną zaimportowane tylko obsługiwane typy danych.", "Selección actualizada. Solo se importarán los tipos de datos compatibles."],
  "Opening Windows Default apps settings…": ["Otwieranie ustawień aplikacji domyślnych Windows…", "Abriendo la configuración de aplicaciones predeterminadas de Windows…"],
  "Checking GitHub Releases...": ["Sprawdzanie wydań GitHub...", "Comprobando las versiones de GitHub..."],
  "Downloading...": ["Pobieranie...", "Descargando..."],
  "Checking...": ["Sprawdzanie...", "Comprobando..."],
  "Check for updates": ["Sprawdź aktualizacje", "Buscar actualizaciones"],
  "Update status changed.": ["Zmieniono stan aktualizacji.", "El estado de actualización ha cambiado."],
  "No imported bookmarks yet.": ["Brak zaimportowanych zakładek.", "Aún no hay marcadores importados."],
  "No imported history yet.": ["Brak zaimportowanej historii.", "Aún no hay historial importado."],
  "Installed version: ": ["Zainstalowana wersja: ", "Versión instalada: "],
  "Version ": ["Wersja ", "Versión "],
  " is already installed.": [" jest już zainstalowana.", " ya está instalada."],
  "Private tab · ": ["Karta prywatna · ", "Pestaña privada · "],
  "Open ": ["Otwórz ", "Abrir "],
  "Choose between a completely empty tab and NeoFind as your new-tab page. NeoFind home tabs keep the internal name “New Tab” and address “about:home”.": ["Wybierz całkowicie pustą kartę albo NeoFind jako stronę nowej karty. Karty NeoFind mają wewnętrzną nazwę „New Tab” i adres „about:home”.", "Elige una pestaña completamente vacía o NeoFind como página de nueva pestaña. Las pestañas de inicio de NeoFind mantienen el nombre interno “New Tab” y la dirección “about:home”."],
  "Completely empty tab (about:blank)": ["Całkowicie pusta karta (about:blank)", "Pestaña completamente vacía (about:blank)"],
  "NeoFind home (about:home)": ["Strona główna NeoFind (about:home)", "Inicio de NeoFind (about:home)"],
  "Blocked notifications": ["Zablokowane komunikaty", "Notificaciones bloqueadas"],
  "Websites listed here cannot show notification prompts. You can undo the block at any time.": ["Wymienione strony nie mogą wyświetlać próśb o zgodę na komunikaty. Możesz cofnąć blokadę w dowolnym momencie.", "Los sitios de esta lista no pueden mostrar solicitudes de notificaciones. Puedes quitar el bloqueo cuando quieras."],
  "No websites are blocked from showing notifications.": ["Żadna strona nie ma zablokowanych komunikatów.", "Ningún sitio tiene bloqueadas las notificaciones."],
  "Unblock": ["Odblokuj", "Desbloquear"],
  "Blocked websites cannot show notification prompts until unblocked here.": ["Zablokowane strony nie mogą wyświetlać próśb o komunikaty, dopóki nie zostaną tutaj odblokowane.", "Los sitios bloqueados no pueden mostrar solicitudes de notificaciones hasta que se desbloqueen aquí."],
  "Could not unblock this website.": ["Nie udało się odblokować tej strony.", "No se pudo desbloquear este sitio."],
  "Downloads": ["Pobrane pliki", "Descargas"],
  "Password Manager": ["Menedżer haseł", "Gestor de contraseñas"],
  "Files downloaded in NeoFind Browser, including the website they came from.": ["Pliki pobrane w NeoFind Browser wraz ze stroną, z której pochodzą.", "Archivos descargados en NeoFind Browser, incluido el sitio de origen."],
  "Clear download history": ["Wyczyść historię pobierania", "Borrar historial de descargas"],
  "Passwords are encrypted locally. Create a separate Password Manager PIN. Do not use your Windows sign-in PIN here.": ["Hasła są szyfrowane lokalnie. Utwórz osobny PIN Menedżera haseł. Nie używaj tutaj PIN-u logowania Windows.", "Las contraseñas se cifran localmente. Crea un PIN independiente para el gestor de contraseñas. No uses aquí tu PIN de Windows."],
  "Create PIN (4–12 digits)": ["Utwórz PIN (4–12 cyfr)", "Crear PIN (4–12 dígitos)"],
  "Password Manager PIN": ["PIN Menedżera haseł", "PIN del gestor de contraseñas"],
  "Update ready": ["Aktualizacja gotowa", "Actualización lista"],
  "A new update is available.": ["Dostępna jest nowa aktualizacja.", "Hay una nueva actualización disponible."],
  "Not now": ["Nie teraz", "Ahora no"],
  "Update": ["Aktualizuj", "Actualizar"],
  "Open": ["Otwórz", "Abrir"],
  "Show in folder": ["Pokaż w folderze", "Mostrar en carpeta"],
  "Show password": ["Pokaż hasło", "Mostrar contraseña"],
  "Hide password": ["Ukryj hasło", "Ocultar contraseña"],
  "Copy password": ["Kopiuj hasło", "Copiar contraseña"],
  "Open website": ["Otwórz stronę", "Abrir sitio web"],
  "Delete": ["Usuń", "Eliminar"],
  "Site permissions": ["Uprawnienia witryn", "Permisos de sitios"],
  "Review remembered Allow and Deny choices for location, notifications and other supported permissions.": ["Sprawdź zapamiętane zgody i odmowy dotyczące lokalizacji, komunikatów i innych uprawnień.", "Revisa las decisiones guardadas de permitir y denegar ubicación, notificaciones y otros permisos."],
  "No remembered site permission choices.": ["Brak zapamiętanych uprawnień witryn.", "No hay decisiones de permisos guardadas."],
  "Remembered site permissions. Remove a choice to make NeoFind ask again.": ["Zapamiętane uprawnienia witryn. Usuń decyzję, aby NeoFind zapytał ponownie.", "Permisos de sitios guardados. Elimina una decisión para que NeoFind vuelva a preguntar."],
  "Forget": ["Zapomnij", "Olvidar"],
  "Always allow": ["Zawsze zezwalaj", "Permitir siempre"],
  "Always deny": ["Zawsze odmawiaj", "Denegar siempre"],
  "Always allow this site for this permission": ["Zawsze zezwalaj tej stronie na to uprawnienie", "Permitir siempre este permiso a este sitio"],
  "Website permission": ["Uprawnienie witryny", "Permiso del sitio"],
  "Deny": ["Odmów", "Denegar"],
  "Allow": ["Zezwól", "Permitir"],
  "Open page !HIGH RISK!": ["Otwórz stronę !WYSOKIE RYZYKO!", "Abrir página ¡ALTO RIESGO!"],
  "This site is blocked": ["Ta strona jest zablokowana", "Este sitio está bloqueado"],
  "Neo cannot find this page": ["Neo nie może odnaleźć tej strony", "Neo no puede encontrar esta página"],
  "Check whether there is a mistake in this address:": ["Sprawdź, czy w tym adresie nie ma błędu:", "Comprueba si hay un error en esta dirección:"],
  "Go back": ["Wróć", "Volver"],
  "Try again": ["Spróbuj ponownie", "Intentar de nuevo"],
  "NeoFind Shop": ["Sklep NeoFind", "Tienda NeoFind"],
  "ACCOUNT SHOP": ["SKLEP KONTA", "TIENDA DE CUENTA"],
  "YOUR BALANCE": ["TWOJE SALDO", "TU SALDO"],
  "SHOP TICKETS": ["BILETY SKLEPOWE", "TICKETS DE TIENDA"],
  "YOUR LEVEL": ["TWÓJ POZIOM", "TU NIVEL"],
  "LEVEL PROGRESS": ["POSTĘP POZIOMU", "PROGRESO DE NIVEL"],
  "total XP earned": ["łącznie zdobyte XP", "XP totales obtenidos"],
  "Unranked": ["Bez rangi", "Sin rango"],
  "Not signed in": ["Nie zalogowano", "No has iniciado sesión"],
  "Sign in to spin": ["Zaloguj się, aby zakręcić", "Inicia sesión para girar"],
  "Sign in to view your inventory.": ["Zaloguj się, aby zobaczyć ekwipunek.", "Inicia sesión para ver tu inventario."],
  "Your chest inventory": ["Twój ekwipunek skrzyń", "Tu inventario de cofres"],
  "Gift codes": ["Kody prezentowe i rabatowe", "Códigos de regalo y descuento"],
  "Redeem a code for Orbs, Premium, Shop Tickets or a discount.": ["Wpisz kod na Orbs, Premium, bilety lub rabat.", "Canjea un código por Orbs, Premium, tickets o descuentos."],
  "Enter gift code": ["Wpisz kod", "Introduce un código"],
  "Redeem": ["Aktywuj", "Canjear"],
  "Buy": ["Kup", "Comprar"],
  "Use ticket": ["Użyj biletu", "Usar ticket"],
  "Connected to your NeoFind account.": ["Połączono z kontem NeoFind.", "Conectado a tu cuenta de NeoFind."],
  "Syncing your NeoFind account…": ["Synchronizowanie konta NeoFind…", "Sincronizando tu cuenta de NeoFind…"],
  "Processing purchase…": ["Przetwarzanie zakupu…", "Procesando la compra…"],
  "Checking gift code…": ["Sprawdzanie kodu…", "Comprobando el código…"],
  "This code has already been redeemed.": ["Ten kod został już wykorzystany.", "Este código ya se ha canjeado."],
  "Code redeemed! ": ["Kod aktywowany! ", "¡Código canjeado! "],
  "Sign in to your NeoFind account to load your Orbs and inventory.": ["Zaloguj się na konto NeoFind, aby wczytać Orbs i ekwipunek.", "Inicia sesión en NeoFind para cargar tus Orbs e inventario."],
  "Enter a gift code.": ["Wpisz kod.", "Introduce un código."],
  "Purchase failed.": ["Zakup nie powiódł się.", "La compra ha fallado."],
  "Not enough Orbs for this chest.": ["Za mało Orbs na tę skrzynię.", "No tienes suficientes Orbs para este cofre."],
  "Normal Chest": ["Zwykła skrzynia", "Cofre normal"],
  "Rare Chest": ["Rzadka skrzynia", "Cofre raro"],
  "Epic Chest": ["Epicka skrzynia", "Cofre épico"],
  "NeoFind Chest": ["Skrzynia NeoFind", "Cofre NeoFind"],
  "Normal: ": ["Zwykłe: ", "Normal: "],
  "Rare: ": ["Rzadkie: ", "Raros: "],
  "Epic: ": ["Epickie: ", "Épicos: "],
  "NeoFind: ": ["NeoFind: ", "NeoFind: "],
  " used today": [" wykorzystano dzisiaj", " usados hoy"],
  "Already active": ["Już aktywne", "Ya está activo"],
  "Premium active": ["Premium aktywne", "Premium activo"],
  "Gold active": ["Gold aktywne", "Gold activo"],
  "Buy Premium": ["Kup Premium", "Comprar Premium"],
  "Buy Gold": ["Kup Gold", "Comprar Gold"],
  "Current plan: ": ["Obecny plan: ", "Plan actual: "],
  "Not enough Orbs for Premium.": ["Za mało Orbs na Premium.", "No tienes suficientes Orbs para Premium."],
  "Not enough Orbs for Gold.": ["Za mało Orbs na Gold.", "No tienes suficientes Orbs para Gold."],
  "Premium activated for 30 days. ": ["Premium aktywowane na 30 dni. ", "Premium activado durante 30 días. "],
  "Gold activated for 30 days. ": ["Gold aktywowane na 30 dni. ", "Gold activado durante 30 días. "],
  "This code has already been redeemed.": ["Ten kod został już wykorzystany.", "Este código ya se ha canjeado."],
  "Code redeemed!": ["Kod aktywowany!", "¡Código canjeado!"],
  "Invalid or inactive code.": ["Nieprawidłowy lub nieaktywny kod.", "Código no válido o inactivo."]
};
const languageAttributeRecords = new WeakMap();
const languageTextRecords = new WeakMap();
function getBrowserLanguage() {
  return ["en", "pl", "es", "fr"].includes(currentBrowserLanguage) ? currentBrowserLanguage : "en";
}
const frenchUiText = {
"Open NeoFind home":"Ouvrir l’accueil NeoFind","New tab":"Nouvel onglet","Back":"Précédent","Forward":"Suivant","Reload":"Actualiser","NeoFind home":"Accueil NeoFind","Search NeoFind or enter an address":"Rechercher avec NeoFind ou saisir une adresse","Go":"Aller","History":"Historique","Account":"Compte","Settings":"Paramètres","General":"Général","Downloads":"Téléchargements","Password Manager":"Gestionnaire de mots de passe","Import":"Importer","Sidebar apps":"Applications latérales","Privacy & security":"Confidentialité et sécurité","Interface language":"Langue de l’interface","Browser theme":"Thème du navigateur","Update ready":"Mise à jour prête","A new update is available.":"Une nouvelle mise à jour est disponible.","Not now":"Plus tard","Update":"Mettre à jour","Open":"Ouvrir","Show in folder":"Afficher dans le dossier","Show password":"Afficher le mot de passe","Hide password":"Masquer le mot de passe","Copy password":"Copier le mot de passe","Delete":"Supprimer","Allow":"Autoriser","Deny":"Refuser","Blocked notifications":"Notifications bloquées","Site permissions":"Autorisations des sites","This site is blocked":"Ce site est bloqué","Neo cannot find this page":"Neo ne trouve pas cette page","Check whether there is a mistake in this address:":"Vérifiez si cette adresse contient une erreur :","Go back":"Retour",
"Français (FR)":"Français (FR)",
"Personalize":"Personnaliser",
"Make NeoFind Browser feel like yours. These choices are saved on this device.":"Personnalisez NeoFind Browser. Ces choix sont enregistrés sur cet appareil.",
"New Tab background":"Arrière-plan du nouvel onglet",
"Choose the backdrop shown on the New Tab page. Your selection is saved automatically.":"Choisissez l’arrière-plan du nouvel onglet. Votre sélection est enregistrée automatiquement.",
"Classic":"Classique","Current NeoFind look":"Apparence actuelle de NeoFind",
"Mountains":"Montagnes","Cool alpine landscape":"Paysage alpin frais",
"Sunset":"Coucher de soleil","Warm evening colors":"Couleurs chaudes du soir",
"Beach":"Plage","Sea and sand":"Mer et sable",
"Snow":"Neige","Snow and cold":"Neige et froid",
"Sky":"Ciel","Open blue sky":"Ciel bleu dégagé",
"Background images are stored in desktop/backgrounds/. This version uses mountains.svg, sunset.svg, beach.svg, sky.svg and snow.jpg. Keep the same file names when replacing an image.":"Les images d’arrière-plan sont stockées dans desktop/backgrounds/. Cette version utilise mountains.svg, sunset.svg, beach.svg, sky.svg et snow.jpg. Conservez le même nom de fichier lors du remplacement d’une image.",
"Control what NeoFind Browser stores on this device.":"Contrôlez les données que NeoFind Browser stocke sur cet appareil.",
"Do not save browsing history":"Ne pas enregistrer l’historique de navigation",
"When enabled, new visits are not added to NeoFind Browser history. This does not erase history imported from another browser.":"Lorsque cette option est activée, les nouvelles visites ne sont pas ajoutées à l’historique. L’historique importé d’un autre navigateur n’est pas effacé.",
"Incognito mode":"Mode navigation privée",
"Open a private tab. Its browsing history, cookies and site data are not kept after you close the tab. Websites, your network administrator and your internet provider may still see activity.":"Ouvrez un onglet privé. Son historique, ses cookies et les données des sites ne sont pas conservés après sa fermeture. Les sites, l’administrateur réseau et le fournisseur d’accès peuvent encore voir l’activité.",
"Open incognito tab":"Ouvrir un onglet privé",
"Clear browsing data":"Effacer les données de navigation",
"Clear cookies, cache, website storage and recent history for the regular browser session. App preferences, bookmarks, saved passwords and downloaded files are preserved.":"Efface les cookies, le cache, les données des sites et l’historique récent de la session normale. Les préférences, favoris, mots de passe enregistrés et fichiers téléchargés sont conservés.",
"Clear data":"Effacer les données",
"Browsing history":"Historique de navigation",
"Pages visited in NeoFind Browser on this device.":"Pages visitées avec NeoFind Browser sur cet appareil.",
"Clear history":"Effacer l’historique",
"No browsing history yet.":"Aucun historique de navigation.",
"Browsing history saving is off.":"L’enregistrement de l’historique est désactivé.",
"Loading browsing history…":"Chargement de l’historique de navigation…",
"Browsing history saving is off. Existing local browsing history was cleared.":"L’enregistrement de l’historique est désactivé. L’historique local existant a été effacé.",
"Browsing history saving is on for regular tabs.":"L’enregistrement de l’historique est activé pour les onglets normaux.",
"Cookies, cache, website storage and local browsing history cleared. App preferences and downloaded files were preserved.":"Les cookies, le cache, les données des sites et l’historique local ont été effacés. Les préférences de l’application et les fichiers téléchargés ont été conservés.",
"Local objectives only — no XP is awarded in this version.":"Objectifs locaux uniquement — aucun XP n’est attribué dans cette version.",
"Completed":"Terminé","In progress":"En cours",
"Choose what opens when you create a tab: a blank page, the NeoFind web app, or a page with recent sites and web search.":"Choisissez ce qui s’ouvre lors de la création d’un onglet : une page vide, l’application Web NeoFind ou une page avec les sites récents et la recherche.",
"New Tab (recent sites)":"Nouvel onglet (sites récents)",
"Completely empty tab (about:blank)":"Onglet totalement vide (about:blank)"
};
const uiPrefixText = {
  "Imported bookmarks (": ["Zaimportowane zakładki (", "Marcadores importados (", "Favoris importés ("],
  "Imported browsing history (": ["Zaimportowana historia przeglądania (", "Historial de navegación importado (", "Historique de navigation importé ("],
  "Could not clear all data: ": ["Nie udało się wyczyścić wszystkich danych: ", "No se pudieron borrar todos los datos: ", "Impossible d’effacer toutes les données : "],
  "Could not clear browsing data: ": ["Nie udało się wyczyścić danych przeglądania: ", "No se pudieron borrar los datos de navegación: ", "Impossible d’effacer les données de navigation : "],
  "Could not clear browsing history: ": ["Nie udało się wyczyścić historii: ", "No se pudo borrar el historial: ", "Impossible d’effacer l’historique : "],
  "Could not save the history preference. History saving remains off: ": ["Nie udało się zapisać ustawienia historii. Zapis historii pozostaje wyłączony: ", "No se pudo guardar la preferencia del historial. El guardado sigue desactivado: ", "Impossible d’enregistrer la préférence d’historique. L’enregistrement reste désactivé : "],
  "Could not load personalization preferences. History saving remains off: ": ["Nie udało się wczytać ustawień personalizacji. Zapis historii pozostaje wyłączony: ", "No se pudieron cargar las preferencias. El historial sigue desactivado: ", "Impossible de charger les préférences. L’historique reste désactivé : "],
  "Could not save the New Tab background: ": ["Nie udało się zapisać tła nowej karty: ", "No se pudo guardar el fondo de la nueva pestaña: ", "Impossible d’enregistrer l’arrière-plan du nouvel onglet : "],
  "Could not save the interface language: ": ["Nie udało się zapisać języka interfejsu: ", "No se pudo guardar el idioma de la interfaz: ", "Impossible d’enregistrer la langue de l’interface : "],
  "Installed version: ": ["Zainstalowana wersja: ", "Versión instalada: ", "Version installée : "],
  "Version ": ["Wersja ", "Versión ", "Version "],
  "Open ": ["Otwórz ", "Abrir ", "Ouvrir "],
  "Close ": ["Zamknij ", "Cerrar ", "Fermer "]
};
function translateUiText(value, language) {
  if (language === "en") return value;
  const trimmed = value.trim();
  const direct = language === "fr" ? frenchUiText[trimmed] : languageText[trimmed];
  if (direct) {
    const translated = language === "fr" ? direct : direct[language === "pl" ? 0 : 1];
    return value.replace(trimmed, translated);
  }
  for (const [prefix, translations] of Object.entries(uiPrefixText)) {
    if (!trimmed.startsWith(prefix.trim())) continue;
    const translated = translations[language === "pl" ? 0 : language === "es" ? 1 : 2];
    return value.replace(prefix, translated);
  }
  return value;
}
function applyBrowserLanguage(language) {
  const chosen = ["en", "pl", "es", "fr"].includes(language) ? language : "en";
  const previousLanguage = currentBrowserLanguage;
  currentBrowserLanguage = chosen;
  document.documentElement.lang = chosen;
  document.querySelectorAll("body *").forEach((element) => {
    for (const attribute of ["title", "placeholder", "aria-label"]) {
      if (!element.hasAttribute(attribute)) continue;
      let record = languageAttributeRecords.get(element);
      if (!record) { record = {}; languageAttributeRecords.set(element, record); }
      if (!(attribute in record) || element.getAttribute(attribute) !== record[attribute].last) {
        record[attribute] = { original: element.getAttribute(attribute), last: element.getAttribute(attribute) };
      }
      const entry = record[attribute];
      const translated = translateUiText(entry.original, chosen);
      if (element.getAttribute(attribute) !== translated) element.setAttribute(attribute, translated);
      entry.last = translated;
    }
  });
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      if (!node.parentElement || ["SCRIPT", "STYLE"].includes(node.parentElement.tagName)) return NodeFilter.FILTER_REJECT;
      return node.nodeValue.trim() ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_REJECT;
    }
  });
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  nodes.forEach((node) => {
    let record = languageTextRecords.get(node);
    if (!record || node.nodeValue !== record.last) {
      record = { original: node.nodeValue, last: node.nodeValue };
      languageTextRecords.set(node, record);
    }
    const translated = translateUiText(record.original, chosen);
    if (node.nodeValue !== translated) node.nodeValue = translated;
    record.last = translated;
  });
  if (languageSelect) languageSelect.value = chosen;
  if (previousLanguage !== chosen) {
    window.dispatchEvent(new CustomEvent("neo-browser-language-changed", { detail: { language: chosen } }));
  }
}
if (languageSelect) {
  languageSelect.value = getBrowserLanguage();
  languageSelect.disabled = true;
  languageSelect.addEventListener("change", async () => {
    const next = languageSelect.value;
    const previous = getBrowserLanguage();
    languageSelect.disabled = true;
    try {
      await window.neoBrowser.setBrowserLanguage(next);
      applyBrowserLanguage(next);
      if (personalizationPreferences) personalizationPreferences.language = next;
      try { localStorage.setItem(browserLanguageKey, next); } catch {}
    } catch (error) {
      languageSelect.value = previous;
      applyBrowserLanguage(previous);
      document.getElementById("privacyStatus").textContent = "Could not save the interface language: " + String(error.message || error);
    } finally { languageSelect.disabled = false; }
  });
}
applyBrowserLanguage(getBrowserLanguage());
const languageObserver = new MutationObserver(() => {
  if (languageObserver._scheduled) return;
  languageObserver._scheduled = true;
  requestAnimationFrame(() => {
    languageObserver._scheduled = false;
    applyBrowserLanguage(getBrowserLanguage());
  });
});
languageObserver.observe(document.body, { childList: true, characterData: true, subtree: true, attributes: true, attributeFilter: ["title", "placeholder", "aria-label"] });

document.querySelectorAll(".settings-tab").forEach(button => {
  const selected = button.classList.contains("selected");
  button.type = "button";
  button.setAttribute("role", "tab");
  button.setAttribute("aria-selected", String(selected));
  button.tabIndex = selected ? 0 : -1;
});
document.querySelectorAll(".settings-section").forEach(section => {
  section.setAttribute("role", "tabpanel");
  section.setAttribute("aria-hidden", String(section.classList.contains("hidden")));
});

function readLocalPreference(key) {
  try { return localStorage.getItem(key); } catch { return null; }
}
function applyPersonalizationState(state) {
  if (!state || typeof state !== "object") throw new Error("Invalid preferences state.");
  personalizationPreferences = state;
  historySavingDisabled = state.historySavingDisabled === true;
  historyPreferencesReady = true;
  disableHistorySavingToggle.checked = historySavingDisabled;
  disableHistorySavingToggle.disabled = false;
  applyNewTabBackground(state.newTabBackground);
  applyBrowserLanguage(state.language);
  if (languageSelect) {
    languageSelect.value = getBrowserLanguage();
    languageSelect.disabled = false;
  }
  const active = lastTabsState && (lastTabsState.tabs || []).find(tab => tab.id === lastTabsState.activeTabId);
  renderNeoRecommendation(active ? active.url : "");
  void renderBrowserHistory();
}
function buildLegacyMigrationPatch(state) {
  const patch = {};
  if (state.migrateSearchProvider) {
    const legacy = readLocalPreference("neoBrowserSearchEngine");
    const providers = new Set((state.providers || []).map(provider => provider.id));
    patch.searchProvider = providers.has(legacy) ? legacy : state.searchProvider;
  }
  if (state.migrateNewTabBackground) {
    const legacy = readLocalPreference(newTabBackgroundKey);
    patch.newTabBackground = ["classic", "mountains", "sunset", "beach", "snow", "sky"].includes(legacy) ? legacy : state.newTabBackground;
  }
  if (state.migrateHistorySavingDisabled) {
    const legacy = readLocalPreference(disableHistorySavingKey);
    patch.historySavingDisabled = legacy === null ? state.historySavingDisabled : legacy === "true";
  }
  if (state.migrateLanguage) {
    const legacy = readLocalPreference(browserLanguageKey);
    patch.language = ["en", "pl", "es", "fr"].includes(legacy) ? legacy : state.language;
  }
  return patch;
}
function saveLegacyPreferenceBackups(state) {
  try { localStorage.setItem("neoBrowserSearchEngine", state.searchProvider); } catch {}
  try { localStorage.setItem(newTabBackgroundKey, state.newTabBackground); } catch {}
  try { localStorage.setItem(disableHistorySavingKey, String(state.historySavingDisabled === true)); } catch {}
  try { localStorage.setItem(browserLanguageKey, state.language); } catch {}
}
async function migrateLegacyRecentSites() {
  const marker = "neofind.recentSitesMigratedV1";
  if (readLocalPreference(marker) === "true" || isHistorySavingDisabled()) return;
  const legacy = readLegacyBrowserHistory().slice(0, 100).sort((a, b) => (Number(a.visitedAt) || 0) - (Number(b.visitedAt) || 0));
  let complete = true;
  for (const entry of legacy) {
    const recorded = await window.neoBrowser.recordRecentSite({ url: entry.url, title: entry.title || entry.url });
    if (!recorded) { complete = false; break; }
  }
  if (complete) {
    try { localStorage.setItem(marker, "true"); } catch {}
  }
}
async function initPersonalizationPreferences() {
  try {
    let state = await window.neoBrowser.getPreferences();
    const patch = buildLegacyMigrationPatch(state);
    if (Object.keys(patch).length) state = await window.neoBrowser.migratePreferences(patch);
    applyPersonalizationState(state);
    saveLegacyPreferenceBackups(state);
    await migrateLegacyRecentSites();
    const active = lastTabsState && (lastTabsState.tabs || []).find(tab => tab.id === lastTabsState.activeTabId);
    if (active && !active.isPrivate && !isHistorySavingDisabled() && /^https?:/i.test(active.url || "")) {
      await window.neoBrowser.recordRecentSite({ url: active.url, title: active.title || active.url });
    }
    await renderBrowserHistory();
  } catch (error) {
    historySavingDisabled = true;
    historyPreferencesReady = false;
    disableHistorySavingToggle.checked = true;
    disableHistorySavingToggle.disabled = true;
    if (languageSelect) languageSelect.disabled = false;
    document.getElementById("privacyStatus").textContent = "Could not load personalization preferences. History saving remains off: " + String(error.message || error);
    await renderBrowserHistory();
  }
}
void initPersonalizationPreferences();

