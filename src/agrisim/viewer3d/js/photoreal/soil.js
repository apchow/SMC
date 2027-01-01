// Photoreal soil: scanned relief at its measured scale, one dry colour per soil, a wetting curve
// that saturates, sun-traced clod shadows, contact shade under the rover and mirrored puddles.
//
// It rewrites parts of the shader terrain.js already builds, so moisture, tyre tracks, drip bulbs,
// puddles and the data overlays keep one definition. swap() throws when a part it needs has
// changed; the viewer then says so and stays on High.
//
// Fragment texture units: 3 scan arrays + 1 broad layer + 1 mirror + 3 cracked clay + moisture +
// tracks + overlay + sky + shadow = 13 of the 16 WebGL2 guarantees.
import * as THREE from "three";

// Dry colours follow the Munsell names of each soil order and are illustrative, not measured.
// `wet` is the share of the dry colour left when saturated; `darken` how fast it gets there.
// Both are visual: display colour is no measure of volumetric water content.
const PROFILES = {
  loam: { name: "Red-brown loam", dry: [0.142, 0.07, 0.033], wet: [0.42, 0.37, 0.33], darken: 4.2, relief: 0.03 },
  red: { name: "Red sandy loam", dry: [0.2, 0.062, 0.022], wet: [0.44, 0.35, 0.3], darken: 4.6, relief: 0.026 },
  laterite: { name: "Red lateritic soil", dry: [0.165, 0.042, 0.015], wet: [0.45, 0.36, 0.31], darken: 4.2, relief: 0.032 },
  black: { name: "Black cotton soil", dry: [0.066, 0.055, 0.045], wet: [0.34, 0.33, 0.33], darken: 5.4, relief: 0.038 },
  sandy: { name: "Arid sandy loam", dry: [0.3, 0.185, 0.098], wet: [0.5, 0.45, 0.4], darken: 3.4, relief: 0.016 },
  silt: { name: "Alluvial silt loam", dry: [0.19, 0.13, 0.078], wet: [0.42, 0.39, 0.36], darken: 4.4, relief: 0.024 },
};
// scene.json does not name its soil, but its moisture limits (residual, saturated) are one pair per
// file in configs/soils/. Any other pair is drawn as the demo loam.
const BY_LIMITS = { "0.04,0.43": "red", "0.08,0.47": "laterite", "0.12,0.5": "black", "0.02,0.4": "sandy", "0.06,0.46": "silt" };

export function soilProfile(S) {
  const [residual, saturated] = S.vwc_range;
  return { ...PROFILES[BY_LIMITS[`${residual},${saturated}`] ?? "loam"], residual, saturated };
}

const FILES = new URL("../../photoreal/soil/", import.meta.url);

async function pixels(name, size, signal) {
  const res = await fetch(new URL(`${name}.webp`, FILES), { signal });
  if (!res.ok) throw new Error(`${name}.webp did not load (HTTP ${res.status})`);
  const bitmap = await createImageBitmap(await res.blob(), {
    imageOrientation: "flipY", // rows from the bottom, as OpenGL normal maps expect
    premultiplyAlpha: "none",
    colorSpaceConversion: "none",
    resizeWidth: size,
    resizeHeight: size,
    resizeQuality: "high",
  });
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  g.drawImage(bitmap, 0, 0);
  bitmap.close();
  return g.getImageData(0, 0, size, size).data;
}

function finish(tex, anisotropy, srgb) {
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = anisotropy;
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  return tex;
}

/** The scans: colour, normal and AO/roughness/height as two-layer arrays, plus the broad layer. */
export async function loadSoil(renderer, { size, signal }) {
  const anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  const made = [];
  const layers = async (kind, side, srgb) => {
    const data = new Uint8Array(side * side * 4 * 2);
    for (const [i, scan] of ["raked_dirt", "brown_mud"].entries()) {
      data.set(await pixels(`${scan}_${kind}`, side, signal), i * side * side * 4);
    }
    made.push(finish(new THREE.DataArrayTexture(data, side, side, 2), anisotropy, srgb));
    return made.at(-1);
  };
  try {
    const colour = await layers("color", size, true);
    const normal = await layers("normal", size, false);
    const arh = await layers("arh", Math.min(size, 1024), false);
    const broad = finish(new THREE.DataTexture(new Uint8Array(await pixels("dirt_aerial_02_macro", 1024, signal)), 1024, 1024), anisotropy, false);
    made.push(broad);
    return { colour, normal, arh, broad, dispose: () => made.forEach((t) => t.dispose()) };
  } catch (err) {
    made.forEach((t) => t.dispose());
    throw err;
  }
}

/** Replace exactly one piece of shader source, or fail loudly. */
export function swap(source, find, put) {
  const parts = source.split(find);
  if (parts.length !== 2) throw new Error(`the ground shader changed near "${find.trim().slice(0, 48)}"`);
  return parts.join(put);
}

const FUNCTIONS = /* glsl */ `
        uniform sampler2DArray uPhColour, uPhNormal, uPhArh; // 0 raked dirt (2 m), 1 brown mud (1.3 m)
        uniform sampler2D uPhBroad, uPhMirror;
        uniform mat4 uPhMirrorMat;
        uniform vec3 uPhDry, uPhWet, uPhSun;
        uniform vec2 uPhLimits;
        uniform float uPhDarken, uPhRelief, uPhSteps, uPhSeed, uPhMirrorOn;
        uniform vec4 uPhRover; // x, y, cos and sin of the heading

        float phLum(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
        // One scan would repeat every 2 m. Slow noise picks an offset per patch instead, and two
        // offsets are blended only along the border between patches.
        struct PhPatch { vec2 a, b, dx, dy; float w; };
        PhPatch phPatch(vec2 p) {
          float k = sNoise(p * 0.45 + 17.0) * 8.0;
          float i = floor(k);
          return PhPatch(sHash2(vec2(i, 3.7)), sHash2(vec2(i + 1.0, 3.7)), dFdx(p), dFdy(p), smoothstep(0.36, 0.64, k - i));
        }
        vec4 phTex(sampler2DArray t, float layer, vec2 p, PhPatch q) {
          float s = layer < 0.5 ? 0.5 : 0.769;
          vec4 c = textureGrad(t, vec3(p * s + (q.w < 0.5 ? q.a : q.b), layer), q.dx * s, q.dy * s);
          float other = min(q.w, 1.0 - q.w);
          if (other > 0.004) c = mix(c, textureGrad(t, vec3(p * s + (q.w < 0.5 ? q.b : q.a), layer), q.dx * s, q.dy * s), other);
          return c;
        }
        float phHeight(vec2 p, float mud, PhPatch q) {
          float h = 0.5;
          if (mud < 0.97) h = phTex(uPhArh, 0.0, p, q).b;
          if (mud > 0.03) h = mix(h, phTex(uPhArh, 1.0, p, q).b, mud);
          return h;
        }
        // Shade that the shadow map and screen-space AO miss: sky hidden by the tyres and the body.
        float phContact(vec2 p) {
          vec2 d = p - uPhRover.xy;
          vec2 l = abs(vec2(dot(d, uPhRover.zw), dot(d, vec2(-uPhRover.w, uPhRover.z))));
          if (l.x > 1.0 || l.y > 0.9) return 1.0;
          vec2 body = max(l - vec2(0.2, 0.05), 0.0) / 0.17;
          vec2 tyre = (l - vec2(0.17, 0.168)) / vec2(0.072, 0.036);
          return (1.0 - 0.5 * exp(-dot(body, body))) * (1.0 - 0.82 * exp(-dot(tyre, tyre)));
        }
        vec3 phPaint(vec3 scan, vec3 mean) {
          // Detail comes from the scan, the hue mostly from the soil profile.
          return uPhDry * mix(vec3(phLum(scan) / phLum(mean)), scan / mean, 0.3);
        }`;

const RELIEF = /* glsl */ `
        vec3 phUp = normalize(vWNormal);
        vec3 phEast = normalize(vec3(1.0, 0.0, 0.0) - phUp * phUp.x);
        vec3 phNorth = cross(phUp, phEast);
        vec3 phEye = cameraPosition - vWPos;
        float phFar = length(phEye);
        phEye /= phFar;
        PhPatch phQ = phPatch(worldXY);
        float phMud = smoothstep(0.3, 0.85, smoothstep(0.16, 0.39, vwc + dripBulb * 0.16 + uRainWetness * 0.08) * 0.8 + rut * 0.55) * (1.0 - margin);
        // Clods stand out most when dry; rain and wheels press them flat.
        float phDepth = uPhRelief * (1.0 - 0.45 * uRainWetness) * (1.0 - 0.7 * rut) * (1.0 - smoothstep(3.0, 7.0, phFar));
        vec2 phP = worldXY;
        float phTop = 1.0;
        float phLit = 1.0;
        if (phDepth > 0.0008) {
          vec3 e = vec3(dot(phEye, phEast), dot(phEye, phNorth), max(dot(phEye, phUp), 0.0));
          // At grazing angles the shift is limited: a full one would smear the scan into streaks.
          e.xy /= max(e.z, 0.42);
          float n = ceil(mix(uPhSteps, uPhSteps * 0.5, e.z));
          vec2 stride = -e.xy * phDepth / n;
          // Each pixel starts at its own fraction of a step; the paused still averages that away.
          float first = fract(52.9829189 * fract(dot(gl_FragCoord.xy, vec2(0.06711056, 0.00583715))) + uPhSeed * 0.618034);
          float ray = 1.0 - first / n, lastGap = 0.0;
          phP += stride * first;
          float h = phHeight(phP, phMud, phQ);
          for (float i = 0.0; i < n && h < ray; i += 1.0) {
            lastGap = ray - h;
            ray -= 1.0 / n;
            phP += stride;
            h = phHeight(phP, phMud, phQ);
          }
          float over = h - ray;
          phP -= stride * clamp(over / max(over + lastGap, 1e-4), 0.0, 1.0);
          phTop = h;
          // Walk back towards the sun: a clod in the way puts this point in shade.
          vec3 s = vec3(dot(uPhSun, phEast), dot(uPhSun, phNorth), max(dot(uPhSun, phUp), 0.12));
          float block = 0.0;
          for (float i = 1.0; i <= 5.0; i += 1.0) {
            float up = i * 0.13;
            block = max(block, (phHeight(phP + s.xy / s.z * phDepth * up, phMud, phQ) - phTop - up) * (1.25 - i * 0.15));
          }
          phLit = 1.0 - 0.85 * smoothstep(0.0, 0.16, block);
        }
        vec3 phBroad = texture2D(uPhBroad, worldXY / 20.0).rgb;
        vec4 arhA = phTex(uPhArh, 0.0, phP, phQ);
        vec4 arhB = phTex(uPhArh, 1.0, phP, phQ);`;

const WETTING = /* glsl */ `
        // The skin of the soil dries before the depth the probe reads, hence the cube. Darkening is
        // steep at first and then levels off (Lobell and Asner 2002).
        float phFill = clamp((effVwc - uPhLimits.x) / (uPhLimits.y - uPhLimits.x), 0.0, 1.0);
        float phSkin = clamp(max(phFill * phFill * phFill * (0.55 + 0.45 * low), max(uRainWetness * 0.95, dripBulb * 0.9)) + rut * passWet * 0.25, 0.0, 1.0);
        // Past the surveyed field only rain is known, so its moisture fades out over a ragged edge.
        phSkin = mix(phSkin, uRainWetness * 0.85, smoothstep(0.0, 1.3, outDist + (macro - 0.5) * 1.1));
        albedo *= mix(uPhWet, vec3(1.0), exp(-uPhDarken * phSkin));`;

const MIRROR = /* glsl */ `
        #ifdef USE_CLEARCOAT
        if (uPhMirrorOn > 0.5) {
          vec4 m = uPhMirrorMat * vec4(vWPos, 1.0);
          vec3 wobble = (vec4(clearcoatNormal, 0.0) * viewMatrix).xyz;
          vec2 at = m.xy / m.w + wobble.xz * vec2(0.09, 0.05);
          float held = sPuddle * (1.0 - tint.a * uTintAmount * 0.6);
          vec3 seen = min(textureLod(uPhMirror, at, mix(4.0, 0.6, sPuddle)).rgb, vec3(14.0));
          outgoingLight += (seen * Fcc - clearcoatSpecularIndirect) * material.clearcoat * held * phAo;
        }
        #endif
        #include <opaque_fragment>`;

function patchFragment(source) {
  let f = source;
  f = swap(f, "uniform sampler2D uColA, uNorA, uArhA;", "");
  f = swap(f, "uniform sampler2D uColB, uNorB, uArhB;", "");
  f = swap(f, "vec2 rainRipples(", `${FUNCTIONS}\n        vec2 rainRipples(`);
  f = swap(f, "vec4 arhA = sTex(uArhA, sUv);", RELIEF);
  f = swap(f, "vec4 arhB = sTex(uArhB, sUv * 1.25);", "");
  // Averages of the packed scans in linear light, printed by the packing script in docs/PHOTOREAL.md.
  f = swap(f, "vec3 colLoam = sTex(uColA, sUv).rgb * uDryTint;", "vec3 colLoam = phPaint(phTex(uPhColour, 0.0, phP, phQ).rgb, vec3(0.1591, 0.1244, 0.0811));");
  f = swap(f, "vec3 colMud = sTex(uColB, sUv * 1.25).rgb * vec3(0.95, 0.89, 0.82);", "vec3 colMud = phPaint(phTex(uPhColour, 1.0, phP, phQ).rgb, vec3(0.1135, 0.0958, 0.073)) * 0.86;");
  f = swap(f, "vec3 colCrack = sTex(uColC, sUv * 1.12).rgb * vec3(1.12, 0.96, 0.84);", "vec3 colCrack = phPaint(sTex(uColC, sUv * 1.12).rgb, vec3(0.1306, 0.0693, 0.0344)) * 1.12;");
  f = swap(f, "vec3(0.68, 0.56, 0.43), dryDust", "uPhDry * 1.7, dryDust");
  f = swap(f, "albedo *= mix(0.86, 1.12, macro);", "albedo *= mix(0.9, 1.08, macro) * mix(1.0, phBroad.r * 1.99, 0.42);");
  f = swap(f, "vec3 porousDark = pow(max(albedo, vec3(0.002)), vec3(1.0 + 0.68 * surfWet)) * (1.0 - 0.34 * surfWet);", WETTING);
  f = swap(f, "albedo = mix(albedo, porousDark, surfWet);", "");
  f = swap(f, "vec3 nLoam = sNormal(uNorA, sUv);", "vec3 nLoam = phTex(uPhNormal, 0.0, phP, phQ).xyz * 2.0 - 1.0;");
  f = swap(f, "vec3 nMud = sNormal(uNorB, sUv * 1.25);", "vec3 nMud = phTex(uPhNormal, 1.0, phP, phQ).xyz * 2.0 - 1.0;");
  f = swap(f, "tn.xy *= mix(1.45, 0.22, sPuddle);", "tn.xy = (tn.xy * 2.1 + (phBroad.gb * 2.0 - 1.0) * 0.45) * mix(1.0, 0.16, sPuddle);");
  f = swap(f, "* 1.45 * closeFade", "* 0.3 * closeFade");
  f = swap(f, "reflectedLight.indirectSpecular *= mix(1.0, sAO, 0.85);", `reflectedLight.indirectSpecular *= mix(1.0, sAO, 0.85);
        float phAo = phContact(worldXY);
        reflectedLight.indirectDiffuse *= phAo;
        reflectedLight.indirectSpecular *= phAo;
        reflectedLight.directDiffuse *= mix(phLit, 1.0, sPuddle);
        reflectedLight.directSpecular *= mix(phLit, 1.0, sPuddle);`);
  return swap(f, "#include <opaque_fragment>", MIRROR);
}

/** A copy of the ground material that shares its live uniforms and adds the scans. */
export function soilMaterial(base, scans, profile, { steps }) {
  const v = (a) => ({ value: new THREE.Vector3(...a) });
  const uniforms = {
    uPhColour: { value: scans.colour },
    uPhNormal: { value: scans.normal },
    uPhArh: { value: scans.arh },
    uPhBroad: { value: scans.broad },
    uPhMirror: { value: null },
    uPhMirrorMat: { value: new THREE.Matrix4() },
    uPhMirrorOn: { value: 0 },
    uPhDry: v(profile.dry),
    uPhWet: v(profile.wet),
    uPhSun: { value: new THREE.Vector3(0, 1, 0) },
    uPhLimits: { value: new THREE.Vector2(profile.residual, profile.saturated) },
    uPhDarken: { value: profile.darken },
    uPhRelief: { value: profile.relief },
    uPhSteps: { value: steps },
    uPhSeed: { value: 0 },
    uPhRover: { value: new THREE.Vector4(1e4, 1e4, 1, 0) },
  };
  const material = base.clone();
  material.onBeforeCompile = (shader, renderer) => {
    base.onBeforeCompile(shader, renderer);
    Object.assign(shader.uniforms, uniforms);
    shader.fragmentShader = patchFragment(shader.fragmentShader);
  };
  material.customProgramCacheKey = () => "photoreal-soil";
  return { material, uniforms };
}
