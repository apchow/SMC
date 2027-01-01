// Photoreal finishes for the rover and the plants. Everything is computed in the shader, so no maps
// are fetched. Each finish is a copy of the original material; index.js puts the originals back.
import * as THREE from "three";
import { swap } from "./soil.js";

const NOISE = /* glsl */ `
  float phHash(vec3 p) { p = fract(p * vec3(0.1031, 0.103, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }
  float phNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 e = vec2(0.0, 1.0);
    return mix(mix(mix(phHash(i), phHash(i + e.yxx), f.x), mix(phHash(i + e.xyx), phHash(i + e.yyx), f.x), f.y),
               mix(mix(phHash(i + e.xxy), phHash(i + e.yxy), f.x), mix(phHash(i + e.xyy), phHash(i + e.yyy), f.x), f.y), f.z);
  }`;

/** Dust, mud splash, fine paint texture and a water film for one rover material. */
function roverFinish(base, shared) {
  const tyre = base.name === "Tyre";
  const material = base.clone();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    let v = shader.vertexShader;
    v = swap(v, "#include <common>", "#include <common>\nvarying vec3 vPhAt, vPhWorld, vPhFace;");
    v = swap(v, "#include <worldpos_vertex>", `#include <worldpos_vertex>
      vPhAt = position; // the part's own frame, so dirt turns with a wheel
      vPhWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      vPhFace = normalize(mat3(modelMatrix) * objectNormal);`);
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    f = swap(f, "#include <common>", `#include <common>
      varying vec3 vPhAt, vPhWorld, vPhFace;
      uniform vec3 uPhDry, uPhWet;
      uniform float uPhGround, uPhDust, uPhDamp, uPhRain;
      ${NOISE}`);
    f = swap(f, "#include <color_fragment>", `#include <color_fragment>
      float phFine = phNoise(vPhAt * 900.0) * 0.5 + phNoise(vPhAt * 310.0) * 0.5, phCoarse = phNoise(vPhAt * 34.0 + 9.0);
      float phHigh = vPhWorld.y - uPhGround;
      float phSplash = 1.0 - smoothstep(0.02, ${tyre ? "0.3" : "0.24"}, phHigh + (phCoarse - 0.5) * 0.08);
      float phSettle = smoothstep(0.5, 1.0, vPhFace.y) * 0.22 * (1.0 - uPhRain);
      float phDirt = clamp((phSplash * ${tyre ? "0.85" : "0.42"} + phSettle) * uPhDust * (0.62 + 0.45 * phFine + 0.3 * phCoarse), 0.0, 0.85);
      diffuseColor.rgb = mix(diffuseColor.rgb, uPhDry * mix(vec3(1.0), uPhWet, uPhDamp) * (0.75 + 0.5 * phFine), phDirt);`);
    f = swap(f, "#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor + (phCoarse - 0.5) * 0.1, 0.04, 1.0);
      roughnessFactor = mix(roughnessFactor, mix(0.95, 0.42, uPhDamp), phDirt);
      roughnessFactor *= 1.0 - 0.55 * uPhRain;`);
    f = swap(f, "#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n      metalnessFactor *= 1.0 - phDirt;");
    f = swap(f, "#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      {
        float near = 1.0 - smoothstep(0.8, 3.5, length(vViewPosition));
        vec3 grain = vec3(phFine, phNoise(vPhAt * 260.0 + 31.0), phNoise(vPhAt * 260.0 + 67.0)) - 0.5;
        // Beads of rain stand on the shell: a rounded bump in some of the 9 mm cells.
        vec3 cell = floor(vPhAt * 110.0), in_ = fract(vPhAt * 110.0) - 0.5;
        float bead = step(0.72, phHash(cell)) * smoothstep(0.42, 0.2, length(in_)) * uPhRain;
        normal = normalize(normal + near * (grain * ${tyre ? "0.2" : "0.045"} * (1.0 + 3.0 * phDirt) + (viewMatrix * vec4(in_, 0.0)).xyz * bead * 0.9));
      }`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => `photoreal-rover-${tyre}`;
  return material;
}

/** Leaves: smooth cut edges, light bounced off the soil, shade inside the canopy and rain beads. */
function leafFinish(base, shared) {
  const material = base.clone();
  material.alphaToCoverage = true; // the 4x MSAA target then resolves leaf edges
  material.onBeforeCompile = (shader, renderer) => {
    base.onBeforeCompile(shader, renderer);
    Object.assign(shader.uniforms, shared);
    let v = shader.vertexShader;
    v = swap(v, "#include <common>", "#include <common>\nvarying vec3 vPhWorld;");
    v = swap(v, "#include <worldpos_vertex>", `#include <worldpos_vertex>
      #ifdef USE_INSTANCING
        vPhWorld = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
      #else
        vPhWorld = (modelMatrix * vec4(transformed, 1.0)).xyz;
      #endif`);
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    f = swap(f, "#include <common>", `#include <common>
      varying vec3 vPhWorld;
      uniform vec3 uPhDry;
      ${NOISE}`);
    f = swap(f, "#include <color_fragment>", `#include <color_fragment>
      // Uneven chlorophyll between and across leaflets.
      diffuseColor.rgb *= mix(vec3(0.86, 0.9, 0.8), vec3(1.1, 1.06, 1.0), phNoise(vPhWorld * 23.0));`);
    f = swap(f, "#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      if (uSurfaceWetness > 0.05) {
        vec2 bUv = vLeafUv * 70.0, bIn = fract(bUv) - 0.5;
        float bead = step(0.78, phHash(vec3(floor(bUv), 3.0))) * smoothstep(0.4, 0.15, length(bIn)) * uSurfaceWetness;
        normal = normalize(normal + vec3(bIn, 0.0) * bead * 1.6);
      }`);
    f = swap(f, "#include <opaque_fragment>", `
      {
        vec3 face = (vec4(normal, 0.0) * viewMatrix).xyz;
        float high = max(vPhWorld.y, 0.0);
        #if NUM_DIR_LIGHTS > 0
          outgoingLight += diffuseColor.rgb * uPhDry * directionalLights[0].color * (0.5 - 0.5 * face.y) * exp(-high * 1.5) * 0.1;
        #endif
        outgoingLight *= mix(0.72, 1.0, smoothstep(0.02, 0.55, high));
      }
      #include <opaque_fragment>`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => "photoreal-leaf";
  return material;
}

/** Swap in the finishes. Returns the live uniforms and undo(). */
export function dress({ rover, leaves, profile, weathered }) {
  const shared = {
    uPhDry: { value: new THREE.Vector3(...profile.dry) },
    uPhWet: { value: new THREE.Vector3(...profile.wet) },
    uPhGround: { value: 0 },
    uPhDust: { value: 0.4 },
    uPhDamp: { value: 0 },
    uPhRain: { value: 0 },
  };
  const undo = [];
  const made = new Map();
  const put = (mesh, finish) => {
    const old = mesh.material;
    if (Array.isArray(old)) return;
    if (!made.has(old)) made.set(old, finish(old, shared));
    mesh.material = made.get(old);
    undo.push(() => (mesh.material = old));
  };
  // rover.js already weathers the V1 to V3 materials itself.
  if (!weathered) rover.traverse((part) => part.isMesh && put(part, roverFinish));
  if (leaves) put(leaves, leafFinish);
  return {
    uniforms: shared,
    undo() {
      undo.forEach((back) => back());
      made.forEach((material) => material.dispose());
    },
  };
}
