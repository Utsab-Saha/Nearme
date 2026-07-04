const express = require("express");
const cors = require("cors");
const path = require("path");

const app = express();

// Allow all origins (fine since frontend is same-origin in production)
app.use(cors({ origin: "*", methods: ["GET", "POST"] }));
app.use(express.json());

// Serve the frontend as static files
const frontendPath = path.join(__dirname, "../../frontend");
app.use(express.static(frontendPath));

// Fallback: serve index.html for any non-API route
app.get("*", (req, res) => {
  res.sendFile(path.join(frontendPath, "index.html"));
});

module.exports = app;
