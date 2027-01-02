(() => {
"use strict";
function evaluateExpression(input) {
 const invalid=()=>{throw new Error("Invalid expression")};
 if(typeof input!=="string")invalid();
 const source=input.trim();
 if(!source||source.length>512)invalid();
 let position=0;
 const isDigit=value=>value>="0"&&value<="9";
 const skipWhitespace=()=>{while(position<source.length&&/\s/.test(source[position]))position++};
 function parseNumber(){
  skipWhitespace();
  const start=position;
  let digits=0;
  while(isDigit(source[position])){position++;digits++}
  if(source[position]==="."){position++;while(isDigit(source[position])){position++;digits++}}
  if(!digits)invalid();
  const value=Number(source.slice(start,position));
  if(!Number.isFinite(value))invalid();
  return value;
 }
 function parsePrimary(depth){
  skipWhitespace();
  if(source[position]==="("){
   if(depth>=64)invalid();
   position++;
   const value=parseExpression(depth+1);
   skipWhitespace();
   if(source[position]!==")")invalid();
   position++;
   return value;
  }
  return parseNumber();
 }
 function parseUnary(depth){
  skipWhitespace();
  const operator=source[position];
  if(operator==="+"||operator==="-"){
   position++;
   const value=parseUnary(depth);
   return operator==="-"?-value:value;
  }
  return parsePrimary(depth);
 }
 function parseTerm(depth){
  let value=parseUnary(depth);
  while(true){
   skipWhitespace();
   const operator=source[position];
   if(operator!=="*"&&operator!=="/"&&operator!=="%")return value;
   position++;
   const right=parseUnary(depth);
   if((operator==="/"||operator==="%")&&right===0)invalid();
   if(operator==="*")value*=right;
   else if(operator==="/")value/=right;
   else value%=right;
   if(!Number.isFinite(value))invalid();
  }
 }
 function parseExpression(depth){
  let value=parseTerm(depth);
  while(true){
   skipWhitespace();
   const operator=source[position];
   if(operator!=="+"&&operator!=="-")return value;
   position++;
   const right=parseTerm(depth);
   if(operator==="+")value+=right;else value-=right;
   if(!Number.isFinite(value))invalid();
  }
 }
 const result=parseExpression(0);
 skipWhitespace();
 if(position!==source.length||!Number.isFinite(result))invalid();
 return result;
}
function createStopwatch(options={}){
 const now=options.now||(()=>Date.now());
 const schedule=options.setInterval||((callback,delay)=>setInterval(callback,delay));
 const cancel=options.clearInterval||(identifier=>clearInterval(identifier));
 const onTick=typeof options.onTick==="function"?options.onTick:()=>{};
 let startedAt=0,elapsed=0,timer=null,running=false;
 const getElapsed=()=>elapsed+(running?now()-startedAt:0);
 const emit=()=>onTick(getElapsed());
 const clearTimer=()=>{if(timer!==null){cancel(timer);timer=null}};
 const toggle=()=>{
  if(running){
   elapsed=getElapsed();
   running=false;
   startedAt=0;
   clearTimer();
  }else{
   startedAt=now();
   running=true;
   timer=schedule(emit,100);
  }
  emit();
  return running;
 };
 const reset=()=>{clearTimer();running=false;startedAt=0;elapsed=0;emit()};
 emit();
 return{toggle,reset,getElapsed,isRunning:()=>running};
}
if(typeof module!=="undefined"&&module.exports){
 module.exports={evaluateExpression,createStopwatch};
 return;
}
const $=id=>document.getElementById(id);
const key="neofind.browserMods";
const mods=[
{id:"rainbow",name:"Rainbow theme",description:"Adds rainbow animated theme.",author:"NeoFind",verified:true},
{id:"folders",name:"Folders",description:"Adds folders for searches in the sidebar.",author:"NeoFind",verified:true},
{id:"filters",name:"Filters",description:"Adds category filters next to the + tab button.",author:"Joanna Wilkowska",verified:false},
{id:"quicknotes",name:"Quick Notes",description:"A small notes pad saved locally on this device.",author:"ChatGPT",verified:true},
{id:"reader",name:"Reader Mode",description:"Open a clean reading view for text you paste from a page.",author:"ChatGPT",verified:true}
];
const read=()=>{try{return JSON.parse(localStorage.getItem(key)||"[]")}catch{return[]}};
const save=v=>localStorage.setItem(key,JSON.stringify(v));
const installed=id=>read().includes(id);
const css=document.createElement("style");
css.textContent=`
.neo-tool-backdrop{position:fixed;inset:0;z-index:2147482000;display:flex;align-items:center;justify-content:center;padding:20px;background:rgba(3,7,18,.48);backdrop-filter:blur(12px);-webkit-backdrop-filter:blur(12px)}
.neo-tool-panel{position:relative;z-index:2147483001;width:min(760px,100%);max-height:min(780px,94vh);overflow:auto;padding:24px;border:1px solid #30415b;border-radius:18px;background:linear-gradient(145deg,#111c2d,#0a1120);color:var(--text);box-shadow:0 24px 80px #0009}
.neo-tool-panel h2{font-size:22px}
.neo-tool-backdrop .neo-tool-panel{animation:neoModalIn .16s ease-out}
@keyframes neoModalIn{from{opacity:0;transform:translateY(8px) scale(.98)}to{opacity:1;transform:translateY(0) scale(1)}}
.neo-tool-panel h2{margin:0 0 12px;font-size:19px}.neo-tool-panel input,.neo-tool-panel select,.neo-tool-panel textarea{width:100%;margin:6px 0;padding:9px;border-radius:8px;border:1px solid var(--line);background:var(--bg);color:var(--text)}
.neo-tool-panel button,.neo-mod-button{border:1px solid var(--line);border-radius:8px;padding:8px 11px;background:var(--panel2);color:var(--text);cursor:pointer}.neo-tool-row{display:flex;gap:7px;flex-wrap:wrap;margin-top:9px}.neo-mod-card{padding:14px 0;border-bottom:1px solid var(--line)}.neo-mod-card p{margin:6px 0;color:var(--muted);font-size:13px}.neo-mod-author{font-size:12px;color:var(--muted)}.neo-verified{color:#43a5ff;font-weight:800}.neo-rainbow{animation:neoRainbow 7s linear infinite}
.neo-reader-output{white-space:pre-wrap;line-height:1.7;font-size:16px;margin-top:12px}
.neo-bookmark-row{display:flex;gap:8px;align-items:center;justify-content:space-between;padding:8px 0;border-bottom:1px solid var(--line)}@keyframes neoRainbow{0%{filter:hue-rotate(0)}100%{filter:hue-rotate(360deg)}}.neo-tool-close{float:right}
#neoFilterButton{font-size:14px;min-width:34px;align-self:center;margin-left:-3px}.neo-toolbar-tool{width:32px;height:32px;flex:0 0 auto;font-size:16px;padding:0;white-space:nowrap}.toolbar{gap:6px}
.neo-svg-icon{width:20px;height:20px;display:block;stroke:currentColor;fill:none;stroke-width:1.8;stroke-linecap:round;stroke-linejoin:round;pointer-events:none}
.side-icon.neo-tool-svg{display:flex;align-items:center;justify-content:center}
@media(max-width:900px){.neo-toolbar-tool{width:28px;font-size:14px}.toolbar{gap:3px}}
`;
document.head.append(css);
const language=()=>{const value=document.documentElement.lang||localStorage.getItem("neofind.browserLanguage")||"en";return ["en","pl","es","fr"].includes(value)?value:"en"};
const words={
en:{calendar:"Calendar",translator:"Translator",timer:"Timer",stopwatch:"Stopwatch",calculator:"Calculator",mods:"Mods",end:"*end of page :(*",download:"Download",uninstall:"Uninstall",installed:"Installed",made:"Made by",verified:"Verified",close:"Close",folders:"Folders",addFolder:"Add folder",name:"Folder name",url:"Search URL or link",empty:"No folders yet.",filters:"Search filters",category:"Category",all:"All",web:"Web",images:"Images",news:"News",videos:"Videos",search:"Search",start:"Start",pause:"Pause",reset:"Reset",translate:"Translate",text:"Text to translate",result:"Translation appears in a new tab using Google Translate.",unsupported:"This provider supports web search only."},
pl:{calendar:"Kalendarz",translator:"Tłumacz",timer:"Minutnik",stopwatch:"Stoper",calculator:"Kalkulator",mods:"Mods",end:"*koniec strony :(*",download:"Pobierz",uninstall:"Odinstaluj",installed:"Zainstalowano",made:"Autor",verified:"Zweryfikowano",close:"Zamknij",folders:"Foldery",addFolder:"Dodaj folder",name:"Nazwa folderu",url:"Adres wyszukiwania lub link",empty:"Brak folderów.",filters:"Filtry wyszukiwania",category:"Kategoria",all:"Wszystko",web:"Strony",images:"Obrazy",news:"Wiadomości",videos:"Wideo",search:"Szukaj",start:"Start",pause:"Pauza",reset:"Resetuj",translate:"Tłumacz",text:"Tekst do przetłumaczenia",result:"Tłumaczenie otworzy się w nowej karcie przez Google Translate.",unsupported:"Ten dostawca obsługuje tylko wyszukiwanie stron."},
es:{calendar:"Calendario",translator:"Traductor",timer:"Temporizador",stopwatch:"Cronómetro",calculator:"Calculadora",mods:"Mods",end:"*fin de la página :(*",download:"Descargar",uninstall:"Desinstalar",installed:"Instalado",made:"Creado por",verified:"Verificado",close:"Cerrar",folders:"Carpetas",addFolder:"Añadir carpeta",name:"Nombre de carpeta",url:"URL de búsqueda o enlace",empty:"Aún no hay carpetas.",filters:"Filtros de búsqueda",category:"Categoría",all:"Todo",web:"Web",images:"Imágenes",news:"Noticias",videos:"Vídeos",search:"Buscar",start:"Iniciar",pause:"Pausa",reset:"Reiniciar",translate:"Traducir",text:"Texto para traducir",result:"La traducción se abrirá en una pestaña nueva con Google Translate.",unsupported:"Este proveedor solo admite búsqueda web."},
fr:{calendar:"Calendrier",translator:"Traducteur",timer:"Minuteur",stopwatch:"Chronomètre",calculator:"Calculatrice",mods:"Mods",end:"*fin de la page :(*",download:"Télécharger",uninstall:"Désinstaller",installed:"Installé",made:"Crédit",verified:"Vérifié",close:"Fermer",folders:"Dossiers",addFolder:"Ajouter un dossier",name:"Nom du dossier",url:"URL de recherche ou lien",empty:"Aucun dossier.",filters:"Filtres de recherche",category:"Catégorie",all:"Tout",web:"Web",images:"Images",news:"Actualités",videos:"Vidéos",search:"Rechercher",start:"Démarrer",pause:"Pause",reset:"Réinitialiser",translate:"Traduire",text:"Texte à traduire",result:"La traduction s’ouvrira dans un nouvel onglet avec Google Translate.",unsupported:"Ce moteur prend uniquement en charge la recherche Web."}
};
const w=()=>words[language()]||words.en;
const make=(tag,attrs={},text)=>{const e=document.createElement(tag);Object.entries(attrs).forEach(([k,v])=>e.setAttribute(k,v));if(text!==undefined)e.textContent=text;return e};
const svgPaths={
calendar:'<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M16 3v4M8 3v4M3 10h18"/>',
translator:'<path d="M4 5h9M8.5 3v2M6 5c.5 4 3 6 6 7M12 5c-.5 3-2 5-5 7M14 20l4-10 4 10M15.5 17h5"/>',
timer:'<path d="M6 3h12M6 21h12M7.5 3c0 5.5 9 5.5 9 9s-9 3.5-9 9M16.5 3c0 5.5-9 5.5-9 9s9 3.5 9 9"/>',
stopwatch:'<circle cx="12" cy="14" r="8"/><path d="M12 10v4l3 2M9 2h6M12 2v4M18 6l2-2"/>',
calculator:'<rect x="5" y="2" width="14" height="20" rx="2"/><path d="M8 6h8v4H8zM8 14h2M14 14h2M8 18h2M14 18h2"/>',
folders:'<path d="M3 6a2 2 0 0 1 2-2h5l2 2h7a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/><path d="M3 9h18"/>',
quicknotes:'<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6M8 13h8M8 17h6"/>',
focus:'<path d="M8 3H5a2 2 0 0 0-2 2v3M16 3h3a2 2 0 0 1 2 2v3M3 16v3a2 2 0 0 0 2 2h3M21 16v3a2 2 0 0 1-2 2h-3"/><circle cx="12" cy="12" r="4"/>',
reader:'<path d="M4 4h16v16H4zM8 8h8M8 12h8M8 16h5"/>',
filter:'<path d="M3 5h18l-7 8v5l-4 2v-7z"/>'
};
const svgIcon=name=>{const e=document.createElementNS("http://www.w3.org/2000/svg","svg");e.setAttribute("class","neo-svg-icon");e.setAttribute("viewBox","0 0 24 24");e.setAttribute("aria-hidden","true");e.innerHTML=svgPaths[name]||svgPaths.calendar;return e};

let panel;
function openPanel(title,build,anchor){if(panel){panel.closest(".neo-tool-backdrop")?.remove();window.neoSetModalOpen("tool-panel",false);panel=null;}const backdrop=make("div",{class:"neo-tool-backdrop settings-overlay"});panel=make("section",{class:"neo-tool-panel settings-card",role:"dialog","aria-modal":"true","aria-label":title});const heading=make("div",{class:"settings-heading"});const titleWrap=make("div");titleWrap.append(make("p",{class:"eyebrow"},"NEOFIND BROWSER"),make("h1",{},title));const close=make("button",{class:"tool","aria-label":w().close||"Close settings"},"×");const dismiss=()=>{backdrop.remove();panel=null;window.neoSetModalOpen("tool-panel",false)};close.onclick=dismiss;heading.append(titleWrap,close);panel.append(heading);const content=make("div",{class:"neo-tool-content"});build(content);panel.append(content);backdrop.addEventListener("click",e=>{if(e.target===backdrop)dismiss()});backdrop.append(panel);document.body.append(backdrop);window.neoSetModalOpen("tool-panel",true);close.focus();}
function addTool(id,icon,label,fn){if($(id))return;const b=make("button",{id,class:"side-icon neo-tool-svg",title:label,"aria-label":label});b.append(svgIcon(icon));$("sidebarTools").append(b);b.addEventListener("click",()=>fn(b))}
function renderMods(host){host.replaceChildren();mods.forEach(m=>{const card=make("article",{class:"neo-mod-card"});card.append(make("strong",{},m.name),make("p",{},m.description));const author=make("div",{class:"neo-mod-author"});author.append(document.createTextNode(w().made+": "+m.author+" "));if(m.verified)author.append(make("span",{class:"neo-verified","aria-label":w().verified,title:w().verified},"✔"));card.append(author);const btn=make("button",{class:"neo-mod-button"},installed(m.id)?w().uninstall:w().download);btn.onclick=()=>{let a=read();if(a.includes(m.id))a=a.filter(x=>x!==m.id);else a.push(m.id);save(a);applyMods();renderMods(host)};card.append(btn);host.append(card)});host.append(make("p",{style:"text-align:center;font-style:italic;color:var(--muted);padding:8px"},w().end))}
function addModsTab(){
 const nav=document.querySelector(".settings-tabs");
 if(!nav||$("settingsMods"))return;
 const tab=make("button",{class:"settings-tab",type:"button",role:"tab","data-settings-tab":"mods","aria-selected":"false",tabindex:"-1"},w().mods);
 nav.append(tab);
 const sec=make("section",{id:"settingsMods",class:"settings-section hidden",role:"tabpanel","aria-hidden":"true"});
 sec.append(make("h2",{},w().mods),make("p",{},"Add optional features to NeoFind Browser. Download activates a mod locally. Uninstall removes it."));
 const list=make("div",{id:"neoModsList"});
 sec.append(list);
 document.querySelector(".settings-card").append(sec);
 const original=window.setSettingsTab;
 window.setSettingsTab=function(tabName){
  if(original)original(tabName);
  document.querySelectorAll(".settings-tab").forEach(button=>{
   const selected=button.dataset.settingsTab===tabName;
   button.classList.toggle("selected",selected);
   button.setAttribute("aria-selected",String(selected));
   button.tabIndex=selected?0:-1;
  });
  const hidden=tabName!=="mods";
  sec.classList.toggle("hidden",hidden);
  sec.setAttribute("aria-hidden",String(hidden));
  if(!hidden)renderMods(list);
 };
 tab.addEventListener("click",()=>window.setSettingsTab("mods"));
}
function applyMods(){
 const removable=[["quicknotes","neoQuickNotesButton"],["reader","neoReaderButton"],["folders","neoFoldersButton"]];
 removable.forEach(([id,buttonId])=>{if(!installed(id))$(buttonId)?.remove()});
 $("neoBookmarksButton")?.remove();
 if(installed("quicknotes"))addTool("neoQuickNotesButton","quicknotes","Quick Notes",anchor=>openPanel("Quick Notes",p=>{const area=make("textarea",{rows:"10",placeholder:"Write notes here…"});area.value=localStorage.getItem("neofind.quickNotes")||"";area.addEventListener("input",()=>localStorage.setItem("neofind.quickNotes",area.value));p.append(area,make("p",{},"Saved automatically on this device."))},anchor));
 if(installed("reader"))addTool("neoReaderButton","reader","Reader Mode",anchor=>openPanel("Reader Mode",p=>{const area=make("textarea",{rows:"7",placeholder:"Paste page text here…"});const out=make("article",{class:"neo-reader-output"});area.addEventListener("input",()=>out.textContent=area.value);p.append(make("p",{},"Paste text to display it in a clean reading layout."),area,out)},anchor));
 document.body.classList.toggle("neo-rainbow",installed("rainbow"));
 document.body.classList.toggle("neo-has-folders",installed("folders"));
 if(installed("folders"))renderFolders();
 if(installed("filters"))addFilterButton();else $("neoFilterButton")?.remove();
}
function renderFolders(){if($("neoFoldersButton"))return;addTool("neoFoldersButton","folders",w().folders,anchor=>openPanel(w().folders,p=>{const items=()=>{p.querySelectorAll(".neo-folder-link").forEach(e=>e.remove());let a=[];try{a=JSON.parse(localStorage.getItem("neofind.searchFolders")||"[]")}catch{};if(!a.length)p.append(make("p",{},w().empty));a.forEach((f,i)=>{const row=make("div",{class:"neo-tool-row"});const b=make("button",{},f.name);b.onclick=()=>window.neoBrowser.createTab(f.url);const d=make("button",{},"×");d.onclick=()=>{a.splice(i,1);localStorage.setItem("neofind.searchFolders",JSON.stringify(a));items()};row.classList.add("neo-folder-link");row.append(b,d);p.append(row)})};const n=make("input",{placeholder:w().name});const u=make("input",{placeholder:w().url});const b=make("button",{},w().addFolder);b.onclick=()=>{if(!n.value.trim()||!u.value.trim())return;let a=[];try{a=JSON.parse(localStorage.getItem("neofind.searchFolders")||"[]")}catch{};a.push({name:n.value.trim(),url:u.value.trim()});localStorage.setItem("neofind.searchFolders",JSON.stringify(a));n.value="";u.value="";items()};p.append(n,u,b);items()},anchor))}
function addFilterButton(){
 if($("neoFilterButton"))return;
 const b=make("button",{id:"neoFilterButton",class:"new-tab",title:w().filters,"aria-label":w().filters});
 b.append(svgIcon("filter"));
 $("newTab").after(b);
 b.onclick=()=>openPanel(w().filters,p=>{
  const select=make("select");
  [["all",w().all],["web",w().web],["images",w().images],["news",w().news],["videos",w().videos]].forEach(([value,label])=>select.append(make("option",{value},label)));
  const input=make("input",{placeholder:w().search});
  const go=make("button",{},w().search);
  const message=make("p",{role:"status"});
  go.onclick=async()=>{
   const query=input.value.trim();
   if(!query){message.textContent=w().search;return;}
   go.disabled=true;
   message.textContent="";
   try{
    const state=await window.neoBrowser.getPreferences();
    const category=select.value==="all"?"web":select.value;
    const provider=(state.providers||[]).find(item=>item.id===state.searchProvider);
    if(provider&&Array.isArray(provider.categories)&&!provider.categories.includes(category)){
     message.textContent=w().unsupported;
     return;
    }
    const target=await window.neoBrowser.buildSearchUrl(query,category);
    if(!target)throw new Error("Empty search URL");
    window.neoBrowser.createTab(target);
   }catch(error){message.textContent=String(error.message||error);}
   finally{go.disabled=false;}
  };
  p.append(make("label",{},w().category),select,input,go,message);
 },b);
}
function utility(id,icon,lab){const iconKey={Calendar:"calendar",Translator:"translator",Timer:"timer",Stopwatch:"stopwatch",Calculator:"calculator"}[id]||"calendar";addTool("neoTool"+id,iconKey,lab,anchor=>openPanel(lab,p=>{
 if(id==="Calendar"){const input=make("input",{type:"date"});input.value=new Date().toISOString().slice(0,10);p.append(input)}
 if(id==="Translator"){const input=make("textarea",{rows:"4",placeholder:w().text});const lang=make("select");["en","pl","fr","es","de","it"].forEach(v=>lang.append(make("option",{value:v},v.toUpperCase())));const b=make("button",{},w().translate);b.onclick=()=>{if(input.value.trim())window.neoBrowser.createTab("https://translate.google.com/?sl=auto&tl="+lang.value+"&text="+encodeURIComponent(input.value)+"&op=translate")};p.append(input,lang,b,make("p",{},w().result))}
 if(id==="Calculator"){const input=make("input",{placeholder:"2 + 2"});const out=make("p",{},"");const b=make("button",{},"=");b.onclick=()=>{try{out.textContent=String(evaluateExpression(input.value))}catch{out.textContent="Invalid expression"}};p.append(input,b,out)}
 if(id==="Timer"){const input=make("input",{type:"number",min:"1",value:"60"});const out=make("h3",{},"60");let timer;const start=make("button",{},w().start),reset=make("button",{},w().reset);start.onclick=()=>{clearInterval(timer);let n=Math.max(1,Number(input.value)||60);out.textContent=n;timer=setInterval(()=>{n--;out.textContent=n;if(n<=0){clearInterval(timer);out.textContent="Time is up!"}},1000)};reset.onclick=()=>{clearInterval(timer);out.textContent=input.value||"60"};p.append(input,out,start,reset)}
 if(id==="Stopwatch"){const out=make("h3",{},"0.0 s");const clock=createStopwatch({onTick:value=>{out.textContent=(value/1000).toFixed(1)+" s"}});const b=make("button",{},w().start),r=make("button",{},w().reset);b.onclick=()=>{b.textContent=clock.toggle()?w().pause:w().start};r.onclick=()=>{clock.reset();b.textContent=w().start};p.append(out,b,r)}
 },anchor))}
function renderUtilities(){
 const host=$("sidebarTools");
 if(host)host.replaceChildren();
 utility("Calendar","calendar",w().calendar);
 utility("Translator","translator",w().translator);
 utility("Timer","timer",w().timer);
 utility("Stopwatch","stopwatch",w().stopwatch);
 utility("Calculator","calculator",w().calculator);
 applyMods();
 const filter=$("neoFilterButton");
 if(filter){filter.title=w().filters;filter.setAttribute("aria-label",w().filters);}
 const modsTab=document.querySelector('[data-settings-tab="mods"]');
 if(modsTab)modsTab.textContent=w().mods;
}
function init(){
 const stored=read();
 const cleaned=stored.filter(id=>id!=="french"&&id!=="bookmarks");
 if(cleaned.length!==stored.length)save(cleaned);
 addModsTab();
 renderUtilities();
 window.addEventListener("neo-browser-language-changed",event=>{
  const next=event.detail&&event.detail.language;
  if(["en","pl","es","fr"].includes(next))document.documentElement.lang=next;
  if(panel){panel.closest(".neo-tool-backdrop")?.remove();panel=null;window.neoSetModalOpen("tool-panel",false);}
  renderUtilities();
 });
}
if(document.readyState==="loading")document.addEventListener("DOMContentLoaded",init);else init();
})();