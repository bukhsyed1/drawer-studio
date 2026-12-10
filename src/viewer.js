import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

export class Viewer {
  constructor(el) {
    this.el = el;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    el.appendChild(this.renderer.domElement);
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color('#eef0f3');
    this.camera = new THREE.PerspectiveCamera(35, 1, 1, 10000);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#8a8f99', 1.6));
    const sun = new THREE.DirectionalLight('#ffffff', 1.6);
    sun.position.set(300, -400, 700);
    this.scene.add(sun);
    this.group = new THREE.Group();
    this.scene.add(this.group);
    this.helpers = new THREE.Group();
    this.scene.add(this.helpers);
    new ResizeObserver(() => this.resize()).observe(el);
    this.resize();
    const loop = () => { this.controls.update(); this.renderer.render(this.scene, this.camera); requestAnimationFrame(loop); };
    loop();
  }

  resize() {
    const w = this.el.clientWidth || 1, h = this.el.clientHeight || 1;
    this.renderer.setSize(w, h);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  clear() {
    for (const g of [this.group, this.helpers]) {
      g.traverse((o) => { if (o.geometry) o.geometry.dispose(); if (o.material) o.material.dispose(); });
      g.clear();
    }
  }

  /** objects: [{ parts:[{mesh, filament}], x, y, z }], colors: filament colors; rects: outlines to draw */
  show(objects, colors, { rects = [], keepCamera = false } = {}) {
    this.clear();
    const box = new THREE.Box3();
    for (const obj of objects) {
      for (const part of obj.parts) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(part.mesh.pos, 3));
        g.setIndex(new THREE.BufferAttribute(part.mesh.tri, 1));
        const flat = g.toNonIndexed();
        g.dispose();
        flat.computeVertexNormals();
        const color = colors[(part.filament || 1) - 1] || '#cccccc';
        const m = new THREE.Mesh(flat, new THREE.MeshStandardMaterial({ color, roughness: 0.75, metalness: 0.02 }));
        m.position.set(obj.x || 0, obj.y || 0, obj.z || 0);
        this.group.add(m);
        m.geometry.computeBoundingBox();
        box.union(m.geometry.boundingBox.clone().translate(m.position));
      }
    }
    for (const r of rects) {
      const pts = [[r.x, r.y], [r.x + r.w, r.y], [r.x + r.w, r.y + r.d], [r.x, r.y + r.d], [r.x, r.y]].map(([x, y]) => new THREE.Vector3(x, y, 0));
      const line = new THREE.Line(new THREE.BufferGeometry().setFromPoints(pts), new THREE.LineBasicMaterial({ color: r.color || '#8a93a3' }));
      this.helpers.add(line);
      box.expandByPoint(pts[0]); box.expandByPoint(pts[2]);
    }
    if (!keepCamera && !box.isEmpty()) this.frame(box);
  }

  frame(box) {
    const c = box.getCenter(new THREE.Vector3());
    const size = box.getSize(new THREE.Vector3()).length();
    this.controls.target.copy(c);
    this.camera.position.set(c.x + size * 0.55, c.y - size * 0.9, c.z + size * 0.75);
    this.camera.near = size / 100; this.camera.far = size * 20;
    this.camera.updateProjectionMatrix();
  }
}
