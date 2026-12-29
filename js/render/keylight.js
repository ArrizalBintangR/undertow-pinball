// The light rig shared by the play renderer, the path traced photo mode and the offline baker, so all three expose the same.
// Units: one unit of irradiance = LUX_PER_UNIT lux; radiance follows three.js conventions (diffuse out = albedo / PI * E).
// Pure data: no DOM or three.js import.

export const LUX_PER_UNIT = 40;       // a dim arcade: the key gives about 150 lux, so 9 lm bulbs read as warm pools

// A round softbox above the player's left shoulder. World space (metres), playfield centre is the origin.
// intensity is in three.js SpotLight units (candela / LUX_PER_UNIT): irradiance at distance d is intensity * cos / d^2, no `distance`, decay 2.
export const KEY_LIGHT = {
  position: [-0.70, 1.15, 0.20],
  target: [0, 0, -0.05],
  radius: 0.08,          // emitter disc radius: drives penumbra width
  angle: 0.55,           // SpotLight half angle; covers cabinet and backbox foot
  penumbra: 0.6,
  intensity: 13,
  color: '#fff0dc',
};

// scene.environmentIntensity for assets/hdr/circus_arena_1k.hdr; envRotationY is the yaw applied to the HDRI (radians).
export const ENV_LIGHT = { hdr: 'circus_arena_1k.hdr', intensity: 0.5, rotationY: 0 };

// GI bulb with `lumens` from config GI_BULBS -> three.js PointLight intensity (isotropic) in the same units.
export const bulbIntensity = lumens => lumens / (4 * Math.PI) / LUX_PER_UNIT;
export const BULB_RADIUS = 0.0027;   // frosted glass envelope treated as the emitting sphere, centred at table.giPositions (falls back to GI_BULBS)

// How the play renderer should combine the lightmap (assets/bake/bake.json `layers`):
//   playfield_gi    = environment diffuse (with occlusion) + all bounces + GI bulbs (direct and bounced, lamp gi = 1)
//                     + caustics, including the key light refracted by the ramp and reflected by metal.
//                     It does NOT contain the key light's direct term: the real-time shadowed SpotLight supplies that,
//                     and the acrylic ramp must cast a full shadow because its transmitted light is in the bake.
//   playfield_bulbs = the GI bulbs' share of playfield_gi. For lamp level g use: irradiance = gi - (1 - g) * bulbs.
// So on `playfieldSurface` turn off the diffuse part of the environment and any real-time point lights at the bulbs
// (keep environment specular), or the light is counted twice.
export const LIGHTMAP_EXCLUDES = ['keyDirect', 'dynamicMeshes'];
