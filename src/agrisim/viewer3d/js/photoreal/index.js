// The optional Photoreal preset. app.js imports this file only when the viewer picks Photoreal, so
// the other presets request none of it. High stays on screen until everything here is ready.
//
// It changes how the replay is drawn and nothing else: moisture, rain and drip come from the same
// survey data as in High, and no reading, map, time or path is written.
import { createMirror, createStill } from "./light.js";
import { loadSoil, soilMaterial, soilProfile } from "./soil.js";
import { dress } from "./surfaces.js";
import { createSuspension } from "./suspension.js";

const SLOW = 40; // ms per frame above which the picture is drawn smaller while playing
const SCALES = [1, 0.75, 0.55];

function plan(renderer) {
  const { maxTextures, maxTextureSize } = renderer.capabilities;
  if (maxTextures < 16 || maxTextureSize < 2048) throw new Error("this graphics chip has too few texture units");
  const small = matchMedia("(max-width: 835px)").matches || (navigator.deviceMemory ?? 8) <= 4 || maxTextureSize < 4096;
  const floats = renderer.extensions.has("EXT_color_buffer_float");
  return small
    ? { size: 1024, steps: 8, still: floats ? 8 : 0 }
    : { size: 2048, steps: 16, still: floats ? 32 : 0 };
}

export async function enablePhotoreal({ view, D, field, plants, rover, cam, signal }) {
  const { renderer, scene } = view;
  const budget = plan(renderer);
  const profile = soilProfile(D.S);
  const scans = await loadSoil(renderer, { size: budget.size, signal });
  signal.throwIfAborted();

  let shaderError = null;
  const report = renderer.debug.onShaderError;
  renderer.debug.onShaderError = (gl, program, vertex, fragment) => {
    shaderError ??= gl.getShaderInfoLog(fragment) || gl.getShaderInfoLog(vertex) || gl.getProgramInfoLog(program) || "unknown shader error";
  };

  const plainGround = field.ground.material;
  const soil = soilMaterial(plainGround, scans, profile, budget);
  const finish = dress({ rover: rover.root, leaves: plants[0], profile, weathered: rover.weathered });
  // Only what stands above the water is worth mirroring.
  const above = new Set([rover.root, ...plants]);
  const mirror = createMirror(view, scene.children.filter((o) => !o.isLight && !above.has(o) && o.renderOrder !== -1));
  const still = budget.still ? createStill(view, budget.still) : null;
  const tyres = createSuspension(D);
  field.ground.material = soil.material;
  soil.uniforms.uPhMirror.value = mirror.texture;
  soil.uniforms.uPhMirrorMat.value = mirror.matrix;
  view.setQuality("photoreal");

  let level = null;
  let scale = 0;
  let slow = 0;
  let quick = 0;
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
    get stats() {
      return { samples: still?.count ?? 0, wanted: budget.still, scale: SCALES[scale], size: budget.size, mirror: u.uPhMirrorOn.value > 0 };
    },
    frame({ here, rain, vwc, calm, changed, playing, ms }) {
      paused = calm;
      u.uPhSun.value.copy(view.sunDir);
      if (rover.root.visible) u.uPhRover.value.set(here.x, here.y, Math.cos(here.th), Math.sin(here.th));
      else u.uPhRover.value.set(1e4, 1e4, 1, 0);
      const f = finish.uniforms;
      f.uPhGround.value = rover.root.position.y;
      f.uPhRain.value = rain.wetness;
      f.uPhDamp.value = Math.min(1, Math.max(0, (vwc - 0.15) / 0.24 + rain.wetness * 0.45));
      f.uPhDust.value = Math.min(1, 0.3 + here.dist / 90);

      // Keep the replay moving on slower chips; a paused picture is always full size.
      if (playing && ms < 500) {
        slow = ms > SLOW ? slow + 1 : 0;
        quick = ms < SLOW / 2 ? quick + 1 : 0;
        if (slow > 12 && scale < SCALES.length - 1) [scale, slow] = [scale + 1, 0];
        else if (quick > 240 && scale > 0) [scale, quick] = [scale - 1, 0];
      }
      view.setScale(playing ? SCALES[scale] : 1);

      if (!calm || changed) still?.reset();
      const settled = calm && still?.count > 0;
      let risky = ++frames <= 4; // new textures or targets may not fit in graphics memory
      if (!settled) {
        const wet = Math.max(rain.wetness, rain.ponding, field.soilUniforms.uDripWet.value) > 0.03 || vwc > 0.32;
        const on = wet && view.sun.shadow.map ? 1 : 0;
        risky ||= on > u.uPhMirrorOn.value;
        u.uPhMirrorOn.value = on;
        if (u.uPhMirrorOn.value) mirror.render(waterLevel(calm));
      }
      u.uPhSeed.value = calm && still ? still.count : 0;
      if (calm && still && view.sun.shadow.map) { // without shadows yet, draw one plain frame first
        if (!still.done) still.add(compose);
        risky ||= still.count === 1;
      } else view.render();

      if (shaderError) throw new Error(`a shader did not compile: ${shaderError.trim().split("\n")[0]}`);
      const gl = renderer.getContext();
      if (risky && gl.getError() === gl.OUT_OF_MEMORY) throw new Error("the graphics memory is full");
    },
    dispose() {
      renderer.debug.onShaderError = report;
      renderer.setRenderTarget(null); // a render that threw may have left these changed
      renderer.autoClear = true;
      field.ground.material = plainGround;
      finish.undo();
      view.setScale(1);
      soil.material.dispose();
      scans.dispose();
      mirror.dispose();
      still?.dispose();
    },
  };
}
