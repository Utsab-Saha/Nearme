import { initializeApp }                             from "https://www.gstatic.com/firebasejs/10.12.0/firebase-app.js";
import { getAuth, createUserWithEmailAndPassword,
         signInWithEmailAndPassword, onAuthStateChanged,
         signOut }                                   from "https://www.gstatic.com/firebasejs/10.12.0/firebase-auth.js";
import { getFirestore, doc, setDoc, getDoc,
         getDocs, collection, addDoc,
         onSnapshot, query, orderBy,
         where, serverTimestamp }                    from "https://www.gstatic.com/firebasejs/10.12.0/firebase-firestore.js";

const firebaseConfig = {
  apiKey: "AIzaSyACuJnJG2cIalbhR1iMJNcANjWGEM_OJq8",
  authDomain: "superx-dating-740c0.firebaseapp.com",
  projectId: "superx-dating-740c0",
  storageBucket: "superx-dating-740c0.firebasestorage.app",
  messagingSenderId: "320780931793",
  appId: "1:320780931793:web:55e2701e0a0a5b5b6d2bf0"
};

const fbApp = initializeApp(firebaseConfig);
const auth  = getAuth(fbApp);
const db    = getFirestore(fbApp);

const _backendMeta = document.querySelector('meta[name="backend-url"]');

const BACKEND = (() => {
  if (_backendMeta && _backendMeta.content) return _backendMeta.content;
  const { protocol, hostname, port } = window.location;
  const isLocal = hostname === "localhost" || hostname === "127.0.0.1" || hostname === "0.0.0.0";
  if (isLocal && port && port !== "5000") {
    return `${protocol}//${hostname}:5000`;
  }
  return window.location.origin;
})();

let socket = null, me = null, myProfile = null;
let allProfiles = [], activeChatId = null, chatUnsub = null, prevView = "discover";
let currentSwipeProfiles = [];

function esc(s = "") {
  return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}
function toast(msg, dur = 2800) {
  const el = document.getElementById("toast");
  el.textContent = msg; el.classList.add("show");
  setTimeout(() => el.classList.remove("show"), dur);
}
function avatarFallback(uid) { return `https://api.dicebear.com/7.x/avataaars/svg?seed=${uid}`; }
function fmtTime(ts) {
  if (!ts) return "";
  const d = ts.toDate ? ts.toDate() : new Date(ts);
  return d.toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" });
}

function _showView(id) {
  document.querySelectorAll(".view").forEach(v => v.classList.remove("active"));
  document.getElementById("view-" + id).classList.add("active");
  window.scrollTo(0, 0);
}

window.showView = async function(id) {
  const el = document.getElementById("view-" + id);
  if (id !== "chat") prevView = id;
  if (el && el.dataset && el.dataset.src && !el.dataset.loaded) {
    try {
      const res = await fetch(el.dataset.src);
      if (res.ok) {
        el.innerHTML = await res.text();
        el.dataset.loaded = 'true';
      } else {
        console.error('Failed to load', el.dataset.src, res.status);
      }
    } catch (e) { console.error('Error loading partial:', e); }
  }
  _showView(id);
  if (id === "discover") loadAllProfiles();
  if (id === "matches")  loadMatches();
};

window.goBack = async function() {
  if (chatUnsub) { chatUnsub(); chatUnsub = null; }
  socket?.off("new-message");
  await showView(prevView);
};

onAuthStateChanged(auth, async (user) => {
  if (user) {
    me = user;
    if (myProfile) { bootApp(); return; }
    try {
      const snap = await getDoc(doc(db, "users", user.uid));
      if (snap.exists()) { myProfile = snap.data(); bootApp(); }
      else {
        await signOut(auth);
        document.getElementById("auth-error").textContent = "No profile found. Please sign up first.";
        _showView("auth");
      }
    } catch (e) {
      await signOut(auth);
      document.getElementById("auth-error").textContent = "Could not load your profile: " + e.message;
      _showView("auth");
    }
  } else {
    me = myProfile = null;
    if (socket) { socket.disconnect(); socket = null; }
    _showView("auth");
  }
});

async function bootApp() {
  initSocket();
  await showView("discover");
  window.addEventListener("beforeunload", () => {});
}

let _lastKnownLat = null, _lastKnownLng = null;

async function saveLastLocation(lat, lng) {
  _lastKnownLat = lat; _lastKnownLng = lng;
  await setDoc(doc(db, "users", me.uid), { lastLat: lat, lastLng: lng, lastSeen: Date.now() }, { merge: true });
}

function haversineKm(lat1, lng1, lat2, lng2) {
  const R = 6371, dLat = (lat2-lat1)*Math.PI/180, dLng = (lng2-lng1)*Math.PI/180;
  const a = Math.sin(dLat/2)**2 + Math.cos(lat1*Math.PI/180)*Math.cos(lat2*Math.PI/180)*Math.sin(dLng/2)**2;
  return R * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1-a));
}

async function getNearbyFromFirestore(lat, lng, radiusKm = 5) {
  const snap = await getDocs(collection(db, "users"));
  const results = [];
  snap.forEach(d => {
    const p = d.data();
    if (p.uid === me.uid || p.lastLat == null || p.lastLng == null) return;
    const dist = haversineKm(lat, lng, p.lastLat, p.lastLng);
    if (dist <= radiusKm) results.push({ ...p, _distKm: dist });
  });
  return results.sort((a, b) => a._distKm - b._distKm);
}

let currentTab = "signin";
window.switchTab = function(tab) {
  currentTab = tab;
  document.getElementById("tab-signin").classList.toggle("active", tab === "signin");
  document.getElementById("tab-signup").classList.toggle("active", tab === "signup");
  document.getElementById("signup-extra").style.display = tab === "signup" ? "flex" : "none";
  document.getElementById("auth-btn").textContent = tab === "signin" ? "Sign In" : "Create Account";
  document.getElementById("auth-error").textContent = "";
};

window.handleAuth = async function() {
  const email = document.getElementById("auth-email").value.trim();
  const pass  = document.getElementById("auth-password").value;
  const errEl = document.getElementById("auth-error");
  errEl.textContent = "";
  if (!email || !pass) { errEl.textContent = "Email and password are required."; return; }
  try {
    if (currentTab === "signin") {
      await signInWithEmailAndPassword(auth, email, pass);
    } else {
      const name = document.getElementById("auth-name").value.trim();
      const age  = parseInt(document.getElementById("auth-age").value, 10);
      const gender = document.getElementById("auth-gender").value;
      const bio  = document.getElementById("auth-bio").value.trim();
      const photo = document.getElementById("auth-photo").value.trim();
      if (!name || !age || !gender || !bio) { errEl.textContent = "Please fill in all profile fields."; return; }
      if (age < 18) { errEl.textContent = "You must be 18+ to join."; return; }
      const cred = await createUserWithEmailAndPassword(auth, email, pass);
      const uid  = cred.user.uid;
      const profile = { uid, email, name, age, gender, bio, photoUrl: photo || avatarFallback(uid), createdAt: Date.now() };
      myProfile = profile;
      await setDoc(doc(db, "users", uid), profile);
    }
  } catch (e) {
    errEl.textContent = e.message.replace("Firebase: ","").replace(/\(.*\)/,"").trim();
  }
};

window.handleSignOut = async function() { await signOut(auth); toast("See you soon! 👋"); };

function initSocket() {
  if (socket) return;
  socket = io(BACKEND);
  socket.on("connect", () => { socket.emit("register", me.uid); });
  socket.on("nearby-users", (ids) => { window._lastLiveNearbyIds = ids; });
  socket.on("match-found", async ({ matchedUserId, chatId }) => {
    await setDoc(doc(db, "matches", chatId), { users: [me.uid, matchedUserId].sort(), createdAt: serverTimestamp() }, { merge: true });
    const snap = await getDoc(doc(db, "users", matchedUserId));
    const name = snap.exists() ? snap.data().name : "Someone";
    document.getElementById("matchSubtitle").textContent = `You and ${name} both want to be friends! Start chatting 💬`;
    document.getElementById("matchChatBtn").onclick = () => { closeMatchOverlay(); openChat(chatId, matchedUserId); };
    document.getElementById("matchOverlay").classList.add("show");
    document.getElementById("matches-notif").classList.add("show");
    loadMatches();
  });
  socket.on("like-sent", () => { toast("👋 Friend request sent!"); });
  socket.on("server-error", ({ message }) => { toast("⚠️ " + message, 4000); });
}

window.closeMatchOverlay = () => document.getElementById("matchOverlay").classList.remove("show");

async function loadAllProfiles() {
  const stack = document.getElementById("discover-stack");
  if (!stack) return;

  // Create loader dynamically — can't grab it before clearing innerHTML
  stack.innerHTML = "";
  const loader = document.createElement("div");
  loader.style.cssText = "position:absolute;inset:0;display:flex;align-items:center;justify-content:center;pointer-events:none;text-align:center;color:var(--text-lt);font-size:14px;font-weight:700;z-index:99;";
  loader.textContent = "Finding people nearby… 🌿";
  stack.appendChild(loader);

  try {
    const snap = await getDocs(collection(db, "users"));
    allProfiles = [];
    snap.forEach(d => { if (d.id !== me.uid) allProfiles.push(d.data()); });
    renderProfileGrid(allProfiles, "discover-stack");
    updateDiscoverCount();
  } catch (e) {
    stack.innerHTML = `<div style="text-align:center;padding:24px;color:var(--text-md);font-weight:700;">Error: ${esc(e.message)}</div>`;
  }
}

window.filterProfiles = function() {
  const q = document.getElementById("search-input").value.toLowerCase();
  const filtered = allProfiles.filter(p => p.name.toLowerCase().includes(q) || p.bio.toLowerCase().includes(q));
  renderProfileGrid(filtered, "discover-stack");
  updateDiscoverCount();
};

function renderProfileGrid(profiles, gridId) {
  const grid = document.getElementById(gridId);
  grid.innerHTML = "";
  if (!profiles.length) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><div class="icon">🌾</div><h3>No one here yet</h3><p>Try a different search or check back soon!</p></div>`;
    return;
  }
  profiles.forEach(p => grid.appendChild(makeProfileCard(p)));
}

function makeProfileCard(p, isOnline) {
  const div = document.createElement("div");
  div.className = "profile-card";
  let statusBadge = "";
  if (isOnline === true) {
    statusBadge = `<div style="position:absolute;top:9px;right:9px;background:rgba(255,255,255,.92);backdrop-filter:blur(4px);border-radius:20px;padding:3px 9px;font-size:10px;font-weight:800;color:#3AAB7A;display:flex;align-items:center;gap:4px;box-shadow:0 2px 6px rgba(0,0,0,.1);"><span style="width:6px;height:6px;border-radius:50%;background:#3AAB7A;display:inline-block;"></span>Online</div>`;
  } else if (isOnline === false) {
    let t = "Recently";
    if (p.lastSeen) { const m = Math.round((Date.now()-p.lastSeen)/60000); t = m<1?"Just now":m<60?`${m}m ago`:m<1440?`${Math.round(m/60)}h ago`:`${Math.round(m/1440)}d ago`; }
    statusBadge = `<div style="position:absolute;top:9px;right:9px;background:rgba(255,255,255,.9);backdrop-filter:blur(4px);border-radius:20px;padding:3px 9px;font-size:10px;font-weight:800;color:var(--text-lt);box-shadow:0 2px 6px rgba(0,0,0,.1);">🕐 ${t}</div>`;
  }
  const distBadge = p._distKm != null ? `<div style="position:absolute;bottom:9px;left:9px;background:rgba(255,255,255,.9);backdrop-filter:blur(4px);border-radius:20px;padding:3px 9px;font-size:10px;font-weight:800;color:var(--coral);box-shadow:0 2px 6px rgba(0,0,0,.1);">📍 ${p._distKm.toFixed(1)} km</div>` : "";

  const photoCandidates = [];
  const addPhoto = (value) => {
    if (typeof value === "string" && value.trim()) {
      const cleaned = value.trim();
      if (!photoCandidates.includes(cleaned)) photoCandidates.push(cleaned);
    } else if (Array.isArray(value)) {
      value.filter(Boolean).forEach(addPhoto);
    }
  };
  addPhoto(p.photos);
  addPhoto(p.photoUrls);
  addPhoto(p.images);
  addPhoto(p.gallery);
  addPhoto(p.photoUrl);
  if (!photoCandidates.length) photoCandidates.push(avatarFallback(p.uid));

  const photos = photoCandidates.slice(0, 3);
  const mainPhoto = photos[0];
  const extraPhotos = photos.slice(1);
  const galleryMarkup = photos.length > 1
    ? `
      <div class="profile-photo-collage">
        <img class="profile-photo-main" src="${esc(mainPhoto)}" alt="${esc(p.name)}" onerror="this.src='${avatarFallback(p.uid)}'" />
        <div class="profile-photo-thumbs">
          ${extraPhotos.map((photo, idx) => `
            <img class="profile-photo-thumb thumb-${idx + 2}" src="${esc(photo)}" alt="${esc(p.name)} photo ${idx + 2}" onerror="this.src='${avatarFallback(p.uid)}'" />
          `).join("")}
        </div>
      </div>`
    : `<img class="profile-photo-main" src="${esc(mainPhoto)}" alt="${esc(p.name)}" onerror="this.src='${avatarFallback(p.uid)}'" />`;

  div.innerHTML = `
    <div style="position:relative;">
      ${galleryMarkup}
      ${statusBadge}${distBadge}
    </div>
    <div class="profile-card-body">
      <div style="font-weight:900;font-size:16px;color:var(--text-dk);margin-bottom:2px;">${esc(p.name)}<span style="color:var(--text-lt);font-weight:600;font-size:14px;">, ${p.age}</span></div>
      <p style="font-size:12px;color:var(--text-md);font-weight:600;margin-bottom:11px;overflow:hidden;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;line-height:1.5;">${esc(p.bio)}</p>
      <button class="profile-card-action" onclick="likeUser('${esc(p.uid)}')">👋 Add</button>
    </div>`;
  return div;
}

function updateDiscoverCount() {
  const stack = document.getElementById('discover-stack');
  const countEl = document.getElementById('discover-count');
  const visibleCards = stack ? stack.querySelectorAll('.profile-card').length : 0;
  if (countEl) countEl.textContent = `${visibleCards} people around you`;
}

const IS_NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform());
document.addEventListener("DOMContentLoaded", () => {
  const h = document.getElementById("web-hint");
  if (h && !IS_NATIVE) h.style.display = "block";
});
let _bgWatcherId = null;

window.startNearby = async function() {
  const status = document.getElementById("nearby-status");
  document.getElementById("nearby-grid").innerHTML = "";
  window._lastLiveNearbyIds = [];
  const pr = document.getElementById("ping-ring");
  pr.style.display = "block"; setTimeout(() => { pr.style.display = "none"; }, 3200);
  const rs = document.getElementById("radar-sweep");
  if (rs) { rs.classList.add("active"); setTimeout(() => rs.classList.remove("active"), 3200); }
  IS_NATIVE ? await _startBackgroundLocation(status) : await _startBrowserLocationMerged(status);
};

async function _startBrowserLocationMerged(status) {
  status.textContent = "📡 Getting your location…";
  if (!navigator.geolocation) { status.textContent = "❌ Geolocation not supported."; return; }
  navigator.geolocation.getCurrentPosition(async (pos) => {
    const { latitude: lat, longitude: lng } = pos.coords;
    status.textContent = "🔍 Scanning for friends within 5 km…";
    socket.emit("send-location", { userId: me.uid, lat, lng });
    await saveLastLocation(lat, lng);
    const offlineProfiles = await getNearbyFromFirestore(lat, lng, 5);
    await new Promise(r => setTimeout(r, 800));
    const liveIds = window._lastLiveNearbyIds || [];
    await renderNearbyGrid(liveIds, "nearby-grid", offlineProfiles);
    const liveCount = liveIds.length, offlineCount = offlineProfiles.filter(p => !liveIds.includes(p.uid)).length, total = liveCount + offlineCount;
    status.textContent = total === 0 ? "No friends found within 5 km right now 🌿" :
      `✨ ${total} friend${total>1?"s":""} nearby` + (liveCount ? `  ·  🟢 ${liveCount} online` : "") + (offlineCount ? `  ·  🕐 ${offlineCount} recently here` : "");
  }, () => { status.textContent = "❌ Location denied. Please allow access and try again."; }, { enableHighAccuracy: true, timeout: 10000 });
}

window.stopNearby = async function() {
  if (!_bgWatcherId) return;
  const { BackgroundGeolocation } = window.Capacitor.Plugins;
  await BackgroundGeolocation.removeWatcher({ id: _bgWatcherId });
  _bgWatcherId = null;
  document.getElementById("nearby-status").textContent = "Stopped location tracking.";
  document.getElementById("scan-btn").style.display = "block";
  document.getElementById("stop-btn").style.display = "none";
};

async function _startBackgroundLocation(status) {
  try {
    status.textContent = "📡 Starting background location…";
    const { BackgroundGeolocation } = window.Capacitor.Plugins;
    if (_bgWatcherId) { await BackgroundGeolocation.removeWatcher({ id: _bgWatcherId }); _bgWatcherId = null; }
    _bgWatcherId = await BackgroundGeolocation.addWatcher(
      { backgroundMessage: "Near Me is finding friends around you", backgroundTitle: "Near Me", requestPermissions: true, stale: false, distanceFilter: 50 },
      async (location, error) => {
        if (error) { status.textContent = error.code === "NOT_AUTHORIZED" ? "❌ Location permission denied." : "⚠️ " + error.message; return; }
        const { latitude: lat, longitude: lng } = location;
        socket.emit("send-location", { userId: me.uid, lat, lng });
        await saveLastLocation(lat, lng);
        const liveIds = window._lastLiveNearbyIds || [];
        const offlineProfiles = await getNearbyFromFirestore(lat, lng, 5);
        await renderNearbyGrid(liveIds, "nearby-grid", offlineProfiles);
        const offlineCount = offlineProfiles.filter(p => !liveIds.includes(p.uid)).length;
        const total = liveIds.length + offlineCount;
        const t = new Date().toLocaleTimeString([], { hour:"2-digit", minute:"2-digit" });
        status.textContent = `📍 ${total} nearby · ${liveIds.length} 🟢 · ${offlineCount} 🕐 · ${t}`;
      }
    );
    status.textContent = "✅ Background tracking active";
    document.getElementById("scan-btn").style.display = "none";
    document.getElementById("stop-btn").style.display = "block";
  } catch (e) { document.getElementById("nearby-status").textContent = "❌ " + e.message; }
}

async function renderNearbyGrid(liveIds, gridId, offlineProfiles = []) {
  const grid = document.getElementById(gridId);
  grid.innerHTML = "";
  const seen = new Set();
  for (const uid of liveIds) {
    if (seen.has(uid)) continue; seen.add(uid);
    try { const snap = await getDoc(doc(db, "users", uid)); if (snap.exists()) grid.appendChild(makeProfileCard(snap.data(), true)); } catch (_) {}
  }
  for (const p of offlineProfiles) {
    if (seen.has(p.uid)) continue; seen.add(p.uid);
    grid.appendChild(makeProfileCard(p, false));
  }
  if (seen.size === 0) {
    grid.innerHTML = `<div class="empty-state" style="grid-column:1/-1;"><div class="icon">🌻</div><h3>No one nearby yet</h3><p>Try again soon — people come and go!</p></div>`;
  }
}

window.likeUser = function(targetUid) {
  if (!socket?.connected) { toast("⚠️ Not connected to server"); return; }
  socket.emit("like-user", { userId: me.uid, targetUserId: targetUid });
};

async function loadMatches() {
  const list = document.getElementById("matches-list");
  list.innerHTML = `<p style="text-align:center;color:var(--text-lt);padding:40px 0;font-size:14px;font-weight:700;">Loading your friends…</p>`;
  try {
    const q = query(collection(db, "matches"), where("users", "array-contains", me.uid));
    const snap = await getDocs(q);
    if (snap.empty) {
      list.innerHTML = `<div class="empty-state"><div class="icon">🤗</div><h3>No friends yet</h3><p>Head back to discover and send someone a friend request!</p></div>`;
      return;
    }
    document.getElementById("matches-notif").classList.remove("show");
    list.innerHTML = "";
    for (const d of snap.docs) {
      const { users } = d.data(), chatId = d.id;
      const otherUid = users.find(u => u !== me.uid);
      const usnap = await getDoc(doc(db, "users", otherUid));
      if (!usnap.exists()) continue;
      const p = usnap.data();
      const item = document.createElement("div");
      item.className = "match-item";
      item.onclick = () => openChat(chatId, otherUid);
      item.innerHTML = `
        <img src="${esc(p.photoUrl)}" width="52" height="52" style="border-radius:50%;object-fit:cover;background:var(--cream-2);flex-shrink:0;border:3px solid var(--coral-2);box-shadow:0 2px 8px rgba(232,115,90,.2);" onerror="this.src='${avatarFallback(otherUid)}'" />
        <div style="flex:1;min-width:0;">
          <div style="font-weight:900;font-size:15px;color:var(--text-dk);">${esc(p.name)}</div>
          <div style="font-size:12px;color:var(--text-md);font-weight:600;overflow:hidden;white-space:nowrap;text-overflow:ellipsis;margin-top:2px;">${esc(p.bio)}</div>
        </div>
        <div style="flex-shrink:0;width:38px;height:38px;border-radius:50%;background:transparent;display:flex;align-items:center;justify-content:center;font-size:16px;box-shadow:none;">💬</div>`;
      list.appendChild(item);
    }
  } catch (e) { list.innerHTML = `<p style="color:#DC6868;text-align:center;font-weight:700;">${esc(e.message)}</p>`; }
}

async function openChat(chatId, otherUid) {
  activeChatId = chatId;
  prevView = document.querySelector(".view.active")?.id?.replace("view-","") || "matches";
  const snap = await getDoc(doc(db, "users", otherUid));
  const p = snap.exists() ? snap.data() : { name: "Friend", photoUrl: "" };
  document.getElementById("chat-name").textContent = p.name;
  const av = document.getElementById("chat-avatar");
  av.src = p.photoUrl || avatarFallback(otherUid);
  av.onerror = () => { av.src = avatarFallback(otherUid); };
  _showView("chat");
  socket?.emit("join-chat", chatId);
  if (chatUnsub) { chatUnsub(); chatUnsub = null; }
  socket?.off("new-message");
  const msgBox = document.getElementById("chat-messages");
  msgBox.innerHTML = "";
  chatUnsub = onSnapshot(
    query(collection(db, "chats", chatId, "messages"), orderBy("ts")),
    (snap) => {
      msgBox.innerHTML = "";
      snap.forEach(d => {
        const m = d.data(), own = m.senderId === me.uid;
        const row = document.createElement("div");
        row.style.cssText = `display:flex;flex-direction:column;align-items:${own?"flex-end":"flex-start"};`;
        row.innerHTML = `<div class="${own?"bubble-me":"bubble-them"}">${esc(m.text)}</div><div class="ts">${fmtTime(m.ts)}</div>`;
        msgBox.appendChild(row);
      });
      msgBox.scrollTop = msgBox.scrollHeight;
    }
  );
}

window.sendMessage = async function() {
  const input = document.getElementById("chat-input");
  const text  = input.value.trim();
  if (!text || !activeChatId) return;
  input.value = "";
  const msg = { senderId: me.uid, senderName: myProfile.name, text, ts: serverTimestamp() };
  await addDoc(collection(db, "chats", activeChatId, "messages"), msg);
  socket?.emit("send-message", { chatId: activeChatId, message: { ...msg, ts: new Date().toISOString() } });
};