import express from "express";

/**
 * Attach the JSON body receive/parse duration to the request for Server-Timing.
 * Keep the underlying parser behavior and errors unchanged.
 */
export function timedJsonParser(options) {
  const parseJson = express.json(options);
  return (req, res, next) => {
    const startedAt = performance.now();
    parseJson(req, res, (err) => {
      req.jsonBodyParseMs = performance.now() - startedAt;
      next(err);
    });
  };
}
