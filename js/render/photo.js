// Photo mode entry point. The path tracer (js/render/phototracer.js with three-gpu-pathtracer and three-mesh-bvh, roughly half a
// megabyte of script) is only fetched when photo mode is opened for the first time, so normal play does not pay for it.
const FOG = 0.10;

export function createPhoto({ renderer, mats, envMap = null }) {
  // `settings` restart the accumulation as needed; `look` only changes the final composite and matches the play renderer.
  const values = { fStop: 4, focus: 'auto', bounces: 7, fog: FOG, blades: 7, target: 1500, resolution: 1, photonCaustics: true };
  const look = { exposure: 1, bloom: 0.06, vignette: 1, chromaticAberration: 0.003, grain: 0.035, denoise: 1 };
  const settings = {}; let impl = null, size = null, ticket = 0, active = false;
  for (const k of Object.keys(values)) Object.defineProperty(settings, k, {
    enumerable: true, get: () => values[k],
    set: v => { if (k === 'fog') v = v === true ? FOG : +v || 0; if (values[k] === v) return; values[k] = v; impl?.changed(k); },
  });
  Object.defineProperty(settings, 'focusAt', { enumerable: true, get: () => null, set: p => { if (p) impl?.pick(p.x, p.y); } });   // click to focus, in NDC

  return {
    settings, look,
    // Resolves once the tracer runs; rejects with a readable message when the device cannot do it, with the live scene restored.
    async enter(args) {
      const mine = ++ticket; active = true;
      try {
        args.onProgress?.(0.02, 'Loading the path tracer');
        const { createTracer } = await import('./phototracer.js');
        if (mine !== ticket) throw new Error('Photo mode was closed while loading.');
        impl ??= createTracer({ renderer, mats, envMap, values, look, settings });
        if (size) impl.setSize(...size);
        await impl.enter(args);
      } catch (e) { if (mine === ticket) { active = false; impl?.exit(); } throw e; }
    },
    sample: () => (active && impl ? impl.sample() : { samples: 0, target: values.target, done: false }),
    exit() { ticket++; active = false; values.focus = 'auto'; impl?.exit(); },     // a picked focus belongs to one picture
    setSize(w, h, dpr = 1) { size = [w, h, dpr]; impl?.setSize(w, h, dpr); },
    pick: (x, y) => impl?.pick(x, y) ?? null,
    capture: (type, q) => impl?.capture(type, q) ?? null,
    get active() { return active; },
  };
}
