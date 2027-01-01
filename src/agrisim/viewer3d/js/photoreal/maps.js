// The Photoreal soil maps in two steps: 512-pixel previews (0.3 MB) that are ready at once, then
// the full scans, decoded in a worker and handed to the graphics card one texture at a time.
import * as THREE from "three";
import { decode } from "./maps-worker.js";

const SCANS = ["raked_dirt", "brown_mud"]; // layer 0 and 1 of every array

function jobs(side, suffix) {
  const small = Math.min(side, 1024);
  const scans = (kind) => SCANS.map((scan) => `${scan}_${kind}${suffix}.webp`);
  return [
    { name: "colour", files: scans("color"), side, srgb: true },
    { name: "normal", files: scans("normal"), side },
    { name: "arh", files: scans("arh"), side: small },
    { name: "broad", files: [`dirt_aerial_02_macro${suffix}.webp`], side: small },
  ];
}

function upload(renderer, { files, side, srgb }, pixels) {
  const tex = files.length > 1 ? new THREE.DataArrayTexture(pixels, side, side, files.length) : new THREE.DataTexture(pixels, side, side);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.generateMipmaps = true;
  tex.anisotropy = Math.min(8, renderer.capabilities.getMaxAnisotropy());
  tex.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  tex.needsUpdate = true;
  renderer.initTexture(tex);
  tex.image.data = null; // it is on the graphics card now; a lost context drops Photoreal anyway
  return tex;
}

/** decode() in a worker. Falls back to this thread when the worker cannot start. */
function startDecoder(signal) {
  const here = ({ files, side }) => decode(files, side, signal);
  if (typeof Worker === "undefined" || typeof OffscreenCanvas === "undefined") return { run: here, stop() {} };
  let worker = new Worker(new URL("./maps-worker.js", import.meta.url), { type: "module" });
  return {
    run: (job) =>
      !worker
        ? here(job)
        : new Promise((ok, no) => {
            signal.addEventListener("abort", () => no(signal.reason), { once: true });
            worker.onmessage = ({ data }) => (data.error ? no(new Error(data.error)) : ok(data.pixels));
            worker.onerror = () => {
              worker.terminate();
              worker = null;
              here(job).then(ok, no);
            };
            worker.postMessage({ files: job.files, side: job.side });
          }),
    stop: () => worker?.terminate(),
  };
}

// Waits for a gap between frames, but not for ever: a busy replay may have none.
const idle = () => new Promise((ok) => (window.requestIdleCallback ? requestIdleCallback(ok, { timeout: 700 }) : setTimeout(ok, 60)));

/**
 * Resolves with the previews { colour, normal, arh, broad }, already on the graphics card, plus
 * detail(onReady), which brings the full maps at `size`, and dispose(). Aborting `signal` is the
 * same as dispose(): everything is released and onReady is never called after it.
 */
export async function loadMaps(renderer, { size, signal }) {
  signal.throwIfAborted();
  const own = new AbortController();
  const made = new Set();
  const release = (textures) => {
    for (const t of textures) {
      t.dispose();
      made.delete(t);
    }
  };
  const dispose = () => {
    own.abort();
    release([...made]);
  };
  signal.addEventListener("abort", dispose, { once: true });
  const keep = (job, pixels) => {
    const tex = upload(renderer, job, pixels);
    made.add(tex);
    return tex;
  };

  const first = {};
  try {
    const wanted = jobs(512, "_preview");
    const pixels = await Promise.all(wanted.map(({ files, side }) => decode(files, side, own.signal)));
    signal.throwIfAborted();
    wanted.forEach((job, i) => (first[job.name] = keep(job, pixels[i])));
  } catch (err) {
    dispose();
    signal.throwIfAborted();
    throw err;
  }

  return {
    ...first,
    /** Resolves once the full maps were handed over, or quietly if disposed. Rejects if one fails; the previews stay usable. */
    async detail(onReady) {
      if (own.signal.aborted) return;
      const full = {};
      const decoder = startDecoder(own.signal);
      try {
        for (const job of jobs(size, "")) {
          const pixels = await decoder.run(job);
          await idle();
          own.signal.throwIfAborted();
          full[job.name] = keep(job, pixels);
        }
      } catch (err) {
        release(Object.values(full));
        if (own.signal.aborted) return;
        throw err;
      } finally {
        decoder.stop();
      }
      onReady(full);
      requestAnimationFrame(() => release(Object.values(first)));
    },
    dispose,
  };
}
