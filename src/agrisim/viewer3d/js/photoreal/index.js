// The optional Photoreal preset. app.js imports this file only when the viewer picks Photoreal, so
// the other presets request none of it. High stays on screen until everything here is ready.
//
// It changes how the replay is drawn and nothing else: moisture, rain and drip come from the same
// survey data as in High, and no reading, map, time or path is written.
import * as THREE from "three";
import { tomatoFruitGeometry } from "../plants.js";
import { createDetail } from "./detail.js";
import { createMirror, createStill } from "./light.js";
import { loadMaps } from "./maps.js";
import { soilMaterial, soilProfile } from "./soil.js";
import { dress } from "./surfaces.js";
import { createSuspension } from "./suspension.js";

// While playing, the picture is drawn just small enough to keep this pace. A paused one is full size.
// It aims for a steady 60 a second: a pace in between makes a 60 Hz screen alternate and looks uneven.
const SLOW = 20; // ms per frame
const QUICK = 17.3;
const SIZES = [[1, 4], [0.85, 4], [0.8, 2], [0.7, 2], [0.62, 2], [0.55, 2]]; // share of full size, samples per pixel

const SIZE_KEY = "agrisim.photorealSize";
function rememberedSize() {
  try {
    const n = Number.parseInt(localStorage.getItem(SIZE_KEY), 10);
    if (n >= 0 && n < SIZES.length) return n;
  } catch {
    // blocked storage: start from the middle each time
  }
  return 3;
}
function rememberSize(n) {
  try {
    localStorage.setItem(SIZE_KEY, String(n));
  } catch {
    // see above
  }
}

function plan(renderer) {
  const { maxTextures, maxTextureSize } = renderer.capabilities;
  if (maxTextures < 16 || maxTextureSize < 2048) throw new Error("this graphics chip has too few texture units");
  const small = matchMedia("(max-width: 835px)").matches || (navigator.deviceMemory ?? 8) <= 4 || maxTextureSize < 4096;
  const floats = renderer.extensions.has("EXT_color_buffer_float");
  return small
    ? { size: 1024, steps: 8, still: floats ? 8 : 0 }
    : { size: 2048, steps: 16, still: floats ? 32 : 0 };
}

/**
 * Compile every shader in the background while the old preset keeps playing. Otherwise the first
 * Photoreal frame, and later the first flag or rain drop, would freeze the picture for seconds.
 */
async function compileAhead({ renderer, scene, camera }, ground, soil, finish) {
  // Shaders differ between the screen and a texture, and the scene is drawn into a texture.
  const target = new THREE.WebGLRenderTarget(1, 1, { type: THREE.HalfFloatType });
  const before = renderer.getRenderTarget();
  const plain = ground.material;
  let ready;
  // The new materials are on only while three.js collects them, so no frame is drawn with them yet.
  finish.apply();
  ground.material = soil;
  renderer.setRenderTarget(target);
  try {
    ready = renderer.compileAsync(scene, camera);
  } finally {
    renderer.setRenderTarget(before);
    ground.material = plain;
    finish.revert();
  }
  // Nothing may be drawing yet, and without a flush the browser would not pass the work on.
  const push = setInterval(() => renderer.getContext().flush(), 50);
  try {
    await ready;
  } finally {
    clearInterval(push);
    target.dispose();
  }
}

export async function enablePhotoreal({ view, D, field, plants, rover, cam, signal, wake }) {
  const { renderer, scene } = view;
  const budget = plan(renderer);
  const profile = soilProfile(D.S);
  const scans = await loadMaps(renderer, { size: budget.size, signal });
  signal.throwIfAborted();

  let shaderError = null;
  const report = renderer.debug.onShaderError;
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    shaderError ??= gl.getShaderInfoLog(fragment) || gl.getShaderInfoLog(vertex) || gl.getProgramInfoLog(program) || "unknown shader error";
  };

  const plainGround = field.ground.material;
  const soil = soilMaterial(plainGround, scans, profile, budget);
  const finish = dress({ rover: rover.root, leaves: plants[0], profile, weathered: rover.weathered });
  try {
    await compileAhead(view, field.ground, soil.material, finish);
    signal.throwIfAborted();
  } catch (err) {
    renderer.debug.onShaderError = report;
    finish.undo();
    soil.material.dispose();
    scans.dispose();
    throw err;
  }
  finish.apply();
  // Only what stands above the water is worth mirroring.
  const above = new Set([rover.root, ...plants]);
  const mirror = createMirror(view, scene.children.filter((o) => !o.isLight && !above.has(o) && o.renderOrder !== -1));
  const fruits = plants[3].geometry;
  const detail = createDetail({ scene, ground: field.ground, material: soil.material, simpler: new Map([[fruits, tomatoFruitGeometry(7)]]) });
  const still = budget.still ? createStill(view, budget.still) : null;
  const tyres = createSuspension(D);
  soil.uniforms.uPhMirror.value = mirror.texture;
  soil.uniforms.uPhMirrorMat.value = mirror.matrix;
  view.setQuality("photoreal");

  const ao = view.composer.passes.find((pass) => pass.updateGtaoMaterial);
  const eye = new THREE.Vector3();
  let fresh = false;
  let detailed = false; // the full-resolution soil is in use
  // High-resolution soil replaces the preview when it is ready. If it fails, the preview stays.
  scans.detail((full) => {
    soil.uniforms.uPhColour.value = full.colour;
    soil.uniforms.uPhNormal.value = full.normal;
    soil.uniforms.uPhArh.value = full.arh;
    soil.uniforms.uPhBroad.value = full.broad;
    fresh = detailed = true;
    wake();
  }).catch((err) => console.warn("Photoreal keeps its preview soil", err));

  let level = null;
  let checked = false;
  let held = false;
  let scale = rememberedSize();
  let pace = 0; // smoothed frame time
  let mirrored = false;
  let since = 0; // frames since the size changed
  let before = null; // size and pace ahead of the last reduction
  let rest = 0; // frames without another reduction, after one that did not help
  let patience = 90; // frames of good pace before trying a larger picture, longer after each failure
  let frames = 0;
  let paused = true; // so that at least one frame is drawn, however slow the first ones are
  const u = soil.uniforms;

  function waterLevel(calm) {
    // Water stands in the low ground around the point the camera looks at.
    const { x, z } = cam.controls.target;
    const h = [];
    for (let i = -2; i <= 2; i++) for (let j = -2; j <= 2; j++) h.push(D.ground(x + i * 0.35, -z + j * 0.35));
    const low = h.sort((a, b) => a - b)[4];
    level = level == null || calm ? low : level + (low - level) * 0.12;
    return level;
  }

  function compose() {
    const { composer } = view;
    composer.renderToScreen = false;
    try {
      composer.render();
    } finally {
      composer.renderToScreen = true;
    }
    return composer.readBuffer.texture;
  }

  return {
    profile: profile.name,
    tyres,
    /** Still refining the paused picture: the app should keep drawing. */
    get busy() {
      return paused && !!still && !still.done;
    },
    /** Keep one picture size, for measurements. */
    hold(n) {
      held = n != null;
      if (held) scale = n;
    },
    get stats() {
      return { samples: still?.count ?? 0, wanted: budget.still, scale: SIZES[scale][0], size: budget.size, detailed, mirror: u.uPhMirrorOn.value > 0 };
    },
    frame({ here, rain, vwc, calm, changed, playing, ms }) {
      paused = calm;
      u.uPhSun.value.copy(view.sunDir);
      if (rover.root.visible) u.uPhRover.value.set(here.x, here.y, Math.cos(here.th), Math.sin(here.th));
      else u.uPhRover.value.set(1e4, 1e4, 1, 0);
      const f = finish.uniforms;
      const { fl, fr, rl, rr } = tyres.squash;
      f.uPhSquash.value.set(fl, fr, rl, rr).divideScalar(1000);
      f.uPhRoverAt.value.set(here.x, here.y, Math.cos(here.th), Math.sin(here.th));
      f.uPhGround.value = rover.root.position.y;
      f.uPhRain.value = rain.wetness;
      f.uPhDamp.value = Math.min(1, Math.max(0, (vwc - 0.15) / 0.24 + rain.wetness * 0.45));
      f.uPhDust.value = Math.min(1, 0.3 + here.dist / 90);

      if (playing && ms < 500 && !held) {
        since++;
        if (since > 3) pace = since === 4 ? ms : pace + (ms - pace) * 0.18; // the first frames at a new size are not typical
        if (rest > 0) rest--;
        if (before && since === 45) {
          // Something other than the picture sets the pace, so keep the sharper size.
          if (pace > before.pace * 0.85) {
            scale = before.scale;
            since = 0;
            rest = 3600;
            rememberSize(scale);
          }
          before = null;
        } else if (since > 12 && pace > SLOW && rest === 0 && scale < SIZES.length - 1) {
          before ??= { scale, pace };
          if (since < 300) patience = Math.max(3600, patience * 2); // the larger size did not hold: leave it for a minute
          // Far too slow: go straight to a size that should fit instead of stuttering through each one.
          scale = Math.min(SIZES.length - 1, scale + (pace > SLOW * 2 ? 3 : pace > SLOW * 1.4 ? 2 : 1));
          since = 0;
          rememberSize(scale);
        } else if (since > patience && pace < QUICK && scale > 0) {
          scale--;
          since = 0;
          rememberSize(scale);
        }
      }
      view.setScale(...(playing ? SIZES[scale] : SIZES[0]));
      // Moving pictures take fewer relief steps and leave out screen-space shade, which costs a whole
      // extra pass: phContact() in the soil shader already shades the ground under the rover.
      u.uPhSteps.value = calm ? budget.steps : Math.ceil(budget.steps * 0.4);
      u.uPhShade.value = calm ? 5 : 2;
      ao.enabled = calm;
      detail.update(eye.setFromMatrixPosition(view.camera.matrixWorld), calm);

      if (!calm || changed || fresh) still?.reset();
      fresh = false;
      const settled = calm && still?.count > 0;
      let risky = ++frames <= 4; // new textures or targets may not fit in graphics memory
      if (!settled) {
        const wet = Math.max(rain.wetness, rain.ponding, field.soilUniforms.uDripWet.value) > 0.03 || vwc > 0.32;
        const on = wet && view.sun.shadow.map ? 1 : 0;
        risky ||= on > 0 && !mirrored; // once: asking the card for errors stalls it
        mirrored ||= on > 0;
        u.uPhMirrorOn.value = on;
        // Every third frame is enough: the mirror is looked up with the view it was drawn from.
        if (on && (calm || frames % 3 === 0 || risky)) mirror.render(waterLevel(calm), calm ? 0.5 : 0.4);
      }
      u.uPhSeed.value = calm && still ? still.count : 0;
      if (calm && still && view.sun.shadow.map) { // without shadows yet, draw one plain frame first
        if (!still.done) still.add(compose);
        risky ||= still.count === 1 && !checked;
        checked ||= still.count === 1;
      } else view.render();

      if (shaderError) throw new Error(`a shader did not compile: ${shaderError.trim().split("\n")[0]}`);
      const gl = renderer.getContext();
      if (risky && gl.getError() === gl.OUT_OF_MEMORY) throw new Error("the graphics memory is full");
    },
    dispose() {
      renderer.debug.onShaderError = report;
      renderer.setRenderTarget(null); // a render that threw may have left these changed
      renderer.autoClear = true;
      detail.undo();
      finish.undo();
      ao.enabled = true;
      view.setScale(1);
      soil.material.dispose();
      scans.dispose();
      mirror.dispose();
      still?.dispose();
    },
  };
}
