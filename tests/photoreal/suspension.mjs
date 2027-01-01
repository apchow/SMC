// node tests/photoreal/suspension.mjs: the tyre springs hold still, settle, stay in range and restart.
import assert from "node:assert/strict";
import { createSuspension } from "../../src/agrisim/viewer3d/js/photoreal/suspension.js";

const ground = (x, y) => 0.03 * Math.sin(x * 9) + 0.02 * Math.cos(y * 7) + (x > 2 ? 0.04 : 0); // a step at 2 m
const at = (x) => ({ x, y: 1, th: 0 });
const same = (a, b, tolerance) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= tolerance);

// Paused: no simulated time passes, so nothing moves.
let tyres = createSuspension({ ground });
tyres(0, at(1), 0.2, true);
tyres(0.05, at(1.02), 0.2, false);
const before = tyres(0.1, at(1.04), 0.2, false);
for (let i = 0; i < 50; i++) assert.deepEqual(tyres(0.1, at(1.04), 0.2, false), before);

// Standing to probe: settles, then stays.
let t = 0.1;
for (let i = 0; i < 180; i++) tyres((t += 1 / 60), at(1.04), 0.2, false);
const settled = tyres((t += 1 / 60), at(1.04), 0.2, false);
for (let i = 0; i < 60; i++) assert.ok(same(tyres((t += 1 / 60), at(1.04), 0.2, false), settled, 0.01));

// A jump lands exactly where a fresh start would: no memory of the old place.
const jumped = tyres(500, at(3), 0.3, true);
assert.deepEqual(jumped, createSuspension({ ground })(500, at(3), 0.3, true));

// Driving over the step: finite, within its travel, and the same at 30 and 120 frames a second.
const drive = (fps) => {
  const run = createSuspension({ ground });
  const rest = createSuspension({ ground });
  let last;
  for (let i = 0; i <= 4 * fps; i++) {
    const here = at(1.5 + (i / fps) * 0.4);
    last = run(i / fps, here, 0.25, i === 0);
    const aim = rest(i / fps, here, 0.25, true);
    for (const k of Object.keys(last)) {
      assert.ok(Number.isFinite(last[k]));
      assert.ok(Math.abs(last[k] - aim[k]) <= 22 + 1e-6, `${k} is ${last[k] - aim[k]} mm from the ground`);
    }
  }
  return last;
};
assert.ok(same(drive(30), drive(120), 1.5), "frame rate changes the motion");

// Wet soil lets the tyres in further.
const sink = (vwc) => createSuspension({ ground })(0, at(1), vwc, true).fl;
assert.ok(sink(0.4) < sink(0.15) - 5);
console.log("suspension ok");
