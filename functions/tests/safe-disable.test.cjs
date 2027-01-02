const test = require("node:test");
const assert = require("node:assert/strict");
const Module = require("node:module");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const INDEX_PATH = require.resolve("../index.js");
const ROOT_PATH = path.resolve(__dirname, "../..");
const ENDPOINTS = ["awardXp", "shopAction", "customShopKey", "customShopMcp", "adventCalendar"];

function createResponse() {
  return {
    statusCode: null,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    }
  };
}

function createRequest(method) {
  return {
    method,
    headers: { authorization: "Bearer test-only" },
    body: { action: "create", method: "tools/call" }
  };
}

test("disabled Firebase endpoints return 503 without Admin, Firestore, fetch, or legacy exports", async t => {
  const calls = {
    admin: 0,
    firestore: 0,
    verifyIdToken: 0,
    fetch: 0,
    legacyModuleLoads: 0,
    legacyHandlerCalls: 0
  };
  const originalLoad = Module._load;
  const originalFetch = globalThis.fetch;

  const legacyHandler = (_req, res) => {
    calls.legacyHandlerCalls += 1;
    return res.status(200).json({ ok: true });
  };
  const db = {
    collection() {
      calls.firestore += 1;
      throw new Error("Unexpected Firestore collection access");
    },
    runTransaction() {
      calls.firestore += 1;
      throw new Error("Unexpected Firestore transaction");
    }
  };

  Module._load = function (request, parent, isMain) {
    if (request === "firebase-functions/v2/https") {
      return {
        onRequest(options, handler) {
          const endpoint = (req, res) => handler(req, res);
          endpoint.options = options;
          return endpoint;
        }
      };
    }
    if (request === "firebase-admin/app") {
      return {
        initializeApp() {
          calls.admin += 1;
        }
      };
    }
    if (request === "firebase-admin/auth") {
      return {
        getAuth() {
          calls.admin += 1;
          return {
            async verifyIdToken() {
              calls.verifyIdToken += 1;
              throw new Error("Unexpected token verification");
            }
          };
        }
      };
    }
    if (request === "firebase-admin/firestore") {
      return {
        getFirestore() {
          calls.firestore += 1;
          return db;
        },
        FieldValue: {
          serverTimestamp() {
            calls.firestore += 1;
          }
        }
      };
    }
    if (request === "./custom-shop-mcp" && parent && parent.filename === INDEX_PATH) {
      calls.legacyModuleLoads += 1;
      return { customShopKey: legacyHandler, customShopMcp: legacyHandler };
    }
    return originalLoad.call(this, request, parent, isMain);
  };

  globalThis.fetch = async () => {
    calls.fetch += 1;
    throw new Error("Unexpected network request");
  };

  try {
    delete require.cache[INDEX_PATH];
    const endpoints = require(INDEX_PATH);

    assert.deepEqual(Object.keys(endpoints).sort(), [...ENDPOINTS].sort());
    assert.equal(calls.legacyModuleLoads, 0, "The legacy Custom Shop module must not be loaded");
    assert.equal(calls.admin, 0, "Loading the endpoints must not initialize Admin");
    assert.equal(calls.firestore, 0, "Loading the endpoints must not initialize Firestore");

    for (const name of ENDPOINTS) {
      await t.test(name, async () => {
        const endpoint = endpoints[name];
        assert.equal(typeof endpoint, "function");
        assert.equal(endpoint.options.cors, true);

        for (const method of ["POST", "GET"]) {
          const res = createResponse();
          await endpoint(createRequest(method), res);
          assert.equal(res.statusCode, 503, `${name} ${method} status`);
          assert.deepEqual(res.body, { ok: false, error: "TEMPORARILY_DISABLED" });
        }
      });
    }

    assert.deepEqual(calls, {
      admin: 0,
      firestore: 0,
      verifyIdToken: 0,
      fetch: 0,
      legacyModuleLoads: 0,
      legacyHandlerCalls: 0
    });
  } finally {
    Module._load = originalLoad;
    globalThis.fetch = originalFetch;
    delete require.cache[INDEX_PATH];
  }
});

test("deployment manifest covers every disabled endpoint used by web and desktop", () => {
  const workflow = readFileSync(
    path.join(ROOT_PATH, ".github/workflows/deploy-custom-shop-functions.yml"),
    "utf8"
  );
  const deployed = [...workflow.matchAll(/functions:([A-Za-z0-9_]+)/g)].map(match => match[1]);
  assert.deepEqual(deployed.sort(), [...ENDPOINTS].sort());

  const clientSource = ["index.html", "desktop/main.js"]
    .map(file => readFileSync(path.join(ROOT_PATH, file), "utf8"))
    .join("\n");
  const clientEndpoints = new Set(
    [...clientSource.matchAll(/cloudfunctions\.net\/([A-Za-z0-9_]+)/g)].map(match => match[1])
  );
  assert.ok(clientEndpoints.size > 0, "No client endpoints found");
  for (const name of clientEndpoints) {
    assert.ok(ENDPOINTS.includes(name), `${name} is called by a client but has no disabled export`);
  }
});
