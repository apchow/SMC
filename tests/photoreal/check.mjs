// Browser checks for the Photoreal preset on a real Chrome or Edge.
//   node tests/photoreal/check.mjs <folder with v5/scene.json and monsoon/scene.json> [part of a check's name]
import assert from "node:assert/strict";
import { launch, serve } from "./browser.mjs";

const scenes = process.argv[2];
if (!scenes) throw new Error("Usage: node tests/photoreal/check.mjs <scenes folder>");
const site = await serve(scenes);
const browser = await launch({ width: 640, height: 360 });
const view = (scene, extra = "") => `${site.url}/index.html?scene=/scenes/${scene}/scene.json&quality=high${extra}`;
const READY = "viewer.photoreal && viewer.photoreal.samples > 0";
const NOTE = "!document.getElementById('qualityNote').hidden";
// Direct3D's notes about rounding are not faults, and High logs the second one while maps load.
const faults = (page) => page.problems.filter((p) => !/Program Info Log[^]*warning X\d+|no image data found/.test(p));
const state = `
  const c = viewer.camera, a = [...c.position.toArray(), ...c.quaternion.toArray(), ...viewer.controls.target.toArray()];
  return { t: viewer.t, playing: viewer.playing, speed: document.getElementById("speed")?.value, layer: document.getElementById("layerButtons").value, camera: a.map((v) => +v.toFixed(5)) };`;
// The follow camera rides on the rover, which Photoreal's suspension may seat a few millimetres differently.
function unchanged(now, before, metres) {
  const { camera: a, ...rest } = now;
  const { camera: b, ...wanted } = before;
  assert.deepEqual(rest, wanted);
  a.forEach((v, i) => assert.ok(Math.abs(v - b[i]) <= metres, `the camera moved ${Math.abs(v - b[i])}`));
}
let failed = 0;
const only = process.argv[3];
async function check(name, work, options) {
  if (only && !name.includes(only)) return;
  const page = await browser.page(options);
  const began = Date.now();
  try {
    await work(page);
    console.log(`ok   ${name} (${((Date.now() - began) / 1000).toFixed(0)} s)`);
  } catch (err) {
    failed++;
    console.log(`FAIL ${name}: ${err.message}`);
  }
  await page.close();
}

await check("High asks for no Photoreal file", async (page) => {
  site.log.length = 0;
  await page.open(view("v5", "&paused"));
  await page.run("await new Promise((ok) => setTimeout(ok, 2500))");
  assert.deepEqual(site.log.filter((p) => p.includes("photoreal")), []);
  assert.deepEqual(faults(page), []);
});

await check("opening in Photoreal goes straight there, also as the page's preference", async (page) => {
  for (const how of ["quality", "prefer"]) {
    await page.open(view("v5", "&paused").replace("quality=high", `${how}=photoreal`));
    assert.equal(await page.run("return viewer.quality"), "Photoreal");
    await page.until(READY);
  }
  await page.run("localStorage.setItem('agrisim.quality', 'medium')"); // the visitor's own choice wins
  await page.open(view("v5", "&paused").replace("quality=high", "prefer=photoreal"));
  assert.equal(await page.run("return viewer.quality"), "Medium");
  await page.run("localStorage.clear()");
  assert.deepEqual(faults(page), []);
});

await check("the preview gives way to full detail, and a detail map that fails leaves the preview", async (page) => {
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setQuality('photoreal')");
  await page.until("viewer.photoreal?.detailed");
  await page.run("viewer.setQuality('high')");
  site.blocked.add("brown_mud_normal.webp");
  await page.run("viewer.setQuality('photoreal')");
  await page.until("viewer.photoreal && viewer.photoreal.samples === viewer.photoreal.wanted", 180000);
  site.blocked.clear();
  assert.deepEqual(await page.run(`return [viewer.photoreal.detailed, ${NOTE}]`), [false, false]);
});

await check("playing draws the field in cells and leaves nothing behind", async (page) => {
  await page.open(view("v5", "&paused"));
  const triangles = `const i = viewer.renderer.info; i.autoReset = false; i.reset(); viewer.draw(); const n = i.render.triangles; i.autoReset = true; return n`;
  const plain = await page.run(triangles);
  await page.run("viewer.setQuality('photoreal')");
  await page.until(READY);
  await page.run("viewer.setSpeed(5); viewer.setPlaying(true); await new Promise((ok) => setTimeout(ok, 3000)); viewer.setPlaying(false)");
  const cells = await page.run(triangles);
  assert.ok(cells < plain / 4, `${cells} of ${plain} triangles`);
  await page.run("viewer.setQuality('high'); viewer.setTime(0); await new Promise((ok) => setTimeout(ok, 1500))");
  assert.equal(await page.run(triangles), plain);
  assert.deepEqual(faults(page), []);
});

await check("ten switches keep the replay's place and give the memory back", async (page) => {
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setTime(700); viewer.setLayer(0); await new Promise((ok) => setTimeout(ok, 2500))");
  const before = await page.run(state);
  const memory = "const m = viewer.renderer.info.memory; return [m.textures, m.geometries]";
  let first = null;
  for (let i = 0; i < 10; i++) {
    await page.run("viewer.setQuality('photoreal')");
    await page.until(READY);
    unchanged(await page.run(state), before, 0.005);
    await page.run("viewer.setQuality('high'); await new Promise((ok) => setTimeout(ok, 700))");
    assert.equal(await page.run("return viewer.photoreal"), null);
    const now = await page.run(memory);
    first ??= now;
    assert.deepEqual(now, first, `switch ${i + 1} left textures or geometries behind`);
  }
  unchanged(await page.run(state), before, 0.0001);
  assert.deepEqual(faults(page), []);
});

await check("the still restarts after a seek and finishes", async (page) => {
  await page.open(view("monsoon", "&paused"));
  await page.run("viewer.setTime(1400); viewer.setQuality('photoreal')");
  await page.until("viewer.photoreal && viewer.photoreal.samples === viewer.photoreal.wanted", 180000);
  assert.equal(await page.run("return viewer.photoreal.mirror"), true);
  const again = await page.run(`viewer.setTime(900);
    for (;;) { await new Promise((ok) => requestAnimationFrame(ok)); if (viewer.photoreal.samples < viewer.photoreal.wanted) return viewer.photoreal.samples; }`);
  assert.ok(again < 8);
  await page.run("viewer.setPlaying(true); await new Promise((ok) => setTimeout(ok, 2500))");
  assert.ok((await page.run("return viewer.t")) > 900);
  assert.equal(await page.run("return viewer.photoreal.samples"), 0, "a playing replay must not be averaged");
  assert.deepEqual(faults(page), []);
});

await check("a missing map explains itself and keeps High", async (page) => {
  site.blocked.add("raked_dirt_normal_preview");
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setTime(300); viewer.setQuality('photoreal')");
  await page.until(NOTE);
  site.blocked.clear();
  assert.match(await page.run("return document.getElementById('qualityNote').textContent"), /raked_dirt_normal.*Showing High/);
  assert.equal(await page.run("return viewer.photoreal"), null);
  assert.equal(await page.run("return viewer.t"), 300);
  await page.run("viewer.setQuality('photoreal')");
  await page.until(READY);
  assert.equal(await page.run(`return ${NOTE}`), false, "the old reason must go once it works");
});

await check("Auto after Photoreal leaves it, and a failure returns to the preset shown before", async (page) => {
  const pick = (name) => page.run(`const q = document.getElementById("quality"); q.value = "${name}"; q.onchange()`);
  await page.open(view("v5", "&paused"));
  await pick("medium");
  await pick("photoreal");
  await page.until(READY);
  assert.equal(await page.run("return viewer.quality"), "Photoreal");
  await pick("auto");
  assert.deepEqual(await page.run("return [viewer.quality, viewer.photoreal]"), ["Medium", null]);
  site.blocked.add("brown_mud_color_preview");
  await pick("photoreal");
  await page.until(NOTE);
  site.blocked.clear();
  assert.deepEqual(await page.run(`return [viewer.quality, document.getElementById("quality").value, localStorage.getItem("agrisim.quality")]`), ["Medium", "medium", "medium"]);
});

await check("from Low on a wet field the first still has its reflections", async (page) => {
  await page.open(`${site.url}/index.html?scene=/scenes/monsoon/scene.json&paused&quality=low`);
  await page.run("viewer.setTime(1400); await new Promise((ok) => setTimeout(ok, 1500)); viewer.setQuality('photoreal')");
  await page.until("viewer.photoreal && viewer.photoreal.samples === viewer.photoreal.wanted", 180000);
  assert.equal(await page.run("return viewer.photoreal.mirror"), true);
  assert.deepEqual(faults(page), []);
});

// Many phones can draw to 32-bit float textures but not filter them: a filtered one reads as black.
await check("the still is not black without float filtering", async (page) => {
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setQuality('photoreal')");
  const mean = await page.run(`
    const g = Object.assign(document.createElement("canvas"), { width: 16, height: 16 }).getContext("2d");
    for (;;) { // read right after the app has drawn, in the same frame
      await new Promise((ok) => requestAnimationFrame(ok));
      if ((viewer.photoreal?.samples ?? 0) < 2 || viewer.photoreal.samples >= viewer.photoreal.wanted) continue;
      g.drawImage(viewer.renderer.domElement, 0, 0, 16, 16);
      const p = g.getImageData(0, 0, 16, 16).data;
      return p.reduce((s, v, i) => s + (i % 4 < 3 ? v : 0), 0) / 768;
    }`);
  assert.ok(mean > 25, `mean brightness ${mean}`);
}, { init: `
  const ask = WebGL2RenderingContext.prototype.getExtension;
  WebGL2RenderingContext.prototype.getExtension = function (name) { return name === "OES_texture_float_linear" ? null : ask.call(this, name); };` });

const limit = `
  const get = WebGL2RenderingContext.prototype.getParameter;
  WebGL2RenderingContext.prototype.getParameter = function (name) { return name === this.MAX_TEXTURE_IMAGE_UNITS ? 15 : get.call(this, name); };`;
await check("too few texture units keep High", async (page) => {
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setQuality('photoreal')");
  await page.until(NOTE);
  assert.match(await page.run("return document.getElementById('qualityNote').textContent"), /texture units.*Showing High/);
}, { init: limit });

await check("a lost graphics context falls back to High and recovers", async (page) => {
  await page.open(view("v5", "&paused"));
  await page.run("viewer.setTime(300); viewer.setQuality('photoreal')");
  await page.until(READY);
  await page.run("window.lost = viewer.renderer.getContext().getExtension('WEBGL_lose_context'); lost.loseContext()");
  await page.until(NOTE);
  await page.run("await new Promise((ok) => setTimeout(ok, 500)); lost.restoreContext(); await new Promise((ok) => setTimeout(ok, 3000)); viewer.setLayer(1); viewer.setLayer(4);");
  const lit = await page.run(`viewer.setTime(301); await new Promise((ok) => setTimeout(ok, 1500));
    const gl = viewer.renderer.getContext(); return [gl.isContextLost(), viewer.renderer.info.render.frame > 0, viewer.t]`);
  assert.deepEqual(lit, [false, true, 301]);
});

await check("a small phone with little memory gets the small maps", async (page) => {
  await page.open(view("monsoon", "&paused"));
  await page.run("viewer.setQuality('photoreal')");
  await page.until("viewer.photoreal && viewer.photoreal.samples === viewer.photoreal.wanted", 180000);
  const s = await page.run("return viewer.photoreal");
  assert.deepEqual([s.size, s.wanted], [1024, 8]);
  assert.deepEqual(faults(page), []);
}, { w: 390, h: 700, mobile: true, init: "Object.defineProperty(navigator, 'deviceMemory', { get: () => 2 })" });

await browser.close();
site.close();
if (failed) process.exitCode = 1;
