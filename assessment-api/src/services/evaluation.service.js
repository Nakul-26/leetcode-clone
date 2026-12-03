import { initRabbit } from "../config/rabbit.js";

export const BULK_QUEUE_NAME = "submission_queue";
// Latency-sensitive work (a caller waiting synchronously) goes here; the judge
// drains it ahead of the bulk queue. See judge-service-go main.go.
export const INTERACTIVE_QUEUE_NAME = "submission_queue_fast";
const DLX_NAME = "submission_dlx";
const DLQ_NAME = "submission_dead_letters";

// How long to wait for the broker to confirm a publish before treating it as failed.
const PUBLISH_CONFIRM_TIMEOUT_MS = 10_000;

// Share the initial DLX/DLQ declaration across concurrent publishers on a channel.
const topologyDeclarations = new WeakMap();
// assertQueue is an AMQP request/response RPC. amqplib serializes those RPCs on a channel;
// issuing one for every student made concurrent submissions wait behind thousands of
// identical declarations. Cache the in-flight/successful declaration per channel and queue.
const queueDeclarations = new WeakMap();

function ensureTopologyDeclared(channel) {
  let declaration = topologyDeclarations.get(channel);
  if (!declaration) {
    declaration = Promise.resolve()
      .then(async () => {
        await channel.assertExchange(DLX_NAME, "direct", { durable: true });
        await channel.assertQueue(DLQ_NAME, { durable: true });
        await channel.bindQueue(DLQ_NAME, DLX_NAME, "");
      })
      .catch((err) => {
        if (topologyDeclarations.get(channel) === declaration) topologyDeclarations.delete(channel);
        throw err;
      });
    topologyDeclarations.set(channel, declaration);
  }
  return declaration;
}

function ensureQueueDeclared(channel, queue) {
  let declared = queueDeclarations.get(channel);
  if (!declared) {
    declared = new Map();
    queueDeclarations.set(channel, declared);
  }

  let declaration = declared.get(queue);
  if (!declaration) {
    declaration = Promise.resolve()
      .then(() => channel.assertQueue(queue, {
        durable: true,
        arguments: { "x-dead-letter-exchange": DLX_NAME }
      }))
      .catch((err) => {
        if (declared.get(queue) === declaration) declared.delete(queue);
        throw err;
      });
    declared.set(queue, declaration);
  }
  return declaration;
}

// Publishes on the shared confirm channel and resolves only once RabbitMQ has the message
// (JUDGE_FIX_PLAN R7). Any failure is a 503, and callers mark the row Error and refund.
export async function publishSubmissionMessage(messageBody, { queue = BULK_QUEUE_NAME } = {}) {
  try {
    let started = performance.now();
    const channel = await initRabbit();
    const rabbitInitMs = performance.now() - started;

    started = performance.now();
    await ensureTopologyDeclared(channel);
    const topologyMs = performance.now() - started;

    started = performance.now();
    await ensureQueueDeclared(channel, queue);
    const queueAssertMs = performance.now() - started;

    // RabbitMQ's max-length=5000 / reject-publish policy is the authoritative bound. Its
    // negative publisher-confirm response below reports overload. Avoid a per-message
    // queue-depth RPC: it is non-atomic with publishing and serialized on this channel.
    started = performance.now();
    await sendConfirmed(channel, queue, Buffer.from(JSON.stringify({ ...messageBody, queuedAtUnixMs: Date.now() })), { persistent: true });
    const publisherConfirmMs = performance.now() - started;
    return { rabbitInitMs, topologyMs, queueAssertMs, publisherConfirmMs };
  } catch (err) {
    if (err.status === 503) throw err; // Pass backpressure error through
    if (err.code === "RABBITMQ_PUBLISH_NACK") throw queueCapacityError();
    console.error("RabbitMQ Publish Error:", err);
    const error = new Error("Queue Service Unavailable");
    error.status = 503;
    error.body = { msg: "Submission queue is temporarily unavailable. Please try again.", retryAfter: 30 };
    throw error;
  }
}

function queueCapacityError() {
  const error = new Error("Service Overloaded: Too many pending submissions");
  error.status = 503;
  error.retryAfter = 60;
  error.body = { msg: "System overloaded with pending submissions. Please try again in a few moments.", retryAfter: 60 };
  return error;
}

// amqplib calls the callback when the broker acks (err null) or nacks the message, and with
// an error for outstanding publishes if the channel closes. The timeout covers a broker that
// never answers.
function sendConfirmed(channel, queue, body, options) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(
      () => reject(new Error("RabbitMQ did not confirm the publish in time")),
      PUBLISH_CONFIRM_TIMEOUT_MS
    );
    channel.sendToQueue(queue, body, options, (err) => {
      clearTimeout(timer);
      if (err) {
        const rejected = err instanceof Error ? err : new Error("RabbitMQ rejected the publish");
        // amqplib also passes channel-close errors to outstanding confirm callbacks. Only
        // RabbitMQ's negative publisher-confirm response denotes queue-capacity backpressure.
        if (/message nacked/i.test(rejected.message)) rejected.code = "RABBITMQ_PUBLISH_NACK";
        reject(rejected);
      }
      else resolve();
    });
  });
}
