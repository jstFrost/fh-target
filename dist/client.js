"use strict";
// fh-target (client): interaction targeting on what you look at.
//   The keys are in data/fh-target.json; as it comes: tap mouse button 4, the eye goes on or off. Or hold Left Alt: on only while the key is down.
//   Either way you keep walking. The actions of what you look at are listed beside the eye and follow your aim.
//   The mouse wheel or the arrow keys scroll, F picks, Esc closes.
//   (The game does not pass key bindings on while Alt is held, so there the wheel may be silent: the arrows are read directly.)
//   Register client-side options from any client script (server-checked options: see dist/server.js):
//     const target = Imports.get("fh-target");
//     target.addGlobalPlayer([{ name: "give", label: "Give item", icon: "hand", distance: 250, serverEvent: "my:event" }], { resource: "my-res" });
//   An option: { name, label, icon, distance (cm, default 300), canInteract(data) -> bool, onSelect(data), event, serverEvent, args }
//   `data` = { entity: { type, id } | null, coords, distance, option, hit (the raw World.lineTrace result), ray }
(() => {
  // Key bindings outlive their resource: drop them when it stops, or the key later errors with "The function belongs to a resource that has stopped".
  const __binds = [];
  const bindKey = (key, fn) => { const ok = Key.bind(key, fn); __binds.push([key, fn]); return ok; };
  const logic = require("./points.js");

  const RESOURCE = "fh-target";
  const UI_URL = "fw://resources/fh-target/dist/ui.html";
  // The server sends the owner's own (data/fh-target.json); these hold until then.
  let toggleKey = "", holdKey = "lalt", selectKey = "f", range = 600;
  const CAST_KEY = "mouse1";   // casting is not given back while this is still down
  const TICK_MS = 100;
  const POLL_MS = 50;
  const RAD = Math.PI / 180;

  const parse = (raw) => { if (raw && typeof raw === "object") return raw; try { return JSON.parse(String(raw || "{}")) || {}; } catch (_) { return {}; } };

  // ------------------------------------------------------------ registry
  const globals = { player: [], npc: [], character: [], worldObject: [], beast: [] };
  const typeOf = (t) => (t === "object" ? "worldObject" : t);
  const entities = new Map();   // "type:id" -> options[]
  let locals = [];              // { match(hit) -> bool, options, ray }
  let zones = [];               // { id, coords, size, test(point) -> bool, options }
  let nextZone = 1;

  const asList = (v) => (Array.isArray(v) ? v : v ? [v] : []);
  const normalize = (o, resource) => ({
    name: o.name || o.label || "option", label: o.label || o.name || "Interact", icon: o.icon || "",
    distance: Number(o.distance) > 0 ? Number(o.distance) : 300,
    canInteract: typeof o.canInteract === "function" ? o.canInteract : null,
    onSelect: typeof o.onSelect === "function" ? o.onSelect : null,
    event: o.event || null, serverEvent: o.serverEvent || null, args: o.args, resource: resource || null,
  });
  const dropWhere = (list, test) => { for (let i = list.length - 1; i >= 0; i--) if (test(list[i])) list.splice(i, 1); };
  // Registering a name again replaces it, so a restarted resource does not leave a dead copy behind.
  const add = (list, options, meta) => {
    for (const o of asList(options)) {
      const opt = normalize(o, meta && meta.resource);
      dropWhere(list, (x) => x.name === opt.name);
      list.push(opt);
    }
  };
  const everyList = () => [...Object.values(globals), ...entities.values(), ...locals.map((l) => l.options), ...zones.map((z) => z.options)];
  const prune = () => {
    for (const [key, list] of entities) if (!list.length) entities.delete(key);
    locals = locals.filter((l) => l.options.length);
  };

  const api = {
    addGlobalPlayer: (o, meta) => add(globals.player, o, meta),
    addGlobalNpc: (o, meta) => add(globals.npc, o, meta),
    addGlobalCharacter: (o, meta) => add(globals.character, o, meta),
    addGlobalObject: (o, meta) => add(globals.worldObject, o, meta),
    addGlobalBeast: (o, meta) => add(globals.beast, o, meta),
    // One specific entity, by type ("player" | "npc" | "object" | "beast" | "character") and id.
    addEntity(type, id, o, meta) {
      const key = `${typeOf(type)}:${id}`;
      if (!entities.has(key)) entities.set(key, []);
      add(entities.get(key), o, meta);
    },
    // match: a string looked for in the hit actor/component names, or match(hit, ray). `settings.ray`: also ask when the trace hit nothing.
    addLocal(match, o, settings) {
      const fn = typeof match === "function" ? match : (hit) => `${(hit.actor && hit.actor.name) || ""} ${(hit.component && hit.component.name) || ""}`.toLowerCase().includes(String(match).toLowerCase());
      const entry = { match: fn, options: [], ray: !!(settings && settings.ray) };
      add(entry.options, o, settings);
      const names = new Set(entry.options.map((x) => x.name));
      for (const l of locals) dropWhere(l.options, (x) => names.has(x.name));
      prune();
      locals.push(entry);
    },
    addSphereZone(z, meta) {
      const c = z.coords || {}, r = Number(z.radius) || 150;
      const id = z.name || `zone${nextZone++}`;
      api.removeZone(id);
      zones.push({ id, coords: c, size: r, resource: (meta && meta.resource) || null, test: (p) => Math.hypot(p.x - c.x, p.y - c.y, p.z - c.z) <= r, options: asList(z.options).map((o) => normalize(o, meta && meta.resource)) });
      return id;
    },
    // size = full extent in cm {x,y,z}; rotation = yaw in degrees.
    addBoxZone(z, meta) {
      const c = z.coords || {}, s = z.size || { x: 200, y: 200, z: 200 }, yaw = (Number(z.rotation) || 0) * RAD;
      const cos = Math.cos(-yaw), sin = Math.sin(-yaw);
      const id = z.name || `zone${nextZone++}`;
      api.removeZone(id);
      zones.push({ id, coords: c, size: Math.min(s.x, s.y, s.z) / 2, resource: (meta && meta.resource) || null, test: (p) => {
        const dx = p.x - c.x, dy = p.y - c.y, dz = p.z - c.z;
        const lx = dx * cos - dy * sin, ly = dx * sin + dy * cos;
        return Math.abs(lx) <= s.x / 2 && Math.abs(ly) <= s.y / 2 && Math.abs(dz) <= s.z / 2;
      }, options: asList(z.options).map((o) => normalize(o, meta && meta.resource)) });
      return id;
    },
    removeZone(id) { zones = zones.filter((z) => z.id !== id); },
    // Removes every option with this name from every registry.
    removeOption(name) { for (const list of everyList()) dropWhere(list, (x) => x.name === name); prune(); },
    disable(flag) { disabled = flag !== false; if (disabled) setActive(false); },
    isActive: () => active,
    status: () => ({ active, menu: false, globals: Object.fromEntries(Object.entries(globals).map(([k, v]) => [k, v.length])), zones: zones.length, locals: locals.length, server: info }),
  };

  // ------------------------------------------------------------ view
  let view = null, ready = false, shown = false, lastState = "";
  function ensureView() {
    if (view !== null) return;
    try { view = Web.createView(UI_URL, { visible: false }); } catch (error) { console.error(`[fh-target] view failed: ${error && error.message}`); return; }
    Web.on(view, "ready", () => { ready = true; lastState = ""; push(); });
  }
  // What the keyboard prints on a key, when that is a Latin letter; else (Greek, Russian...) the key's own name, which those keyboards carry too.
  const labelOf = (key) => { let printed = ""; try { printed = String(Key.getLabel(key) || "").trim(); } catch (_) {} return printed && printed !== "?" && !/[^\u0020-\u024f\u1e00-\u1eff]/.test(printed) ? printed : key.toUpperCase(); };
  function push() {
    if (view === null || !ready) return;
    const state = {
      active, selected: active ? selected : -1, turn: active ? turn : 0, pick: labelOf(selectKey),
      options: active ? current.map((c) => ({ key: c.key, label: c.label, icon: c.icon })) : [],
    };
    const raw = JSON.stringify(state);
    if (raw !== lastState) { lastState = raw; Web.emit(view, "state", state); }
    if (active !== shown) { shown = active; if (active) Web.showView(view); else Web.hideView(view); }
  }

  // ------------------------------------------------------------ targeting
  let active = false, disabled = false, byAlt = false, current = [];   // current = [{ key, label, icon, run() }]
  let timers = [], casting = true, wheelHeld = false;
  let selected = 0, selectedKey = "";
  let turn = 0;   // how far the ring has been scrolled, never wrapped, so the page knows which way to turn it
  let info = { types: [], ids: [], zones: false };   // what the server has options for
  let seq = 0, asked = { key: "", at: 0, hit: null, options: [] };
  const cameraNow = () => {
    let camera = null;
    try { camera = Camera.capture(); } catch (_) {}
    return camera && camera.position && camera.rotation ? camera : null;
  };
  function trace() {
    const camera = cameraNow();
    if (!camera) return null;
    const pitch = camera.rotation.pitch * RAD, yaw = camera.rotation.yaw * RAD, s = camera.position;
    const dir = { x: Math.cos(pitch) * Math.cos(yaw), y: Math.cos(pitch) * Math.sin(yaw), z: Math.sin(pitch) };
    const end = { x: s.x + dir.x * range, y: s.y + dir.y * range, z: s.z + dir.z * range };
    let hit = null;
    try { hit = World.lineTrace(s, end); } catch (_) { return null; }
    // The visibility channel only reports other players while they are PvP-hostile, so characters get a second, pawn-only trace.
    try {
      const pawn = World.lineTrace(s, end, { objectTypes: ["pawn"] });
      if (pawn && pawn.entity && (!hit || pawn.distance <= hit.distance + 1)) hit = pawn;
    } catch (_) {}
    return { hit, end, ray: { origin: s, dir, length: range } };
  }
  const selfPosition = () => { try { return LocalPlayer.getPosition(); } catch (_) { return null; } };
  const between = (a, b) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
  const distanceFrom = (self, p, hit) => (self ? between(self, p) : (hit ? hit.distance : 0));
  const passes = (opt, data) => {
    if (!opt.canInteract) return true;
    try { return !!opt.canInteract(data); } catch (_) { return false; }
  };

  function collectLocal(t, point, distance) {
    const hit = t.hit, found = [];
    const take = (list, entity) => {
      for (const opt of list) {
        const data = { entity: entity || null, coords: point, distance, option: opt.name, hit, ray: t.ray };
        if (distance > opt.distance || !passes(opt, data)) continue;
        found.push({ key: `L:${found.length}:${opt.name}`, label: opt.label, icon: opt.icon, run: () => runLocal(opt, data) });
      }
    };
    if (hit && hit.entity) {
      const entity = { type: hit.entity.type, id: hit.entity.id };
      take(globals[entity.type] || [], entity);
      take(entities.get(`${entity.type}:${entity.id}`) || [], entity);
    }
    for (const l of locals) { if (!hit && !l.ray) continue; let ok = false; try { ok = l.match(hit, t.ray); } catch (_) {} if (ok) take(l.options, null); }
    for (const z of zones) { if (z.test(point)) take(z.options, null); }
    return found;
  }

  // Asks the server when the target can have options there; the answer is kept until the target changes.
  function askServer(t, point) {
    const entity = t.hit && t.hit.entity ? { type: t.hit.entity.type, id: t.hit.entity.id } : null;
    const wanted = info.zones || (entity && (info.types.includes(entity.type) || info.ids.includes(`${entity.type}:${entity.id}`)));
    if (!wanted) { asked = { key: "", at: 0, hit: null, options: [] }; return; }
    const key = entity ? `${entity.type}:${entity.id}` : `p:${Math.round(point.x / 50)}:${Math.round(point.y / 50)}:${Math.round(point.z / 50)}`;
    const now = Date.now();
    if (key === asked.key && now - asked.at < 1000) return;
    asked = { key, at: now, seq: ++seq, hit: { entity, location: { x: point.x, y: point.y, z: point.z } }, options: key === asked.key ? asked.options : [], answered: key === asked.key ? asked.answered : undefined };
    try { Events.emitServer("fh-target:resolve", JSON.stringify({ seq: asked.seq, ...asked.hit })); } catch (_) {}
  }
  function serverItems(distance) {
    const answerSeq = asked.answered;
    return asked.options.filter((o) => distance <= o.distance).map((o) => ({
      key: o.key, label: o.label, icon: o.icon,
      run: () => { try { Events.emitServer("fh-target:select", JSON.stringify({ seq: answerSeq, key: o.key })); } catch (_) {} },
    }));
  }

  function refresh() {
    if (!active) return;
    let t = trace();
    if (!t) { current = []; push(); return; }
    const self = selfPosition();
    const point = t.hit ? t.hit.location : t.end;
    const distance = distanceFrom(self, point, t.hit);
    askServer(t, point);
    current = [...collectLocal(t, point, distance), ...serverItems(distance)].slice(0, 9);
    // the highlight stays on the same action while the list changes
    const at = current.findIndex((c) => c.key === selectedKey);
    selected = at >= 0 ? at : Math.min(selected, Math.max(0, current.length - 1));
    if (!current.length || logic.step(0, turn, current.length) !== selected) turn = selected;
    selectedKey = current[selected] ? current[selected].key : "";
    push();
  }

  // ------------------------------------------------------------ state changes
  // Only casting is held while the eye is up; walking stays free. It comes back only once the left button
  // has been up for a moment: handing it back under a pressed button fires the basic cast.
  const RELEASE_MS = 250;
  let releaseTimer = 0, lastHeldBack = 0;
  function setCasting(allow) {
    if (allow === casting) return;
    casting = allow;
    if (allow) lastHeldBack = Date.now();
    try { LocalPlayer.setCastingEnabled(allow); } catch (_) {}
    // the hold above locks the cast buttons; this also refuses a cast that arrives by any other route
    try { if (allow) Spells.unblockCasts(); else Spells.blockCasts(); } catch (_) {}
  }
  function holdCasting() {
    if (active) { clearInterval(releaseTimer); releaseTimer = 0; setCasting(false); return; }
    if (casting || releaseTimer) return;
    let upSince = 0;
    releaseTimer = setInterval(() => {
      let down = false;
      try { down = Key.isDown(CAST_KEY) || Key.isDown(selectKey); } catch (_) {}
      if (down) { upSince = 0; return; }
      if (!upSince) upSince = Date.now();
      else if (Date.now() - upSince >= RELEASE_MS) { clearInterval(releaseTimer); releaseTimer = 0; setCasting(true); }
    }, POLL_MS);
  }
  // Tells in the client log whether a spell still got out around the eye, and in which state.
  Events.on("localSpellCast", (spell) => {
    const when = active ? "eye on" : !casting ? "releasing" : Date.now() - lastHeldBack < 1000 ? "just released" : null;
    if (when) console.info(`[fh-target] spell cast with the target ${when}: ${spell}`);
  });
  // While scrolling the actions the wheel must not also switch spell sets.
  function holdWheel() {
    if (active === wheelHeld) return;
    wheelHeld = active;
    try { Spells.setLoadoutWheelEnabled(!active); } catch (_) {}
  }
  function scroll(delta) {
    if (!active || !current.length) return;
    selected = logic.step(selected, delta, current.length);
    turn += delta;
    selectedKey = current[selected].key;
    push();
  }
  function choose() {
    const item = current[selected];
    if (!active || !item) return;
    setActive(false);
    try { item.run(); } catch (error) { console.error(`[fh-target] option '${item.label}' failed: ${error && error.message}`); }
  }
  function setActive(on, alt) {
    if (on === active) return;
    active = on;
    byAlt = on && !!alt;
    selected = 0; selectedKey = ""; turn = 0;
    for (const timer of timers) clearInterval(timer);
    timers = [];
    current = [];
    asked = { key: "", at: 0, hit: null, options: [] };
    if (on) {
      ensureView();
      timers = [setInterval(refresh, TICK_MS)];
    }
    holdCasting();
    holdWheel();
    if (on) refresh(); else push();
  }
  function runLocal(opt, data) {
    if (opt.onSelect) opt.onSelect(data);
    if (opt.event) Events.emit(opt.event, { ...data, args: opt.args });
    if (opt.serverEvent) Events.emitServer(opt.serverEvent, JSON.stringify({ ...data, args: opt.args === undefined ? null : opt.args }));
  }

  Events.on("resourceStop", (name) => {
    if (name === RESOURCE) {
      // our timers die with the resource, so nothing may be left for them to give back
      setActive(false);
      clearInterval(releaseTimer); releaseTimer = 0;
      setCasting(true);
      for (const [k, f] of __binds) { try { Key.unbind(k, f); } catch (_) { try { Key.unbind(k); } catch (__) {} } }
      __binds.length = 0;
      return;
    }
    for (const list of everyList()) dropWhere(list, (x) => x.resource === name);
    zones = zones.filter((z) => z.resource !== name);
    prune();
  });

  // ------------------------------------------------------------ keys
  const tap = () => { if (!disabled) setActive(!active); };

  // The hold key and the pick key are polled: the game does not dispatch a binding for a bare Alt.
  let altWas = false, clickWas = false, clickOurs = false, upWas = false, downWas = false;
  setInterval(() => {
    let alt = false, click = false, up = false, down = false;
    try { alt = !!holdKey && Key.isDown(holdKey); click = Key.isDown(selectKey); up = Key.isDown("up"); down = Key.isDown("down"); } catch (_) {}
    if (up && !upWas) scroll(-1);
    if (down && !downWas) scroll(1);
    upWas = up; downWas = down;
    if (alt && !altWas) { if (!disabled && !active) setActive(true, true); }
    else if (!alt && altWas && byAlt) setActive(false);   // only the eye that Alt opened closes with Alt
    // only a press that started with the eye on picks, and it picks when the key comes up
    if (!active) clickOurs = false;
    else if (click && !clickWas) clickOurs = true;
    else if (!click && clickWas && clickOurs) { clickOurs = false; choose(); }
    altWas = alt; clickWas = click;
  }, POLL_MS);

  function use(settings) {
    if (!settings) return;
    holdKey = String(settings.hold || ""); selectKey = String(settings.select || "f"); range = Number(settings.range) || 600;
    const key = String(settings.toggle || "");
    if (key === toggleKey) return;
    if (toggleKey) { dropWhere(__binds, ([k, f]) => k === toggleKey && f === tap); try { Key.unbind(toggleKey, tap); } catch (_) {} }
    toggleKey = key;
    if (key) try { bindKey(key, tap); } catch (error) { console.error(`[fh-target] cannot bind ${key}: ${error && error.message}`); }
  }
  use({ toggle: "mouse4", hold: holdKey, select: selectKey, range });
  try { bindKey("escape", () => setActive(false)); } catch (_) {}
  try { bindKey("wheelup", () => scroll(-1)); bindKey("wheeldown", () => scroll(1)); }
  catch (error) { console.error(`[fh-target] cannot bind the wheel: ${error && error.message}`); }

  // ------------------------------------------------------------ server
  let told = false;
  Events.on("fh-target:info", (raw) => { const p = parse(raw); told = true; info = { types: asList(p.types), ids: asList(p.ids), zones: !!p.zones }; use(p.settings); });
  Events.on("fh-target:options", (raw) => {
    const p = parse(raw);
    if (p.seq !== asked.seq) return;
    asked.options = asList(p.options);
    asked.answered = p.seq;
    if (active) refresh();
  });
  // Resources start a moment before the server has registered the player, and a request sent then is lost: ask until answered.
  const hello = () => { try { Events.emitServer("fh-target:ready", "{}"); } catch (_) {} };
  hello();
  const asking = setInterval(() => { if (told) clearInterval(asking); else hello(); }, 2000);

  ensureView();
  for (const [name, value] of Object.entries(api)) { try { Exports.register(name, value); } catch (_) {} }
  console.info("[fh-target] ready");
})();
