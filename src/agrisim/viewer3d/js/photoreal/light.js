// Two light effects for Photoreal: a mirror image for standing water, and a still that sharpens
// itself while the replay is paused.
import * as THREE from "three";
import { FullScreenQuad } from "three/addons/postprocessing/Pass.js";

/** Renders the scene as seen in a level water surface. `hide` lists what lies under the water. */
export function createMirror(view, hide) {
  const { renderer, scene, camera } = view;
  const target = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType,
    generateMipmaps: true,
    minFilter: THREE.LinearMipmapLinearFilter,
  });
  const eye = new THREE.PerspectiveCamera();
  const matrix = new THREE.Matrix4();
  const from = new THREE.Vector3();
  const look = new THREE.Vector3();
  const plane = new THREE.Plane();
  const clip = new THREE.Vector4();
  const corner = new THREE.Vector4();
  const size = new THREE.Vector2();
  return {
    texture: target.texture,
    matrix,
    /** @param share size of the mirror picture against the screen picture */
    render(level, share) {
      renderer.getDrawingBufferSize(size).multiplyScalar(share).floor();
      if (target.width !== size.x || target.height !== size.y) target.setSize(Math.max(1, size.x), Math.max(1, size.y));
      from.setFromMatrixPosition(camera.matrixWorld);
      camera.getWorldDirection(look).add(from);
      eye.up.set(0, 1, 0).applyQuaternion(camera.quaternion);
      eye.up.y *= -1;
      eye.position.set(from.x, 2 * level - from.y, from.z);
      eye.lookAt(look.x, 2 * level - look.y, look.z);
      eye.updateMatrixWorld();
      eye.projectionMatrix.copy(camera.projectionMatrix);
      matrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1).multiply(eye.projectionMatrix).multiply(eye.matrixWorldInverse);
      // Tilt the near plane onto the water (Lengyel 2005), so nothing below it shows.
      plane.set(look.set(0, 1, 0), -level).applyMatrix4(eye.matrixWorldInverse);
      clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
      const e = eye.projectionMatrix.elements;
      corner.set((Math.sign(clip.x) + e[8]) / e[0], (Math.sign(clip.y) + e[9]) / e[5], -1, (1 + e[10]) / e[14]);
      clip.multiplyScalar(2 / clip.dot(corner));
      e[2] = clip.x;
      e[6] = clip.y;
      e[10] = clip.z + 1;
      e[14] = clip.w;
      eye.projectionMatrixInverse.copy(eye.projectionMatrix).invert();

      const shown = hide.filter((o) => o.visible);
      const shadows = renderer.shadowMap.autoUpdate;
      const before = renderer.getRenderTarget();
      for (const o of shown) o.visible = false;
      renderer.shadowMap.autoUpdate = false; // last frame's shadows are close enough in a puddle
      try {
        renderer.setRenderTarget(target);
        renderer.clear();
        renderer.render(scene, eye);
      } finally {
        renderer.setRenderTarget(before);
        renderer.shadowMap.autoUpdate = shadows;
        for (const o of shown) o.visible = true;
      }
    },
    dispose: () => target.dispose(),
  };
}

const halton = (i, base) => {
  let f = 1;
  let r = 0;
  for (let n = i; n > 0; n = Math.floor(n / base)) {
    f /= base;
    r += f * (n % base);
  }
  return r;
};

/**
 * Averages many slightly shifted renders of a frozen scene. Moving the camera by less than a pixel
 * smooths edges; moving the sun within its disc gives shadows a real penumbra. Nothing carries over
 * from a moving picture, so there are no ghost trails and no masks to maintain.
 */
export function createStill(view, samples) {
  const { renderer, camera, sun } = view;
  const make = () => new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.FloatType,
    depthBuffer: false,
    minFilter: THREE.NearestFilter, // copied pixel for pixel, and many phones cannot filter 32-bit floats
    magFilter: THREE.NearestFilter,
  });
  let sum = make();
  let next = make();
  const blend = new FullScreenQuad(new THREE.ShaderMaterial({
    depthTest: false,
    depthWrite: false,
    uniforms: { uNew: { value: null }, uSum: { value: null }, uShare: { value: 1 } },
    vertexShader: "varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }",
    fragmentShader: `uniform sampler2D uNew, uSum; uniform float uShare; varying vec2 vUv;
      void main() { gl_FragColor = mix(texture2D(uSum, vUv), texture2D(uNew, vUv), uShare); }`,
  }));
  const u = blend.material.uniforms;
  const size = new THREE.Vector2();
  const side = new THREE.Vector3();
  const up = new THREE.Vector3();
  const sunAt = new THREE.Vector3();
  let count = 0;
  return {
    get count() {
      return count;
    },
    get done() {
      return count >= samples;
    },
    reset() {
      count = 0;
    },
    /** Add one render. `draw` must leave its finished picture in the returned texture. */
    add(draw) {
      if (count >= samples) return;
      renderer.getDrawingBufferSize(size);
      if (sum.width !== size.x || sum.height !== size.y) {
        sum.setSize(size.x, size.y);
        next.setSize(size.x, size.y);
        count = 0;
      }
      const i = count + 1;
      camera.setViewOffset(size.x, size.y, halton(i, 2) - 0.5, halton(i, 3) - 0.5, size.x, size.y);
      sunAt.copy(sun.position);
      const ray = sun.position.clone().sub(sun.target.position);
      side.set(0, 1, 0).cross(ray).normalize();
      up.copy(ray).cross(side).normalize();
      const r = ray.length() * 0.0047 * Math.sqrt(halton(i, 5)); // the sun's disc is 0.27 degrees in radius
      const a = halton(i, 7) * Math.PI * 2;
      sun.position.addScaledVector(side, Math.cos(a) * r).addScaledVector(up, Math.sin(a) * r);
      try {
        u.uNew.value = draw();
      } finally {
        camera.clearViewOffset();
        sun.position.copy(sunAt);
      }
      u.uSum.value = sum.texture;
      u.uShare.value = 1 / i;
      renderer.setRenderTarget(next);
      blend.render(renderer);
      [sum, next] = [next, sum];
      u.uNew.value = sum.texture;
      u.uShare.value = 1;
      renderer.setRenderTarget(null);
      blend.render(renderer);
      count = i;
    },
    dispose() {
      sum.dispose();
      next.dispose();
      blend.material.dispose();
      blend.dispose();
    },
  };
}
