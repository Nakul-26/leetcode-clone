import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import request from "supertest";
import { timedJsonParser } from "./timedJsonParser.js";

test("timedJsonParser preserves JSON parsing and records a finite duration", async () => {
  const app = express();
  app.use("/payload", timedJsonParser({ limit: "2mb" }));
  app.post("/payload", (req, res) => {
    res.json({ body: req.body, parseMs: req.jsonBodyParseMs });
  });

  const response = await request(app).post("/payload").send({ source: "unique test", count: 3 });
  assert.equal(response.status, 200);
  assert.deepEqual(response.body.body, { source: "unique test", count: 3 });
  assert.equal(Number.isFinite(response.body.parseMs), true);
  assert.ok(response.body.parseMs >= 0);
});
