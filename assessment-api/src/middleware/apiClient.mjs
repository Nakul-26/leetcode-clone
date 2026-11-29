import ApiClient from "../../models/ApiClient.mjs";
import { hashApiKey, looksLikeApiKey, extractKeyPrefix } from "../utils/apiKey.js";
import { safeCompare } from "../utils/safeCompare.js";

// Authenticates a machine caller against the ApiClient collection (plan Phase 1).
//
// Each external surface presents its key in a different header, and those header
// names are part of a contract we do not control — exam-platform's judge.js sends
// `x-rapidapi-key` because it was written against a GO Judge/RapidAPI-shaped
// service — so the extraction is passed in rather than assumed here.
//
// Legacy fallback: until every caller has been issued a real key, the original
// global env secret still authenticates. That keeps existing integrations working
// through the transition instead of breaking them on deploy. Those requests are
// logged so you can see when the fallback stops being used and delete it; they
// carry no ApiClient, so they remain unattributable and unmeterable — which is
// the whole reason this model exists.

// Updating lastUsedAt on every request would add a write to a hot auth path for
// almost no information. One write per minute per client is plenty to answer "is
// this key still in use / safe to revoke".
const LAST_USED_THROTTLE_MS = 60_000;
const lastUsedWrites = new Map();

function touchLastUsed(clientId) {
  const now = Date.now();
  const prev = lastUsedWrites.get(String(clientId)) || 0;
  if (now - prev < LAST_USED_THROTTLE_MS) return;
  lastUsedWrites.set(String(clientId), now);
  // Deliberately not awaited: this is bookkeeping, and a failure here must never
  // fail an otherwise-valid request.
  ApiClient.updateOne({ _id: clientId }, { $set: { lastUsedAt: new Date() } }).catch(() => {});
}

// `legacySecret` may be a value or a getter. It is a getter at the call sites so the
// env var is read per request rather than captured at import time, which keeps tests
// that set env before exercising a route working.
// `unauthorizedBody` exists because the 401 body is part of a public contract on at
// least one surface: the GO Judge shim answers {error:"Unauthorized"}, and reshaping
// that would break callers written against a GO Judge-style service.
export function apiClientAuth({ scope, extractKey, legacySecret, legacyLabel, unauthorizedBody }) {
  if (!scope) throw new Error("apiClientAuth requires a scope");
  if (typeof extractKey !== "function") throw new Error("apiClientAuth requires extractKey");

  const deny = (res) =>
    res.status(401).json(unauthorizedBody || { success: false, message: "Unauthorized: invalid credentials" });

  return async function apiClientAuthMiddleware(req, res, next) {
    const presented = extractKey(req);
    const legacy = typeof legacySecret === "function" ? legacySecret() : legacySecret;

    if (!presented) {
      return deny(res);
    }

    try {
      if (looksLikeApiKey(presented)) {
        const authStartedAt = Date.now();
        const client = await ApiClient.findOne({ keyHash: hashApiKey(presented) });
        req.apiClientAuthMs = Date.now() - authStartedAt;

        // A revoked or unknown key and a wrong scope all return the same 401 with
        // the same body: distinguishing them would tell a caller probing keys
        // which ones exist.
        if (!client || !client.active || !client.scopes.includes(scope)) {
          console.warn(
            `[APIKEY][REQ:${req.id}] rejected key prefix=${extractKeyPrefix(presented)} scope=${scope} ` +
            `reason=${!client ? "unknown" : !client.active ? "revoked" : "scope"}`
          );
          return deny(res);
        }

        req.apiClient = client;
        req.collegeId = client.collegeId;
        touchLastUsed(client._id);
        return next();
      }

      if (legacy && safeCompare(presented, legacy)) {
        req.apiClient = null;
        req.legacyApiAuth = true;
        console.warn(
          `[APIKEY][REQ:${req.id}] legacy shared secret used for scope=${scope} (${legacyLabel || "env secret"}). ` +
          `This caller is unattributable and unmetered — issue it an ApiClient key.`
        );
        return next();
      }

      return deny(res);
    } catch (err) {
      return next(err);
    }
  };
}

// Exposed for tests so a suite can assert throttling behaviour deterministically
// without waiting a minute of wall clock.
export function __resetLastUsedThrottle() {
  lastUsedWrites.clear();
}
