"use strict";
// fh-target (server): options the server owns. The client only says what it is looking at; the server checks that the
// target exists and is close enough, who may see each option (group / canInteract) and runs it. Use this for anything
// reserved to a role or that changes the game.
//   const target = Imports.get("fh-target");
//   target.addGlobalPlayer([{ name: "arrest", label: "Arrest", restricted: { group: "auror", grade: 1 },
//     onSelect: ({ player, entity }) => {} }], { resource: "my-res" });
//   Also: addGlobalNpc / addGlobalBeast / addGlobalObject / addGlobalCharacter, addEntity(type, id, options, meta),
//   addSphereZone({ name, coords, radius, options }, meta), removeOption(name), removeZone(id), list().
//   An option: { name, label, icon, distance (cm, default 300), restricted: "admin" | { group, grade },
//   canInteract(ctx) -> bool (may be async), onSelect(ctx), serverEvent, clientEvent, args }
//   ctx = { player, entity, target: { type, id } | null, coords, distance, option, args }
// Needs nothing but ArcaneMP. hmp-core, when it runs, says who is in a group: without it an option with `restricted` is offered to nobody.
const fs = require("node:fs"), path = require("node:path");
const logger = { info: (t) => console.info(`[fh-target] ${t}`), warn: (t) => console.warn(`[fh-target] ${t}`) };
const soft = (name) => { try { const found = Imports.get(name); return found && Object.keys(found).length ? found : null; } catch (_) { return null; } };

// ---------------------------------------------------------------- settings: data/fh-target.json, written the first time
const DEFAULTS = {
  keys: { toggle: "mouse4", hold: "lalt", select: "f" },   // names as in Key.bind; toggle or hold may be "" for none
  range: 600,          // how far the eye looks, in cm (200-1000)
  staffInfo: true,     // the built-in "Staff: player info" option (needs hmp-core or afk-adminmenu)
};
function readSettings() {
  const file = path.join(process.cwd(), "data", "fh-target.json");
  let saved = {};
  try { saved = JSON.parse(fs.readFileSync(file, "utf8").replace(/^\uFEFF/, "")) || {}; } catch (error) {
    if (error.code !== "ENOENT") logger.warn(`data/fh-target.json could not be read, the default settings are used: ${error.message}`);
    else try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, `${JSON.stringify(DEFAULTS, null, 2)}\n`); } catch (_) {}
  }
  const keys = saved.keys || {}, range = Number(saved.range);
  const key = (name, optional) => { const v = String(keys[name] === undefined ? DEFAULTS.keys[name] : keys[name]).trim().toLowerCase(); return /^[a-z0-9_]{1,20}$/.test(v) || (optional && v === "") ? v : DEFAULTS.keys[name]; };
  return { client: { toggle: key("toggle", true), hold: key("hold", true), select: key("select"), range: range > 0 ? Math.max(200, Math.min(1000, range)) : DEFAULTS.range }, staffInfo: saved.staffInfo !== false };
}
const settings = readSettings();

const MAX_RANGE = 1200;      // how far from the player an aimed point may be (the camera sits behind them)
const TOLERANCE = 150;       // slack on the distance check: entity origin against the point aimed at
const PER_SECOND = 20;

const parse = (raw) => { if (raw && typeof raw === "object") return raw; try { return JSON.parse(String(raw || "{}")) || {}; } catch (_) { return {}; } };
const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
const isPoint = (p) => !!p && Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z);
const dist = (a, b) => (isPoint(a) && isPoint(b) ? Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) : Infinity);

// ---------------------------------------------------------------- registry
const MANAGERS = {
  player: () => PlayerManager, npc: () => NPCManager, beast: () => BeastManager,
  worldObject: () => WorldObjectManager, character: () => CharacterManager,
};
const typeOf = (t) => (t === "object" ? "worldObject" : t);
const globals = new Map(Object.keys(MANAGERS).map((t) => [t, new Map()]));   // type -> name -> option
const entities = new Map();   // "type:id" -> name -> option
const zones = new Map();      // id -> { coords, radius, resource, options: name -> option }
let nextZone = 1;

function normalize(o, resource) {
  const restricted = !o.restricted ? null : typeof o.restricted === "string" ? { group: o.restricted, grade: 0 } : { group: String(o.restricted.group), grade: Number(o.restricted.grade) || 0 };
  return {
    name: String(o.name || o.label || "option"), label: String(o.label || o.name || "Interact"), icon: String(o.icon || ""),
    distance: Number(o.distance) > 0 ? Number(o.distance) : 300, restricted,
    canInteract: typeof o.canInteract === "function" ? o.canInteract : null,
    onSelect: typeof o.onSelect === "function" ? o.onSelect : null,
    serverEvent: o.serverEvent || null, clientEvent: o.clientEvent || null, args: o.args, resource: resource || null,
  };
}
function add(map, options, meta) {
  for (const o of asList(options)) { const opt = normalize(o, meta && meta.resource); map.set(opt.name, opt); }
  changed();
}

function summary() {
  return JSON.stringify({
    types: [...globals].filter(([, m]) => m.size).map(([t]) => t),
    ids: [...entities.keys()],
    zones: zones.size > 0,
    settings: settings.client,
  });
}
let changeTimer = null;
function changed() {
  if (changeTimer) return;
  changeTimer = setTimeout(() => { changeTimer = null; try { Events.emitAllClients("fh-target:info", summary()); } catch (_) {} }, 100);
}
const everyMap = () => [...globals.values(), ...entities.values(), ...[...zones.values()].map((z) => z.options)];
function dropWhere(test) {
  for (const map of everyMap()) for (const [name, opt] of map) if (test(opt)) map.delete(name);
  for (const [key, map] of entities) if (!map.size) entities.delete(key);
  changed();
}

const api = {
  addGlobalPlayer: (o, meta) => add(globals.get("player"), o, meta),
  addGlobalNpc: (o, meta) => add(globals.get("npc"), o, meta),
  addGlobalBeast: (o, meta) => add(globals.get("beast"), o, meta),
  addGlobalObject: (o, meta) => add(globals.get("worldObject"), o, meta),
  addGlobalCharacter: (o, meta) => add(globals.get("character"), o, meta),
  addEntity(type, id, options, meta) {
    const key = `${typeOf(type)}:${id}`;
    if (!entities.has(key)) entities.set(key, new Map());
    add(entities.get(key), options, meta);
  },
  addSphereZone(z, meta) {
    if (!z || !isPoint(z.coords)) throw new Error("addSphereZone needs coords { x, y, z }");
    const id = z.name || `zone${nextZone++}`;
    const options = new Map();
    zones.set(id, { coords: z.coords, radius: Number(z.radius) || 150, resource: (meta && meta.resource) || null, options });
    add(options, z.options, meta);
    return id;
  },
  removeZone(id) { zones.delete(id); changed(); },
  removeOption(name) { dropWhere((o) => o.name === name); },
  list: () => everyMap().flatMap((m) => [...m.values()].map((o) => ({ name: o.name, resource: o.resource, restricted: o.restricted }))),
};

Events.on("resourceStop", (name) => {
  if (name === "fh-target") return;
  for (const [id, z] of zones) if (z.resource === name) zones.delete(id);
  dropWhere((o) => o.resource === name);
});

// ---------------------------------------------------------------- resolving
const find = (type, id) => { try { return MANAGERS[type]().getAll().find((e) => e.id === id) || null; } catch (_) { return null; } };

// Invisible, hidden from this player, or in another world: never offered.
function visibleTo(entity, player) {
  if (player.virtualWorld != null && entity.virtualWorld != null && entity.virtualWorld !== player.virtualWorld) return false;
  try {
    if (typeof entity.isVisible === "function" && !entity.isVisible()) return false;
    if (typeof entity.isVisibleFor === "function" && !entity.isVisibleFor(player)) return false;
  } catch (_) { return false; }
  return true;
}

// The server's own view of what the client claims to look at, or null when it does not hold up.
function inspect(player, claim) {
  if (!player.position || !isPoint(claim.location)) return null;
  const location = { x: claim.location.x, y: claim.location.y, z: claim.location.z };
  if (dist(player.position, location) > MAX_RANGE) return null;
  let target = null, entity = null;
  if (claim.entity) {
    const type = claim.entity.type, id = claim.entity.id;
    if (!MANAGERS[type] || !Number.isInteger(id) || (type === "player" && id === player.id)) return null;
    entity = find(type, id);
    if (!entity || !visibleTo(entity, player)) return null;
    target = { type, id };
  }
  const distance = dist(player.position, entity && entity.position ? entity.position : location);
  return { target, entity, location, distance };
}

// [{ key, opt }] registered for what is looked at.
function matching(seen) {
  const out = [];
  const take = (prefix, map) => { if (map) for (const opt of map.values()) out.push({ key: `S:${prefix}:${opt.name}`, opt }); };
  if (seen.target) {
    take(`g:${seen.target.type}`, globals.get(seen.target.type));
    take(`e:${seen.target.type}:${seen.target.id}`, entities.get(`${seen.target.type}:${seen.target.id}`));
  }
  for (const [id, z] of zones) if (dist(seen.location, z.coords) <= z.radius) take(`z:${id}`, z.options);
  return out;
}

const context = (player, seen, opt) => ({ player, entity: seen.entity, target: seen.target, coords: seen.location, distance: seen.distance, option: opt.name, args: opt.args });

let warned = false;
async function allowed(player, seen, opt) {
  try {
    const core = opt.restricted && soft("hmp-core");
    if (opt.restricted && !core) {
      if (!warned) logger.warn(`Option '${opt.name}' is kept for a group, and groups need hmp-core: it is offered to nobody. Without hmp-core decide in canInteract.`);
      warned = true;
      return false;
    }
    if (opt.restricted && !(await core.groups.has(player, opt.restricted.group, opt.restricted.grade))) return false;
    if (opt.canInteract && !(await opt.canInteract(context(player, seen, opt)))) return false;
    return true;
  } catch (error) {
    logger.warn(`Option '${opt.name}' check failed: ${(error && error.message) || error}`);
    return false;
  }
}

const states = new Map();   // playerId -> { tokens, at, offers: [{ seq, claim, keys }] }  (a few: a newer look may be in flight)
function stateOf(player) {
  let s = states.get(player.id);
  if (!s) { s = { tokens: PER_SECOND, at: Date.now(), offers: [] }; states.set(player.id, s); }
  const now = Date.now();
  s.tokens = Math.min(PER_SECOND, s.tokens + ((now - s.at) / 1000) * PER_SECOND);
  s.at = now;
  return s;
}

const tell = (player) => { try { player.emit("fh-target:info", summary()); } catch (_) {} };
Events.onClient("fh-target:ready", tell);
// The client's request can go missing while it joins, and zones made at server start are never broadcast to it:
// say it again once the player is in the world.
Events.on("worldReady", tell);
Events.on("loadingFinished", tell);

Events.onClient("fh-target:resolve", async (player, raw) => {
  if (!player) return;
  const s = stateOf(player);
  if (s.tokens < 1) return;
  s.tokens -= 1;
  const req = parse(raw);
  const claim = { entity: req.entity || null, location: req.location };
  const seen = inspect(player, claim);
  const options = [], keys = new Set();
  if (seen) {
    for (const { key, opt } of matching(seen)) {
      if (!(await allowed(player, seen, opt))) continue;
      keys.add(key);
      options.push({ key, label: opt.label, icon: opt.icon, distance: opt.distance });
    }
  }
  s.offers.push({ seq: req.seq, claim, keys });
  if (s.offers.length > 3) s.offers.shift();
  try { player.emit("fh-target:options", JSON.stringify({ seq: req.seq, options })); } catch (_) {}
});

// fh-lib draws the message when it runs; otherwise it goes to the chat.
const inform = (player, message) => {
  try {
    const lib = soft("fh-lib");
    if (lib && lib.notify) lib.notify(player, message);
    else player.sendChat(`[target] ${message.description}`);
  } catch (_) {}
};
Events.onClient("fh-target:select", async (player, raw) => {
  if (!player) return;
  const s = stateOf(player);
  if (s.tokens < 1) return;
  s.tokens -= 1;
  const req = parse(raw);
  const deny = (text) => inform(player, { type: "error", description: text });
  // Only what was offered for a recent look can be picked, once.
  const last = s.offers.find((o) => o.seq === req.seq);
  if (!last || !last.keys.has(req.key)) return deny("Look at it again.");
  s.offers = [];
  const seen = inspect(player, last.claim);
  const found = seen && matching(seen).find((m) => m.key === req.key);
  if (!found) return deny("That is no longer there.");
  const opt = found.opt;
  if (seen.distance > opt.distance + TOLERANCE) return deny("You are too far away.");
  if (!(await allowed(player, seen, opt))) return deny("You cannot do that.");
  const ctx = context(player, seen, opt);
  try {
    if (opt.onSelect) await opt.onSelect(ctx);
    if (opt.serverEvent) Events.emit(opt.serverEvent, ctx);
    if (opt.clientEvent) player.emit(opt.clientEvent, JSON.stringify({ option: opt.name, args: opt.args === undefined ? null : opt.args, target: seen.target, coords: seen.location }));
  } catch (error) {
    logger.warn(`Option '${opt.name}' failed: ${(error && error.message) || error}`);
  }
});

Events.on("playerDisconnect", (player) => { if (player) { states.delete(player.id); } });

// ---------------------------------------------------------------- built-in staff action (also a working example)
// The short number people see and type (1, 2, 3...): the lowest free one, kept for as long as the player is connected.
// player.id is ArcaneMP's own and grows to eleven digits after a reconnect. The number lives on the player, so scripts
// that use it agree on it whichever of them asks first, and each works without the others.
const shownId = (player) => {
  try {
    const own = player.state.get("fhId");
    if (own) return own;
    const used = new Set(PlayerManager.getAll().filter((p) => p && p.id !== player.id && p.connected !== false).map((p) => p.state.get("fhId")));
    let n = 1;
    while (used.has(n)) n += 1;
    player.state.set("fhId", n);
    return n;
  } catch (_) { return player.id; }
};
// The admin group of hmp-core, or whoever may see the players in afk-adminmenu.
async function seesInfo(player) {
  const core = soft("hmp-core"), menu = soft("afk-adminmenu");
  try { if (core && await core.groups.has(player, "admin", 1)) return true; } catch (_) {}
  try { return Boolean(menu) && await menu.admin.can(player, "view") === true; } catch (_) { return false; }
}
if (settings.staffInfo && (soft("hmp-core") || soft("afk-adminmenu"))) api.addGlobalPlayer([{
  name: "fh-target-staff-info", label: "Staff: player info", icon: "info", distance: 600, canInteract: ({ player }) => seesInfo(player),
  onSelect: ({ player, entity, distance }) => {
    let name = "";
    try { name = soft("hmp-core").sessions.get(entity).character.name; } catch (_) {}
    inform(player, { title: "Player info", duration: 8000,
      description: `${name || "No character"} · ${entity.nickname || "?"} · #${shownId(entity)} · ${Math.round(distance / 100)} m` });
  },
}], { resource: "fh-target" });

for (const [name, value] of Object.entries(api)) { try { Exports.register(name, value); } catch (_) {} }
logger.info("fh-target server ready");
