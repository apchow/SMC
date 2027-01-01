// Fetches and decodes soil maps. maps.js runs it as a worker, or calls decode() itself where the
// browser has no module workers.
const FILES = new URL("../../photoreal/soil/", import.meta.url);

/** The files as square RGBA layers in one array, rows from the bottom. */
export async function decode(files, side, signal) {
  const data = new Uint8Array(side * side * 4 * files.length);
  const canvas = typeof OffscreenCanvas === "undefined" ? document.createElement("canvas") : new OffscreenCanvas(side, side);
  canvas.width = canvas.height = side;
  const g = canvas.getContext("2d", { willReadFrequently: true });
  for (const [i, file] of files.entries()) {
    try {
      const res = await fetch(new URL(file, FILES), { signal });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const bitmap = await createImageBitmap(await res.blob(), {
        imageOrientation: "flipY", // as OpenGL normal maps expect
        premultiplyAlpha: "none",
        colorSpaceConversion: "none",
        resizeWidth: side,
        resizeHeight: side,
        resizeQuality: "high",
      });
      g.drawImage(bitmap, 0, 0);
      bitmap.close();
      data.set(g.getImageData(0, 0, side, side).data, i * side * side * 4);
    } catch (err) {
      signal?.throwIfAborted();
      throw new Error(`${file} did not load (${err.message})`);
    }
  }
  return data;
}

if (typeof WorkerGlobalScope !== "undefined") {
  self.onmessage = async ({ data: { files, side } }) => {
    try {
      const pixels = await decode(files, side);
      self.postMessage({ pixels }, [pixels.buffer]);
    } catch (err) {
      self.postMessage({ error: err.message });
    }
  };
}
