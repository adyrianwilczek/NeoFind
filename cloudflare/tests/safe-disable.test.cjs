const test = require("node:test");
const assert = require("node:assert/strict");
const { readFileSync } = require("node:fs");
const path = require("node:path");

const WORKER_PATH = path.resolve(__dirname, "../custom-shop-worker.js");

async function loadWorker() {
  const source = readFileSync(WORKER_PATH, "utf8");
  const moduleUrl = `data:text/javascript;base64,${Buffer.from(source).toString("base64")}`;
  return import(moduleUrl);
}

function createRequest(pathname, method, access) {
  return {
    url: `https://neofind.pl${pathname}`,
    method,
    headers: {
      get(name) {
        access.headerReads += 1;
        return String(name).toLowerCase() === "authorization" ? "Bearer nfs_test-only" : null;
      }
    },
    async json() {
      access.bodyReads += 1;
      throw new Error("Unexpected request body read");
    }
  };
}

function assertCors(response, label) {
  assert.equal(response.headers.get("access-control-allow-origin"), "https://neofind.pl", label);
  const methods = String(response.headers.get("access-control-allow-methods") || "")
    .split(",")
    .map(value => value.trim());
  assert.ok(methods.includes("POST") && methods.includes("OPTIONS"), `${label}: allowed methods`);
  const headers = String(response.headers.get("access-control-allow-headers") || "").toLowerCase();
  assert.ok(headers.includes("authorization") && headers.includes("content-type"), `${label}: allowed headers`);
}

async function assertDisabled(response, label) {
  assert.equal(response.status, 503, label);
  assertCors(response, label);
  assert.equal(response.headers.get("cache-control"), "no-store", label);
  assert.match(response.headers.get("content-type") || "", /^application\/json\b/, label);
  assert.deepEqual(await response.json(), { ok: false, error: "TEMPORARILY_DISABLED" }, label);
}

test("Worker /key and /mcp return CORS-enabled 503 without reading credentials or calling fetch", async () => {
  const access = { fetchCalls: 0, envReads: 0, headerReads: 0, bodyReads: 0 };
  const originalFetch = globalThis.fetch;
  const env = new Proxy({}, {
    get() {
      access.envReads += 1;
      return undefined;
    }
  });

  globalThis.fetch = async () => {
    access.fetchCalls += 1;
    throw new Error("Unexpected network request");
  };

  try {
    const workerModule = await loadWorker();
    assert.deepEqual(Object.keys(workerModule), ["default"]);
    const worker = workerModule.default;
    assert.equal(typeof worker.fetch, "function");

    for (const pathname of ["/key", "/mcp"]) {
      for (const method of ["POST", "GET"]) {
        const label = `${method} ${pathname}`;
        const response = await worker.fetch(createRequest(pathname, method, access), env);
        await assertDisabled(response, label);
      }

      const optionsLabel = `OPTIONS ${pathname}`;
      const optionsResponse = await worker.fetch(createRequest(pathname, "OPTIONS", access), env);
      assert.equal(optionsResponse.status, 204, optionsLabel);
      assertCors(optionsResponse, optionsLabel);
      assert.equal(await optionsResponse.text(), "", optionsLabel);
    }

    assert.deepEqual(access, { fetchCalls: 0, envReads: 0, headerReads: 0, bodyReads: 0 });
  } finally {
    globalThis.fetch = originalFetch;
  }
});
