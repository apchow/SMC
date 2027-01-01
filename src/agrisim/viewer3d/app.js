// 3D replay of one agrisim survey. Everything shown comes from scene.json (written by
// `agrisim run --view`); the rover is built from rover-model.mjs, the hardware design's model.
// This file wires the modules in js/ together and runs the frame loop.
import { createCamera } from "./js/camera.js";
import { loadSurvey } from "./js/data.js";
import { buildField, buildTrees } from "./js/field.js";
import { createHud } from "./js/hud.js";
import { createLayers, moistureColour } from "./js/layers.js";
import { buildMarkers } from "./js/markers.js";
import { createMinimap } from "./js/minimap.js";
import { createParticles } from "./js/particles.js";
import { buildPlants } from "./js/plants.js";
import { createPlayback } from "./js/playback.js";
import { createRain } from "./js/rain.js";
import { QUALITY, createView } from "./js/render.js";
import { buildRover } from "./js/rover.js";
import { buildScatter } from "./js/scatter.js";
import { createTracks } from "./js/tracks.js";
import { createWind } from "./js/wind.js";
import * as THREE from "three";

const $ = (id) => document.getElementById(id);
const query = new URLSearchParams(location.search);
// A frame, or 60 ms in a background tab (which gets no frames), so loading never stalls.
const nextFrame = () => new Promise((ok) => (requestAnimationFrame(ok), setTimeout(ok, 60)));
// The loading screen ticks off each real step; the browser gets a frame to show it.
async function stage(name, work) {
  const li = document.querySelector(`#loadSteps [data-step="${name}"]`);
  li.className = "now";
  await nextFrame();
  const out = await work();
  li.className = "done";
  return out;
}
// Graphics: ?quality=low|medium|high|photoreal|auto, else the viewer's last choice, else ?prefer=, else auto.
const saved = (() => {
  try {
    return localStorage.getItem("agrisim.quality");
  } catch {
    return null;
  }
})();
let qualityChoice = query.get("quality") ?? saved ?? query.get("prefer") ?? "auto";
const startQuality = { auto: "medium", photoreal: "high" }[qualityChoice] ?? qualityChoice;
const low = startQuality === "low";

let D;
try {
  D = await stage("data", () => loadSurvey(query.get("scene") ?? "run/scene.json"));
} catch (err) {
  const box = $("loadError");
  box.hidden = false;
  box.textContent = `Could not open the survey (${err.message}). `;
  const retry = document.createElement("button");
  retry.textContent = "Try again";
  retry.onclick = () => location.reload();
  box.append(retry);
  document.querySelector('#loadSteps [data-step="data"]').className = "";
  throw err;
}

const compact = matchMedia("(max-width: 835px)");
function inspector(open) {
  $("workspace").classList.toggle("closed", !open);
  $("inspectorBtn").setAttribute("aria-pressed", String(open));
}
inspector(!compact.matches);
compact.onchange = () => inspector(!compact.matches);
$("inspectorBtn").onclick = () => inspector($("workspace").classList.contains("closed"));
$("viewport").addEventListener("pointerdown", () => { if (compact.matches) inspector(false); });
$("objects").addEventListener("beforetoggle", () => {
  $("objects").style.right = `${innerWidth - $("sceneBtn").getBoundingClientRect().right}px`;
});

async function buildScene() {
  const view = await stage("sky", () => createView(D, startQuality));
  const { wind, tracks, field, plants, scatter, layers, rain, particles } = await stage("field", () => {
    const wind = createWind(D);
    const tracks = createTracks(D, { low });
    const field = buildField(view, D, tracks, { low });
    const plants = buildPlants(view, D, wind, { low });
    $("showPlants").onchange = (e) => plants.forEach((mesh) => (mesh.visible = e.target.checked));
    const scatter = buildScatter(view, D, field, wind, { low });
    buildTrees(view, D, wind, { low });
    const layers = createLayers(D, field);
    const rain = createRain(view, D, field, wind, { low });
    const particles = createParticles(view, D, wind, { low });
    return { wind, tracks, field, plants, scatter, layers, rain, particles };
  });
  const { rover, marks } = await stage("rover", async () => ({
    rover: D.S.rover?.visual_model === "v5"
      ? await (await import("./js/rover-v5.js")).buildV5(view)
      : buildRover(view),
    marks: buildMarkers(view, D, wind),
  }));
  marks.colour(moistureColour);
  const cam = createCamera(view, D, { onChange: () => wake() });
  $("showRover").onchange = (e) => (rover.root.visible = e.target.checked);
  $("showMarks").onchange = (e) => (marks.visible = e.target.checked);
  $("showPath").onchange = (e) => (marks.trail.visible = e.target.checked);
  return { view, D, wind, tracks, field, plants, scatter, layers, rain, particles, rover, marks, cam };
}

// When WebGL or a rendering asset is unavailable the same data and playback drive a 2D map.
let world;
try {
  world = await buildScene();
} catch (err) {
  console.warn("3D view unavailable", err);
  document.body.classList.add("flat");
  $("flat").hidden = false;
  $("retry3d").onclick = () => location.reload();
  $("viewport").prepend($("mapCanvas"));
  $("quality").disabled = true;
}
const { view, wind, tracks, field, scatter, layers, rain, particles, rover, marks, cam } = world ?? {};
const hud = createHud(D, view, marks);
const play = createPlayback(D, { playing: !query.has("paused"), speed: 60 });
play.onPreview = hud.preview;
if (query.has("example") && D.N) play.goTo(Math.floor(D.N / 2));
if (query.has("completed")) play.setTime(D.T_END);

let selected = null;
function select(i) {
  selected = i;
  marks?.select(i);
  map.select(i);
}
function inspect(i) {
  select(i);
  if (i != null) play.goTo(i);
}
const map = createMinimap(D, { onPick: inspect, onHover: hud.showTip });
hud.onSelect = inspect;
const setLayer = (i) => layers?.set(i, D.readingsBy(play.t));
if (layers) layers.onPick = setLayer;
function setSheet(name) {
  inspector(name === "now" || name === "map");
  if (name === "map") $("minimap").scrollIntoView({ block: "nearest" });
  if (name === "now") $("inspector").scrollTop = 0;
  if (name === "ground") $("layerButtons").focus();
}

// Auto: watch real frame times for a few seconds and step the quality down (or up) once or twice.
const autoQuality = { frames: 0, sum: 0, checks: 0 };
const qualityPicker = $("quality");
qualityPicker.value = qualityChoice;
qualityPicker.onchange = () => {
  qualityChoice = qualityPicker.value;
  rememberQuality();
  autoQuality.checks = 0;
  if (qualityChoice !== "auto") applyQuality(qualityChoice);
  else dropPhotoreal();
};

// Photoreal lives in js/photoreal/ and is fetched only when chosen. The last preset stays on screen
// until it is ready and comes back, with the reason, if it fails. Playback is never touched.
let photo = null;
let photoLoad = null;
let lastPreset = "high";
function dropPhotoreal() {
  photoLoad?.abort();
  photoLoad = null;
  photo?.dispose();
  photo = null;
  if (view?.quality === QUALITY.photoreal) view.setQuality(lastPreset);
  $("qualityNote").hidden = true;
}
function applyQuality(name) {
  if (!view) return;
  if (name === "photoreal") {
    startPhotoreal();
    return;
  }
  dropPhotoreal();
  view.setQuality(name);
}
async function startPhotoreal({ quietly = false } = {}) {
  if (photo || photoLoad) return;
  $("qualityNote").hidden = true;
  lastPreset = Object.keys(QUALITY).find((n) => QUALITY[n] === view.quality);
  const load = (photoLoad = new AbortController());
  if (!quietly) hud.toast("rain", "Loading Photoreal. The replay carries on meanwhile.");
  try {
    const { enablePhotoreal } = await import("./js/photoreal/index.js");
    const ready = await enablePhotoreal({ ...world, signal: load.signal, wake });
    if (load.signal.aborted) ready.dispose();
    else photo = ready;
    wake();
  } catch (err) {
    if (!load.signal.aborted) photorealFailed(err);
  } finally {
    if (photoLoad === load) photoLoad = null;
  }
}
function photorealFailed(err) {
  console.warn("Photoreal unavailable", err);
  dropPhotoreal();
  qualityChoice = lastPreset;
  qualityPicker.value = lastPreset;
  rememberQuality(); // or every reload would try again, even if Photoreal is what reset the graphics card
  const text = `Photoreal stopped: ${err.message}. Showing ${QUALITY[lastPreset].label} instead.`;
  $("qualityNote").textContent = text;
  $("qualityNote").hidden = false;
  hud.toast("bad", text);
  wake();
}
view?.renderer.domElement.addEventListener("webglcontextlost", () => {
  if (photo || photoLoad) photorealFailed(new Error("the graphics card was reset"));
});
view?.renderer.domElement.addEventListener("webglcontextrestored", () => wake());
function rememberQuality() {
  try {
    localStorage.setItem("agrisim.quality", qualityChoice);
  } catch {
    // private window or blocked storage: the choice just is not remembered
  }
}
function tuneQuality(ms) {
  if (photo || photoLoad || qualityChoice !== "auto" || autoQuality.checks >= 3) return;
  autoQuality.frames++;
  if (autoQuality.frames <= 30) return; // skip start-up frames (shader compiles)
  autoQuality.sum += ms;
  if (autoQuality.frames < 150) return;
  const avg = autoQuality.sum / (autoQuality.frames - 30);
  const names = Object.keys(QUALITY).filter((n) => n !== "photoreal"); // only ever chosen by hand
  const now = names.indexOf(Object.keys(QUALITY).find((n) => QUALITY[n] === view.quality));
  const next = avg > 33 ? now - 1 : avg < 14 ? now + 1 : now;
  if (next !== now && next >= 0 && next < names.length) view.setQuality(names[next]);
  Object.assign(autoQuality, { frames: 0, sum: 0, checks: autoQuality.checks + 1 });
}

addEventListener("keydown", (e) => {
  if ($("help").open || e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target instanceof HTMLButtonElement && e.key === " ") return;
  if (e.target instanceof HTMLSelectElement || (e.target instanceof HTMLInputElement && e.target.type !== "range")) return;
  const key = e.key.toLowerCase();
  if (e.key === " ") {
    e.preventDefault();
    play.setPlaying(!play.playing);
  } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
    e.preventDefault();
    play.jump(e.key === "ArrowRight" ? 1 : -1);
  } else if (e.key === "Home" || e.key === "End") {
    e.preventDefault();
    play.setPlaying(false);
    play.setTime(e.key === "Home" ? 0 : D.T_END);
  } else if (/^[1-5]$/.test(e.key)) setLayer(Number(e.key) - 1);
  else if (key === "f") cam?.set("follow");
  else if (key === "d") cam?.set("drone");
  else if (key === "o") cam?.set("overhead");
  else if (e.key === "?") hud.openHelp(true);
  else if (e.key === "Escape") select(null);
});

let lastNow = performance.now();
let firstFrame = true;
// Pause-and-idle aware loop: when paused with no camera movement, layer fade, or UI input,
// skip WebGL rendering to save GPU/battery and keep wind, rain, ripples, and particles frozen.
let renderUntil = 0;
let wasHidden = document.hidden;
let prevT = -1;
let changes = 0; // anything that may alter a paused picture
const wake = () => { changes++; renderUntil = performance.now() + 800; };
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) {
    wasHidden = true;
    wake();
  }
});
addEventListener("pointermove", (e) => { if (e.buttons) wake(); });
for (const type of ["pointerdown", "wheel", "keydown", "change", "resize", "click"]) {
  addEventListener(type, wake, { passive: true });
}
THREE.DefaultLoadingManager.onLoad = wake;
new ResizeObserver(wake).observe($("viewport"));
let lastTime = -1;
let drawnChanges = -1;

function frame(now) {
  const rawMs = Math.max(0, now - lastNow);
  const dt = Math.min(0.1, rawMs / 1000);
  lastNow = now;
  if (wasHidden) {
    wasHidden = false;
    requestAnimationFrame(frame);
    return;
  }
  const scrubbed = play.consumeScrub();
  if (play.playing || scrubbed || play.t !== lastTime) wake();
  const mustRender = firstFrame || play.playing || scrubbed || play.t !== lastTime || now <= renderUntil || photo?.busy;
  if (document.hidden || !mustRender) {
    requestAnimationFrame(frame);
    return;
  }
  if (world && play.playing && rawMs < 500) tuneQuality(rawMs);
  play.step(dt);
  const t = play.t;
  const moved = play.playing || scrubbed || t !== lastTime;
  const largeJump = prevT >= 0 && Math.abs(t - prevT) > 2.0;
  lastTime = t;
  prevT = t;
  const here = D.pathAt(t);
  const state = D.stopAt(t);
  const k = D.readingsBy(t);

  if (selected != null && selected >= k) select(null);
  hud.status(t, state, here, k, scrubbed);
  hud.points(k, selected);
  play.show(k);
  map.draw(t, k, here, now);
  if (world) {
    if (scrubbed || largeJump) {
      particles.reset();
      marks.resetEffects();
    }
    const envTime = play.envTime;
    const envDt = play.envDt;
    const rainState = rain.update(t, k, cam.controls.target, envTime);
    wind.update(envTime, rainState);
    tracks.update(t, here, state);
    const localVwc = D.moistureAt(here.x, here.y, t);
    rover.pose(here, state ? state.travel : 0, D.ground, {
      vwc: localVwc,
      rainWet: rainState.wetness,
      cartridgeOpen: state?.cartridgeOpen ?? 0,
      tyres: photo?.tyres(t, here, localVwc, scrubbed || largeJump),
    });
    particles.update({
      t,
      dt: play.playing ? envDt : 0,
      simAnimSeconds: envTime,
      here,
      state,
      rainState,
      roverVisible: rover.root.visible,
    });
    const camDist = cam.distance();
    field.soilUniforms.uTintAmount.value = THREE.MathUtils.clamp(camDist / 10, 0.38, 1);
    scatter.update(envTime);
    marks.update({ t, envTime, envDt, playing: play.playing, scrubbed, state, k, markScale: THREE.MathUtils.clamp(camDist / 7, 1, 3.5) });
    marks.setTrailIndex(here.index);
    const fading = layers.paint(k, now);
    const flying = cam.update(now, rover.root.position, dt, play.playing);
    if (fading || flying) wake();
    hud.tags(rover.root.position);
    view.aimShadows(cam.controls.target, camDist);
    if (photo) {
      try {
        photo.frame({ here, rain: rainState, vwc: localVwc, calm: !(moved || fading || flying), changed: changes !== drawnChanges, playing: play.playing, ms: rawMs });
      } catch (err) {
        photorealFailed(err);
        view.render();
      }
    } else view.render();
    drawnChanges = changes;
  }
  if (firstFrame) {
    firstFrame = false;
    document.querySelector('#loadSteps [data-step="first"]').className = "done";
    $("loading").classList.add("done");
    setTimeout(() => $("loading").remove(), 600);
  }
  requestAnimationFrame(frame);
}

if (world) {
  const initRain = D.rainStateAt(play.t);
  const initHere = D.pathAt(play.t);
  tracks.update(play.t, initHere, D.stopAt(play.t));
  rover.pose(initHere, 0, D.ground, { vwc: D.moistureAt(initHere.x, initHere.y, play.t), rainWet: initRain.wetness });
  cam.jumpTo(rover.root.position);
  setLayer(4);
  if (qualityChoice === "photoreal") {
    // Starting in Photoreal: get it ready behind the loading screen instead of drawing High first,
    // which would slow the preparation down. After 90 s the replay starts anyway and it joins later.
    const step = document.querySelector('#loadSteps [data-step="first"]');
    step.className = "now";
    step.textContent = "Preparing Photoreal";
    await Promise.race([startPhotoreal({ quietly: true }), new Promise((ok) => setTimeout(ok, 90000))]);
    lastNow = performance.now();
  }
}
document.querySelector('#loadSteps [data-step="first"]').className = "now";
// Hooks for scripted demos, look-dev captures and tests.
window.viewer = {
  setTime: play.setTime,
  setPlaying: play.setPlaying,
  setSpeed: play.setSpeed,
  setLayer(i) { wake(); setLayer(i); },
  setCam(mode) { wake(); cam?.set(mode); },
  select(i) { wake(); select(i); },
  mapPoint: map.pointOf,
  setSheet,
  openHelp: hud.openHelp,
  get t() {
    return play.t;
  },
  get envTime() {
    return play.envTime;
  },
  get envScale() {
    return play.envScale;
  },
  get playing() {
    return play.playing;
  },
  get windSpeed() {
    return wind?.speed ?? 0;
  },
  get selected() {
    return selected;
  },
  T_END: D.T_END,
  stops: D.stops,
  scene: view?.scene,
  renderer: view?.renderer,
  get composer() {
    return view?.composer;
  },
  draw: () => view?.render(),
  photorealHold: (n) => photo?.hold(n),
  camera: view?.camera,
  controls: cam?.controls,
  setQuality(name) { wake(); applyQuality(name); },
  get quality() {
    return view?.quality.label;
  },
  get photoreal() {
    return photo ? { profile: photo.profile, ...photo.stats } : null;
  },
};
requestAnimationFrame(frame);
