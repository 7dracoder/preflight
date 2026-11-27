/**
 * The population view.
 *
 * Every point is one identity from the simulator's sample, positioned by the
 * traits that decide targeting: lifetime value on X, order count on Y, country
 * on Z. The whole sample sits in a faint gray cloud; identities whose
 * configuration would change are redrawn larger and red on top.
 *
 * Loaded on demand, so the base UI stays small.
 */
import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";

const X_MIN = 0;
const X_MAX = 2000;
const Y_MIN = 0;
const Y_MAX = 20;
const Z_MAX = 5;

const BASE_COLOR = 0xd3c7ba;
const CHANGED_COLOR = 0xb23a1f;
const BEFORE_COLOR = 0xb3a596;
const AFTER_COLOR = 0xb23a1f;

const map = (value, inMin, inMax, outMin, outMax) =>
  outMin + ((value - inMin) / (inMax - inMin)) * (outMax - outMin);

/** Stable jitter so the six country slabs do not look like ruled paper. */
function jitter(index) {
  const value = Math.sin(index * 12.9898) * 43758.5453;
  return (value - Math.floor(value) - 0.5) * 1.4;
}

export function createPopulation(container, identities) {
  const width = () => container.clientWidth || 640;
  const height = () => container.clientHeight || 320;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0xfffdf9);

  const camera = new THREE.PerspectiveCamera(42, width() / height(), 0.1, 200);
  camera.position.set(12, 8, 16);

  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({ antialias: true });
  } catch {
    container.innerHTML = '<p class="population-fallback">This browser cannot create a WebGL context.</p>';
    return null;
  }
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(width(), height());
  container.appendChild(renderer.domElement);

  const controls = new OrbitControls(camera, renderer.domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.08;
  controls.minDistance = 8;
  controls.maxDistance = 55;
  controls.target.set(0, 0, 0);
  controls.autoRotate = true;
  controls.autoRotateSpeed = 0.45;
  controls.addEventListener("start", () => {
    controls.autoRotate = false;
  });

  const grid = new THREE.GridHelper(32, 32, 0xe8ddd2, 0xf4ece2);
  grid.position.y = -7;
  scene.add(grid);

  const positions = new Float32Array(identities.length * 3);
  identities.forEach(([lifetime, orders, country], index) => {
    const offset = index * 3;
    positions[offset] = map(lifetime, X_MIN, X_MAX, -10, 10);
    positions[offset + 1] = map(orders, Y_MIN, Y_MAX, -5.5, 6);
    positions[offset + 2] = map(country, 0, Z_MAX, -6, 6) + jitter(index);
  });

  const baseGeometry = new THREE.BufferGeometry();
  baseGeometry.setAttribute("position", new THREE.BufferAttribute(positions, 3));
  scene.add(
    new THREE.Points(
      baseGeometry,
      new THREE.PointsMaterial({
        color: BASE_COLOR,
        size: 0.055,
        transparent: true,
        opacity: 0.55,
        depthWrite: false,
      }),
    ),
  );

  // The affected identities get their own layer. Rebuilding 5,004 positions is
  // cheap; swapping the highlight layer is what makes the slice legible.
  const changedPositions = new Float32Array(identities.length * 3);
  const changedGeometry = new THREE.BufferGeometry();
  changedGeometry.setAttribute("position", new THREE.BufferAttribute(changedPositions, 3));
  changedGeometry.setDrawRange(0, 0);
  scene.add(
    new THREE.Points(
      changedGeometry,
      new THREE.PointsMaterial({
        color: CHANGED_COLOR,
        size: 0.14,
        transparent: true,
        opacity: 0.9,
        depthWrite: false,
      }),
    ),
  );

  const thresholds = new THREE.Group();
  scene.add(thresholds);

  function setChanged(changedIds) {
    let count = 0;
    for (const id of changedIds) {
      if (!Number.isInteger(id) || id < 0 || id >= identities.length) continue;
      changedPositions[count * 3] = positions[id * 3];
      changedPositions[count * 3 + 1] = positions[id * 3 + 1];
      changedPositions[count * 3 + 2] = positions[id * 3 + 2];
      count += 1;
    }
    changedGeometry.attributes.position.needsUpdate = true;
    changedGeometry.setDrawRange(0, count);
  }

  function setThresholds(list) {
    while (thresholds.children.length) {
      const child = thresholds.children[0];
      thresholds.remove(child);
      child.geometry.dispose();
      child.material.dispose();
    }

    for (const item of list) {
      // An outline, not a filled plane: density already shows the slice, and a
      // solid sheet turns the affected customers into a red block.
      const outline = new THREE.LineSegments(
        new THREE.EdgesGeometry(new THREE.PlaneGeometry(13, 14)),
        new THREE.LineBasicMaterial({ color: item.color, transparent: true, opacity: 0.32 }),
      );
      outline.rotation.y = Math.PI / 2;
      outline.position.x = map(item.value, X_MIN, X_MAX, -10, 10);
      thresholds.add(outline);
    }
  }

  const observer = new ResizeObserver(() => {
    const nextWidth = width();
    const nextHeight = height();
    camera.aspect = nextWidth / nextHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(nextWidth, nextHeight);
  });
  observer.observe(container);

  renderer.setAnimationLoop(() => {
    controls.update();
    renderer.render(scene, camera);
  });

  return {
    setChanged,
    setThresholds,
    dispose() {
      observer.disconnect();
      renderer.setAnimationLoop(null);
      renderer.dispose();
    },
  };
}

export { BEFORE_COLOR, AFTER_COLOR };
