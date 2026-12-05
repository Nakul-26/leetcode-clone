import { createHash } from "node:crypto";
import mongoose from "mongoose";
import Submission from "../../models/Submission.mjs";

export function requestFingerprint(value) {
  return createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

// Mongo ObjectIds are 96 bits. Derive them from an authenticated owner, the client key,
// and the stable job position so a retried request addresses the same logical job.
export function stableSubmissionId(ownerId, key, jobIndex) {
  const hex = createHash("sha256")
    .update(`${ownerId}:${key}:${jobIndex}`)
    .digest("hex")
    .slice(0, 24);
  return hex;
}

export function readIdempotencyKey(req) {
  const key = req.get("Idempotency-Key");
  if (key === undefined) return null;
  if (typeof key !== "string" || key.length < 1 || key.length > 200) {
    const error = new Error("Idempotency-Key must contain between 1 and 200 characters");
    error.status = 400;
    throw error;
  }
  return key;
}

export async function hasBatchReplay({ apiClientId, key, fingerprint, maxJobs }) {
  for (let index = 0; index < maxJobs; index++) {
    const id = stableSubmissionId(apiClientId, key, index);
    const row = await Submission.findById(new mongoose.Types.ObjectId(id)).select("idempotencyHash").lean();
    if (!row) continue;
    if (row.idempotencyHash !== fingerprint) {
      const error = new Error("Idempotency-Key was already used with a different request body");
      error.status = 409;
      error.body = { msg: error.message };
      throw error;
    }
    return true;
  }
  return false;
}
