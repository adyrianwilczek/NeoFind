(() => {
  "use strict";
  // This legacy permission prompt was removed from ui.html. Current site-permission
  // controls and request handling live in renderer.js/main.js. Keep this optional
  // compatibility script inert when the old modal is not present.
  const permissionModal = document.getElementById("sitePermissionModal");
  if (!permissionModal) return;
  const $ = id => document.getElementById(id);
  const deny = $("sitePermissionDeny");
  const allow = $("sitePermissionAllow");
  if (!deny || !allow) return;
  const permissionQueue = [];
  let currentPermission = null;
  function permissionLabel(value) {
    const labels = { geolocation:"access to geolocation", notifications:"show notifications", media:"use your camera or microphone", "clipboard-read":"read clipboard contents", midi:"access MIDI devices", fullscreen:"enter fullscreen mode", pointerLock:"lock the pointer" };
    return labels[value] || ("permission: " + value);
  }
  function showNextPermission() {
    if (currentPermission || !permissionQueue.length) return;
    currentPermission = permissionQueue.shift();
    $("sitePermissionMessage").textContent = currentPermission.origin + " wants " + permissionLabel(currentPermission.permission) + ".";
    $("sitePermissionDetail").textContent = currentPermission.detail || "Allow only if you trust this website.";
    $("sitePermissionAlways").checked = false;
    permissionModal.classList.remove("hidden");
    window.neoSetModalOpen("permission-request", true);
  }
  async function answerPermission(decision) {
    if (!currentPermission) return;
    const request = currentPermission;
    const always = $("sitePermissionAlways").checked;
    currentPermission = null;
    permissionModal.classList.add("hidden");
    window.neoSetModalOpen("permission-request", false);
    await window.neoBrowser.respondSitePermission(request.id, decision, always);
    showNextPermission();
  }
  deny.addEventListener("click", () => answerPermission("deny"));
  allow.addEventListener("click", () => answerPermission("allow"));
  window.neoBrowser.onSitePermissionRequest(request => { permissionQueue.push(request); showNextPermission(); });
})();
