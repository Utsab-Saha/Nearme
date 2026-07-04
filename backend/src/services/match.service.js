const redis = require("../config/redis");

/**
 * Record userId → likes → targetUserId.
 * Returns { match: true } when both users have liked each other.
 *
 * NOTE: this function always returned { match: ... } but location.socket.js
 *       was checking result.matched (undefined) — BUG FIXED in the socket file.
 */
async function likeUser(userId, targetUserId) {
  await redis.sadd(`likes:${userId}`, targetUserId);
  await redis.sadd(`likedBy:${targetUserId}`, userId);

  // Mutual check
  const isMatch = await redis.sismember(`likes:${targetUserId}`, userId);

  if (isMatch) {
    await redis.sadd(`matches:${userId}`, targetUserId);
    await redis.sadd(`matches:${targetUserId}`, userId);
    return { match: true };
  }

  return { match: false };
}

// Get all matched user IDs for a given user
async function getMatches(userId) {
  return await redis.smembers(`matches:${userId}`);
}

module.exports = { likeUser, getMatches };
