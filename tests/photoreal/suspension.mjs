// node tests/photoreal/suspension.mjs: the tyres hold still, settle, squash, sink, stay in range and restart.
import assert from "node:assert/strict";
import { createSuspension } from "../../src/agrisim/viewer3d/js/photoreal/suspension.js";

const ground = (x, y) => 0.03 * Math.sin(x * 9) + 0.02 * Math.cos(y * 7) + (x > 2 ? 0.04 : 0); // a step at 2 m
const at = (x, speed = 0) => ({ x, y: 1, th: 0, speed, rollL: x, rollR: x });
const same = (a, b, tolerance) => Object.keys(a).every((k) => Math.abs(a[k] - b[k]) <= tolerance);

// Paused: no simulated time passes, so nothing moves.
let tyres = createSuspension({ ground });
tyres(0, at(1), 0.2, true);
tyres(0.05, at(1.02), 0.2, false);
const before = tyres(0.1, at(1.04), 0.2, false);
const pressed = { ...tyres.squash };
for (let i = 0; i < 50; i++) assert.deepEqual(tyres(0.1, at(1.04), 0.2, false), before);
assert.deepEqual(tyres.squash, pressed);

// Standing to probe: settles, then stays.
let t = 0.1;
for (let i = 0; i < 180; i++) tyres((t += 1 / 60), at(1.04), 0.2, false);
const settled = tyres((t += 1 / 60), at(1.04), 0.2, false);
for (let i = 0; i < 60; i++) assert.ok(same(tyres((t += 1 / 60), at(1.04), 0.2, false), settled, 0.01));

// A jump lands exactly where a fresh start would: no memory of the old place.
const jumped = tyres(500, at(3), 0.3, true);
const fresh = createSuspension({ ground });
assert.deepEqual(jumped, fresh(500, at(3), 0.3, true));
assert.deepEqual(tyres.squash, fresh.squash);

// Driving over the step: finite, within its travel, and the same at 30 and 120 frames a second.
const drive = (fps) => {
  const run = createSuspension({ ground });
  const rest = createSuspension({ ground });
  let last;
  let most = 0;
  for (let i = 0; i <= 4 * fps; i++) {
    const here = at(1.5 + (i / fps) * 0.4, 0.4);
    last = run(i / fps, here, 0.25, i === 0);
    const aim = rest(i / fps, here, 0.25, true);
    for (const k of Object.keys(last)) {
      assert.ok(Number.isFinite(last[k]));
      assert.ok(Math.abs(last[k] - aim[k]) <= 22 + 1e-6, `${k} is ${last[k] - aim[k]} mm from the ground`);
      assert.ok(run.squash[k] >= 0 && run.squash[k] <= 12);
      most = Math.max(most, run.squash[k]);
    }
  }
  assert.ok(most > 7, `the step squashed the tyres by only ${most} mm`);
  return { ...last, squash: run.squash };
};
const [slow, quick] = [drive(30), drive(120)];
assert.ok(same(slow.squash, quick.squash, 1.5), "frame rate changes the squash");
delete slow.squash;
assert.ok(same(slow, quick, 1.5), "frame rate changes the motion");

// Wet soil lets the tyres in further.
const sink = (vwc) => createSuspension({ ground })(0, at(1), vwc, true).fl;
assert.ok(sink(0.4) < sink(0.15) - 5);

// On level ground every tyre carries an even share: 4 mm of squash, and its foot is on the sunken ground.
const flat = createSuspension({ ground: () => 0 });
const stood = flat(0, at(1), 0.4, true);
for (const k of Object.keys(stood)) {
  assert.ok(Math.abs(flat.squash[k] - 4) < 1e-9);
  assert.ok(Math.abs(stood[k] + flat.squash[k] + 19) < 1e-9); // 19 mm is the full sinkage in wet soil
}

// A wheel sinks less while it rolls, and creeps to its full depth within about a second of standing.
const roll = createSuspension({ ground: () => 0 });
for (let i = 0; i <= 120; i++) tyres = roll(i / 60, at(1 + (i / 60) * 0.4, 0.4), 0.4, i === 0);
const rolling = tyres.fl;
assert.ok(Math.abs(rolling - (stood.fl + 19 * 0.2)) < 0.05);
for (let i = 1; i <= 60; i++) tyres = roll(2 + i / 60, at(1.8), 0.4, false);
assert.ok(tyres.fl < rolling - 3 && tyres.fl > stood.fl - 0.05);
for (let i = 61; i <= 180; i++) tyres = roll(2 + i / 60, at(1.8), 0.4, false);
assert.ok(Math.abs(tyres.fl - stood.fl) < 0.02);

// Turning on the spot rolls both sides, so they do not settle although the rover stands.
const spin = createSuspension({ ground: () => 0 });
for (let i = 0; i <= 60; i++) tyres = spin(i / 60, { ...at(1), rollL: -i / 200, rollR: i / 200 }, 0.4, i === 0);
assert.ok(tyres.fl > stood.fl + 3 && tyres.rr > stood.rr + 3);
console.log("suspension ok");
