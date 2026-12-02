import { ipKeyGenerator } from "express-rate-limit";
import { isIP } from "node:net";

function isPrivateProxyAddress(value) {
  if (typeof value !== "string") return false;
  const address = value.toLowerCase().replace(/^::ffff:/, "");
  if (isIP(address) === 4) {
    const [a, b] = address.split(".").map(Number);
    return a === 10 || a === 127 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168);
  }
  if (isIP(address) === 6) return address === "::1" || address.startsWith("fc") || address.startsWith("fd") || address.startsWith("fe8") || address.startsWith("fe9") || address.startsWith("fea") || address.startsWith("feb");
  return false;
}

// Who a rate limit counts against. Requests reach the API through Cloudflare, cloudflared and
// the frontend's nginx, and the app does not set "trust proxy", so req.ip is the proxy's
// address for every visitor: each limiter was one bucket shared by the whole site (100 logins
// per 15 minutes for everyone, and a load test could lock all users out of /api).
//
// Only consume CF-Connecting-IP when the TCP peer is a private/loopback proxy. A caller
// reaching the published API port directly can supply arbitrary headers, so use its socket
// address in that case. ipKeyGenerator groups IPv6 addresses by /56.
export function rateLimitKey(req) {
  const header = req.headers["cf-connecting-ip"];
  const peer = req.ip || req.socket?.remoteAddress || "";
  const forwardedIp = typeof header === "string" ? header.trim() : "";
  const ip = isPrivateProxyAddress(peer) && isIP(forwardedIp)
    ? forwardedIp
    : peer;
  return ipKeyGenerator(ip);
}

// Callers of the public judge API authenticate with an API key and are limited per key by
// admitApiClient (requests per minute and runs per month, set on the API Keys page). The
// per-IP general limiter on top capped a partner or the load test at 10,000 requests per
// 15 minutes whatever their key allowed.
export function isApiKeyJudgeRoute(req) {
  const url = req.originalUrl || req.url || "";
  return url.startsWith("/api/codeAssess") || url.startsWith("/api/v1/codeAssess");
}
