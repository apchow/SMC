// The rover: AgriRover V5, the finished model of hardware/rover-v5 (rover-v5.glb, a copy of its
// blender/agrirover_v5.glb, in metres with x forward and y up). Its named parts are sorted into the
// groups that move: rocker beams, wheels, balance bar, the two lift stages and the wiper cartridge.
// V5 keeps V3's wheel, pivot and probe positions, so the motion comes from rover-model.mjs.
// Live weathering adds dust, mud and rain sheen to the model's own materials.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { DIM, rockerPose } from "../rover-model.mjs";
import { at } from "./data.js";

const MM = 0.001;
const WHEEL_R = DIM.wheel.r * MM;
const HALF_BASE = (DIM.wheel.base / 2) * MM;
const HALF_TRACK = (DIM.wheel.track / 2) * MM;
const BAR_X = 120; // V5's balance bar lies at pivot height, D.bar in hardware/rover-v5/model/model.mjs

const WHEEL = /^(wheel|rim|ring|spokes|hub cap|hub badge)\b/;
const BEAM = /^(rocker beam|axle bracket|stub axle|bracket bolt|pivot cap|pivot bolt|pivot ring)\b/;
const BAR = /^(balance bar|bar pin)\b/;
const PROBE = /^(carriage|probe head|probe needle)\b/;

/** Attach live rain wetness + lower-chassis soil dust weathering to a rover material. */
function attachWeathering(mat, envUniforms, { isTyre = false, baseClearcoat = 0.2, baseCoatRough = 0.35 } = {}) {
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, envUniforms);
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nvarying vec3 vRoverWorldPos;")
      .replace("#include <worldpos_vertex>", "#include <worldpos_vertex>\nvRoverWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;");
    shader.fragmentShader = shader.fragmentShader
      .replace(
        "#include <common>",
        `#include <common>
        uniform float uRoverRainWet, uRoverSoilWet, uRoverDust, uRoverGroundY;
        varying vec3 vRoverWorldPos;`,
      )
      .replace(
        "#include <color_fragment>",
        `#include <color_fragment>
        {
          float hAbove = max(0.0, vRoverWorldPos.y - uRoverGroundY);
          // Warm ochre dust when soil is dry, dark mud splatter when soil is wet
          vec3 dirtCol = mix(vec3(0.48, 0.36, 0.24), vec3(0.14, 0.09, 0.06), uRoverSoilWet);
          ${
            isTyre
              ? `// Tyre tread valleys collect heavy desert dust or dark clinging mud
              float groove = clamp(1.0 - dot(diffuseColor.rgb, vec3(3.0)), 0.0, 1.0);
              float coatAmt = clamp((0.28 + 0.52 * groove) * (0.35 + 0.65 * uRoverDust), 0.0, 0.85);
              diffuseColor.rgb = mix(diffuseColor.rgb, dirtCol, coatAmt);`
              : `// Lower chassis & rocker beams pick up light field dust spray near the ground
              float lowDust = (1.0 - smoothstep(0.06, 0.32, hAbove)) * uRoverDust * 0.28;
              diffuseColor.rgb = mix(diffuseColor.rgb, dirtCol, lowDust);`
          }
          // Wet rain darkening on dusty/rubber surfaces
          diffuseColor.rgb *= 1.0 - uRoverRainWet * ${isTyre ? "0.28" : "0.10"};
        }`,
      )
      .replace(
        "#include <roughnessmap_fragment>",
        `#include <roughnessmap_fragment>
        roughnessFactor = clamp(roughnessFactor * mix(1.0, ${isTyre ? "0.45" : "0.62"}, max(uRoverRainWet, uRoverSoilWet * ${isTyre ? "0.7" : "0.0"})), 0.08, 0.98);`,
      );
    if (mat.isMeshPhysicalMaterial) {
      shader.fragmentShader = shader.fragmentShader.replace(
        "#include <lights_physical_fragment>",
        `#include <lights_physical_fragment>
        #ifdef USE_CLEARCOAT
          material.clearcoat = clamp(mix(${baseClearcoat.toFixed(2)}, 0.94, uRoverRainWet), 0.0, 1.0);
          material.clearcoatRoughness = clamp(mix(${baseCoatRough.toFixed(2)}, 0.08, uRoverRainWet), 0.05, 0.6);
        #endif`,
      );
    }
  };
  // three.js cannot see the options above, so without its own key it reuses another material's shader.
  mat.customProgramCacheKey = () => `rover-${isTyre}-${baseClearcoat}-${baseCoatRough}`;
  return mat;
}

/** Load the V5 model and return its root group with `pose()`. */
export async function buildRover(view) {
  const gltf = await new GLTFLoader().loadAsync(new URL("../rover-v5.glb", import.meta.url).href);

  const envUniforms = {
    uRoverRainWet: { value: 0 },
    uRoverSoilWet: { value: 0.3 },
    uRoverDust: { value: 0.35 },
    uRoverGroundY: { value: 0 },
  };

  const root = new THREE.Group();
  const group = (parent, x, y, z) => {
    const g = new THREE.Group();
    g.position.set(x, y, z); // every parent sits at the rover's origin or is offset below
    parent.add(g);
    return g;
  };
  const pivotY = DIM.pivot.z * MM;
  const beams = {
    left: group(root, 0, pivotY, -DIM.beam.y * MM),
    right: group(root, 0, pivotY, DIM.beam.y * MM),
  };
  const bar = group(root, BAR_X * MM, pivotY, 0);
  const stage = group(root, 0, 0, 0);
  const probe = group(root, 0, 0, 0);
  const cartridge = group(root, 0, 0, 0);
  const wheels = [];
  for (const [side, z] of [["left", -HALF_TRACK], ["right", HALF_TRACK]]) {
    for (const x of [HALF_BASE, -HALF_BASE]) {
      const beam = beams[side];
      const spin = group(beam, x, WHEEL_R - beam.position.y, z - beam.position.z);
      wheels.push({ spin, x, z, left: side === "left" });
    }
  }

  const centre = new THREE.Vector3();
  function groupOf(name, mesh) {
    new THREE.Box3().setFromObject(mesh).getCenter(centre);
    if (WHEEL.test(name)) return wheels.find((w) => w.x * centre.x > 0 && w.z * centre.z > 0).spin;
    if (BEAM.test(name)) return centre.z < 0 ? beams.left : beams.right;
    if (BAR.test(name)) return bar;
    if (name === "lift stage") return stage;
    if (PROBE.test(name)) return probe;
    if (name === "wiper cartridge") return cartridge;
    return root;
  }

  // One mesh per material in each moving group: 260 parts would cost 260 draw calls, twice with shadows.
  const batches = new Map();
  const origin = new Map();
  for (const g of [root, ...Object.values(beams), bar, stage, probe, cartridge, ...wheels.map((w) => w.spin)]) {
    origin.set(g, g.getWorldPosition(new THREE.Vector3()));
  }
  gltf.scene.updateMatrixWorld(true);
  gltf.scene.traverse((mesh) => {
    if (!mesh.isMesh) return;
    const name = mesh.userData.name ?? mesh.parent.userData.name ?? mesh.name;
    const g = groupOf(name, mesh);
    const geo = new THREE.BufferGeometry();
    geo.setIndex(mesh.geometry.index);
    for (const key of ["position", "normal"]) geo.setAttribute(key, mesh.geometry.attributes[key].clone());
    geo.applyMatrix4(mesh.matrixWorld);
    const o = origin.get(g);
    geo.translate(-o.x, -o.y, -o.z);
    if (!batches.has(g)) batches.set(g, new Map());
    const byMaterial = batches.get(g);
    if (!byMaterial.has(mesh.material)) byMaterial.set(mesh.material, []);
    byMaterial.get(mesh.material).push(geo);
  });
  const weathered = new Set();
  for (const [g, byMaterial] of batches) {
    for (const [material, geometries] of byMaterial) {
      if (!weathered.has(material)) {
        weathered.add(material);
        attachWeathering(material, envUniforms, {
          isTyre: material.name === "Tyre",
          baseClearcoat: material.clearcoat ?? 0,
          baseCoatRough: material.clearcoatRoughness ?? 0.4,
        });
      }
      const mesh = new THREE.Mesh(mergeGeometries(geometries), material);
      mesh.castShadow = true;
      mesh.receiveShadow = true;
      g.add(mesh);
    }
  }
  view.scene.add(root);

  const lift = new THREE.Vector3();
  return {
    root,
    /** Place the rover on the ground and update live tire/chassis dust, weathering & cartridge slide. */
    pose(here, travel, ground, { vwc = 0.22, rainWet = 0, cartridgeOpen = 0 } = {}) {
      const c = Math.cos(here.th);
      const s = Math.sin(here.th);
      // Slight tire sinkage into soft wet soil matches the GPU rut displacement!
      const sinkMm = (6 + 13 * THREE.MathUtils.clamp((vwc - 0.12) / 0.28, 0, 1));
      const tyre = (u, v) => {
        let h = -Infinity;
        for (const du of [-0.04, 0, 0.04]) h = Math.max(h, ground(here.x + c * (u + du) - s * v, here.y + s * (u + du) + c * v));
        return h / MM - sinkMm;
      };
      const r = rockerPose({ fl: tyre(HALF_BASE, HALF_TRACK), fr: tyre(HALF_BASE, -HALF_TRACK), rl: tyre(-HALF_BASE, HALF_TRACK), rr: tyre(-HALF_BASE, -HALF_TRACK) });
      root.rotation.set(r.roll, here.th, r.pitch, "YZX");
      lift.set(0, DIM.pivot.z * MM, 0).applyEuler(root.rotation);
      root.position.copy(at(here.x, here.y, (r.z + DIM.pivot.z) * MM)).sub(lift);
      beams.left.rotation.z = r.left.rel;
      beams.right.rotation.z = r.right.rel;
      bar.rotation.x = Math.atan2(BAR_X * Math.sin(r.left.rel), DIM.beam.y);
      for (const w of wheels) w.spin.rotation.z = -(w.left ? here.rollL : here.rollR) / WHEEL_R;
      probe.position.y = -travel * MM;
      stage.position.y = probe.position.y / 2; // the belt doubles the middle stage's movement
      // Lateral rod-only cartridge slides +Y in rover coords (-Z in Three.js) clear of the probe head.
      cartridge.position.z = -cartridgeOpen * DIM.cartridge.slideStrokeMm * MM;

      envUniforms.uRoverRainWet.value = rainWet;
      envUniforms.uRoverSoilWet.value = THREE.MathUtils.clamp((vwc - 0.15) / 0.24 + rainWet * 0.45, 0, 1);
      envUniforms.uRoverDust.value = THREE.MathUtils.clamp(0.25 + here.dist / 80, 0.25, 1.0);
      envUniforms.uRoverGroundY.value = r.z * MM;
    },
  };
}
