# Undertow

A deep-sea salvage pinball table for the browser, built at real-world scale with three.js.

**Play: https://arrizalbintangr.github.io/undertow-pinball/**

| Action | Keyboard | Touch |
|---|---|---|
| Flippers | Shift keys, Z and /, or arrow keys | Left and right half of the screen |
| Launch | Hold Space, then let go | Drag down in the lower right |
| Nudge | A, X, D | Swipe up |
| Camera, photo mode, pause | C, P, Esc | Buttons at the top |

Plain ES modules with no build step. During play the table is rasterised with baked, path traced lighting; photo mode path traces the live scene.

```bash
node tools/serve.mjs 8080            # play locally at http://localhost:8080
node --test test/*.test.mjs          # physics and rules tests
node tools/bake/bake.mjs --quality final   # rebake the lighting after changing the table
node tools/build-textures.mjs        # rebuild prepared textures after changing the artwork
```

`CONTRACTS.md` describes the modules. Scanned textures and HDRIs are CC0 from [Poly Haven](https://polyhaven.com), listed in `assets/tex/CREDITS.md`. Libraries in `vendor/`: three.js, three-mesh-bvh and three-gpu-pathtracer (MIT), postprocessing (Zlib), n8ao (CC0).
