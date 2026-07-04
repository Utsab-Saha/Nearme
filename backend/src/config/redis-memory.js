/**
 * In-memory Redis-compatible store.
 * Implements the exact commands used by this app:
 *   Geo : geoadd, georadius, zrem, pipeline().call("GEOSEARCH",…)
 *   Sets: sadd, sismember, smembers
 *
 * Used automatically when the real Redis server is unreachable.
 */

// ── Haversine distance (metres) ─────────────────────────────────────────────
function haversine(lat1, lng1, lat2, lng2) { // takes lat and long of two points b/w whch distance to be calculated
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180; // converts lat and long from degree to radians 
  const dLat = toRad(lat2 - lat1); // calculates the square of half the chord length between the two points (dLat / 2 and dLng / 2) to be used in formula
  const dLng = toRad(lng2 - lng1);
  const a =  // formula
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

// ── Internal stores ──────────────────────────────────────────────────────────
const geoStore = {};   // key → Map<member, { lat, lng } as properties > 
const setStore = {};   // key → Set<value>   

function ensureGeo(key) {
  if (!geoStore[key]) geoStore[key] = new Map(); // if no key exists in geostore , it creates a new map object and assigns to geostore
  return geoStore[key];
}
function ensureSet(key) {
  if (!setStore[key]) setStore[key] = new Set(); // if no key exists in setStore , it creates a new Set object and assigns to setStore
  return setStore[key];
}

// ── Geo helpers ──────────────────────────────────────────────────────────────
function geoSearch(key /* of the geoStore object */, fromLng, fromLat, radiusKm) {
  const map = geoStore[key];
  if (!map) return [];
  const radiusM = radiusKm * 1000;
  const results = [];
  for (const [member, pos] of map.entries()) { // iterates over entries (members and positions) in the map (member : key and pos : value :  object with lat and lng properties) 
    if (haversine(fromLat, fromLng, pos.lat, pos.lng) <= radiusM) { // checks if the distance between the two points is less than the radius
      results.push(member); // if within radius, adds the member to the results array
    }
  }
  return results;
}

// ── Public API (mirrors ioredis interface) ───────────────────────────────────
const memoryClient = {
  // Geo
  geoadd(key, lng, lat, member) {
    ensureGeo(key).set(String(member), { lat: Number(lat), lng: Number(lng) }); // adds the member and its position to the map for the given key
    return Promise.resolve(1); // resolved promise with value 1 indicating one element added (mimicking Redis response)
  },
  georadius(key, lng, lat, radius, unit) {
    const km = unit === "km" ? radius : radius / 1000; 
    return Promise.resolve(geoSearch(key, lng, lat, km));
  },
  zrem(key, member) {
    const map = geoStore[key];
    if (map) map.delete(String(member)); 
    return Promise.resolve(1); // resolved promise with value 1 indicating one element removed (mimicking Redis response)
  },

  // Sets
  sadd(key, ...members) {
    const s = ensureSet(key);
    let added = 0;
    for (const m of members.flat()) { if (!s.has(String(m))) { s.add(String(m)); added++; } } // 
    return Promise.resolve(added); // resolved promise with the number of elements actually added to the set (mimicking Redis response)
  },
  sismember(key, member) {
    return Promise.resolve(ensureSet(key).has(String(member)) ? 1 : 0);
  },
  smembers(key) {
    return Promise.resolve([...ensureSet(key)]);
  },

  // Pipeline (returns a fake pipeline that collects ops and runs them on exec)
  pipeline() {
    const ops = [];
    const pipe = {
      geoadd(...args)  { ops.push({ fn: "geoadd",  args }); return pipe; },
      call(...args)    { ops.push({ fn: "call",    args }); return pipe; },
      exec() {
        const results = ops.map((op) => {
          try {
            if (op.fn === "geoadd") {
              const [key, lng, lat, member] = op.args;
              memoryClient.geoadd(key, lng, lat, member);
              return [null, 1];
            }
            if (op.fn === "call") {
              // GEOSEARCH GEO_KEY FROMLONLAT lng lat BYRADIUS radius km ASC
              const [cmd, key, , lng, lat, , radius, unit] = op.args;
              if (cmd.toUpperCase() === "GEOSEARCH") {
                const km = unit === "km" ? Number(radius) : Number(radius) / 1000;
                return [null, geoSearch(key, Number(lng), Number(lat), km)];
              }
              return [new Error(`Unsupported CALL: ${cmd}`), null];
            }
            return [new Error(`Unknown op: ${op.fn}`), null];
          } catch (e) {
            return [e, null];
          }
        });
        return Promise.resolve(results);
      },
    };
    return pipe;
  },

  // Event emitter stubs (so callers can call .on() without errors)
  on() { return this; },
  once() { return this; },
  off() { return this; },
  emit() { return this; },

  // Health check: respond like a real Redis client
  ping() { return Promise.resolve("PONG"); },

  // Status flag so callers can detect the fallback
  isFallback: true,
};

module.exports = memoryClient;
