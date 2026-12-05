import * as submissionsService from "../services/submissions.service.js";
import { readIdempotencyKey, requestFingerprint } from "../services/idempotency.js";

function setSubmissionTiming(res, timings) {
  const header = Object.entries(timings)
    .filter(([, duration]) => Number.isFinite(duration) && duration >= 0)
    .map(([name, duration]) => `${name};dur=${duration.toFixed(1)}`)
    .join(", ");
  if (header) res.setHeader("Server-Timing", header);
}

export async function submitSolution(req, res, next) {
  const { problemId, code, language, selectedOptions, answerText, assessmentId, attemptId } = req.body;
  const userId = req.user && req.user._id;
  let submissionTiming = {};
  let idempotencyKey;
  try { idempotencyKey = readIdempotencyKey(req); }
  catch (err) { return res.status(err.status || 400).json({ msg: err.message }); }

  try {
    if (!userId) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const result = await submissionsService.submitSolution({
      problemId,
      code,
      language,
      selectedOptions,
      answerText,
      userId,
      collegeId: req.user && req.user.collegeId,
      role: req.user && req.user.role,
      assessmentId,
      attemptId,
      requestId: req.id,
      idempotencyKey,
      idempotencyHash: idempotencyKey ? requestFingerprint(req.body || {}) : null,
      // Attribution when this came in through an external API key rather than the
      // frontend. Undefined for browser traffic and for legacy shared-secret callers.
      apiClientId: req.apiClient ? req.apiClient._id : undefined,
      // Set by the students' own submit route only. /integration shares this controller,
      // and its callers (like Arventiq) may score partial passes, so they get every test.
      stopOnFirstFailure: req.stopOnFirstFailure === true && !req.apiClient,
      onTiming: (timing) => { submissionTiming = timing; }
    });
    if (result.notFound) {
      return res.status(404).json({ msg: "Problem not found" });
    }
    setSubmissionTiming(res, submissionTiming);
    res.status(202).json(result.submission);
  } catch (err) {
    setSubmissionTiming(res, submissionTiming);
    if (err.status && err.body) {
      return res.status(err.status).json(err.body);
    }
    next(err);
  }
}

export async function getSubmissionById(req, res, next) {
  const { _id } = req.params;
  const userId = req.user && req.user._id;
  const role = req.user && req.user.role;
  const collegeId = req.user && req.user.collegeId;

  try {
    const requestedWait = req.query.wait_ms;
    const waitMs = requestedWait === undefined ? 0 : Number(requestedWait);
    if (!Number.isInteger(waitMs) || waitMs < 0 || waitMs > 10_000) {
      return res.status(422).json({ msg: "wait_ms must be an integer between 0 and 10000" });
    }
    const abortController = new AbortController();
    const onClose = () => { if (!res.writableFinished) abortController.abort(); };
    if (waitMs > 0) res.once("close", onClose);
    let result;
    try {
      result = await submissionsService.getSubmissionById(
        _id,
        { userId, role, collegeId },
        { waitMs, signal: abortController.signal }
      );
    } finally {
      res.removeListener("close", onClose);
    }
    if (res.destroyed) return;
    if (result.notFound) {
      return res.status(404).json({ msg: "Submission not found" });
    }
    if (result.forbidden) {
      return res.status(403).json({ msg: "Forbidden" });
    }
    res.json(result.submission);
  } catch (err) {
    next(err);
  }
}

export async function getMySubmissions(req, res, next) {
  const userId = req.user && req.user._id;

  try {
    if (!userId) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const result = await submissionsService.getMySubmissions(userId, req.query);
    res.json(result.submissions);
  } catch (err) {
    next(err);
  }
}

export async function getMyAnalytics(req, res, next) {
  const userId = req.user && req.user._id;

  try {
    if (!userId) {
      return res.status(401).json({ msg: "Unauthorized" });
    }

    const result = await submissionsService.getMyAnalytics(userId);
    res.json(result);
  } catch (err) {
    next(err);
  }
}

export async function listUngradedSubjectiveSubmissions(req, res, next) {
  const { assessmentId } = req.params;

  try {
    const result = await submissionsService.listUngradedSubjectiveSubmissions(assessmentId, req.user);
    res.json(result);
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json(err.body || { msg: err.message });
    }
    next(err);
  }
}

export async function gradeSubjectiveSubmission(req, res, next) {
  const { _id } = req.params;
  const { score, feedback } = req.body;

  try {
    const result = await submissionsService.gradeSubjectiveSubmission(_id, { score, feedback }, req.user);
    res.json(result);
  } catch (err) {
    if (err.status) {
      return res.status(err.status).json(err.body || { msg: err.message });
    }
    next(err);
  }
}
