// How each tyre follows the ground in Photoreal. A soft tyre rests on the higher parts of its
// contact patch, sinks more where the soil is wet or the rover leans on it, and settles through a
// damped spring stepped at a fixed rate in simulated time. So it holds still when the replay is
// paused or the rover stands to probe, and starts afresh after a jump.
//
// Spring, damping and sinkage are visual estimates: no force or rut depth has been measured. The
// recorded path, times and readings are never changed.
import { DIM } from "../../rover-model.mjs";

const HALF_BASE = DIM.wheel.base / 2000;
const HALF_TRACK = DIM.wheel.track / 2000;
const WHEELS = [["fl", 1, 1], ["fr", 1, -1], ["rl", -1, 1], ["rr", -1, -1]];
const ALONG = [-0.05, -0.025, 0, 0.025, 0.05]; // m, contact patch of a foam-filled 8.5 in tyre
const ACROSS = [-0.018, 0, 0.018];
const STEP = 1 / 120; // s
const OMEGA = 2 * Math.PI * 5; // rad/s
const DAMPING = 0.75;
const TRAVEL = 22; // mm the spring may lag behind the ground
const HEIGHT = 0.25; // m, centre of mass

export function createSuspension(D) {
  const now = {};
  const speed = { fl: 0, fr: 0, rl: 0, rr: 0 };
  let last = null;
  let target = null;
  let left = 0;

  function rest(here, vwc) {
    const c = Math.cos(here.th);
    const s = Math.sin(here.th);
    const out = {};
    for (const [name, front, side] of WHEELS) {
      const heights = [];
      for (const du of ALONG) {
        for (const dv of ACROSS) {
          const u = front * HALF_BASE + du;
          const v = side * HALF_TRACK + dv;
          heights.push(D.ground(here.x + c * u - s * v, here.y + s * u + c * v));
        }
      }
      heights.sort((a, b) => b - a);
      out[name] = (heights.slice(0, 5).reduce((sum, h) => sum + h, 0) / 5) * 1000;
    }
    // Weight moves to the lower wheels on a slope: 1 is an even share.
    const pitch = (out.fl + out.fr - out.rl - out.rr) / 2 / DIM.wheel.base;
    const roll = (out.fl + out.rl - out.fr - out.rr) / 2 / DIM.wheel.track;
    const soft = 6 + 13 * Math.min(1, Math.max(0, (vwc - 0.12) / 0.28));
    for (const [name, front, side] of WHEELS) {
      const share = 1 - (front * pitch * HEIGHT) / HALF_BASE / 2 - (side * roll * HEIGHT) / HALF_TRACK / 2;
      out[name] -= soft * Math.min(1.6, Math.max(0.5, share));
    }
    return out;
  }

  /** Tyre heights in mm for rockerPose(). */
  return function tyres(t, here, vwc, jumped) {
    const dt = last == null ? Infinity : t - last;
    if (dt === 0 && !jumped) return { ...now };
    const aim = rest(here, vwc);
    last = t;
    if (jumped || dt < 0 || dt > 0.5) {
      // A jump, or so much simulated time per frame that the spring has long settled.
      Object.assign(now, aim);
      for (const [name] of WHEELS) speed[name] = 0;
      left = 0;
    } else {
      left += dt;
      const steps = Math.floor(left / STEP);
      left -= steps * STEP;
      for (let i = 1; i <= steps; i++) {
        for (const [name] of WHEELS) {
          const goal = target[name] + ((aim[name] - target[name]) * i) / steps;
          speed[name] += (OMEGA * OMEGA * (goal - now[name]) - 2 * DAMPING * OMEGA * speed[name]) * STEP;
          now[name] = Math.min(goal + TRAVEL, Math.max(goal - TRAVEL, now[name] + speed[name] * STEP));
        }
      }
    }
    target = aim;
    return { ...now };
  };
}
