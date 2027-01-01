// Loading and speed of High and Photoreal on this machine, as a Markdown table.
//   node tests/photoreal/measure.mjs <scenes folder> [width] [height] [survey] [preset]
import { launch, serve } from "./browser.mjs";

const [scenes, w = "1920", h = "1080", only, onlyPreset] = process.argv.slice(2);
const site = await serve(scenes);
const browser = await launch({ width: +w, height: +h });
const rows = [];
try {
  for (const scene of only ? [only] : ["v5", "monsoon"]) {
    for (const quality of onlyPreset ? [onlyPreset] : ["high", "photoreal"]) {
      const page = await browser.page();
      const began = Date.now();
      await page.open(`${site.url}/index.html?scene=/scenes/${scene}/scene.json&paused&quality=${quality}`);
      if (quality === "photoreal") await page.until("viewer.photoreal && viewer.photoreal.samples > 0");
      const ready = (Date.now() - began) / 1000;
      if (quality === "photoreal") await page.until("viewer.photoreal.detailed");
      const m = await page.run(`
        const files = performance.getEntriesByType("resource");
        const bytes = files.reduce((s, f) => s + f.decodedBodySize, 0);
        viewer.setTime(${scene === "monsoon" ? 1300 : 700});
        viewer.setSpeed(5);
        await new Promise((ok) => setTimeout(ok, 2000));
        viewer.setPlaying(true);
        const frame = () => new Promise((ok) => requestAnimationFrame(ok));
        for (const start = performance.now(); performance.now() - start < 9000; ) await frame(); // let the picture size settle
        const ms = [];
        for (let last = performance.now(), start = last; performance.now() - start < 8000; ) {
          const now = await frame();
          ms.push(now - last);
          last = now;
        }
        viewer.setPlaying(false);
        ms.shift();
        ms.sort((a, b) => a - b);
        return { mb: bytes / 1e6, median: ms[ms.length >> 1], p95: ms[Math.floor(ms.length * 0.95)], textures: viewer.renderer.info.memory.textures, heap: performance.memory ? performance.memory.usedJSHeapSize / 1e6 : 0, triangles: viewer.renderer.info.render.triangles, scale: viewer.photoreal?.scale ?? 1, gpu: viewer.renderer.getContext().getExtension("WEBGL_debug_renderer_info") && viewer.renderer.getContext().getParameter(0x9246), agent: navigator.userAgent };`);
      rows.push(`| ${scene} | ${quality} | ${ready.toFixed(1)} | ${m.mb.toFixed(1)} | ${m.median.toFixed(0)} | ${m.p95.toFixed(0)} | ${m.scale} | ${m.textures} |`);
      if (rows.length === 1) console.log(`${m.gpu}\n${m.agent.split(" ").slice(-2).join(" ")}, ${w} x ${h}, pixel ratio 1, playing at 5x\n\n| Survey | Preset | Ready (s) | Data read (MB) | Median frame (ms) | p95 (ms) | Picture scale | Textures |\n|---|---|---|---|---|---|---|---|`);
      console.log(rows.at(-1));
      await page.close();
    }
  }
} finally {
  await browser.close();
  site.close();
}
