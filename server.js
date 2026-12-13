require("dotenv").config();
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const express = require("express");
const http = require("http");
const session = require("express-session");
const SQLiteStore = require("connect-sqlite3")(session);
const Database = require("better-sqlite3");
const bcrypt = require("bcryptjs");
const helmet = require("helmet");
const cookieParser = require("cookie-parser");
const rateLimit = require("express-rate-limit");
const multer = require("multer");
const { Server } = require("socket.io");

const app = express();
const server = http.createServer(app);
const io = new Server(server, { cors: { origin: false } });
const PORT = process.env.PORT || 3000;
const ROOT = __dirname;
const dataDir = path.dirname(process.env.DB_PATH || "./data/minevia.sqlite");
const uploadDir = process.env.UPLOAD_DIR || path.join(ROOT, "uploads");
fs.mkdirSync(dataDir, { recursive: true });
fs.mkdirSync(uploadDir, { recursive: true });
const db = new Database(process.env.DB_PATH || "./data/minevia.sqlite");
db.pragma("journal_mode = WAL");
db.pragma("foreign_keys = ON");

const MODES = ["Fireball Fight", "Bedfight", "Side Rush", "Cross Map", "Block Fight"];
const TIERS = [
  { name: "F", points: 1 }, { name: "D-", points: 5 }, { name: "D+", points: 10 },
  { name: "C-", points: 15 }, { name: "C+", points: 20 }, { name: "B-", points: 25 },
  { name: "B+", points: 30 }, { name: "A-", points: 35 }, { name: "A+", points: 40 },
  { name: "S-", points: 45 }, { name: "S+", points: 50 }
];
const TIER_NAMES = TIERS.map(t => t.name);
const PERMS = ["view_queue", "accept_tests", "complete_tests", "view_tickets", "close_tickets", "moderate_chat", "mute_users", "ban_users", "manage_roles", "post_announcements", "view_moderation"];
const sessionSecret = process.env.SESSION_SECRET;
if (!sessionSecret || sessionSecret.length < 24) {
  console.warn("WARNING: Set SESSION_SECRET to a random value of at least 24 characters.");
}
db.exec(`
CREATE TABLE IF NOT EXISTS users (
 id INTEGER PRIMARY KEY AUTOINCREMENT, ign TEXT NOT NULL COLLATE NOCASE UNIQUE,
 username TEXT NOT NULL COLLATE NOCASE UNIQUE, password_hash TEXT NOT NULL,
 region TEXT NOT NULL, role TEXT NOT NULL DEFAULT 'player',
 tester_modes TEXT NOT NULL DEFAULT '[]', custom_role_id INTEGER,
 device_hash TEXT UNIQUE, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 first_test_at TEXT, last_test_at TEXT, banned INTEGER NOT NULL DEFAULT 0,
 muted_until TEXT, ban_reason TEXT
);
CREATE TABLE IF NOT EXISTS queue_entries (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 mode TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 UNIQUE(user_id, mode)
);
CREATE TABLE IF NOT EXISTS tests (
 id INTEGER PRIMARY KEY AUTOINCREMENT, player_id INTEGER NOT NULL REFERENCES users(id),
 tester_id INTEGER NOT NULL REFERENCES users(id), mode TEXT NOT NULL, tier TEXT NOT NULL,
 points INTEGER NOT NULL, remarks TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS tickets (
 id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL REFERENCES users(id),
 category TEXT NOT NULL, subject TEXT NOT NULL, body TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 closed_at TEXT, assigned_to INTEGER
);
CREATE TABLE IF NOT EXISTS messages (
 id INTEGER PRIMARY KEY AUTOINCREMENT, room TEXT NOT NULL, user_id INTEGER NOT NULL REFERENCES users(id),
 body TEXT NOT NULL, image_url TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS announcements (
 id INTEGER PRIMARY KEY AUTOINCREMENT, owner_id INTEGER NOT NULL REFERENCES users(id),
 title TEXT NOT NULL, body TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS custom_roles (
 id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, tag TEXT NOT NULL,
 permissions TEXT NOT NULL DEFAULT '[]', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
CREATE TABLE IF NOT EXISTS test_rooms (
 id INTEGER PRIMARY KEY AUTOINCREMENT, player_id INTEGER NOT NULL, tester_id INTEGER NOT NULL,
 mode TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'open', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
 closed_at TEXT
);
CREATE TABLE IF NOT EXISTS audit_log (
 id INTEGER PRIMARY KEY AUTOINCREMENT, actor_id INTEGER, action TEXT NOT NULL, target_id INTEGER,
 details TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);
`);

const stmt = (sql) => db.prepare(sql);
const now = () => new Date();
const iso = d => d.toISOString();
const safeUser = u => u && ({
 id: u.id, ign: u.ign, username: u.username, region: u.region, role: u.role,
 testerModes: JSON.parse(u.tester_modes || "[]"), createdAt: u.created_at,
 firstTestAt: u.first_test_at, lastTestAt: u.last_test_at, mutedUntil: u.muted_until,
 customRoleId: u.custom_role_id
});
const getUser = id => stmt("SELECT * FROM users WHERE id=?").get(id);
const isOwner = u => u && u.role === "owner";
const isStaff = u => u && ["owner", "moderator", "tester"].includes(u.role);
const hasPerm = (u, p) => {
  if (!u) return false;
  if (u.role === "owner") return true;
  if (u.role === "moderator") return ["view_queue","accept_tests","complete_tests","view_tickets","close_tickets","moderate_chat","mute_users","ban_users","view_moderation"].includes(p);
  if (u.role === "tester") return ["view_queue","accept_tests","complete_tests"].includes(p);
  if (u.custom_role_id) {
    const r = stmt("SELECT permissions FROM custom_roles WHERE id=?").get(u.custom_role_id);
    return !!r && JSON.parse(r.permissions).includes(p) && !["manage_roles","post_announcements","view_moderation"].includes(p);
  }
  return false;
};
const audit = (actor, action, target, details="") =>
  stmt("INSERT INTO audit_log(actor_id,action,target_id,details) VALUES(?,?,?,?)").run(actor?.id || null, action, target || null, details);

function effectiveTier(test) {
  if (!test) return null;
  const age = now() - new Date(test.created_at + "Z");
  const decaySteps = Math.floor(age / (20 * 24 * 60 * 60 * 1000));
  const index = Math.max(0, TIER_NAMES.indexOf(test.tier) - decaySteps);
  return TIERS[index];
}
function latestModeTest(playerId, mode) {
  return stmt("SELECT * FROM tests WHERE player_id=? AND mode=? ORDER BY id DESC LIMIT 1").get(playerId, mode);
}
function cooldownUntil(user) {
  if (!user.last_test_at) return null;
  return new Date(new Date(user.last_test_at + "Z").getTime() + 20*86400000);
}
function cooldownActive(user) {
  const until = cooldownUntil(user);
  return !!until && until > now();
}
function runMonthlyTesterAudit() {
  // Evaluate the last fully completed calendar month, never the still-in-progress month.
  const previousMonth = new Date();
  previousMonth.setUTCDate(1);
  previousMonth.setUTCMonth(previousMonth.getUTCMonth() - 1);
  const month = previousMonth.toISOString().slice(0,7);
  const testers = stmt("SELECT * FROM users WHERE role='tester'").all();
  for (const t of testers) {
    const count = stmt("SELECT COUNT(*) n FROM tests WHERE tester_id=? AND substr(created_at,1,7)=?").get(t.id, month).n;
    if (count < 10) {
      stmt("UPDATE users SET role='player',tester_modes='[]' WHERE id=?").run(t.id);
      audit(null, "tester_auto_removed", t.id, `Completed ${count}/10 tests in ${month}`);
    }
  }
}
if (process.env.NODE_ENV === "production") {
  runMonthlyTesterAudit();
  setInterval(runMonthlyTesterAudit, 24 * 60 * 60 * 1000).unref();
}
function bootstrapOwner() {
  const ownerName = (process.env.OWNER_USERNAME || "mineviaowner").trim();
  const ownerPass = process.env.OWNER_PASSWORD;
  if (!ownerPass || ownerPass.length < 16) {
    console.warn("OWNER_PASSWORD is missing or shorter than 16 characters. Set it in the environment before first owner login.");
    return;
  }
  if (stmt("SELECT id FROM users WHERE role='owner' LIMIT 1").get()) return;
  const hash = bcrypt.hashSync(ownerPass, 12);
  stmt("INSERT INTO users(ign,username,password_hash,region,role) VALUES(?,?,?,?, 'owner')")
    .run("MineviaOwner", ownerName, hash, "AS");
  console.log(`Minevia owner bootstrapped: ${ownerName}`);
}
bootstrapOwner();

const sessionMiddleware = session({
  store: new SQLiteStore({ db: "sessions.sqlite", dir: dataDir }),
  secret: sessionSecret || "development-only-change-this-session-secret",
  resave: false, saveUninitialized: false,
  cookie: { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 7*86400000 }
});
app.use(helmet({ contentSecurityPolicy: false }));
app.use(express.json({ limit: "1mb" }));
app.use(cookieParser());
app.use(sessionMiddleware);
app.use(express.static(path.join(ROOT, "public")));
io.engine.use(sessionMiddleware);

const authLimiter = rateLimit({ windowMs: 15*60*1000, limit: 12, standardHeaders: true, legacyHeaders: false });
const upload = multer({
  storage: multer.diskStorage({
    destination: (_, __, cb) => cb(null, uploadDir),
    filename: (_, file, cb) => cb(null, crypto.randomBytes(16).toString("hex") + path.extname(file.originalname).toLowerCase())
  }),
  limits: { fileSize: 5*1024*1024 },
  fileFilter: (_, file, cb) => cb(null, ["image/png","image/jpeg","image/webp","image/gif"].includes(file.mimetype))
});
app.use("/uploads", express.static(uploadDir, { maxAge: "7d" }));
const deviceSignature = raw => crypto.createHmac("sha256", sessionSecret || "dev-secret").update(raw).digest("hex");
function getDeviceHash(req, res) {
  let id = req.cookies.mv_device;
  if (!id || !/^[a-f0-9-]{36}$/.test(id)) {
    id = crypto.randomUUID();
    res.cookie("mv_device", id, { httpOnly: true, sameSite: "lax", secure: process.env.NODE_ENV === "production", maxAge: 365*86400000 });
  }
  return deviceSignature(id);
}
function requireAuth(req,res,next) {
  const u = req.session.userId ? getUser(req.session.userId) : null;
  if (!u || u.banned) return res.status(401).json({error:"Please sign in to continue."});
  req.user = u; next();
}
function requireOwner(req,res,next) {
  if (!isOwner(req.user)) return res.status(403).json({error:"Owner permission required."});
  next();
}
function requirePerm(permission) {
  return (req,res,next) => hasPerm(req.user, permission) ? next() : res.status(403).json({error:"You do not have permission for this action."});
}
function emitUpdate(event, data) { io.emit(event, data); }

app.get("/api/health", (_,res) => res.json({ok:true, app:"Minevia"}));
app.get("/api/config", (_,res) => res.json({modes:MODES, tiers:TIERS, cooldownDays:20}));
app.get("/api/me", (req,res) => {
  const u = req.session.userId ? getUser(req.session.userId) : null;
  res.json({user: u && !u.banned ? safeUser(u) : null});
});
app.post("/api/register", authLimiter, async (req,res) => {
  const {ign, password, region, mode} = req.body || {};
  if (!/^[A-Za-z0-9_]{3,16}$/.test(ign || "")) return res.status(400).json({error:"IGN must be 3–16 letters, numbers or underscores."});
  if (!password || password.length < 10) return res.status(400).json({error:"Password must be at least 10 characters."});
  if (!["AS","EU","NA"].includes(region)) return res.status(400).json({error:"Choose a valid region."});
  if (!MODES.includes(mode)) return res.status(400).json({error:"Choose a valid game mode."});
  const username = ign;
  const deviceHash = getDeviceHash(req,res);
  if (stmt("SELECT id FROM users WHERE device_hash=?").get(deviceHash)) return res.status(409).json({error:"An account has already been registered from this browser profile. Contact staff if this is a shared device."});
  if (stmt("SELECT id FROM users WHERE ign=? OR username=?").get(ign,username)) return res.status(409).json({error:"That IGN is already registered."});
  try {
    const hash = await bcrypt.hash(password, 12);
    const result = stmt("INSERT INTO users(ign,username,password_hash,region,device_hash) VALUES(?,?,?,?,?)").run(ign,username,hash,region,deviceHash);
    stmt("INSERT INTO queue_entries(user_id,mode) VALUES(?,?)").run(result.lastInsertRowid,mode);
    req.session.userId = result.lastInsertRowid;
    emitUpdate("queue:update", {mode});
    res.json({user:safeUser(getUser(result.lastInsertRowid)),message:"Account created and queue joined."});
  } catch(e) { res.status(500).json({error:"Could not create account. Please try again."}); }
});
app.post("/api/login", authLimiter, async (req,res) => {
  const {ign,password,mode} = req.body || {};
  const u = stmt("SELECT * FROM users WHERE username=? OR ign=?").get(ign || "",ign || "");
  if (!u || !(await bcrypt.compare(password || "",u.password_hash))) return res.status(401).json({error:"Incorrect IGN or password."});
  if (u.banned) return res.status(403).json({error:"This account is banned."});
  req.session.userId = u.id;
  if (mode && MODES.includes(mode) && u.role !== "owner" && !cooldownActive(u)) {
    stmt("INSERT OR IGNORE INTO queue_entries(user_id,mode) VALUES(?,?)").run(u.id,mode);
    emitUpdate("queue:update",{mode});
  }
  res.json({user:safeUser(u)});
});
app.post("/api/logout",requireAuth,(req,res)=>req.session.destroy(()=>res.json({ok:true})));

app.get("/api/queue",requireAuth,(req,res)=>{
  if (!hasPerm(req.user,"view_queue")) return res.status(403).json({error:"Queue is visible to testers and staff only."});
  const rows = stmt(`SELECT q.id,q.mode,q.created_at,u.id user_id,u.ign,u.region
    FROM queue_entries q JOIN users u ON u.id=q.user_id ORDER BY q.created_at`).all();
  res.json({queue:rows,onlineTesters:getOnlineTesters()});
});
function getOnlineTesters() {
  const onlineIds = [...(io.onlineUsers || new Set())];
  if (!onlineIds.length) return [];
  const placeholders = onlineIds.map(()=>"?").join(",");
  return db.prepare(`SELECT id,ign,region,role,tester_modes FROM users WHERE id IN (${placeholders}) AND role IN ('tester','owner','moderator')`).all(...onlineIds)
    .map(u=>({id:u.id,ign:u.ign,region:u.region,role:u.role,modes:JSON.parse(u.tester_modes||"[]")}));
}
app.get("/api/my-queues",requireAuth,(req,res)=>res.json({queue:stmt("SELECT mode,created_at FROM queue_entries WHERE user_id=?").all(req.user.id),cooldownUntil:cooldownUntil(req.user)}));
app.post("/api/queue/join",requireAuth,(req,res)=>{
  const {mode}=req.body||{};
  if(!MODES.includes(mode)) return res.status(400).json({error:"Invalid game mode."});
  if(req.user.role!=="owner" && cooldownActive(req.user)) return res.status(429).json({error:`Global cooldown active until ${cooldownUntil(req.user).toLocaleString()}.`});
  stmt("INSERT OR IGNORE INTO queue_entries(user_id,mode) VALUES(?,?)").run(req.user.id,mode);
  emitUpdate("queue:update",{mode}); res.json({ok:true});
});
app.post("/api/queue/leave",requireAuth,(req,res)=>{
  const {mode}=req.body||{};
  stmt("DELETE FROM queue_entries WHERE user_id=? AND mode=?").run(req.user.id,mode);
  emitUpdate("queue:update",{mode}); res.json({ok:true});
});
app.post("/api/tests/accept",requireAuth,requirePerm("accept_tests"),(req,res)=>{
  const {playerId,mode}=req.body||{};
  if(!MODES.includes(mode)) return res.status(400).json({error:"Invalid mode."});
  if(req.user.role==="tester" && !req.user.tester_modes.split('"').includes(mode)) return res.status(403).json({error:"You are not assigned to this mode."});
  const q=stmt("SELECT * FROM queue_entries WHERE user_id=? AND mode=?").get(playerId,mode);
  if(!q) return res.status(404).json({error:"Player is no longer in this queue."});
  const player=getUser(playerId);
  if(!player || cooldownActive(player)) return res.status(409).json({error:"Player is on cooldown."});
  const existing=stmt("SELECT id FROM test_rooms WHERE player_id=? AND status='open'").get(playerId);
  if(existing) return res.status(409).json({error:"Player already has an active test room."});
  const result=stmt("INSERT INTO test_rooms(player_id,tester_id,mode) VALUES(?,?,?)").run(playerId,req.user.id,mode);
  stmt("DELETE FROM queue_entries WHERE user_id=?").run(playerId);
  emitUpdate("queue:update",{mode}); emitUpdate("room:update",{roomId:result.lastInsertRowid});
  res.json({roomId:result.lastInsertRowid});
});
app.get("/api/rooms",requireAuth,(req,res)=>{
  const rooms = req.user.role==="owner" || req.user.role==="moderator"
    ? stmt("SELECT r.*,p.ign player_ign,t.ign tester_ign FROM test_rooms r JOIN users p ON p.id=r.player_id JOIN users t ON t.id=r.tester_id ORDER BY r.id DESC LIMIT 100").all()
    : stmt("SELECT r.*,p.ign player_ign,t.ign tester_ign FROM test_rooms r JOIN users p ON p.id=r.player_id JOIN users t ON t.id=r.tester_id WHERE r.player_id=? OR r.tester_id=? ORDER BY r.id DESC").all(req.user.id,req.user.id);
  res.json({rooms});
});
app.post("/api/tests/complete",requireAuth,requirePerm("complete_tests"),(req,res)=>{
  const {roomId,tier,remarks}=req.body||{};
  if(!TIER_NAMES.includes(tier)) return res.status(400).json({error:"Invalid tier."});
  const room=stmt("SELECT * FROM test_rooms WHERE id=? AND status='open'").get(roomId);
  if(!room) return res.status(404).json({error:"Open test room not found."});
  if(req.user.role!=="owner" && room.tester_id!==req.user.id) return res.status(403).json({error:"Only the assigned tester can complete this test."});
  const player=getUser(room.player_id);
  const prior=stmt("SELECT COUNT(*) n FROM tests WHERE player_id=?").get(player.id).n;
  if(prior===0 && TIER_NAMES.indexOf(tier)>TIER_NAMES.indexOf("B+")) return res.status(400).json({error:"The highest tier on a first test is B+."});
  const points=TIERS.find(t=>t.name===tier).points;
  const note=String(remarks||"").slice(0,1500);
  stmt("INSERT INTO tests(player_id,tester_id,mode,tier,points,remarks) VALUES(?,?,?,?,?,?)").run(player.id,req.user.id,room.mode,tier,points,note);
  stmt("UPDATE users SET last_test_at=CURRENT_TIMESTAMP, first_test_at=COALESCE(first_test_at,CURRENT_TIMESTAMP) WHERE id=?").run(player.id);
  stmt("UPDATE test_rooms SET status='closed',closed_at=CURRENT_TIMESTAMP WHERE id=?").run(roomId);
  stmt("DELETE FROM queue_entries WHERE user_id=?").run(player.id);
  audit(req.user,"test_completed",player.id,`${room.mode}: ${tier} (${points})`);
  emitUpdate("results:update",{playerId:player.id,mode:room.mode});
  emitUpdate("queue:update",{mode:room.mode});
  res.json({ok:true,points});
});

app.get("/api/leaderboard",(_,res)=>{
  const players=stmt("SELECT id,ign,region,role,first_test_at FROM users WHERE banned=0").all();
  const rows=players.map(p=>{
    const tests=stmt("SELECT * FROM tests WHERE player_id=? ORDER BY id DESC").all(p.id);
    const perMode={}; let total=0;
    for(const mode of MODES){
      const latest=tests.find(t=>t.mode===mode);
      if(latest){const eff=effectiveTier(latest);perMode[mode]={tier:eff.name,points:eff.points,lastTest:latest.created_at};total+=eff.points;}
    }
    return {...p,total,perMode,testCount:tests.length};
  }).filter(p=>p.testCount>0).sort((a,b)=>b.total-a.total||a.ign.localeCompare(b.ign));
  res.json({players:rows.map((p,i)=>({...p,rank:i+1}))});
});
app.get("/api/profile/:ign",(req,res)=>{
  const u=stmt("SELECT id,ign,region,role,created_at,first_test_at,last_test_at FROM users WHERE ign=?").get(req.params.ign);
  if(!u) return res.status(404).json({error:"Player not found."});
  const tests=stmt("SELECT t.*,p.ign tester_ign FROM tests t JOIN users p ON p.id=t.tester_id WHERE t.player_id=? ORDER BY t.id DESC").all(u.id);
  const history=tests.map(t=>({mode:t.mode,tier:t.tier,effectiveTier:effectiveTier(t).name,points:effectiveTier(t).points,remarks:t.remarks,tester:t.tester_ign,date:t.created_at}));
  const players=stmt("SELECT id FROM users WHERE banned=0").all();
  const totals=players.map(x=>({id:x.id,total:MODES.reduce((sum,m)=>{const latest=latestModeTest(x.id,m);return sum+(latest?effectiveTier(latest).points:0);},0)})).sort((a,b)=>b.total-a.total);
  const rank=totals.findIndex(x=>x.id===u.id)+1;
  const currentTiers={};
  for(const mode of MODES){const latest=latestModeTest(u.id,mode);if(latest){const et=effectiveTier(latest);currentTiers[mode]={tier:et.name,points:et.points};}}
  res.json({profile:u,history,rank:rank||null,currentTiers});
});
app.get("/api/results",(_,res)=>res.json({results:stmt("SELECT t.*,p.ign player_ign,u.ign tester_ign FROM tests t JOIN users p ON p.id=t.player_id JOIN users u ON u.id=t.tester_id ORDER BY t.id DESC LIMIT 100").all()}));

app.get("/api/announcements",(_,res)=>res.json({announcements:stmt("SELECT a.*,u.ign author FROM announcements a JOIN users u ON u.id=a.owner_id ORDER BY a.id DESC LIMIT 50").all()}));
app.post("/api/announcements",requireAuth,requireOwner,(req,res)=>{
  const {title,body}=req.body||{};
  if(!title||!body) return res.status(400).json({error:"Title and announcement are required."});
  stmt("INSERT INTO announcements(owner_id,title,body) VALUES(?,?,?)").run(req.user.id,String(title).slice(0,100),String(body).slice(0,2000));
  emitUpdate("announcement:update",{});res.json({ok:true});
});
app.post("/api/tickets",requireAuth,(req,res)=>{
  const {category,subject,body}=req.body||{};
  const allowed=["Harassment","Hacking","Higher tier request","Staff application","Other"];
  if(!allowed.includes(category)||!subject||!body) return res.status(400).json({error:"Complete all ticket fields."});
  const r=stmt("INSERT INTO tickets(user_id,category,subject,body) VALUES(?,?,?,?)").run(req.user.id,category,String(subject).slice(0,100),String(body).slice(0,2000));
  emitUpdate("tickets:update",{});res.json({id:r.lastInsertRowid});
});
app.get("/api/tickets",requireAuth,(req,res)=>{
  const tickets=hasPerm(req.user,"view_tickets")
    ? stmt("SELECT t.*,u.ign FROM tickets t JOIN users u ON u.id=t.user_id ORDER BY t.id DESC").all()
    : stmt("SELECT * FROM tickets WHERE user_id=? ORDER BY id DESC").all(req.user.id);
  res.json({tickets});
});
app.post("/api/tickets/:id/close",requireAuth,(req,res)=>{
  const t=stmt("SELECT * FROM tickets WHERE id=?").get(req.params.id);
  if(!t)return res.status(404).json({error:"Ticket not found."});
  if(t.user_id!==req.user.id&&!hasPerm(req.user,"close_tickets"))return res.status(403).json({error:"Not permitted."});
  stmt("UPDATE tickets SET status='closed',closed_at=CURRENT_TIMESTAMP WHERE id=?").run(t.id);
  emitUpdate("tickets:update",{});res.json({ok:true});
});
app.post("/api/upload",requireAuth,(req,res)=>{
  upload.single("image")(req,res,err=>{
    if(err)return res.status(400).json({error:"Image must be PNG, JPG, WEBP or GIF and under 5 MB."});
    if(!req.file)return res.status(400).json({error:"Choose an image."});
    res.json({url:"/uploads/"+req.file.filename});
  });
});

app.get("/api/mod/users",requireAuth,requirePerm("view_moderation"),(req,res)=>{
  runMonthlyTesterAudit();
  const users=stmt("SELECT id,ign,username,region,role,tester_modes,created_at,banned,muted_until FROM users ORDER BY id DESC LIMIT 300").all();
  const roles=stmt("SELECT * FROM custom_roles ORDER BY id").all();
  res.json({users:users.map(u=>({...u,testerModes:JSON.parse(u.tester_modes||"[]")})),roles});
});
app.post("/api/mod/user/:id/role",requireAuth,requireOwner,(req,res)=>{
  const {role,modes,customRoleId}=req.body||{};
  if(!["player","tester","moderator","owner","custom"].includes(role))return res.status(400).json({error:"Invalid role."});
  if(role==="custom" && !customRoleId)return res.status(400).json({error:"Choose a custom role."});
  if(role==="owner" && req.user.role!=="owner")return res.status(403).json({error:"Only owners can appoint owners."});
  if(Number(req.params.id)===req.user.id && role!=="owner")return res.status(400).json({error:"You cannot remove your own owner role here."});
  const safeModes=Array.isArray(modes)?modes.filter(m=>MODES.includes(m)):[];
  if(role==="tester"&&safeModes.length===0)return res.status(400).json({error:"Assign at least one tester game mode."});
  const finalRole = role === "custom" ? "player" : role;
  if(customRoleId && !stmt("SELECT id FROM custom_roles WHERE id=?").get(customRoleId)) return res.status(400).json({error:"Custom role not found."});
  stmt("UPDATE users SET role=?,tester_modes=?,custom_role_id=? WHERE id=?").run(finalRole,JSON.stringify(safeModes),role === "custom" ? Number(customRoleId) : null,req.params.id);
  audit(req.user,"role_changed",Number(req.params.id),role);
  emitUpdate("staff:update",{});res.json({ok:true});
});
app.post("/api/mod/user/:id/ban",requireAuth,requireOwner,(req,res)=>{
  if(Number(req.params.id)===req.user.id)return res.status(400).json({error:"You cannot ban yourself."});
  stmt("UPDATE users SET banned=1,ban_reason=? WHERE id=?").run(String(req.body.reason||"No reason supplied").slice(0,300),req.params.id);
  audit(req.user,"user_banned",Number(req.params.id),req.body.reason||"");
  res.json({ok:true});
});
app.post("/api/mod/user/:id/mute",requireAuth,requireOwner,(req,res)=>{
  const mins=Math.max(1,Math.min(10080,Number(req.body.minutes)||60));
  const until=iso(new Date(Date.now()+mins*60000));
  stmt("UPDATE users SET muted_until=? WHERE id=?").run(until,req.params.id);
  audit(req.user,"user_muted",Number(req.params.id),`${mins} minutes`);res.json({ok:true});
});
app.post("/api/mod/roles",requireAuth,requireOwner,(req,res)=>{
  const {name,tag,permissions}=req.body||{};
  if(!name||!tag)return res.status(400).json({error:"Role name and tag are required."});
  const safe=Array.isArray(permissions)?permissions.filter(p=>PERMS.includes(p)&&!["manage_roles","post_announcements","view_moderation"].includes(p)):[];
  const r=stmt("INSERT INTO custom_roles(name,tag,permissions) VALUES(?,?,?)").run(String(name).slice(0,40),String(tag).slice(0,12),JSON.stringify(safe));
  res.json({id:r.lastInsertRowid});
});
app.delete("/api/mod/roles/:id",requireAuth,requireOwner,(req,res)=>{
  stmt("UPDATE users SET custom_role_id=NULL WHERE custom_role_id=?").run(req.params.id);
  stmt("DELETE FROM custom_roles WHERE id=?").run(req.params.id);res.json({ok:true});
});
app.get("/api/mod/audit",requireAuth,requireOwner,(req,res)=>res.json({logs:stmt("SELECT a.*,u.ign actor_ign FROM audit_log a LEFT JOIN users u ON u.id=a.actor_id ORDER BY a.id DESC LIMIT 100").all()}));

io.onlineUsers = new Set();
io.use((socket,next)=>{
  const sess=socket.request.session;
  if(!sess?.userId)return next(new Error("Sign in required"));
  const u=getUser(sess.userId);
  if(!u||u.banned)return next(new Error("Account unavailable"));
  socket.user=safeUser(u);next();
});
io.on("connection",socket=>{
  const u=getUser(socket.user.id);
  io.onlineUsers.add(u.id);
  socket.join("general");
  socket.join("staff");
  io.emit("presence:update",{onlineTesters:getOnlineTesters()});
  socket.on("chat:join",({room})=>{
    if(room==="general"){socket.join("general");return;}
    const match=/^test:(\d+)$/.exec(room||"");
    if(!match)return;
    const r=stmt("SELECT * FROM test_rooms WHERE id=?").get(Number(match[1]));
    if(r&&(r.player_id===u.id||r.tester_id===u.id||isOwner(u)||u.role==="moderator"))socket.join(room);
  });
  socket.on("chat:message",({room,body,imageUrl})=>{
    if(u.muted_until&&new Date(u.muted_until)>now())return;
    if(typeof body!=="string"||(!body.trim()&&!imageUrl)||body.length>1500)return;
    if(room!=="general"){
      const match=/^test:(\d+)$/.exec(room||"");
      if(!match)return;
      const r=stmt("SELECT * FROM test_rooms WHERE id=? AND status='open'").get(Number(match[1]));
      if(!r||![r.player_id,r.tester_id].includes(u.id)&&!isOwner(u))return;
    }
    const safeBody=body.trim().replace(/<[^>]*>/g,"");
    const result=stmt("INSERT INTO messages(room,user_id,body,image_url) VALUES(?,?,?,?)").run(room,u.id,safeBody,imageUrl||null);
    const msg={id:result.lastInsertRowid,room,ign:u.ign,body:safeBody,imageUrl:imageUrl||null,createdAt:iso(now())};
    io.to(room).emit("chat:message",msg);
  });
  socket.on("disconnect",()=>{
    io.onlineUsers.delete(u.id);
    io.emit("presence:update",{onlineTesters:getOnlineTesters()});
  });
});
app.get("/api/chat/:room",requireAuth,(req,res)=>{
  const room=req.params.room;
  if(room!=="general"){
    const m=/^test:(\d+)$/.exec(room);
    if(!m)return res.status(400).json({error:"Invalid room."});
    const r=stmt("SELECT * FROM test_rooms WHERE id=?").get(Number(m[1]));
    if(!r||![r.player_id,r.tester_id].includes(req.user.id)&&!isOwner(req.user)&&req.user.role!=="moderator")return res.status(403).json({error:"No access to this test room."});
  }
  const messages=stmt("SELECT m.*,u.ign FROM messages m JOIN users u ON u.id=m.user_id WHERE room=? ORDER BY m.id DESC LIMIT 100").all(room).reverse();
  res.json({messages});
});

app.get("*",(req,res)=>res.sendFile(path.join(ROOT,"public","index.html")));
server.listen(PORT,()=>console.log(`Minevia listening on ${PORT}`));
