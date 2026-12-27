import * as THREE from 'three';

/** Flash envelopes (time s, brightness): classic double/triple strobe of a return stroke. */
const PATTERNS: number[][] = [
  [0, 0, 0.025, 1, 0.07, 0.22, 0.12, 0.06, 0.16, 0.85, 0.22, 0.3, 0.5, 0],
  [0, 0, 0.02, 0.8, 0.06, 0.1, 0.1, 1, 0.15, 0.4, 0.22, 0.7, 0.3, 0.15, 0.6, 0],
  [0, 0, 0.03, 1, 0.09, 0.35, 0.4, 0],
];

/**
 * Distant lightning: a jagged branching HDR ribbon (blooms) that strobes with the flash envelope.
 * `flash` is the current scene-flash strength the weather feeds into lights / fog / sky.
 */
export class Lightning {
  mesh: THREE.Mesh;
  flash = 0;
  /** world position of the current bolt's base */
  pos = new THREE.Vector3();
  private t = 99;
  private pat = PATTERNS[0];
  private gain = 1;
  private mat = new THREE.MeshBasicMaterial({ color: new THREE.Color(9, 9.5, 14), fog: false, side: THREE.DoubleSide, transparent: true, depthWrite: false });

  constructor(scene: THREE.Scene) {
    this.mesh = new THREE.Mesh(new THREE.BufferGeometry(), this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 9;
    scene.add(this.mesh);
  }

  get active() { return this.t < this.pat[this.pat.length - 2]; }

  /** Strike somewhere around the camera; returns the distance (m). */
  strike(cam: THREE.Camera, minD = 260, maxD = 950): number {
    const a = Math.random() * Math.PI * 2;
    const d = minD + Math.random() * (maxD - minD);
    this.pos.set(cam.position.x + Math.cos(a) * d, 0, cam.position.z + Math.sin(a) * d);
    this.build(cam.position);
    this.t = 0;
    this.pat = PATTERNS[Math.floor(Math.random() * PATTERNS.length)];
    this.gain = 1.35 - 0.8 * ((d - minD) / (maxD - minD));
    return d;
  }

  update(dt: number) {
    if (!this.active) { this.flash = 0; this.mesh.visible = false; return; }
    this.t += dt;
    const p = this.pat;
    let v = 0;
    for (let i = 0; i < p.length - 2; i += 2) {
      if (this.t >= p[i] && this.t < p[i + 2]) { v = p[i + 1] + (p[i + 3] - p[i + 1]) * ((this.t - p[i]) / (p[i + 2] - p[i])); break; }
    }
    this.flash = v * this.gain;
    this.mesh.visible = v > 0.18;
    this.mat.opacity = Math.min(1, v * 1.4);
  }

  private build(eye: THREE.Vector3) {
    const pos: number[] = [];
    const top = new THREE.Vector3(this.pos.x + (Math.random() - 0.5) * 160, 420 + Math.random() * 80, this.pos.z + (Math.random() - 0.5) * 160);
    const main = this.channel(top, this.pos.clone(), 7, 0.22);
    this.ribbon(main, eye, 2.4, pos);
    const nb = 3 + Math.floor(Math.random() * 4);
    for (let b = 0; b < nb; b++) {
      const i = 4 + Math.floor(Math.random() * (main.length * 0.6));
      const s = main[i];
      const len = 60 + Math.random() * 140;
      const e = s.clone().add(new THREE.Vector3((Math.random() - 0.5) * len, -len * (0.6 + Math.random() * 0.5), (Math.random() - 0.5) * len));
      this.ribbon(this.channel(s, e, 5, 0.3), eye, 1.0, pos);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    this.mesh.geometry.dispose();
    this.mesh.geometry = g;
  }

  /** Midpoint-displaced polyline from a to b with 2^depth segments. */
  private channel(a: THREE.Vector3, b: THREE.Vector3, depth: number, rough: number): THREE.Vector3[] {
    let pts = [a, b];
    for (let d = 0; d < depth; d++) {
      const next: THREE.Vector3[] = [pts[0]];
      for (let i = 0; i < pts.length - 1; i++) {
        const p = pts[i], q = pts[i + 1];
        const l = p.distanceTo(q);
        const m = p.clone().lerp(q, 0.5).add(new THREE.Vector3((Math.random() - 0.5) * l * rough * 2, (Math.random() - 0.5) * l * rough * 0.6, (Math.random() - 0.5) * l * rough * 2));
        next.push(m, q);
      }
      pts = next;
    }
    return pts;
  }

  private ribbon(pts: THREE.Vector3[], eye: THREE.Vector3, w: number, out: number[]) {
    const dir = new THREE.Vector3(), to = new THREE.Vector3(), side = new THREE.Vector3();
    for (let i = 0; i < pts.length - 1; i++) {
      const p = pts[i], q = pts[i + 1];
      const ww = w * (1 - 0.5 * (i / pts.length));
      dir.subVectors(q, p).normalize();
      to.subVectors(eye, p).normalize();
      side.crossVectors(dir, to).normalize().multiplyScalar(ww * 0.5);
      out.push(p.x - side.x, p.y - side.y, p.z - side.z, p.x + side.x, p.y + side.y, p.z + side.z, q.x + side.x, q.y + side.y, q.z + side.z);
      out.push(p.x - side.x, p.y - side.y, p.z - side.z, q.x + side.x, q.y + side.y, q.z + side.z, q.x - side.x, q.y - side.y, q.z - side.z);
    }
  }
}
