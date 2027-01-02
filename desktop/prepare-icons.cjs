"use strict";

const fs = require("node:fs");
const path = require("node:path");

const desktopDir = __dirname;
const source = path.join(desktopDir, "..", "icon_round.png");
const pngTarget = path.join(desktopDir, "icon_round.png");
const icoTarget = path.join(desktopDir, "icon.ico");

function assertMissingOrIdentical(target, expected, label) {
  if (fs.existsSync(target) && !fs.readFileSync(target).equals(expected)) {
    throw new Error(label + " differs from the root asset or current generator. Review and update it intentionally; refusing to overwrite local work.");
  }
}

async function main() {
  const png = fs.readFileSync(source);
  const icon = await require("png-to-ico")(source);
  assertMissingOrIdentical(pngTarget, png, "desktop/icon_round.png");
  assertMissingOrIdentical(icoTarget, icon, "desktop/icon.ico");
  if (!fs.existsSync(pngTarget)) fs.copyFileSync(source, pngTarget);
  if (!fs.existsSync(icoTarget)) fs.writeFileSync(icoTarget, icon, { mode: 0o600 });
}

main().catch(error => {
  console.error(error && error.message ? error.message : error);
  process.exitCode = 1;
});
