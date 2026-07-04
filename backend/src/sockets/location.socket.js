const { updateLocationAndSearch, removeLocation } = require("../services/geo.service");
const { likeUser } = require("../services/match.service");

function locationSocket(io) {
  // ── BUG FIX: original had no userId↔socketId registry, so match-found was
  //    broadcast to every connected client instead of only the matched pair.
  const userSocketMap = {};  // uid  → socket.id
  const socketUserMap = {};  // socket.id → uid

  io.on("connection", (socket) => {
    console.log("Socket connected:", socket.id);

    // Client sends its Firebase UID right after connecting
    socket.on("register", (uid) => {
      socket.uid = uid;
      userSocketMap[uid]       = socket.id;
      socketUserMap[socket.id] = uid;
      console.log(`User ${uid} registered on socket ${socket.id}`);
    });

    // ── LOCATION ───────────────────────────────────────────────────────
    socket.on("send-location", async (data) => {
      try {
        const { userId, lat, lng } = data;
        if (!userId || lat == null || lng == null) return;

        const nearby = await updateLocationAndSearch(userId, lat, lng, 5);
        const filtered = (nearby || []).filter((id) => id !== userId);

        // FIX: original had a duplicate socket.on("nearby-users") on the frontend
        // and never cleaned stale listener here. We just emit once, cleanly.
        socket.emit("nearby-users", filtered);
      } catch (err) {
        console.error("[send-location]", err.message);
        socket.emit("server-error", { event: "send-location", message: err.message });
      }
    });

    // ── LIKES / MATCHING ───────────────────────────────────────────────
    socket.on("like-user", async (data) => {
      try {
        const { userId, targetUserId } = data;
        if (!userId || !targetUserId) return;

        const result = await likeUser(userId, targetUserId);

        // BUG FIX 1: was checking result.matched (undefined) — should be result.match
        // BUG FIX 2: was socket.broadcast.emit() which sends to ALL users —
        //            now we emit only to the two matched sockets
        if (result.match) {
          // Deterministic chatId so both sides always compute the same room name
          const chatId = [userId, targetUserId].sort().join("__");

          socket.emit("match-found", { matchedUserId: targetUserId, chatId });

          const targetSocketId = userSocketMap[targetUserId];
          if (targetSocketId) {
            io.to(targetSocketId).emit("match-found", { matchedUserId: userId, chatId });
          }
        } else {
          socket.emit("like-sent", { targetUserId });
        }
      } catch (err) {
        console.error("[like-user]", err.message);
        socket.emit("server-error", { event: "like-user", message: err.message });
      }
    });

    // ── CHAT ───────────────────────────────────────────────────────────
    socket.on("join-chat", (chatId) => {
      socket.join(chatId);
    });

    socket.on("send-message", (data) => {
      const { chatId, message } = data;
      if (!chatId || !message) return;
      // Emit to everyone in the room (sender included for confirmation)
      io.to(chatId).emit("new-message", message);
    });

    // ── CLEANUP ────────────────────────────────────────────────────────
    socket.on("disconnect", async () => {
      const uid = socketUserMap[socket.id];
      if (uid) {
        delete userSocketMap[uid];
        delete socketUserMap[socket.id];
        try { await removeLocation(uid); } catch (_) {}
      }
      console.log("Socket disconnected:", socket.id);
    });
  });
}

module.exports = locationSocket;
