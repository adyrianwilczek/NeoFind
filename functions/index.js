const { onRequest } = require("firebase-functions/v2/https");

// Temporary security shutdown. There is intentionally no request-controlled
// feature flag. Restore the previous implementations from Git history only
// after the security audit and the required fixes are complete.
function temporarilyDisabled(_req, res) {
  return res.status(503).json({ ok: false, error: "TEMPORARILY_DISABLED" });
}

exports.awardXp = onRequest(
  { region: "us-central1", cors: true, maxInstances: 20 },
  temporarilyDisabled
);

exports.shopAction = onRequest(
  { region: "us-central1", cors: true, maxInstances: 20 },
  temporarilyDisabled
);

exports.customShopKey = onRequest(
  { region: "us-central1", cors: true, maxInstances: 10 },
  temporarilyDisabled
);

exports.customShopMcp = onRequest(
  { region: "us-central1", cors: true, maxInstances: 20 },
  temporarilyDisabled
);

exports.adventCalendar = onRequest(
  { region: "us-central1", cors: true, maxInstances: 20 },
  temporarilyDisabled
);
