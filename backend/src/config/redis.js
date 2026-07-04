"use strict";
/**
 * Redis client with automatic in-memory fallback.
 *
 * Priority:
 *  1. REDIS_HOST / REDIS_PORT / REDIS_PASSWORD env vars  →  real ioredis connection
 *  2. Connection refused / timeout after 3 retries        →  in-memory store
 *
 * The in-memory store supports every command this app uses so the server
 * starts and works locally with zero extra setup.
 */
require("dotenv").config();
const Redis = require("ioredis");
const memoryClient = require("./redis-memory");

// Singleton key — safe across hot-reloads in dev
const GLOBAL_KEY = Symbol.for("__nearme_redis_client__");

// Ensure `client` is always available (works across hot-reloads)
let client = global[GLOBAL_KEY];

if (!client) {
  // Strip surrounding quotes that editors sometimes add to .env values
  const rawPassword = (process.env.REDIS_PASSWORD || "").trim().replace(/^\"|\"$/g, "");

  const redisOptions = {
    host: process.env.REDIS_HOST || "127.0.0.1",
    port: parseInt(process.env.REDIS_PORT || "6379", 10),
    // Only set password when a non-empty value is provided
    ...(rawPassword ? { password: rawPassword } : {}),
    // TLS required for Upstash and similar hosted Redis services
    ...(process.env.REDIS_TLS === "true" ? { tls: {} } : {}),
    retryStrategy(times) {
      if (times >= 3) {
        // Stop retrying — switch to in-memory fallback via 'end' event
        return null;
      }
      return Math.min(times * 300, 2000);
    },
    connectTimeout: 5000,     // fail fast so the fallback kicks in quickly
    commandTimeout: 5000,
    enableOfflineQueue: false,
  };

  client = new Redis(redisOptions);
  let usingFallback = false;

  client.on("connect", () => {
    console.log(" Redis connected to", redisOptions.host);
  });

  client.on("error", (err) => {
    console.error(" Redis error:", err.message);
  });

  // When ioredis gives up retrying it emits 'end'
  client.on("end", () => {
    if (!usingFallback) {
      usingFallback = true;
      console.warn(
        " Redis unreachable — switching to in-memory store.\n" +
        " Data is NOT persisted and will be lost on restart.\n" +
        " Set REDIS_HOST / REDIS_PORT / REDIS_PASSWORD in backend/.env for a real Redis."
      );
      // Patch every enumerable key on the singleton so existing module
      // references automatically use the fallback methods.
      Object.assign(global[GLOBAL_KEY], memoryClient);
    }
  });

  global[GLOBAL_KEY] = client;
}


  // Periodic keep-alive ping to keep Redis (or the in-memory fallback)
  // warm and avoid cold-start latency spikes. Interval can be set with
  // REDIS_WARM_INTERVAL_MS (milliseconds). Default: 5000 (5s).
  try {
    const warmInterval = parseInt(process.env.REDIS_WARM_INTERVAL_MS || "5000", 10);
    const warmTimer = setInterval(() => {
      // Use the client reference so this works even after Object.assign fallback
      client.ping().catch((err) => {
        console.warn("Redis keep-alive ping failed:", err && err.message ? err.message : err);
      });
    }, Math.max(1000, warmInterval));
    if (warmTimer && typeof warmTimer.unref === "function") warmTimer.unref();
  } catch (e) {
    // Defensive: do not crash startup if environment values are weird
    console.warn("Failed to start Redis keep-alive ping:", e && e.message ? e.message : e);
  }
module.exports = global[GLOBAL_KEY];
