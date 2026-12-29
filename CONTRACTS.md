# UNDERTOW: browser pinball. Module contracts

Theme: a deep-sea salvage pinball machine. Palette in `js/config.js` (petrol, coral, bone, brass, kelp). The water
theme justifies caustics and volumetrics. The whole table has true real-world metric scale (1 unit = 1 m).

Plain ES modules, no build step. index.html's importmap maps `three`, `three-addons` (HDRLoader, RoundedBoxGeometry,
BufferGeometryUtils), `three-mesh-bvh`, `three-gpu-pathtracer`, `postprocessing`, `n8ao` to `./vendor/*.js`.
three is r187. Import nothing else, load nothing from other hosts. The page also runs in a sandboxed CSP iframe: no
fetch to other hosts, no WASM, no alert, no downloads, localStorage may throw. Files served: .js .css .json .png .jpg .webp .hdr.

Two renderers share one scene graph:
- **Play** (60 fps goal on a normal GPU): rasterised PBR + image based light + baked path traced GI/caustic lightmap + PCSS soft
  shadows + AO + volumetrics + post stack.
- **Photo** (any time the player pauses or presses P): real progressive path tracing of the frozen scene.

## Ownership (edit only your own files; message the lead if a contract is wrong)

| Agent | Files |
|---|---|
| physics | `js/physics.js`, `js/rules.js`, `test/physics.test.mjs`, `test/rules.test.mjs` |
| table | `js/scene/table.js`, `js/scene/art.js`, `test/table.html` |
| materials | `js/scene/materials.js`, `js/scene/textures.js`, `js/scene/ball.js`, `test/materials.html` |
| play renderer | `js/render/play.js`, `js/render/*.js` except photo.js, `test/play.html` |
| photo + bake | `js/render/photo.js`, `tools/bake/*`, `assets/bake/*`, `test/photo.html` |
| shell | `index.html`, `css/*`, `js/ui.js`, `js/audio.js`, `js/input.js`, `test/ui.html` |
| lead | `js/config.js`, `js/main.js`, `vendor/`, `tools/serve.mjs`, `tools/shot.mjs` |

## js/physics.js (pure, deterministic, Node-testable)
`createPhysics({seed}) -> world`
- `world.balls: [{id, x, y, h, vx, vy, q:[x,y,z,w], state:'lane'|'play'|'ramp'|'dead', rampT}]`; h = height of ball centre above wood; q = accumulated rolling orientation in playfield-local three.js axes.
- `world.flippers: {left:{angle,omega,on}, right:{...}}` angle as in config FLIPPERS. `world.drops: [{down:boolean}]`. `world.spinner: {angle, omega}`. `world.plunger: {pull:0..1}`. `world.gate:{angle}`.
- `world.addBall(where='lane')`, `world.setFlipper('left'|'right', on)`, `world.setPlunger(pull)`, `world.releasePlunger()`, `world.nudge(dx, dy)`, `world.resetDrops()`, `world.step(dt)` (internally fixed 1 kHz substeps; caps catch-up at 50 ms)
- `world.drainEvents() -> [{type, id, x, y, v}]`; types: `bumper, sling, drop, rollover, spinner, rampEnter, rampFail, rampExit, wall, flipper, launch, gate, drain`. v = impact speed.
## js/rules.js (pure)
`createRules() -> game`; `game.handle(events, world, dt)`, `game.start(world)`, `game.state: {phase:'attract'|'play'|'over', score, ball, balls:3, mult, multiball, bonus, ballSave, tilt, high}`, `game.lamps: {[INSERTS key]:0..1, gi:0..1, bump0..2:0..1, slingL, slingR}`, `game.messages` (queue of {text, big}; UI shifts them).
## js/scene/materials.js
`async createMaterials({maxAnisotropy, onProgress}) -> mats` keyed: `playfield, wood, cabinet, brushedSteel, chrome, brass, rubber, plastic (SSS), bumperCap (SSS), insert(colorHex) -> material, acrylic (clear ramp), glass, target (SSS), leather, bulb, ball, blackMetal`. All MeshPhysicalMaterial, so both renderers read them; SSS is an onBeforeCompile extension for play and `transmission/thickness/attenuation` values applied by `mats.forPhoto(mat) -> material` for photo.
`mats.stubs()` static export `stubMaterials()` returns the same keys with plain untextured materials and no DOM use, for the Node baker.
## js/scene/ball.js: `createBall(mats) -> THREE.Mesh` radius BALL.r, high poly.
## js/scene/table.js
`createTable(mats) -> {root, playfield, dynamic, lights, setLamps(lamps), sync(world), casters}`; NO DOM at import or inside createTable (Node baker calls it with stub materials). root contains the cabinet in world space with the playfield group pitched by FIELD.pitch; playfield group origin = centre of the wood surface, world height 0; legs go down to y=-(depth+legH). `dynamic` = {flipperL, flipperR, drops[], spinner, plunger, gate, bumperRings[], bumperCaps[]}. Playfield surface mesh is named `playfieldSurface`, uv = (x/W+0.5, y/L), uv1 same (lightmap). Every mesh has a name; meshes that move have `userData.dynamic = true`.
## js/scene/art.js: `paintPlayfield(canvas), paintBackglass(canvas), paintSideArt(canvas), paintApron(canvas)` 2D canvas art (browser only), original artwork.
## js/render/play.js
`createPlay({renderer, scene, camera, table, envMap, lightmap}) -> {render(dt, info), setSize(w,h,dpr), setQuality('low'|'medium'|'high'|'ultra'), settings, dispose}`; info = {balls, flash, paused}
## js/render/photo.js
`createPhoto({renderer, mats}) -> {enter({scene,camera,table}), sample() -> {samples}, exit(), setSize, settings:{fStop, focus, bounces, fog}}`
## assets/bake: `playfield_gi.png` RGBM (alpha=255 opaque file: M in a second PNG `playfield_gi_m.png`) + `bake.json` {range, w, h}
Second pair `playfield_bulbs*` = GI bulbs' share: `irradiance = max(gi - (1-g)*bulbs, 0)`, g = lamps.gi. The key light's direct term is NOT baked. Constants: `js/render/keylight.js`.
Decode `irradiance = rgb * m * range`, same orientation as the playfield uv.
## js/ui.js `createUI({onStart,onPhoto,onQuality,onSetting}) -> {update(state, messages), setPhoto(info|null), setLoading(p, label), setFps(n)}`
## js/audio.js `createAudio() -> {resume(), play(event), setMuted(b), update(state)}` synthesised WebAudio
## js/input.js `createInput(el, handlers{flipper(side,on), plunger(pull), launch(), nudge(dx,dy), start(), photo(), pause(), camera()})` keyboard + touch

## Testing
`node tools/shot.mjs test/foo.html?x=1 out.png 960x640` serves the project and screenshots in headless Chromium (set `window.__ready = true` when drawn). It is software GL on 4 shared cores: use small sizes, few samples; one browser at a time per agent. LOOK at your screenshots and iterate until they'd pass as a product shot. Screenshots go in your scratch dir, never the repo.
