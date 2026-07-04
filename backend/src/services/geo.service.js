const redis = require("../config/redis");

const GEO_KEY = "users:locations";

// Movement and write policies
const MIN_MOVE_METERS = 10;      // don't write for tiny movements (de-dup)
const MAX_JUMP_METERS = 1000;    // treat larger jumps as anomalies and ignore
const WRITE_THROTTLE_MS = 5000;  // minimum ms between writes per user

// In-memory cache of last known positions and write timestamps
// userId → { lat, lng, ts, lastWriteTs }
const lastLocation = {};

// Haversine distance between two lat/lng points, in metres
function haversineDistanceMeters(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// Return user IDs within radiusKm of the given point.
// Pipelined: writes location + searches in a single round-trip (without waiting for response after each command).
async function updateLocationAndSearch(userId, lat, lng, radiusKm = 5) {
  const now = Date.now();
  const prev = lastLocation[userId];
  let shouldWrite = true;

  if (prev) {
    const dist = haversineDistanceMeters(prev.lat, prev.lng, lat, lng);

    // Anomalous jump: ignore and log — do not overwrite last good location
    if (dist >= MAX_JUMP_METERS) {
      console.warn(`Anomalous location jump for ${userId}: ${Math.round(dist)}m — ignoring update`);
      shouldWrite = false;
      // Do NOT update lastLocation so we keep the last good known position
    } else {
      // De-duplicate tiny moves
      if (dist <= MIN_MOVE_METERS) {
        shouldWrite = false;
      }

      // Throttle writes: require at least WRITE_THROTTLE_MS since last write
      const lastWrite = prev.lastWriteTs || 0;
      if ((now - lastWrite) < WRITE_THROTTLE_MS) {
        shouldWrite = false;
      }

      // Update lastLocation with the latest reported coords (but keep lastWriteTs until we actually write)
      lastLocation[userId] = { lat, lng, ts: now, lastWriteTs: prev.lastWriteTs };
    }
  } else {
    // First time seeing this user — record and write
    lastLocation[userId] = { lat, lng, ts: now, lastWriteTs: 0 };
    shouldWrite = true;
  }

  // Prevent concurrent callers from issuing duplicate writes by
  // optimistically setting the lastWriteTs when we decide to write.
  if (shouldWrite) {
    if (!lastLocation[userId]) lastLocation[userId] = { lat, lng, ts: now, lastWriteTs: now };
    else lastLocation[userId].lastWriteTs = now;
  }

  try {
    const pipe = redis.pipeline();

    if (shouldWrite) {
      // GEOADD: lng before lat (Redis convention)
      pipe.geoadd(GEO_KEY, lng, lat, userId);
      // Mark write timestamp in our in-memory cache after successful exec
    }

    // GEOSEARCH via pipeline.call() — works on both ioredis and the memory fallback
    pipe.call(
      "GEOSEARCH",
      GEO_KEY,
      "FROMLONLAT",
      lng,
      lat,
      "BYRADIUS",
      radiusKm,
      "km",
      "ASC"
    );

    const results = await pipe.exec();

    // The geosearch result is the last item in results
    const geosearchResult = results[results.length - 1];
    if (!geosearchResult) return [];

    const [err, users] = geosearchResult;
    if (err) {
      // Fallback for older Redis that doesn't support GEOSEARCH
      if (shouldWrite) {
        await redis.geoadd(GEO_KEY, lng, lat, userId);
        // Update lastWriteTs after fallback write
        if (lastLocation[userId]) lastLocation[userId].lastWriteTs = Date.now();
      }
      return await redis.georadius(GEO_KEY, lng, lat, radiusKm, "km");
    }

    // If pipeline wrote the geoadd, update lastWriteTs
    if (shouldWrite) {
      if (lastLocation[userId]) lastLocation[userId].lastWriteTs = Date.now();
    }

    return users || [];
  } catch (e) {
    // On unexpected errors, conservative fallback
    try {
      if (shouldWrite) await redis.geoadd(GEO_KEY, lng, lat, userId);
      if (shouldWrite && lastLocation[userId]) lastLocation[userId].lastWriteTs = Date.now();
      return await redis.georadius(GEO_KEY, lng, lat, radiusKm, "km");
    } catch (_) {
      return [];
    }
  }
}

// Remove a user's location from the geo set (called on socket disconnect)
async function removeLocation(userId) {
  delete lastLocation[userId];
  await redis.zrem(GEO_KEY, userId);
}

module.exports = { updateLocationAndSearch, removeLocation };
