"use strict";

const fs = require("node:fs");
const path = require("node:path");

function isWebUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

function readRecentSites(filePath) {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, "utf8"));
    if (!Array.isArray(parsed)) return [];
    const seen = new Set();
    const rows = [];
    for (const row of parsed) {
      if (!row || typeof row.url !== "string" || !isWebUrl(row.url) || seen.has(row.url)) continue;
      seen.add(row.url);
      rows.push({
        url: row.url,
        title: String(row.title || row.url).slice(0, 250),
        visitedAt: Number.isFinite(row.visitedAt) ? row.visitedAt : 0
      });
      if (rows.length >= 100) break;
    }
    return rows;
  } catch (error) {
    if (error.code === "ENOENT" || error instanceof SyntaxError) return [];
    throw error;
  }
}

function writeRecentSites(filePath, rows) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  const temporary = `${filePath}.${process.pid}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(rows.slice(0, 100), null, 2), "utf8");
    fs.renameSync(temporary, filePath);
  } catch (error) {
    fs.rmSync(temporary, { force: true });
    throw error;
  }
}

function recordRecentSite(filePath, site, historySavingDisabled = true) {
  if (historySavingDisabled) return false;
  if (!site || typeof site.url !== "string" || !isWebUrl(site.url)) return false;
  const rows = readRecentSites(filePath).filter(row => row.url !== site.url);
  rows.unshift({
    url: site.url,
    title: String(site.title || site.url).slice(0, 250),
    visitedAt: Date.now()
  });
  writeRecentSites(filePath, rows);
  return true;
}

function clearRecentSites(filePath) {
  fs.rmSync(filePath, { force: true });
  return true;
}

module.exports = {
  readRecentSites,
  writeRecentSites,
  recordRecentSite,
  clearRecentSites
};
