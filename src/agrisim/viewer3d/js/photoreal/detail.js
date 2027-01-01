// Keeps Photoreal smooth: the field is drawn in cells, only where the camera or the sun's shadow
// can see it, and more simply farther away. Without this every leaf, tomato and clod of the whole
// field is drawn up to three times a frame, also behind the camera.
//
// Each original mesh stays in the scene but draws nothing itself. Its cells are its children, so the
// Scene checkboxes still show and hide it, and undo() gives back exactly what was there.
import * as THREE from "three";

const CELL = 5; // m
const TILE = 80; // ground squares (5 cm each) along one tile
// Level 0 is everything. Farther cells keep every nth piece and enlarge it to fill the gaps.
const LEVELS = [{ every: 1, grow: 1 }, { every: 2, grow: 1.32 }, { every: 5, grow: 1.95 }];
const SMALL = 0.0026; // pieces smaller than this share of their distance (about 3 pixels) are left out

/** Split one InstancedMesh into cells. `simple` is an optional lighter geometry for levels 1 and 2. */
function splitInstances(mesh, simple) {
  const matrix = new THREE.Matrix4();
  const at = new THREE.Vector3();
  const size = new THREE.Vector3();
  const cells = new Map();
  let largest = 0;
  for (let i = 0; i < mesh.count; i++) {
    mesh.getMatrixAt(i, matrix);
    at.setFromMatrixPosition(matrix);
    largest = Math.max(largest, size.setFromMatrixScale(matrix).x);
    const key = `${Math.floor(at.x / CELL)},${Math.floor(at.z / CELL)}`;
    if (!cells.has(key)) cells.set(key, []);
    cells.get(key).push(i);
  }
  mesh.geometry.computeBoundingSphere();
  const reach = (mesh.geometry.boundingSphere.radius * 2 * largest) / SMALL;
  const grow = new THREE.Matrix4();
  const made = [];
  const colour = new THREE.Color();

  function build(ids, level) {
    const { every, grow: factor } = LEVELS[level];
    const kept = ids.filter((_, n) => n % every === 0);
    const part = new THREE.InstancedMesh(level && simple ? simple : mesh.geometry, mesh.material, kept.length);
    grow.makeScale(factor, factor, factor);
    kept.forEach((id, n) => {
      mesh.getMatrixAt(id, matrix);
      part.setMatrixAt(n, level ? matrix.multiply(grow) : matrix);
      if (mesh.instanceColor) {
        mesh.getColorAt(id, colour);
        part.setColorAt(n, colour);
      }
    });
    part.customDepthMaterial = mesh.customDepthMaterial;
    part.receiveShadow = mesh.receiveShadow;
    part.computeBoundingSphere();
    part.boundingSphere.radius += 0.12; // room for the wind
    part.matrixAutoUpdate = false;
    part.visible = false;
    mesh.add(part);
    made.push(part);
    return part;
  }

  const list = [...cells.values()].map((ids) => ({ ids, parts: [], shown: null, centre: null }));
  for (const cell of list) {
    cell.parts[2] = build(cell.ids, 2);
    cell.centre = cell.parts[2].boundingSphere.center;
    cell.radius = cell.parts[2].boundingSphere.radius;
  }
  const count = mesh.count;
  const casts = mesh.castShadow;
  const tiny = mesh.geometry.boundingSphere.radius * largest < 0.09; // clods, tomatoes, calyxes
  mesh.count = 0;
  const waiting = list.flatMap((cell) => [() => (cell.parts[1] ??= build(cell.ids, 1)), () => (cell.parts[0] ??= build(cell.ids, 0))]);
  return {
    /** Build one more part ahead of need, so that driving into a new cell does not stall a frame. */
    prepare: () => waiting.length > 0 && !!waiting.shift()(),
    update(eye, near, far, shade) {
      for (const cell of list) {
        const d = Math.max(0, cell.centre.distanceTo(eye) - cell.radius);
        let part = null;
        if (d < reach) {
          const level = d < near ? 0 : d < far ? 1 : 2;
          part = cell.parts[level] ??= build(cell.ids, level);
          part.castShadow = casts && d < (tiny ? shade * 0.4 : shade);
        }
        if (part !== cell.shown) {
          if (cell.shown) cell.shown.visible = false;
          if (part) part.visible = true;
          cell.shown = part;
        }
      }
    },
    undo() {
      for (const part of made) {
        mesh.remove(part);
        part.dispose(); // its matrices only: geometry and material belong to the original
      }
      mesh.count = count;
    },
  };
}

/** Split the height field into tiles that share its vertices. Far tiles use every 2nd or 4th one. */
function splitGround(ground, material) {
  const source = ground.geometry;
  const p = source.attributes.position;
  let nx = 1;
  while (nx < p.count && p.getZ(nx) === p.getZ(0)) nx++;
  const ny = p.count / nx;
  const tiles = [];

  function build(tile, step) {
    // Coarse tiles overlap their neighbours by one square, so no gap shows between levels.
    const over = step > 1 ? step : 0;
    const xs = [];
    const ys = [];
    for (let i = Math.max(0, tile.i - over); i < Math.min(nx - 1, tile.i + TILE + over); i += step) xs.push(i);
    for (let j = Math.max(0, tile.j - over); j < Math.min(ny - 1, tile.j + TILE + over); j += step) ys.push(j);
    const index = new Uint32Array(xs.length * ys.length * 6);
    let n = 0;
    for (const j of ys) {
      const up = Math.min(ny - 1, j + step);
      for (const i of xs) {
        const right = Math.min(nx - 1, i + step);
        const a = j * nx + i;
        const b = j * nx + right;
        const c = up * nx + i;
        const d = up * nx + right;
        index.set([a, b, c, b, d, c], n);
        n += 6;
      }
    }
    const geometry = new THREE.BufferGeometry();
    for (const [name, attribute] of Object.entries(source.attributes)) geometry.setAttribute(name, attribute);
    geometry.setIndex(new THREE.BufferAttribute(index, 1));
    geometry.boundingSphere = tile.sphere;
    const part = new THREE.Mesh(geometry, material);
    part.receiveShadow = true;
    part.castShadow = step === 1;
    part.renderOrder = 1; // after everything that stands on it: its costly shader then runs only where it shows
    part.matrixAutoUpdate = false;
    part.visible = false;
    ground.add(part);
    return part;
  }

  const box = new THREE.Box3();
  const point = new THREE.Vector3();
  for (let j = 0; j < ny - 1; j += TILE) {
    for (let i = 0; i < nx - 1; i += TILE) {
      box.makeEmpty();
      for (let y = j; y <= Math.min(ny - 1, j + TILE); y += 4) {
        for (let x = i; x <= Math.min(nx - 1, i + TILE); x += 4) box.expandByPoint(point.fromBufferAttribute(p, y * nx + x));
      }
      const sphere = box.getBoundingSphere(new THREE.Sphere());
      sphere.radius += 0.4;
      tiles.push({ i, j, sphere, parts: {}, shown: null });
    }
  }
  const range = { ...source.drawRange };
  source.setDrawRange(0, 0);
  return {
    update(eye, near, far) {
      for (const tile of tiles) {
        const d = tile.sphere.center.distanceTo(eye) - tile.sphere.radius;
        const step = d < near ? 1 : d < far ? 2 : 4;
        const part = (tile.parts[step] ??= build(tile, step));
        if (part === tile.shown) continue;
        if (tile.shown) tile.shown.visible = false;
        part.visible = true;
        tile.shown = part;
      }
    },
    undo() {
      for (const tile of tiles) {
        for (const part of Object.values(tile.parts)) {
          ground.remove(part);
          // The vertices belong to the original. Dropping them first keeps them on the graphics card.
          for (const name of Object.keys(part.geometry.attributes)) part.geometry.deleteAttribute(name);
          part.geometry.dispose();
        }
      }
      source.setDrawRange(range.start, range.count);
    },
  };
}

/**
 * @param scene its larger InstancedMeshes are split into cells
 * @param ground the height-field mesh, drawn with `material`
 * @param simpler Map from a geometry to a lighter one for distant cells
 */
export function createDetail({ scene, ground, material, simpler }) {
  const split = [];
  for (const mesh of [...scene.children]) {
    const triangles = (mesh.geometry?.index?.count ?? mesh.geometry?.attributes.position?.count ?? 0) / 3;
    if (mesh.isInstancedMesh && triangles * mesh.count > 8000) split.push(splitInstances(mesh, simpler.get(mesh.geometry)));
  }
  const tiles = splitGround(ground, material);
  let turn = 0;
  return {
    /** `calm` is a paused picture: it can afford more. */
    update(eye, calm) {
      const more = calm ? 1.8 : 1;
      for (const part of split) part.update(eye, 2.2 * more, 8 * more, 6.5 * more);
      tiles.update(eye, 2.5 * more, 9 * more);
      for (let i = 0; i < 3 && split.length; i++) split[turn++ % split.length].prepare();
    },
    undo() {
      for (const part of split) part.undo();
      tiles.undo();
      for (const light of simpler.values()) light.dispose();
    },
  };
}
