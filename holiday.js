/* Dekoracje świąteczne: gwiazdka 1-26 grudnia, Nowy Rok 27 grudnia - 6 stycznia, potem znikają same. */
(function () {
  "use strict";
  const now = new Date();
  const month = now.getMonth() + 1;
  const day = now.getDate();
  const christmas = month === 12 && day <= 26;
  const newYear = (month === 12 && day > 26) || (month === 1 && day <= 6);
  if ((!christmas && !newYear) || document.body.classList.contains("neo-marketing-mode")) return;

  const year = month === 12 ? now.getFullYear() + 1 : now.getFullYear();
  const words = {
    en: { christmas: "Merry Christmas!", newYear: "Happy New Year " + year + "!", button: "Holiday decorations" },
    pl: { christmas: "Wesołych Świąt!", newYear: "Szczęśliwego Nowego Roku " + year + "!", button: "Dekoracje świąteczne" },
    es: { christmas: "¡Feliz Navidad!", newYear: "¡Feliz Año Nuevo " + year + "!", button: "Decoración navideña" },
    fr: { christmas: "Joyeux Noël !", newYear: "Bonne année " + year + " !", button: "Décorations de fêtes" }
  };

  const style = document.createElement("style");
  style.textContent = `
#neoHoliday{position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:40}
#neoHoliday.off{display:none}
#neoHoliday.reduced-motion .flake{display:none}
#neoHoliday.reduced-motion .bulb{animation:none}
#neoHoliday .flake{position:absolute;top:-12px;border-radius:50%;background:#fff;animation:neoHolidayFall linear infinite}
#neoHoliday .bulb{animation:neoHolidayGlow 2.4s ease-in-out infinite alternate}
#neoHoliday .bulb:nth-of-type(2n){animation-delay:-1.2s}
#neoHoliday .lights{position:absolute;top:0;left:0;width:100%;height:34px}
#neoHoliday .ground{position:absolute;bottom:0;left:0;width:100%;height:46px}
#neoHoliday .tree{position:absolute;bottom:6px;left:14px;width:84px}
#neoHoliday .corner{position:absolute;bottom:8px;left:104px;width:64px}
#neoHoliday .wish{position:absolute;bottom:10px;left:50%;transform:translateX(-50%);color:#26415c;font:700 14px Oxanium,system-ui,sans-serif;white-space:nowrap}
@keyframes neoHolidayFall{to{transform:translate(28px,105vh)}}
@keyframes neoHolidayGlow{from{opacity:.45}to{opacity:1}}
@media(max-width:620px){#neoHoliday .tree{width:52px;left:6px}#neoHoliday .corner{width:42px;left:60px}#neoHoliday .wish{left:auto;right:12px;transform:none;font-size:12px}}
@media(prefers-reduced-motion:reduce){#neoHoliday .flake{display:none}#neoHoliday .bulb{animation:none}}`;
  document.head.appendChild(style);

  const colors = ["#ff5c5c", "#ffd166", "#5be49b", "#4fc3ff"];
  let bulbs = "";
  for (let i = 0; i < 24; i++) {
    const x = 25 + i * 50;
    bulbs += `<circle class="bulb" cx="${x}" cy="${i % 2 ? 22 : 15}" r="4.5" fill="${colors[i % 4]}"/>`;
  }
  let flakes = "";
  for (let i = 0; i < 36; i++) {
    const size = 2 + Math.random() * 4;
    const duration = 9 + Math.random() * 11;
    flakes += `<i class="flake" style="left:${Math.random() * 100}%;width:${size}px;height:${size}px;opacity:${0.3 + Math.random() * 0.45};animation-duration:${duration}s;animation-delay:-${Math.random() * duration}s"></i>`;
  }
  const gifts = `<svg class="corner" viewBox="0 0 80 64"><rect x="4" y="28" width="38" height="34" rx="3" fill="#d6394a"/><path d="M23 28v34M4 42h38" stroke="#ffd98a" stroke-width="5"/><path d="M23 28c-14-2-14-15-5-13 4 1 5 8 5 13 0-5 1-12 5-13 9-2 9 11-5 13" fill="none" stroke="#ffd98a" stroke-width="3.5"/><rect x="46" y="38" width="30" height="24" rx="3" fill="#2f9e76"/><path d="M61 38v24M46 48h30" stroke="#fff" stroke-width="4"/><path d="M61 38c-10-2-10-11-3-9 3 1 3 5 3 9 0-4 0-8 3-9 7-2 7 7-3 9" fill="none" stroke="#fff" stroke-width="3"/></svg>`;
  const fireworks = `<svg class="corner" viewBox="0 0 80 80" fill="none" stroke-linecap="round" stroke-width="3"><g class="bulb" stroke="#ffd166"><path d="M30 14V4M30 40v10M17 27H7M43 27h10M21 18l-7-7M39 18l7-7M21 36l-7 7M39 36l7 7"/></g><g class="bulb" stroke="#ff7ab8"><path d="M60 46v-7M60 62v7M52 54h-7M68 54h7M54 48l-5-5M66 48l5-5M54 60l-5 5M66 60l5 5"/></g></svg>`;

  const root = document.createElement("div");
  root.id = "neoHoliday";
  root.setAttribute("aria-hidden", "true");
  root.innerHTML = `${flakes}
<svg class="lights" viewBox="0 0 1200 34" preserveAspectRatio="xMidYMin slice"><path d="M0 6Q25 16 50 10T100 10T150 10T200 10T250 10T300 10T350 10T400 10T450 10T500 10T550 10T600 10T650 10T700 10T750 10T800 10T850 10T900 10T950 10T1000 10T1050 10T1100 10T1150 10T1200 10" fill="none" stroke="#2d5a48" stroke-width="2"/>${bulbs}</svg>
<svg class="ground" viewBox="0 0 1200 46" preserveAspectRatio="none"><path d="M0 20Q150 0 320 14T640 10T940 14T1200 8V46H0Z" fill="#eaf5ff"/></svg>
<svg class="tree" viewBox="0 0 84 112"><rect x="36" y="94" width="12" height="16" fill="#7a5034"/><path d="M42 12 64 44H54L72 70H60L80 98H4L24 70H12L30 44H20Z" fill="#23805a"/><path d="m42 2 3 7 8 .6-6 5 2 7.400-7-4-7 4 2-7.400-6-5 8-.6Z" fill="#ffd166"/><circle class="bulb" cx="36" cy="42" r="4" fill="#ff5c5c"/><circle class="bulb" cx="50" cy="58" r="4" fill="#4fc3ff"/><circle class="bulb" cx="30" cy="66" r="4" fill="#ffd166"/><circle class="bulb" cx="58" cy="86" r="4" fill="#ff5c5c"/><circle class="bulb" cx="24" cy="88" r="4" fill="#4fc3ff"/></svg>
${christmas ? gifts : fireworks}<div class="wish"></div>`;
  document.body.appendChild(root);

  // Dekoracja mieści się między górnym i dolnym paskiem, które widać dopiero po zalogowaniu.
  const bars = [document.getElementById("topBar"), document.getElementById("bottomNav")];
  const fit = new ResizeObserver(() => {
    root.style.top = (bars[0] ? bars[0].offsetHeight : 0) + "px";
    root.style.bottom = (bars[1] ? bars[1].offsetHeight : 0) + "px";
  });
  bars.forEach(bar => bar && fit.observe(bar));

  const button = document.createElement("button");
  button.type = "button";
  button.className = "lang-btn";
  button.id = "neoHolidayToggle";
  button.textContent = "❄️";
  const fullscreen = document.getElementById("fsBtn");
  if (fullscreen) fullscreen.before(button);

  function setText() {
    const text = words[localStorage.getItem("lang")] || words.en;
    root.querySelector(".wish").textContent = christmas ? text.christmas : text.newYear;
    button.title = text.button;
    button.setAttribute("aria-label", text.button);
  }
  function setVisible(on) {
    root.classList.toggle("off", !on);
    button.setAttribute("aria-pressed", String(on));
    localStorage.setItem("neoHoliday", on ? "on" : "off");
  }
  function syncNeoHolidayMotion() {
    let reduced = false;
    if (typeof window.neoFindReducedMotion === "function") {
      reduced = window.neoFindReducedMotion();
    } else {
      try {
        const draft = window.neoFindPersonalizationDraft;
        const saved = JSON.parse(localStorage.getItem("neoFindPersonalization") || "null");
        reduced = (draft && typeof draft.reduceMotion === "boolean" ? draft.reduceMotion : saved && saved.reduceMotion) === true ||
          (typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
      } catch (error) {}
    }
    root.classList.toggle("reduced-motion", reduced);
  }
  window.syncNeoHolidayMotion = syncNeoHolidayMotion;
  window.addEventListener("storage", event => {
    if (event.key === "neoFindPersonalization") syncNeoHolidayMotion();
  });
  if (typeof window.matchMedia === "function") {
    const motionQuery = window.matchMedia("(prefers-reduced-motion: reduce)");
    if (typeof motionQuery.addEventListener === "function") motionQuery.addEventListener("change", syncNeoHolidayMotion);
    else if (typeof motionQuery.addListener === "function") motionQuery.addListener(syncNeoHolidayMotion);
  }

  button.addEventListener("click", () => setVisible(root.classList.contains("off")));
  document.querySelectorAll(".lang-btn[data-lang]").forEach(item => item.addEventListener("click", () => setTimeout(setText, 0)));
  setText();
  setVisible(localStorage.getItem("neoHoliday") !== "off");
  syncNeoHolidayMotion();
})();
