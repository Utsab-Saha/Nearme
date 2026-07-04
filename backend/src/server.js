require("dotenv").config();
const http = require("http");
const { Server } = require("socket.io");
const app = require("./app");
const locationSocket = require("./sockets/location.socket");

const server = http.createServer(app);

// FIX: added methods to Socket.io CORS — missing methods caused handshake failures
const io = new Server(server, {
  cors: {
    origin: "*",
    methods: ["GET", "POST"]
  }
});

locationSocket(io);

const PORT = process.env.PORT || 5000;

server.listen(PORT, () => {
  console.log(`SuperX Dating Server running on http://localhost:${PORT}`);
});
