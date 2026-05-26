const crypto = require("node:crypto");
const fs = require("node:fs");
const http = require("node:http");
const path = require("node:path");

const PORT = Number(process.env.PORT || 3000);
const ROOT = __dirname;
const DATA_DIR = path.join(ROOT, "data");
const DB_FILE = path.join(DATA_DIR, "db.json");
const PUBLIC_FILES = new Set(["/", "/index.html"]);
const ONLINE_WINDOW_MS = 45_000;

const defaultBots = [
  { id: "bot-fran", name: "Fran", avatar: "F", provider: "bot", email: "fran@bot.local", level: 16, wins: 21, losses: 9, score: 1480, achievements: 14 },
  { id: "bot-nico", name: "Nico", avatar: "N", provider: "bot", email: "nico@bot.local", level: 22, wins: 31, losses: 12, score: 2080, achievements: 21 },
  { id: "bot-valen", name: "Valen", avatar: "V", provider: "bot", email: "valen@bot.local", level: 12, wins: 12, losses: 14, score: 910, achievements: 8 },
  { id: "bot-agos", name: "Agos", avatar: "A", provider: "bot", email: "agos@bot.local", level: 27, wins: 42, losses: 10, score: 2740, achievements: 29 },
  { id: "bot-tomi", name: "Tomi", avatar: "T", provider: "bot", email: "tomi@bot.local", level: 15, wins: 19, losses: 18, score: 1320, achievements: 12 },
  { id: "bot-luna", name: "Luna", avatar: "L", provider: "bot", email: "luna@bot.local", level: 19, wins: 26, losses: 11, score: 1790, achievements: 18 }
];

const defaultMessages = [
  { id: uid(), from: "bot-fran", to: null, text: "Sale un Memory rapido?", createdAt: Date.now() - 7_200_000 },
  { id: uid(), from: "bot-agos", to: null, text: "El modo secreto quedo muy lindo.", createdAt: Date.now() - 4_800_000 },
  { id: uid(), from: "bot-luna", to: null, text: "Te quiero ver en una sala de 2.", createdAt: Date.now() - 2_100_000 }
];

function uid() {
  return crypto.randomBytes(12).toString("hex");
}

function ensureDb() {
  if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DB_FILE)) {
    const demo = createUser({
      email: "gamer@demo.com",
      password: "1234",
      name: "GamerPro123",
      avatar: "G",
      level: 18,
      wins: 18,
      losses: 11,
      score: 1560,
      achievements: 17
    });
    writeDb({
      users: [demo, ...defaultBots],
      sessions: {},
      messages: defaultMessages
    });
  }
}

function readDb() {
  ensureDb();
  return JSON.parse(fs.readFileSync(DB_FILE, "utf8"));
}

function writeDb(db) {
  fs.writeFileSync(DB_FILE, JSON.stringify(db, null, 2));
}

function hashPassword(password, salt = crypto.randomBytes(16).toString("hex")) {
  const hash = crypto.pbkdf2Sync(String(password), salt, 120_000, 32, "sha256").toString("hex");
  return { salt, hash };
}

function verifyPassword(password, user) {
  if (!user.passwordHash || !user.passwordSalt) return false;
  const { hash } = hashPassword(password, user.passwordSalt);
  return crypto.timingSafeEqual(Buffer.from(hash), Buffer.from(user.passwordHash));
}

function createUser({ email, password, name, avatar, provider = "email", level = 1, wins = 0, losses = 0, score = 0, achievements = 0 }) {
  const id = `${provider}-${uid()}`;
  const pass = password ? hashPassword(password) : {};
  return {
    id,
    email: String(email).toLowerCase(),
    name,
    avatar: avatar || name.slice(0, 1).toUpperCase(),
    provider,
    passwordHash: pass.hash || null,
    passwordSalt: pass.salt || null,
    level,
    wins,
    losses,
    score,
    achievements,
    lastSeen: 0,
    createdAt: Date.now()
  };
}

function publicUser(user) {
  return {
    id: user.id,
    email: user.email,
    name: user.name,
    avatar: user.avatar,
    provider: user.provider,
    level: user.level,
    wins: user.wins,
    losses: user.losses,
    score: user.score,
    achievements: user.achievements,
    online: user.provider === "bot" ? botOnline(user.id) : Date.now() - (user.lastSeen || 0) < ONLINE_WINDOW_MS
  };
}

function botOnline(id) {
  return !["bot-valen", "bot-tomi"].includes(id);
}

function parseCookies(req) {
  return Object.fromEntries((req.headers.cookie || "").split(";").filter(Boolean).map(cookie => {
    const [key, ...value] = cookie.trim().split("=");
    return [key, decodeURIComponent(value.join("="))];
  }));
}

function getSession(req, db) {
  const sid = parseCookies(req).sid;
  if (!sid || !db.sessions[sid]) return null;
  const session = db.sessions[sid];
  const user = db.users.find(item => item.id === session.userId);
  if (!user) return null;
  session.lastSeen = Date.now();
  user.lastSeen = Date.now();
  return { sid, session, user };
}

function setSession(res, db, user) {
  const sid = uid();
  db.sessions[sid] = { userId: user.id, createdAt: Date.now(), lastSeen: Date.now() };
  user.lastSeen = Date.now();
  res.setHeader("Set-Cookie", `sid=${sid}; HttpOnly; SameSite=Lax; Path=/; Max-Age=2592000`);
}

function clearSession(req, res, db) {
  const sid = parseCookies(req).sid;
  if (sid) delete db.sessions[sid];
  res.setHeader("Set-Cookie", "sid=; HttpOnly; SameSite=Lax; Path=/; Max-Age=0");
}

function sendJson(res, status, payload) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sendError(res, status, message) {
  sendJson(res, status, { error: message });
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let body = "";
    req.on("data", chunk => {
      body += chunk;
      if (body.length > 1_000_000) req.destroy();
    });
    req.on("end", () => {
      try {
        resolve(body ? JSON.parse(body) : {});
      } catch (error) {
        reject(error);
      }
    });
  });
}

function serveStatic(req, res) {
  const urlPath = new URL(req.url, `http://${req.headers.host}`).pathname;
  const filePath = PUBLIC_FILES.has(urlPath) ? path.join(ROOT, "index.html") : path.join(ROOT, urlPath);
  if (!filePath.startsWith(ROOT) || !fs.existsSync(filePath) || fs.statSync(filePath).isDirectory()) {
    res.writeHead(404);
    res.end("Not found");
    return;
  }
  const ext = path.extname(filePath);
  const types = { ".html": "text/html; charset=utf-8", ".css": "text/css", ".js": "text/javascript", ".json": "application/json" };
  res.writeHead(200, { "Content-Type": types[ext] || "application/octet-stream" });
  fs.createReadStream(filePath).pipe(res);
}

async function handleApi(req, res) {
  const db = readDb();
  const url = new URL(req.url, `http://${req.headers.host}`);
  const route = `${req.method} ${url.pathname}`;

  try {
    if (route === "GET /api/session") {
      const session = getSession(req, db);
      writeDb(db);
      return sendJson(res, 200, { user: session ? publicUser(session.user) : null });
    }

    if (route === "POST /api/auth/register") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const name = String(body.name || "").trim();
      if (!email.includes("@")) return sendError(res, 400, "Pone un Gmail/email valido.");
      if (password.length < 4) return sendError(res, 400, "La contraseña necesita al menos 4 caracteres.");
      if (name.length < 3) return sendError(res, 400, "El nombre necesita al menos 3 letras.");
      if (db.users.some(user => user.email === email)) return sendError(res, 409, "Ese email ya tiene cuenta.");
      const user = createUser({ email, password, name });
      db.users.push(user);
      setSession(res, db, user);
      writeDb(db);
      return sendJson(res, 201, { user: publicUser(user) });
    }

    if (route === "POST /api/auth/login") {
      const body = await readBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = db.users.find(item => item.email === email && item.provider === "email");
      if (!user || !verifyPassword(password, user)) return sendError(res, 401, "Email o contraseña incorrectos.");
      setSession(res, db, user);
      writeDb(db);
      return sendJson(res, 200, { user: publicUser(user) });
    }

    if (route === "POST /api/auth/provider") {
      const body = await readBody(req);
      const provider = ["google", "discord"].includes(body.provider) ? body.provider : null;
      if (!provider) return sendError(res, 400, "Proveedor no soportado.");
      const email = `${provider}.player@demo.local`;
      let user = db.users.find(item => item.email === email && item.provider === provider);
      if (!user) {
        user = createUser({
          email,
          provider,
          name: provider === "google" ? "Google Player" : "Discord Player",
          avatar: provider === "google" ? "G" : "D",
          level: 5,
          wins: 3,
          losses: 1,
          score: 420,
          achievements: 3
        });
        db.users.push(user);
      }
      setSession(res, db, user);
      writeDb(db);
      return sendJson(res, 200, {
        user: publicUser(user),
        note: "Demo local: el boton crea una cuenta de proveedor. Para OAuth real hacen falta credenciales de Google/Discord."
      });
    }

    if (route === "POST /api/auth/logout") {
      clearSession(req, res, db);
      writeDb(db);
      return sendJson(res, 200, { ok: true });
    }

    const session = getSession(req, db);
    if (!session) return sendError(res, 401, "Necesitas iniciar sesion.");

    if (route === "POST /api/heartbeat") {
      writeDb(db);
      return sendJson(res, 200, { ok: true });
    }

    if (route === "GET /api/players") {
      const players = db.users.filter(user => user.id !== session.user.id).map(publicUser);
      writeDb(db);
      return sendJson(res, 200, { me: publicUser(session.user), players });
    }

    if (route === "GET /api/messages") {
      const friendId = url.searchParams.get("friendId");
      const messages = db.messages
        .filter(message => {
          const botIntro = message.to === null && message.from === friendId;
          const direct = [message.from, message.to].includes(session.user.id) && [message.from, message.to].includes(friendId);
          return botIntro || direct;
        })
        .sort((a, b) => a.createdAt - b.createdAt)
        .slice(-80);
      writeDb(db);
      return sendJson(res, 200, { messages });
    }

    if (route === "POST /api/messages") {
      const body = await readBody(req);
      const to = String(body.to || "");
      const text = String(body.text || "").trim().slice(0, 300);
      if (!db.users.some(user => user.id === to)) return sendError(res, 404, "No encontre ese amigo.");
      if (!text) return sendError(res, 400, "El mensaje esta vacio.");
      const message = { id: uid(), from: session.user.id, to, text, createdAt: Date.now() };
      db.messages.push(message);
      writeDb(db);
      return sendJson(res, 201, { message });
    }

    if (route === "POST /api/score") {
      const body = await readBody(req);
      session.user.wins += Number(body.wins || 0);
      session.user.losses += Number(body.losses || 0);
      session.user.score += Number(body.score || 0);
      session.user.achievements = Math.max(session.user.achievements, Math.floor(session.user.wins / 2));
      writeDb(db);
      return sendJson(res, 200, { user: publicUser(session.user) });
    }

    return sendError(res, 404, "Ruta API no encontrada.");
  } catch (error) {
    console.error(error);
    return sendError(res, 500, "Error del servidor.");
  }
}

const server = http.createServer((req, res) => {
  if (req.url.startsWith("/api/")) {
    handleApi(req, res);
    return;
  }
  serveStatic(req, res);
});

server.listen(PORT, "127.0.0.1", () => {
  ensureDb();
  console.log(`Juegos de a dos xd listo en http://127.0.0.1:${PORT}`);
});
