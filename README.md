# fh-target

> **Version 2.4.3.** Feedback and bug reports are welcome: open an issue or write on [Discord](https://discord.gg/85mqp5gXMh).

Interaction targeting for [ArcaneMP](https://docs.arcane.mp/) servers: look at a player, an NPC, a creature, an object, a piece of
the game's world or a zone, and pick what to do with it. If you know `ox_target` from FiveM, it is the same idea.

It is a library: on its own it only shows the eye. Your scripts add the actions, on the client or on the server.
Free and open source (MIT).

## Install

1. Put this folder in your server's `resources`, named `fh-target`.
2. Start the server. Nothing else is needed: no other resource, no database.

[Foundations](https://github.com/arcane-mp/foundations) is optional. With `hmp-core` running, actions can be kept for a group (staff,
a job...) and staff get a ready-made "player info" action.

## Settings

`data/fh-target.json`, in the server folder, is written the first time the server starts. Restart the resource after a change.

| Setting | As it comes | |
| --- | --- | --- |
| `keys.toggle` | `"mouse4"` | Tap: eye on / off. `""` for none |
| `keys.hold` | `"lalt"` | Eye on while held. `""` for none |
| `keys.select` | `"f"` | Picks the highlighted action |
| `range` | `600` | How far the eye looks, in cm (200 to 1000) |
| `staffInfo` | `true` | The staff "player info" action (needs `hmp-core` or `afk-adminmenu`) |

Key names are the ones ArcaneMP's `Key.bind` takes.

## Try it

A complete client script that adds "Wave" to every player. List `fh-target` in your `resourceDependencies`.

```js
const target = Imports.get("fh-target");
target.addGlobalPlayer([{
  name: "wave", label: "Wave", icon: "hand", distance: 400,
  onSelect: (data) => console.info(`waved at player ${data.entity.id}`),
}], { resource: "my-res" });
```

## In game

With the keys as they come:

| Action | Key |
| --- | --- |
| Eye on / off, **you keep walking** | tap mouse button 4 |
| Eye on only while held | **Left Alt** |
| Move through the actions | **mouse wheel** or **up / down arrows** |
| Pick the highlighted action | **F** |
| Eye off | **Esc** |

The game does not pass key bindings on while Alt is held, so there the wheel may do nothing: the arrow keys and F
are read directly and work. With the eye on, the wheel does not switch spell sets and casting is blocked.

While the eye is on, what you look at shows its actions around the eye in the middle of the screen; they follow your aim.
The actions are icons on a ring: scrolling turns it, and the chosen one is always on the right, with its name. `icon` is a name from
`dist/icons.js` (see "Icons"); without one the action shows a dot. Server options are never
offered on players who are invisible, hidden from you or in another virtual world.

`canInteract` runs several times a second for what you look at: keep it cheap.

## Icons

`hand` `box` `bag` `coins` `key` `door` `search` `eye` `info` `talk` `scroll` `book` `pen` `wand` `potion` `cauldron` `broom` `hat` `owl`
`star` `moon` `heart` `shield` `store` `chair` `bed` `doze` `slump` `food` `apple` `beer` `tea`

One drawing style, 24 x 24 line icons. To add one, write its SVG shapes under a new name in `dist/icons.js`.

## Client options (cosmetic, or checked again by whoever receives them)

```js
const target = Imports.get("fh-target");
const meta = { resource: "my-res" };          // options are removed when this resource stops

target.addGlobalPlayer([{ name: "give", label: "Give item", icon: "hand", distance: 300, serverEvent: "my:event" }], meta);
target.addEntity("worldObject", netId, [{ label: "Open", onSelect: (data) => {} }], meta);
target.addLocal("Barrel", [{ label: "Search", event: "my:clientEvent" }], meta);
target.addSphereZone({ name: "shop", coords: { x, y, z }, radius: 150, options: [{ label: "Browse", onSelect: () => {} }] }, meta);
target.addBoxZone({ coords: { x, y, z }, size: { x: 200, y: 200, z: 200 }, rotation: 90, options: [] }, meta);
target.removeOption("give");
```

`data` is `{ entity, coords, distance, option, hit, ray }`. A client `serverEvent` must be validated by the server that receives it.

`addLocal` also takes a function, `(hit, ray) => true`, in place of a name.

## Server options (role-restricted, or anything that changes the game)

From a **server** script, with `fh-target` in `resourceDependencies`:

```js
const target = Imports.get("fh-target");

target.addGlobalPlayer([{
  name: "arrest", label: "Arrest", distance: 250,
  restricted: { group: "auror", grade: 1 },   // needs hmp-core; "admin" is short for { group: "admin", grade: 0 }
  canInteract: ({ player, entity }) => true,  // optional, may be async
  onSelect: ({ player, entity, distance }) => {},
}], { resource: "my-res" });
```

Also `addGlobalNpc/Beast/Object/Character`, `addEntity(type, id, options, meta)`,
`addSphereZone({ name, coords, radius, options }, meta)`, `removeOption(name)`, `removeZone(id)`, `list()`.
An option can also carry `serverEvent`, `clientEvent` and `args`.

The server checks that the target exists, is in range and in the same virtual world, and checks the group and
`canInteract` both when showing the option and again when it is picked.

Without `hmp-core` nobody is in a group, so an option with `restricted` is offered to nobody and the server log says so: decide in
`canInteract` instead.

Built in: **Staff: player info** on other players, for group `admin` grade 1, or staff of `afk-adminmenu` with the permission `view` (`staffInfo` in the settings).

## Notes

- Registering an option name again replaces the old one.
- The options of a resource go away when it stops, if you pass `{ resource: "its-name" }`.

## Licences

Code: MIT, see `LICENSE`. Font: Spectral, SIL Open Font License (`dist/fonts/OFL-Spectral.txt`). The icons `apple`, `tea` and
`heart` are from Lucide, ISC (`dist/LICENSE-lucide.txt`); the others were drawn for this project.

Unofficial fan project, not affiliated with Warner Bros. Games, Avalanche Software or the ArcaneMP team. It contains no game files.
