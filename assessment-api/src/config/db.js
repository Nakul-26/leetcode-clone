import mongoose from "mongoose";
import { MongoClient, ServerApiVersion } from "mongodb";
import { env } from "./env.js";
import { attachMongoPoolWaitMetrics, startRuntimePressureMetrics } from "../observability/runtimePressure.js";

const client = new MongoClient(env.MONGO_URI, {
  serverSelectionTimeoutMS: 3000,
  serverApi: {
    version: ServerApiVersion.v1,
    strict: true,
    deprecationErrors: true,
  },
});

export default async function connectDB() {
  const nativeMongoPool = attachMongoPoolWaitMetrics(client, "native_mongo");
  await client.connect();
  await client.db("admin").command({ ping: 1 });
  console.log("✅ Connected to MongoDB via MongoClient");

  await mongoose.connect(env.MONGO_URI, {
    dbName: env.MONGO_DB_NAME || "assessment_db",
    serverSelectionTimeoutMS: 3000
  });
  const mongoosePool = attachMongoPoolWaitMetrics(mongoose.connection.getClient(), "mongoose");
  startRuntimePressureMetrics([nativeMongoPool, mongoosePool]);
  console.log("✅ Connected to MongoDB via Mongoose");
}
