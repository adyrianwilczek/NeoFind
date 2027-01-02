"use strict";

const SEARCH_PROVIDERS = Object.freeze([
  {
    id: "google",
    label: "Google",
    logoUrl: "logos/google.svg",
    searchUrl: "https://www.google.com/search?q="
  },
  {
    id: "neofind",
    label: "NeoFind",
    logoUrl: "logos/neofind.svg",
    searchUrl: "https://neofind.pl/app/?q="
  },
  {
    id: "bing",
    label: "Bing",
    logoUrl: "logos/bing.svg",
    searchUrl: "https://www.bing.com/search?q="
  },
  {
    id: "duckduckgo",
    label: "DuckDuckGo",
    logoUrl: "logos/duckduckgo.svg",
    searchUrl: "https://duckduckgo.com/?q="
  },
  {
    id: "wikipedia",
    label: "Wikipedia",
    logoUrl: "logos/wikipedia.svg",
    searchUrl: "https://en.wikipedia.org/w/index.php?search="
  }
]);

function normalizeSearchProvider(value) {
  return SEARCH_PROVIDERS.some(provider => provider.id === value) ? value : "google";
}

function getSearchProviderCatalog() {
  return SEARCH_PROVIDERS.map(({ id, label, logoUrl }) => ({
    id,
    label,
    logoUrl,
    categories: ["google", "bing", "duckduckgo"].includes(id)
      ? ["web", "images", "news", "videos"]
      : ["web"]
  }));
}

function buildSearchUrl(provider, query, category = "web") {
  const normalized = normalizeSearchProvider(provider);
  const text = String(query ?? "").trim();
  if (!text) return "";
  const selected = SEARCH_PROVIDERS.find(item => item.id === normalized);
  const encoded = encodeURIComponent(text);
  const kind = ["web", "all", "images", "news", "videos"].includes(category) && category !== "all" ? category : "web";
  if (selected.id === "google") {
    const suffix = { web: "", images: "&tbm=isch", news: "&tbm=nws", videos: "&tbm=vid" }[kind];
    return selected.searchUrl + encoded + suffix;
  }
  if (selected.id === "bing") {
    const path = { web: "search", images: "images/search", news: "news/search", videos: "videos/search" }[kind];
    return "https://www.bing.com/" + path + "?q=" + encoded;
  }
  if (selected.id === "duckduckgo") {
    const suffix = { web: "", images: "&iax=images&ia=images", news: "&iar=news&ia=news", videos: "&iax=videos&ia=videos" }[kind];
    return selected.searchUrl + encoded + suffix;
  }
  // NeoFind and Wikipedia currently expose web search only.
  return selected.searchUrl + encoded;
}

module.exports = {
  SEARCH_PROVIDERS,
  normalizeSearchProvider,
  getSearchProviderCatalog,
  buildSearchUrl
};
