// The Blender export is a parked assembly in metres, +X forward, +Y up.
// Reparenting with attach() preserves the artist's world transforms at rest.
import * as THREE from "three";
import { GLTFLoader } from "three/addons/loaders/GLTFLoader.js";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import { D } from "../rover-v5.mjs";
import { poseAssembly } from "./rover.js";

function joint(parent, name, x = 0, y = 0, z = 0) {
  const node = new THREE.Group();
  node.name = name;
  node.position.set(x / 1000, y / 1000, z / 1000);
  parent.add(node);
  return node;
}

/** One mesh per material in a moving group: 260 parts would cost 260 draws in every pass. */
function merge(group) {
  group.updateMatrixWorld(true);
  const home = group.matrixWorld.clone().invert();
  const byMaterial = new Map();
  for (const node of group.children.filter((c) => c.userData.merge)) {
    node.traverse((part) => {
      if (!part.isMesh) return;
      const geometry = part.geometry.index ? part.geometry.toNonIndexed() : part.geometry.clone();
      for (const name of Object.keys(geometry.attributes)) {
        if (name !== "position" && name !== "normal") geometry.deleteAttribute(name); // the model has no maps
      }
      geometry.applyMatrix4(part.matrixWorld.clone().premultiply(home));
      if (!byMaterial.has(part.material)) byMaterial.set(part.material, []);
      byMaterial.get(part.material).push(geometry);
      part.geometry.dispose();
    });
    group.remove(node);
  }
  for (const [material, list] of byMaterial) {
    const mesh = new THREE.Mesh(mergeGeometries(list), material);
    mesh.castShadow = mesh.receiveShadow = true;
    group.add(mesh);
  }
}

export async function buildV5(view) {
  const asset = new URL("../rover-v5.glb", import.meta.url);
  const { scene } = await new GLTFLoader().loadAsync(asset.href);
  const root = joint(view.scene, "AgriRover V5");
  const probe = joint(root, "V5 probe");
  const cartridge = joint(root, "V5 wiper");
  const middle = joint(root, "V5 lift");
  const diff = joint(root, "V5 balance", D.bar.x, D.bar.z);
  const offset = (D.beam.y0 + D.beam.y1) / 2;
  const beams = {
    left: joint(root, "left rocker", 0, D.pivot.z, -offset),
    right: joint(root, "right rocker", 0, D.pivot.z, offset),
  };
  const wheels = [];
  for (const side of ["left", "right"]) {
    const left = side === "left";
    for (const front of [true, false]) {
      const spin = joint(beams[side], "V5 wheel", front ? D.wheel.x : -D.wheel.x,
        D.wheel.r - D.pivot.z, (left ? -1 : 1) * (D.wheel.y - offset));
      spin.userData = { left, front };
      wheels.push(spin);
    }
  }
  scene.updateMatrixWorld(true);
  const bounds = new THREE.Box3();
  const point = new THREE.Vector3();
  for (const node of [...scene.children]) {
    const label = node.userData.name ?? node.name;
    bounds.setFromObject(node).getCenter(point);
    const left = point.z < 0;
    let target = root;
    if (/^(wheel|rim|ring|spokes|hub cap|hub badge)\b/.test(label)) {
      target = wheels.find(w => w.userData.left === left && w.userData.front === (point.x > 0));
    } else if (/^(rocker beam|axle bracket|stub axle|bracket bolt|bar pin cap|beam pocket|pivot cap|pivot bolt|pivot ring)\b/.test(label)) {
      target = left ? beams.left : beams.right;
    } else if (/^(balance bar|bar pin)\b/.test(label)) target = diff;
    else if (/^(carriage|probe head|probe needle)\b/.test(label)) target = probe;
    else if (label === "lift stage") target = middle;
    else if (label === "wiper cartridge") target = cartridge;
    node.userData.merge = true;
    target.attach(node);
  }
  if ([probe, middle, cartridge, diff, ...wheels].some(g => !g.children.length)) {
    throw new Error("Missing moving part in the V5 assembly.");
  }
  for (const group of [root, probe, middle, cartridge, diff, beams.left, beams.right, ...wheels]) merge(group);
  return poseAssembly({ root, beams, diff, wheels, probe, cartridge, middle });
}
