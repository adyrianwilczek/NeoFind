const crypto = require("node:crypto");
const { onRequest } = require("firebase-functions/v2/https");
const { getAuth } = require("firebase-admin/auth");
const { getFirestore, FieldValue } = require("firebase-admin/firestore");

const db = getFirestore();
const KEY_COLLECTION = "customShopApiKeys";
const KEY_OWNER_COLLECTION = "customShopApiKeyOwners";
const PRODUCT_TYPES = new Set(["normal", "rare", "epic", "neofind", "slot"]);

function sendError(res, status, error) {
  return res.status(status).json({ ok: false, error });
}

async function verifyFirebaseUser(req) {
  const authorization = String(req.headers.authorization || "");
  if (!authorization.startsWith("Bearer ")) throw new Error("UNAUTHENTICATED");
  return getAuth().verifyIdToken(authorization.slice(7));
}

function activePlanLimit(profile) {
  const now = Date.now();
  const gold = profile.plan === "gold" && Number(profile.goldUntil || 0) > now;
  const premium = (profile.plan === "premium" && Number(profile.premiumUntil || 0) > now) || gold;
  return gold ? 150 : premium ? 75 : 25;
}

function safeProductInput(input, partial = false) {
  const out = {};
  if (!partial || Object.prototype.hasOwnProperty.call(input, "name")) {
    const name = String(input.name || "").trim();
    if (!name || name.length > 50) throw new Error("INVALID_PRODUCT_NAME");
    out.name = name;
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, "type")) {
    const type = String(input.type || "");
    if (!PRODUCT_TYPES.has(type)) throw new Error("INVALID_PRODUCT_TYPE");
    out.type = type;
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, "price")) {
    const price = Number(input.price);
    if (!Number.isSafeInteger(price) || price < 1 || price > 1000000) throw new Error("INVALID_PRODUCT_PRICE");
    out.price = price;
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, "quantity")) {
    const quantity = Number(input.quantity);
    if (!Number.isSafeInteger(quantity) || quantity < 1 || quantity > 1000) throw new Error("INVALID_PRODUCT_QUANTITY");
    out.quantity = quantity;
  }
  if (!partial || Object.prototype.hasOwnProperty.call(input, "description")) {
    const description = String(input.description || "").trim();
    if (description.length > 300) throw new Error("INVALID_PRODUCT_DESCRIPTION");
    out.description = description;
  }
  return out;
}

async function getOwnedShop(uid) {
  const userRef = db.collection("users").doc(uid);
  const userSnap = await userRef.get();
  if (!userSnap.exists) throw new Error("USER_PROFILE_MISSING");
  const profile = userSnap.data() || {};
  const shopId = String(profile.customShopId || "");
  if (!shopId) throw new Error("SHOP_NOT_CREATED");
  const shopRef = db.collection("customShops").doc(shopId);
  const shopSnap = await shopRef.get();
  if (!shopSnap.exists || shopSnap.get("ownerUid") !== uid) throw new Error("SHOP_NOT_FOUND");
  return { userRef, profile, shopId, shopRef, shop: shopSnap.data() || {} };
}

async function issueOrRevokeKey(req, res) {
  if (req.method !== "POST") return sendError(res, 405, "METHOD_NOT_ALLOWED");
  try {
    const decoded = await verifyFirebaseUser(req);
    const uid = decoded.uid;
    const action = String(req.body?.action || "");
    if (action !== "create" && action !== "revoke") return sendError(res, 400, "INVALID_ACTION");

    const userRef = db.collection("users").doc(uid);
    const userSnap = await userRef.get();
    if (!userSnap.exists) return sendError(res, 404, "USER_PROFILE_MISSING");
    const profile = userSnap.data() || {};
    const shopId = String(profile.customShopId || "");
    if (!shopId) return sendError(res, 409, "CREATE_YOUR_SHOP_FIRST");
    const shopSnap = await db.collection("customShops").doc(shopId).get();
    if (!shopSnap.exists || shopSnap.get("ownerUid") !== uid) return sendError(res, 403, "SHOP_OWNERSHIP_REQUIRED");

    const ownerKeyRef = db.collection(KEY_OWNER_COLLECTION).doc(uid);
    if (action === "revoke") {
      let revoked = false;
      await db.runTransaction(async tx => {
        const ownerKeySnap = await tx.get(ownerKeyRef);
        const currentHash = String(ownerKeySnap.exists ? ownerKeySnap.get("keyHash") || "" : "");
        if (currentHash) {
          tx.delete(db.collection(KEY_COLLECTION).doc(currentHash));
          tx.delete(ownerKeyRef);
          revoked = true;
        }
      });
      return res.status(200).json({ ok: true, revoked });
    }

    const key = "nfs_" + crypto.randomBytes(32).toString("base64url");
    const keyHash = crypto.createHash("sha256").update(key).digest("hex");
    const keyRef = db.collection(KEY_COLLECTION).doc(keyHash);
    await db.runTransaction(async tx => {
      const [freshUser, ownerKeySnap] = await Promise.all([tx.get(userRef), tx.get(ownerKeyRef)]);
      if (!freshUser.exists || freshUser.get("customShopId") !== shopId) throw new Error("SHOP_CHANGED_RETRY");
      const currentHash = String(ownerKeySnap.exists ? ownerKeySnap.get("keyHash") || "" : "");
      if (currentHash) tx.delete(db.collection(KEY_COLLECTION).doc(currentHash));
      tx.create(keyRef, {
        ownerUid: uid,
        shopId,
        active: true,
        createdAt: FieldValue.serverTimestamp()
      });
      tx.set(ownerKeyRef, {
        keyHash,
        shopId,
        updatedAt: FieldValue.serverTimestamp()
      });
    });
    return res.status(200).json({ ok: true, key, warning: "Copy this key now. It cannot be shown again." });
  } catch (error) {
    const message = String(error && error.message || error);
    const status = message === "UNAUTHENTICATED" ? 401
      : message === "SHOP_OWNERSHIP_REQUIRED" ? 403
      : message === "CREATE_YOUR_SHOP_FIRST" ? 409
      : 400;
    return sendError(res, status, status === 400 ? "KEY_REQUEST_FAILED" : message);
  }
}

const TOOLS = [
  {
    name: "get_shop",
    description: "Get the connected user's own NeoFind shop details and plan product limit.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_products",
    description: "List every product in the connected user's own NeoFind shop.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "create_product",
    description: "Add a product to the connected user's NeoFind shop. Does not charge Orbs or enable checkout.",
    inputSchema: {
      type: "object",
      properties: {
        name: { type: "string", maxLength: 50 },
        type: { type: "string", enum: ["normal", "rare", "epic", "neofind", "slot"] },
        price: { type: "integer", minimum: 1, maximum: 1000000, description: "Price in Orbs." },
        quantity: { type: "integer", minimum: 1, maximum: 1000 },
        description: { type: "string", maxLength: 300 }
      },
      required: ["name", "type", "price", "quantity"],
      additionalProperties: false
    }
  },
  {
    name: "update_product",
    description: "Update selected fields of an existing product in the connected user's own shop.",
    inputSchema: {
      type: "object",
      properties: {
        productId: { type: "string" },
        name: { type: "string", maxLength: 50 },
        type: { type: "string", enum: ["normal", "rare", "epic", "neofind", "slot"] },
        price: { type: "integer", minimum: 1, maximum: 1000000 },
        quantity: { type: "integer", minimum: 1, maximum: 1000 },
        description: { type: "string", maxLength: 300 }
      },
      required: ["productId"],
      additionalProperties: false
    }
  },
  {
    name: "delete_product",
    description: "Permanently remove a product from the connected user's own shop.",
    inputSchema: {
      type: "object",
      properties: { productId: { type: "string" } },
      required: ["productId"],
      additionalProperties: false
    }
  },
  {
    name: "update_shop",
    description: "Change the connected user's NeoFind shop name.",
    inputSchema: {
      type: "object",
      properties: { name: { type: "string", minLength: 1, maxLength: 50 } },
      required: ["name"],
      additionalProperties: false
    }
  },
  {
    name: "get_analytics",
    description: "Get basic shop analytics: product count, total stock, catalog value and order count.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "list_orders",
    description: "List recent order summaries for the connected user's own shop. Buyer identifiers are omitted.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "update_order",
    description: "Change the status of an order belonging to the connected user's own shop. Does not process payments or change inventory.",
    inputSchema: {
      type: "object",
      properties: {
        orderId: { type: "string" },
        status: { type: "string", enum: ["accepted", "rejected", "completed", "cancelled"] }
      },
      required: ["orderId", "status"],
      additionalProperties: false
    }
  }
];

async function runTool(uid, name, args) {
  if (name === "get_shop" || name === "list_products") {
    const { shopId, shop, profile } = await getOwnedShop(uid);
    const limit = activePlanLimit(profile);
    if (name === "get_shop") {
      return {
        shopId,
        name: String(shop.name || "NeoFind Shop"),
        ownerEmail: String(shop.ownerEmail || ""),
        productCount: Array.isArray(shop.products) ? shop.products.length : 0,
        productLimit: limit,
        publicUrl: "https://neofind.pl/?p=shop/id=" + encodeURIComponent(shopId)
      };
    }
    return { shopId, products: Array.isArray(shop.products) ? shop.products : [], productLimit: limit };
  }

  if (name === "create_product") {
    const product = safeProductInput(args, false);
    const { userRef, shopId, shopRef } = await getOwnedShop(uid);
    const productId = crypto.randomUUID();
    await db.runTransaction(async tx => {
      const [userSnap, shopSnap] = await Promise.all([tx.get(userRef), tx.get(shopRef)]);
      if (!shopSnap.exists || shopSnap.get("ownerUid") !== uid) throw new Error("SHOP_NOT_FOUND");
      const profile = userSnap.data() || {};
      const products = Array.isArray(shopSnap.get("products")) ? shopSnap.get("products") : [];
      const limit = activePlanLimit(profile);
      if (products.length >= limit) throw new Error("PRODUCT_LIMIT_REACHED");
      products.push({ id: productId, ...product });
      tx.update(shopRef, { products, productLimit: limit, updatedAt: FieldValue.serverTimestamp() });
    });
    return { ok: true, productId, product };
  }

  if (name === "update_product") {
    const productId = String(args.productId || "");
    if (!productId) throw new Error("PRODUCT_ID_REQUIRED");
    const patch = safeProductInput(args, true);
    if (!Object.keys(patch).length) throw new Error("NO_PRODUCT_CHANGES");
    const { shopRef } = await getOwnedShop(uid);
    await db.runTransaction(async tx => {
      const snap = await tx.get(shopRef);
      if (!snap.exists || snap.get("ownerUid") !== uid) throw new Error("SHOP_NOT_FOUND");
      const products = Array.isArray(snap.get("products")) ? snap.get("products") : [];
      const index = products.findIndex(p => p && p.id === productId);
      if (index < 0) throw new Error("PRODUCT_NOT_FOUND");
      products[index] = { ...products[index], ...patch };
      tx.update(shopRef, { products, updatedAt: FieldValue.serverTimestamp() });
    });
    return { ok: true, productId, updatedFields: Object.keys(patch) };
  }

  if (name === "delete_product") {
    const productId = String(args.productId || "");
    if (!productId) throw new Error("PRODUCT_ID_REQUIRED");
    const { shopRef } = await getOwnedShop(uid);
    let removed = false;
    await db.runTransaction(async tx => {
      const snap = await tx.get(shopRef);
      if (!snap.exists || snap.get("ownerUid") !== uid) throw new Error("SHOP_NOT_FOUND");
      const products = Array.isArray(snap.get("products")) ? snap.get("products") : [];
      const next = products.filter(p => p && p.id !== productId);
      removed = next.length !== products.length;
      if (!removed) throw new Error("PRODUCT_NOT_FOUND");
      tx.update(shopRef, { products: next, updatedAt: FieldValue.serverTimestamp() });
    });
    return { ok: true, productId, deleted: true };
  }

  if (name === "update_shop") {
    const shopName = String(args.name || "").trim();
    if (!shopName || shopName.length > 50) throw new Error("INVALID_SHOP_NAME");
    const { shopId, shopRef } = await getOwnedShop(uid);
    await shopRef.update({ name: shopName, updatedAt: FieldValue.serverTimestamp() });
    return { ok: true, shopId, name: shopName };
  }

  if (name === "update_order") {
    const orderId = String(args.orderId || "");
    const status = String(args.status || "");
    if (!orderId || !["accepted", "rejected", "completed", "cancelled"].includes(status)) throw new Error("INVALID_ORDER_UPDATE");
    const { shopId } = await getOwnedShop(uid);
    const orderRef = db.collection("customShopOrders").doc(orderId);
    await db.runTransaction(async tx => {
      const snap = await tx.get(orderRef);
      if (!snap.exists || snap.get("shopId") !== shopId) throw new Error("ORDER_NOT_FOUND");
      tx.update(orderRef, { status, updatedAt: FieldValue.serverTimestamp() });
    });
    return { ok: true, orderId, status };
  }

  if (name === "get_analytics" || name === "list_orders") {
    const { shopId, shop } = await getOwnedShop(uid);
    const products = Array.isArray(shop.products) ? shop.products : [];
    const ordersSnap = await db.collection("customShopOrders").where("shopId", "==", shopId).limit(100).get();
    const orders = ordersSnap.docs.map(doc => {
      const d = doc.data() || {};
      return {
        id: doc.id,
        productId: String(d.productId || ""),
        quantity: Number(d.quantity || 0),
        status: String(d.status || "pending"),
        createdAt: d.createdAt && typeof d.createdAt.toDate === "function" ? d.createdAt.toDate().toISOString() : null
      };
    });
    if (name === "list_orders") return { shopId, orders };
    const byType = {};
    let totalStock = 0;
    let catalogValue = 0;
    for (const product of products) {
      const type = String(product.type || "unknown");
      byType[type] = (byType[type] || 0) + 1;
      totalStock += Math.max(0, Number(product.quantity) || 0);
      catalogValue += Math.max(0, Number(product.price) || 0) * Math.max(0, Number(product.quantity) || 0);
    }
    return {
      shopId,
      productCount: products.length,
      totalStock,
      catalogValueOrbs: catalogValue,
      productTypes: byType,
      recentOrdersCount: orders.length,
      note: "Checkout and automatic inventory settlement are not enabled in the current NeoFind shop."
    };
  }

  throw new Error("UNKNOWN_TOOL");
}

function jsonRpc(res, id, result) {
  return res.status(200).json({ jsonrpc: "2.0", id, result });
}

exports.customShopKey = onRequest(
  { region: "us-central1", cors: true, maxInstances: 10 },
  issueOrRevokeKey
);

exports.customShopMcp = onRequest(
  { region: "us-central1", cors: true, maxInstances: 20 },
  async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (req.method !== "POST") return sendError(res, 405, "METHOD_NOT_ALLOWED");
    try {
      const authorization = String(req.headers.authorization || "");
      if (!authorization.startsWith("Bearer nfs_")) return sendError(res, 401, "UNAUTHENTICATED");
      const rawKey = authorization.slice(7);
      const keyHash = crypto.createHash("sha256").update(rawKey).digest("hex");
      const keySnap = await db.collection(KEY_COLLECTION).doc(keyHash).get();
      if (!keySnap.exists || keySnap.get("active") !== true) return sendError(res, 401, "INVALID_API_KEY");
      const uid = String(keySnap.get("ownerUid") || "");
      const keyShopId = String(keySnap.get("shopId") || "");
      if (!uid || !keyShopId) return sendError(res, 401, "INVALID_API_KEY");
      const ownerProfile = await db.collection("users").doc(uid).get();
      if (!ownerProfile.exists || String(ownerProfile.get("customShopId") || "") !== keyShopId) {
        return sendError(res, 401, "API_KEY_NO_LONGER_VALID");
      }

      const body = req.body || {};
      const id = body.id === undefined ? null : body.id;
      const method = String(body.method || "");
      if (body.jsonrpc !== "2.0" || !method) return res.status(400).json({ jsonrpc: "2.0", id, error: { code: -32600, message: "Invalid Request" } });
      if (method === "notifications/initialized" || method.startsWith("notifications/")) return res.status(202).end();
      if (method === "initialize") {
        return jsonRpc(res, id, {
          protocolVersion: "2025-03-26",
          capabilities: { tools: {} },
          serverInfo: { name: "neofind-shop", version: "0.1.0" }
        });
      }
      if (method === "ping") return jsonRpc(res, id, {});
      if (method === "tools/list") return jsonRpc(res, id, { tools: TOOLS });
      if (method === "tools/call") {
        const params = body.params || {};
        const toolName = String(params.name || "");
        const tool = TOOLS.find(item => item.name === toolName);
        if (!tool) return res.status(200).json({ jsonrpc: "2.0", id, error: { code: -32602, message: "Unknown tool" } });
        try {
          const data = await runTool(uid, toolName, params.arguments || {});
          return jsonRpc(res, id, {
            content: [{ type: "text", text: JSON.stringify(data) }],
            structuredContent: data,
            isError: false
          });
        } catch (error) {
          const message = String(error && error.message || error);
          return jsonRpc(res, id, {
            content: [{ type: "text", text: message }],
            isError: true
          });
        }
      }
      return res.status(200).json({ jsonrpc: "2.0", id, error: { code: -32601, message: "Method not found" } });
    } catch (error) {
      console.error("customShopMcp failed:", String(error && error.message || error));
      return sendError(res, 401, "UNAUTHENTICATED");
    }
  }
);
