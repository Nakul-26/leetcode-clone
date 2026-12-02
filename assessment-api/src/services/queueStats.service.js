import ApiClient from "../../models/ApiClient.mjs";
import UsageEvent from "../../models/UsageEvent.mjs";
import { isIP } from "node:net";
import { getConnection, getRabbitConnectionTarget } from "../config/rabbit.js";
import { env } from "../config/env.js";

// Overload made visible before it becomes a timeout (plan Phase 4). Superadmin only: queue
// depth is a property of the whole platform, and the per-client table spans every tenant.

const QUEUES = [
  { key: "bulk", name: "submission_queue" },
  { key: "interactive", name: "submission_queue_fast" },
  { key: "bulkRetry", name: "submission_queue_retry" },
  { key: "interactiveRetry", name: "submission_queue_fast_retry" },
  // Anything here was rejected by the judge for good: it is the "something is wrong" signal.
  { key: "deadLetters", name: "submission_dead_letters" }
];

// Matches the RabbitMQ ready-message max-length policy and the API's early rejection point.
const MAX_QUEUE_DEPTH = 5000;
const MANAGEMENT_TIMEOUT_MS = 1200;

/**
 * Depth of each queue, read with a throwaway channel per queue. checkQueue on a queue that
 * does not exist (the judge has not started yet) closes the channel it was called on, and
 * doing that to the shared publishing channel would stop every submission. A null depth means
 * the queue could not be read, which is not the same as empty.
 */
export async function getQueueDepths() {
  const connection = getConnection();
  const depths = {};
  for (const { key, name } of QUEUES) {
    depths[key] = null;
    if (!connection || typeof connection.createChannel !== "function") continue;
    let ch;
    try {
      ch = await connection.createChannel();
      ch.on("error", () => {});
      const q = await ch.checkQueue(name);
      depths[key] = q.messageCount;
    } catch {
      depths[key] = null;
    } finally {
      try { await ch?.close(); } catch { /* already closed by the failed check */ }
    }
  }
  return depths;
}

function rabbitManagementTarget() {
  const target = getRabbitConnectionTarget();
  if (target && typeof target === "object") {
    if (!target.hostname || !target.username || target.password == null) return null;
    return {
      hostname: target.hostname,
      username: target.username,
      password: target.password,
      vhost: target.vhost || "/",
      protocol: target.protocol === "amqps" ? "https:" : "http:"
    };
  }

  try {
    const uri = new URL(target);
    if (!["amqp:", "amqps:"].includes(uri.protocol) || !uri.hostname) return null;
    return {
      hostname: uri.hostname,
      username: decodeURIComponent(uri.username || ""),
      password: decodeURIComponent(uri.password || ""),
      vhost: decodeURIComponent(uri.pathname.replace(/^\//, "")) || "/",
      protocol: uri.protocol === "amqps:" ? "https:" : "http:"
    };
  } catch {
    return null;
  }
}

function isPrivateBrokerHost(hostname) {
  const host = String(hostname || "").replace(/^\[|\]$/g, "").toLowerCase();
  if (host === "localhost") return true;
  const ipVersion = isIP(host);
  if (ipVersion === 4) {
    const octets = host.split(".").map(Number);
    return octets[0] === 10 || octets[0] === 127 ||
      (octets[0] === 172 && octets[1] >= 16 && octets[1] <= 31) ||
      (octets[0] === 192 && octets[1] === 168);
  }
  if (ipVersion === 6) {
    return host === "::1" || /^f[cd]/i.test(host) || /^fe[89ab]/i.test(host);
  }
  // These are the private aliases used by this repository's Compose files. Do not send
  // the broker password to an arbitrary single-label name that DNS search rules may expand.
  return host === "rabbitmq" || host === "go-judge-rabbitmq";
}

/**
 * RabbitMQ's management API exposes ready and unacknowledged messages, queue type,
 * consumers, and consumer capacity in one read. It stays on the private broker network;
 * credentials are taken from the already configured AMQP target and never returned.
 * A short timeout keeps this optional dashboard read from delaying system-stats.
 */
export async function getBrokerQueueHealth() {
  const target = rabbitManagementTarget();
  if (!target?.username || target.protocol !== "http:" || !isPrivateBrokerHost(target.hostname)) return null;

  try {
    const host = target.hostname.includes(":") && !target.hostname.startsWith("[")
      ? `[${target.hostname}]`
      : target.hostname;
    const url = `${target.protocol}//${host}:15672/api/queues/${encodeURIComponent(target.vhost)}`;
    const authorization = Buffer.from(`${target.username}:${target.password}`).toString("base64");
    const response = await fetch(url, {
      headers: { Authorization: `Basic ${authorization}`, Accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.timeout(MANAGEMENT_TIMEOUT_MS)
    });
    if (!response.ok) return null;

    const rows = await response.json();
    if (!Array.isArray(rows)) return null;
    const byName = new Map(rows.map((row) => [row.name, row]));
    const queues = Object.fromEntries(QUEUES.map(({ key, name }) => {
      const row = byName.get(name);
      if (!row) return [key, null];
      return [key, {
        name,
        type: row.type ?? row.arguments?.["x-queue-type"] ?? null,
        ready: Number.isFinite(row.messages_ready) ? row.messages_ready : null,
        unacknowledged: Number.isFinite(row.messages_unacknowledged) ? row.messages_unacknowledged : null,
        total: Number.isFinite(row.messages) ? row.messages : null,
        consumers: Number.isFinite(row.consumers) ? row.consumers : null,
        consumerCapacity: Number.isFinite(row.consumer_capacity) ? row.consumer_capacity : null
      }];
    }));
    const readyKnown = Object.values(queues).every((queue) => queue && Number.isFinite(queue.ready));
    return {
      available: true,
      source: "rabbitmq-management-api",
      sampledAt: new Date().toISOString(),
      readyLimit: MAX_QUEUE_DEPTH,
      queues,
      readyTotal: readyKnown
        ? Object.values(queues).reduce((sum, queue) => sum + queue.ready, 0)
        : null
    };
  } catch {
    return null;
  }
}

/** Test cases and executions per API client since the start of the UTC month. */
export async function getClientUsageTable(now = new Date()) {
  const start = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
  const rows = await UsageEvent.aggregate([
    { $match: { apiClientId: { $exists: true, $ne: null }, createdAt: { $gte: start } } },
    {
      $group: {
        _id: "$apiClientId",
        executions: { $sum: 1 },
        // Events written before testCount existed represent one execution each.
        testCases: { $sum: { $ifNull: ["$testCount", 1] } }
      }
    },
    { $sort: { testCases: -1 } },
    { $limit: 100 }
  ]);

  const clients = await ApiClient.find({ _id: { $in: rows.map((r) => r._id) } }).lean();
  const byId = new Map(clients.map((c) => [String(c._id), c]));

  return rows.map((r) => {
    const c = byId.get(String(r._id));
    const limit = (c && c.monthlyQuota) || env.API_CLIENT_DEFAULT_MONTHLY_QUOTA || 0;
    return {
      apiClientId: r._id,
      name: c ? c.name : null,
      keyPrefix: c ? c.keyPrefix : null,
      active: c ? c.active : null,
      executions: r.executions,
      testCases: r.testCases,
      monthlyQuota: limit || null,
      percentOfQuota: limit ? Math.round((r.testCases / limit) * 1000) / 10 : null
    };
  });
}

export async function getQueueStats() {
  const [queues, clients] = await Promise.all([getQueueDepths(), getClientUsageTable()]);
  const pending = (queues.bulk || 0) + (queues.interactive || 0);
  return {
    queues,
    // Fraction of the point at which publishing starts failing with 503.
    saturation: Math.round((Math.max(queues.bulk || 0, queues.interactive || 0) / MAX_QUEUE_DEPTH) * 1000) / 1000,
    pending,
    deadLetters: queues.deadLetters,
    clients
  };
}
