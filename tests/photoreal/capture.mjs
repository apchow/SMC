// Matched pictures of High and Photoreal: same survey, time, camera, weather and exposure.
//   node tests/photoreal/capture.mjs <scenes folder> <output folder> [width] [height] [view ...]
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { launch, serve } from "./browser.mjs";

// at: "stop:n" is the reading at the first stop from n on where the rover stands along the rows,
// "drive:n" the drive after it, or seconds.
// eye: camera position from the rover (m, x along the rows, up, across); look: height it looks at.
const VIEWS = {
  tyre: { scene: "v5", at: "drive:6", eye: [0.62, 0.17, 0.4], look: 0.07 },
  dry: { scene: "v5", at: "stop:4", eye: [-1.25, 0.62, 0.34], look: 0.1 },
  probe: { scene: "v5", at: "stop:9", eye: [0.02, 0.12, 0.44], look: 0.09 },
  kolar: { scene: "kolar", at: "drive:5", eye: [-1.25, 0.62, 0.34], look: 0.1 },
  black: { scene: "black", at: "drive:4", eye: [-1.25, 0.62, 0.34], look: 0.1 },
  rain: { scene: "monsoon", at: "rain", eye: [-1.25, 0.5, 0.34], look: 0.1 },
  after: { scene: "monsoon", at: "after", eye: [-1.1, 0.34, 0.36], look: 0.08 },
  drip: { scene: "drip", at: "drip", eye: [-1.25, 0.55, 0.34], look: 0.08 },
  field: { scene: "v5", at: "drive:12", cam: "overhead" },
  hard: { scene: "hard", at: "drive:5", eye: [-1.25, 0.62, 0.34], look: 0.1 },
  map: { scene: "v5", at: "drive:40", cam: "overhead", layer: 0 },
};
const TIME = `
  const S = await (await fetch(new URLSearchParams(location.search).get("scene"))).json();
  const when = (at) => {
    if (typeof at === "number") return at;
    const [kind, n] = at.split(":");
    const stops = viewer.stops;
    const heading = (t) => S.path.th[Math.max(0, S.path.t.findIndex((x) => x >= t))];
    const middle = (i) => (kind !== "drive" ? stops[i].start + (stops[i].reveal - stops[i].start) * 0.97 : (stops[i].t + stops[i + 1].start) / 2);
    if (kind === "stop" || kind === "drive") {
      let i = +n;
      while (Math.abs(Math.sin(heading(middle(i)))) > 0.1) i++;
      return middle(i);
    }
    if (kind === "drip") { // the last reading between the rows while the emitters run
      const e = S.physics.irrigation[0];
      return stops.map((s, i) => middle(i)).filter((t) => t > e.start_s + 90 && t < e.start_s + e.duration_s && Math.abs(Math.sin(heading(t))) < 0.1 && S.path.x[S.path.t.findIndex((x) => x >= t)] < S.field.length_x - 4).at(-1);
    }
    const e = S.rain[0];
    const t = kind === "after" ? e.start_s + e.duration_s + 45 : e.start_s + e.duration_s * 0.8;
    return Math.min(t, viewer.T_END - 1);
  };`;

const [scenes, out, w = "3840", h = "2160", ...names] = process.argv.slice(2);
if (!out) throw new Error("Usage: node tests/photoreal/capture.mjs <scenes> <output> [width] [height] [view ...]");
await mkdir(out, { recursive: true });
const site = await serve(scenes);
const browser = await launch({ width: +w, height: +h });
try {
  for (const name of names.length ? names : Object.keys(VIEWS)) {
    const v = VIEWS[name];
    const page = await browser.page();
    await page.open(`${site.url}/index.html?scene=/scenes/${v.scene}/scene.json&paused&quality=high`);
    await page.run(`${TIME}
      document.getElementById("workspace").classList.add("closed");
      viewer.setPlaying(false);
      viewer.setTime(when(${JSON.stringify(v.at)}));
      ${v.cam ? `viewer.setCam("${v.cam}");` : ""}
      ${v.layer == null ? "" : `viewer.setLayer(${v.layer});`}
      const c = viewer.controls;
      for (let still = 0, x = NaN; still < 12; ) { // until the camera has caught up with the rover
        await new Promise((ok) => setTimeout(ok, 120));
        still = c.target.x === x ? still + 1 : 0;
        x = c.target.x;
      }
      ${v.eye ? `
      const at = c.target.clone();
      viewer.setCam("free");
      c.minDistance = 0.1;
      const ground = at.y - 0.25;
      c.target.set(at.x, ground + ${v.look}, at.z);
      viewer.camera.position.set(at.x + ${v.eye[0]}, ground + ${v.eye[1]}, at.z + ${v.eye[2]});` : ""}
      for (const first = viewer.renderer.info.render.frame; viewer.renderer.info.render.frame < first + 60; ) { // many passes per picture
        dispatchEvent(new Event("click"));
        await new Promise((ok) => setTimeout(ok, 200));
      }
      await new Promise((ok) => setTimeout(ok, 1200));`);
    await writeFile(join(out, `${name}-high.jpg`), await page.shot());
    const began = Date.now();
    await page.run(`viewer.setQuality("photoreal")`);
    await page.until("viewer.photoreal?.detailed && viewer.photoreal.samples >= viewer.photoreal.wanted", 240000, "the finished still");
    await page.run(`document.getElementById("toasts").replaceChildren()`);
    await writeFile(join(out, `${name}-photoreal.jpg`), await page.shot());
    console.log(name, `${((Date.now() - began) / 1000).toFixed(1)} s`, JSON.stringify(await page.run("return viewer.photoreal")), page.problems.length ? page.problems : "");
    await page.close();
  }
} finally {
  await browser.close();
  site.close();
}
