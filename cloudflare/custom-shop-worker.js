const CORS_HEADERS = Object.freeze({
  "Access-Control-Allow-Origin": "https://neofind.pl",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "authorization, content-type"
});

function jsonResponse(body, status) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      ...CORS_HEADERS,
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}

function temporarilyDisabled() {
  return jsonResponse({ ok: false, error: "TEMPORARILY_DISABLED" }, 503);
}

// Temporary security shutdown. The previous Worker implementation remains in
// Git history and must not be restored until the security audit is complete.
export default {
  async fetch(req) {
    if (req.method === "OPTIONS") {
      return new Response(null, { status: 204, headers: CORS_HEADERS });
    }

    const { pathname } = new URL(req.url);
    if (pathname === "/key" || pathname === "/mcp") {
      return temporarilyDisabled();
    }

    if (req.method !== "POST") {
      return jsonResponse({ ok: false, error: "METHOD_NOT_ALLOWED" }, 405);
    }
    return jsonResponse({ ok: false, error: "NOT_FOUND" }, 404);
  }
};
