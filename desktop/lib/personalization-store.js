"use strict";

const fs = require("node:fs");
const path = require("node:path");
const { SEARCH_PROVIDERS } = require("./search-providers");

const NEW_TAB_BACKGROUNDS = Object.freeze([
  "classic", "mountains", "sunset", "beach", "snow", "sky"
]);
const LANGUAGES = Object.freeze(["en", "pl", "es", "fr"]);
const SUPPORTED_FIELDS = new Set([
  "searchProvider",
  "newTabBackground",
  "historySavingDisabled",
  "language"
]);

class PersonalizationStore {
  constructor(filePath) {
    if (typeof filePath !== "string" || !filePath) {
      throw new Error("A preferences file path is required.");
    }
    this.filePath = filePath;
    this.cache = null;
    this.document = null;
    this.readOnly = false;
  }

  readRaw() {
    if (this.cache) return this.cache;
    let stored = {};
    try {
      const parsed = JSON.parse(fs.readFileSync(this.filePath, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) stored = parsed;
    } catch (error) {
      if (error.code !== "ENOENT" && !(error instanceof SyntaxError)) throw error;
    }
    const version = stored.version === undefined ? 1 : Number(stored.version);
    this.readOnly = version !== 1;
    this.document = { ...stored, version: stored.version === undefined ? 1 : stored.version };

    this.cache = {
      version: 1,
      searchProvider: SEARCH_PROVIDERS.some(provider => provider.id === stored.searchProvider)
        ? stored.searchProvider
        : null,
      newTabBackground: NEW_TAB_BACKGROUNDS.includes(stored.newTabBackground)
        ? stored.newTabBackground
        : null,
      historySavingDisabled: typeof stored.historySavingDisabled === "boolean"
        ? stored.historySavingDisabled
        : null,
      language: LANGUAGES.includes(stored.language) ? stored.language : null
    };
    return this.cache;
  }

  getState() {
    const raw = this.readRaw();
    return {
      searchProvider: raw.searchProvider || "google",
      newTabBackground: raw.newTabBackground || "classic",
      language: raw.language || "en",
      // Before migration, fail closed so an existing opt-out cannot leak new history.
      historySavingDisabled: raw.historySavingDisabled === null
        ? true
        : raw.historySavingDisabled,
      migrateSearchProvider: raw.searchProvider === null,
      migrateNewTabBackground: raw.newTabBackground === null,
      migrateHistorySavingDisabled: raw.historySavingDisabled === null,
      migrateLanguage: raw.language === null
    };
  }

  migrate(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("Preferences patch must be an object.");
    }
    for (const key of Object.keys(patch)) {
      if (!SUPPORTED_FIELDS.has(key)) throw new Error(`Unsupported preference field: ${key}`);
    }
    const current = this.readRaw();
    const missing = Object.fromEntries(Object.entries(patch).filter(([key]) => current[key] === null));
    return this.update(missing);
  }

  update(patch) {
    if (!patch || typeof patch !== "object" || Array.isArray(patch)) {
      throw new Error("Preferences patch must be an object.");
    }
    for (const key of Object.keys(patch)) {
      if (!SUPPORTED_FIELDS.has(key)) throw new Error(`Unsupported preference field: ${key}`);
    }

    const current = this.readRaw();
    if (this.readOnly) throw new Error("A newer personalization schema is read-only.");
    const next = { ...current };
    if (Object.hasOwn(patch, "searchProvider")) {
      if (!SEARCH_PROVIDERS.some(provider => provider.id === patch.searchProvider)) {
        throw new Error("Invalid searchProvider.");
      }
      next.searchProvider = patch.searchProvider;
    }
    if (Object.hasOwn(patch, "newTabBackground")) {
      if (!NEW_TAB_BACKGROUNDS.includes(patch.newTabBackground)) {
        throw new Error("Invalid newTabBackground.");
      }
      next.newTabBackground = patch.newTabBackground;
    }
    if (Object.hasOwn(patch, "language")) {
      if (!LANGUAGES.includes(patch.language)) throw new Error("Invalid language.");
      next.language = patch.language;
    }
    if (Object.hasOwn(patch, "historySavingDisabled")) {
      if (typeof patch.historySavingDisabled !== "boolean") {
        throw new Error("Invalid historySavingDisabled.");
      }
      next.historySavingDisabled = patch.historySavingDisabled;
    }

    if (Object.keys(patch).length) {
      const document = { ...this.document, ...next, version: 1 };
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.${process.pid}.tmp`;
      try {
        fs.writeFileSync(temporary, JSON.stringify(document, null, 2), "utf8");
        fs.renameSync(temporary, this.filePath);
      } catch (error) {
        fs.rmSync(temporary, { force: true });
        throw error;
      }
      this.document = document;
      this.cache = next;
    }
    return this.getState();
  }
}

module.exports = {
  PersonalizationStore,
  NEW_TAB_BACKGROUNDS
};
