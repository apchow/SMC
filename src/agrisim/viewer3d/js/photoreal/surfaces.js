// Photoreal finishes for the rover and the plants. Everything is computed in the shader, so no maps
// are fetched. Each finish is a copy of the original material; index.js puts the originals back.
import * as THREE from "three";
import { swap } from "./soil.js";

const HASH = /* glsl */ `
  float phHash(vec3 p) { p = fract(p * vec3(0.1031, 0.103, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.x + p.y) * p.z); }`;
const NOISE = /* glsl */ `${HASH}
  float phNoise(vec3 p) {
    vec3 i = floor(p), f = fract(p);
    f = f * f * (3.0 - 2.0 * f);
    vec2 e = vec2(0.0, 1.0);
    return mix(mix(mix(phHash(i), phHash(i + e.yxx), f.x), mix(phHash(i + e.xyx), phHash(i + e.yyx), f.x), f.y),
               mix(mix(phHash(i + e.xxy), phHash(i + e.yxy), f.x), mix(phHash(i + e.xyy), phHash(i + e.yyy), f.x), f.y), f.z);
  }`;

// A tyre pressed onto level ground. Each tyre mesh turns about its own z axis, and its origin is the
// wheel centre, so the lowest part is found in world space whatever the spin. At squash 0 nothing moves.
const SQUASH = /* glsl */ `
  uniform vec4 uPhSquash; // m, front left, front right, rear left, rear right
  uniform vec4 uPhRoverAt; // x, y, cos and sin of the heading
  void phSquash(inout vec3 n, out vec3 move) {
    vec2 d = vec2(modelMatrix[3].x, -modelMatrix[3].z) - uPhRoverAt.xy;
    vec2 pair = dot(d, uPhRoverAt.zw) > 0.0 ? uPhSquash.xy : uPhSquash.zw;
    float squash = dot(d, vec2(-uPhRoverAt.w, uPhRoverAt.z)) > 0.0 ? pair.x : pair.y;
    vec3 up = vec3(modelMatrix[0].y, modelMatrix[1].y, 0.0); // world up in the wheel's own plane
    float r = length(position.xy), low = -dot(position, up);
    float along = sqrt(max(r * r - low * low, 0.0));
    float wall = smoothstep(0.062, 0.1, r); // nothing moves at the rim
    float lift = low > 0.0 ? max(sqrt(max(0.011664 - along * along, 0.0)) - 0.108 + squash, 0.0) * wall : 0.0;
    float press = squash * smoothstep(0.0, 0.07, low) * exp(-along * along / 0.0032);
    float side = position.z / 0.028;
    float bulge = press * 0.7 * smoothstep(0.062, 0.086, r) * (1.0 - 0.7 * smoothstep(0.088, 0.108, r));
    move = up * lift + vec3(0.0, 0.0, side * bulge);
    // The wall leans out towards its widest point, 86 mm from the hub.
    n = normalize(n + vec3(position.xy / max(r, 0.001), 0.0) * abs(n.z) * press * clamp((r - 0.086) / 0.02, -1.0, 1.0) * 30.0);
  }`;

/** Dust, mud splash, fine paint texture and a water film for one rover material. */
function roverFinish(base, shared) {
  const tyre = base.name === "Tyre";
  const material = base.clone();
  material.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, shared);
    let v = shader.vertexShader;
    v = swap(v, "#include <common>", `#include <common>
      varying vec3 vPhAt;
      varying vec2 vPhHigh; // m above the ground, and how far the surface faces up
      uniform float uPhGround;
      ${tyre ? SQUASH : ""}`);
    if (tyre) {
      v = swap(v, "#include <beginnormal_vertex>", "#include <beginnormal_vertex>\n      vec3 phMove;\n      phSquash(objectNormal, phMove);");
      v = swap(v, "#include <begin_vertex>", "#include <begin_vertex>\n      transformed += phMove;");
    }
    v = swap(v, "#include <worldpos_vertex>", `#include <worldpos_vertex>
      vPhAt = position; // the part's own frame, so dirt turns with a wheel
      vPhHigh = vec2((modelMatrix * vec4(transformed, 1.0)).y - uPhGround, normalize(mat3(modelMatrix) * objectNormal).y);`);
    shader.vertexShader = v;
    let f = shader.fragmentShader;
    f = swap(f, "#include <common>", `#include <common>
      varying vec3 vPhAt;
      varying vec2 vPhHigh;
      uniform vec3 uPhDry, uPhWet;
      uniform float uPhDust, uPhDamp, uPhRain;
      ${NOISE}`);
    f = swap(f, "#include <color_fragment>", `#include <color_fragment>
      float phNear = 1.0 - smoothstep(0.8, 3.5, length(vViewPosition)); // 2 mm grain is gone beyond
      float phFine = 0.5, phCoarse = phNoise(vPhAt * 34.0 + 9.0);
      if (phNear > 0.0) phFine = mix(0.5, phNoise(vPhAt * 520.0), phNear);
      float phSplash = 1.0 - smoothstep(0.02, ${tyre ? "0.3" : "0.24"}, vPhHigh.x + (phCoarse - 0.5) * 0.08);
      float phSettle = smoothstep(0.5, 1.0, vPhHigh.y) * 0.22 * (1.0 - uPhRain);
      float phDirt = clamp((phSplash * ${tyre ? "0.85" : "0.42"} + phSettle) * uPhDust * (0.62 + 0.45 * phFine + 0.3 * phCoarse), 0.0, 0.85);
      diffuseColor.rgb = mix(diffuseColor.rgb, uPhDry * mix(vec3(1.0), uPhWet, uPhDamp) * (0.75 + 0.5 * phFine), phDirt);`);
    f = swap(f, "#include <roughnessmap_fragment>", `#include <roughnessmap_fragment>
      roughnessFactor = clamp(roughnessFactor + (phCoarse - 0.5) * 0.1, 0.04, 1.0);
      roughnessFactor = mix(roughnessFactor, mix(0.95, 0.42, uPhDamp), phDirt);
      roughnessFactor *= 1.0 - 0.55 * uPhRain;`);
    f = swap(f, "#include <metalnessmap_fragment>", "#include <metalnessmap_fragment>\n      metalnessFactor *= 1.0 - phDirt;");
    f = swap(f, "#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      {
        // The same grain as a bump height in metres (Mikkelsen 2010), so it needs no further noise.
        vec3 px = dFdx(vViewPosition), py = dFdy(vViewPosition);
        vec3 ax = cross(py, normal), ay = cross(normal, px);
        float area = dot(px, ax);
        float grain = ${tyre ? "1.3e-4" : "3.0e-5"} * (1.0 + 3.0 * phDirt);
        normal = normalize(abs(area) * normal + sign(area) * grain * (dFdx(phFine) * ax + dFdy(phFine) * ay) + normal * 1e-12);
        if (uPhRain > 0.02 && phNear > 0.0) {
          // Beads of rain stand on the shell: a rounded bump in some of the 9 mm cells.
          vec3 cell = floor(vPhAt * 110.0), in_ = fract(vPhAt * 110.0) - 0.5;
          float bead = step(0.72, phHash(cell)) * smoothstep(0.42, 0.2, length(in_)) * uPhRain;
          normal = normalize(normal + phNear * (viewMatrix * vec4(in_, 0.0)).xyz * bead * 0.9);
        }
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
      uniform float uPhGround;
      uniform vec4 uPhRoverAt;
      ${HASH}`);
    f = swap(f, "#include <alphatest_fragment>", `#include <alphatest_fragment>
      {
        // Leaves between the camera and the rover thin out, so the rover stays in view.
        vec3 phTo = vec3(uPhRoverAt.x, uPhGround + 0.25, -uPhRoverAt.y) - cameraPosition;
        vec3 phLeaf = vPhWorld - cameraPosition;
        float phAlong = dot(phLeaf, phTo) / dot(phTo, phTo);
        // A cone as wide as the rover looks from here, so leaves off to the side stay solid.
        if (phAlong > 0.0 && phAlong < 0.85) diffuseColor.a *= mix(0.25, 1.0, smoothstep(0.28 * phAlong, 0.45 * phAlong, length(phLeaf - phTo * phAlong)));
      }`);
    f = swap(f, "#include <color_fragment>", `#include <color_fragment>
      // Uneven chlorophyll between and across leaflets.
      diffuseColor.rgb *= mix(vec3(0.86, 0.9, 0.8), vec3(1.1, 1.06, 1.0), 0.5 + 0.5 * sin(vPhWorld.x * 23.0) * sin(vPhWorld.y * 19.0 + vPhWorld.z * 21.0));`);
    f = swap(f, "#include <normal_fragment_maps>", `#include <normal_fragment_maps>
      if (uSurfaceWetness > 0.05) {
        vec2 bUv = vLeafUv * 70.0, bIn = fract(bUv) - 0.5;
        float bead = step(0.78, phHash(vec3(floor(bUv), 3.0))) * smoothstep(0.4, 0.15, length(bIn)) * uSurfaceWetness;
        normal = normalize(normal + vec3(bIn, 0.0) * bead * 1.6);
      }`);
    f = swap(f, "#include <opaque_fragment>", `
      {
        float facing = dot(normal, viewMatrix[1].xyz); // the normal's share that points up
        float high = max(vPhWorld.y, 0.0);
        #if NUM_DIR_LIGHTS > 0
          outgoingLight += diffuseColor.rgb * uPhDry * directionalLights[0].color * (0.5 - 0.5 * facing) * exp(-high * 1.5) * 0.1;
        #endif
        outgoingLight *= mix(0.72, 1.0, smoothstep(0.02, 0.55, high));
      }
      #include <opaque_fragment>`);
    shader.fragmentShader = f;
  };
  material.customProgramCacheKey = () => "photoreal-leaf";
  return material;
}

/** Make the finishes. apply() puts them on, revert() takes them off and undo() also frees them. */
export function dress({ rover, leaves, profile, weathered }) {
  const shared = {
    uPhDry: { value: new THREE.Vector3(...profile.dry) },
    uPhWet: { value: new THREE.Vector3(...profile.wet) },
    uPhGround: { value: 0 },
    uPhDust: { value: 0.4 },
    uPhDamp: { value: 0 },
    uPhRain: { value: 0 },
    uPhSquash: { value: new THREE.Vector4() },
    uPhRoverAt: { value: new THREE.Vector4(0, 0, 1, 0) },
  };
  const swaps = [];
  const made = new Map();
  const put = (mesh, finish) => {
    const old = mesh.material;
    if (Array.isArray(old)) return;
    if (!made.has(old)) made.set(old, finish(old, shared));
    swaps.push({ mesh, old, material: made.get(old) });
  };
  // rover.js already weathers the V1 to V3 materials itself.
  if (!weathered) rover.traverse((part) => part.isMesh && put(part, roverFinish));
  if (leaves) put(leaves, leafFinish);
  return {
    uniforms: shared,
    apply: () => swaps.forEach(({ mesh, material }) => (mesh.material = material)),
    revert: () => swaps.forEach(({ mesh, old }) => (mesh.material = old)),
    undo() {
      this.revert();
      made.forEach((material) => material.dispose());
    },
  };
}
