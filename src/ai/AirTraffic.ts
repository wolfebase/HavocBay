import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { globalUniforms } from '../render/Gfx';
import { buildHeli, animateHeli, buildBlimp, type HeliModel, type Blimp } from '../entities/Aircraft';
import { clearance, RotorSound } from './Helicopter';

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** Ambient life: news helicopter, jet + contrail, blimp with an animated ad screen, bird flocks. All kinematic. */
export class AirTraffic implements System {
  // ---- news heli
  private news: { m: HeliModel; pos: THREE.Vector3; vel: THREE.Vector3; yaw: number; roll: number; cx: number; cz: number; r: number; a: number; t: number; alt: number; clearT: number; top: number; snd: RotorSound } | null = null;
  private newsCd = rnd(20, 45);
  // ---- jet
  private jet: { g: THREE.Group; dir: THREE.Vector3; t: number } | null = null;
  private jetCd = rnd(25, 60);
  private jetParts: { geo: THREE.BufferGeometry[]; mat: THREE.Material[] } = { geo: [], mat: [] };
  // ---- blimp
  private blimp: Blimp;
  private blimpAdT = 0;
  private bYaw = 0;
  // ---- birds
  private birds: THREE.InstancedMesh;
  private birdMat: THREE.MeshBasicMaterial;
  private bird: { cx: number; cz: number; cy: number; r: number; w: number; ph: number; k: number }[] = [];
  private _m = new THREE.Matrix4(); private _q = new THREE.Quaternion(); private _e = new THREE.Euler(); private _p = new THREE.Vector3(); private _s = new THREE.Vector3(1, 1, 1);
  private static readonly FLOCKS: [number, number, number][] = [[-150, 310, 34], [120, 345, 42], [260, 295, 30]];
  private static readonly PER = 22;

  constructor(private game: Game) {
    (game as any).airTraffic = this;
    const scene = game.gfx.scene;
    this.blimp = buildBlimp();
    this.blimp.group.scale.setScalar(1.0);
    this.blimp.group.position.set(0, 270, -60);
    scene.add(this.blimp.group);
    this.blimp.drawAd(0);

    // birds: instanced, flap in the vertex shader
    const v = new Float32Array([
      0, 0, 0.3, -0.07, 0, -0.2, 0.07, 0, -0.2, // body
      -0.07, 0, 0.12, -0.7, 0, -0.28, -0.07, 0, -0.1, // left wing
      0.07, 0, 0.12, 0.7, 0, -0.28, 0.07, 0, -0.1, // right wing
    ]);
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(v, 3));
    geo.setAttribute('aW', new THREE.BufferAttribute(new Float32Array([0, 0, 0, 0, 1, 0, 0, 1, 0]), 1));
    const n = AirTraffic.FLOCKS.length * AirTraffic.PER;
    const ph = new Float32Array(n);
    for (let i = 0; i < n; i++) ph[i] = Math.random() * 6.28;
    geo.setAttribute('aPh', new THREE.InstancedBufferAttribute(ph, 1));
    geo.computeVertexNormals();
    this.birdMat = new THREE.MeshBasicMaterial({ color: 0xf2f2f2, side: THREE.DoubleSide });
    this.birdMat.onBeforeCompile = (s) => {
      s.uniforms.uTime = globalUniforms.uTime;
      s.vertexShader = 'attribute float aW; attribute float aPh; uniform float uTime;\n' + s.vertexShader.replace('#include <begin_vertex>', 'vec3 transformed = vec3(position); transformed.y += sin(uTime * 10.0 + aPh) * aW * 0.3;');
    };
    this.birds = new THREE.InstancedMesh(geo, this.birdMat, n);
    this.birds.frustumCulled = false;
    scene.add(this.birds);
    AirTraffic.FLOCKS.forEach(([cx, cz, cy], k) => {
      for (let i = 0; i < AirTraffic.PER; i++) this.bird.push({ cx, cz, cy: cy + (i % 5) * 1.6, r: rnd(8, 38), w: rnd(0.22, 0.45) * (k % 2 ? -1 : 1), ph: rnd(0, 6.28), k });
    });
  }

  update(dt: number) {
    const g = this.game, t = g.time, cam = g.gfx.camera.position, night = g.gfx.night;
    this.updateBlimp(dt, t, cam, night);
    this.updateBirds(t, cam, night);
    this.updateNews(dt, cam);
    this.updateJet(dt, cam);
  }

  // ------------------------------------------------------------------------------------------------ blimp
  private updateBlimp(dt: number, t: number, cam: THREE.Vector3, night: number) {
    const b = this.blimp.group;
    const x = 210 * Math.sin(t * 0.018), z = -60 + 70 * Math.cos(t * 0.011);
    const vx = 210 * 0.018 * Math.cos(t * 0.018), vz = -70 * 0.011 * Math.sin(t * 0.011);
    b.position.set(x, 265 + Math.sin(t * 0.07) * 6, z);
    const want = Math.atan2(-vz, vx);
    let d = want - this.bYaw; d = Math.atan2(Math.sin(d), Math.cos(d));
    this.bYaw += d * Math.min(1, dt * 0.5);
    b.rotation.set(0, this.bYaw, Math.sin(t * 0.3) * 0.015);
    this.blimpAdT -= dt;
    if (this.blimpAdT <= 0 && b.position.distanceTo(cam) < 1100) { this.blimpAdT = 0.12; this.blimp.drawAd(t); }
    this.blimp.setBrightness(1 + night * 2.2);
  }

  // ------------------------------------------------------------------------------------------------ birds
  private updateBirds(t: number, cam: THREE.Vector3, night: number) {
    let near = false;
    for (const [cx, cz] of AirTraffic.FLOCKS) if (Math.hypot(cam.x - cx, cam.z - cz) < 520) near = true;
    this.birds.visible = near;
    if (!near) return;
    this.birdMat.color.setScalar(1 - night * 0.75);
    const m = this._m, q = this._q, e = this._e, p = this._p, s = this._s;
    for (let i = 0; i < this.bird.length; i++) {
      const b = this.bird[i];
      const a = b.ph + t * b.w;
      const fx = b.cx + 30 * Math.sin(t * 0.05 + b.k * 2), fz = b.cz + 24 * Math.cos(t * 0.043 + b.k);
      p.set(fx + Math.cos(a) * b.r, b.cy + Math.sin(t * 0.6 + b.ph) * 2.2, fz + Math.sin(a) * b.r);
      const sg = Math.sign(b.w);
      e.set(Math.sin(t * 0.8 + b.ph) * 0.1, Math.atan2(-Math.sin(a) * sg, Math.cos(a) * sg), -sg * 0.3);
      q.setFromEuler(e); s.setScalar(1.7);
      m.compose(p, q, s);
      this.birds.setMatrixAt(i, m);
    }
    this.birds.instanceMatrix.needsUpdate = true;
  }

  // ------------------------------------------------------------------------------------------------ news heli
  private updateNews(dt: number, cam: THREE.Vector3) {
    const g = this.game, n = this.news;
    if (!n) {
      this.newsCd -= dt;
      if (this.newsCd > 0) return;
      const m = buildHeli('news');
      m.gun.visible = false;
      const cx = rnd(-220, 220), cz = rnd(-220, 220), a = Math.random() * 6.28;
      const pos = new THREE.Vector3(cx + Math.cos(a) * 800, 150, cz + Math.sin(a) * 800);
      m.group.scale.setScalar(1.05);
      g.gfx.scene.add(m.group);
      this.news = { m, pos, vel: new THREE.Vector3(-Math.cos(a) * 30, 0, -Math.sin(a) * 30), yaw: 0, roll: 0, cx, cz, r: rnd(110, 170), a, t: 0, alt: 150, clearT: 0, top: 0, snd: new RotorSound() };
      return;
    }
    n.t += dt;
    const leaving = n.t > 90;
    const rx = n.pos.x - n.cx, rz = n.pos.z - n.cz, r = Math.hypot(rx, rz) || 1;
    const ang = Math.atan2(rz, rx);
    const tx = -Math.sin(ang), tz = Math.cos(ang);
    const inward = THREE.MathUtils.clamp((r - n.r) * 0.35, -22, 22);
    let dx = tx * 22 - (rx / r) * inward, dz = tz * 22 - (rz / r) * inward;
    const w = THREE.MathUtils.smoothstep(r, n.r * 1.5, n.r * 3);
    dx += (-(rx / r) * 38 - dx) * w; dz += (-(rz / r) * 38 - dz) * w;
    if (leaving) { dx = (rx / r) * 40; dz = (rz / r) * 40; }
    n.vel.x += (dx - n.vel.x) * Math.min(1, 0.6 * dt); n.vel.z += (dz - n.vel.z) * Math.min(1, 0.6 * dt);
    n.clearT -= dt;
    if (n.clearT <= 0) { n.clearT = 0.4; n.top = Math.max(clearance(g.city.buildings, n.pos.x, n.pos.z, 30), clearance(g.city.buildings, n.pos.x + n.vel.x * 4, n.pos.z + n.vel.z * 4, 30)); }
    const wantAlt = Math.max(135, n.top + 30);
    n.alt += THREE.MathUtils.clamp(wantAlt - n.alt, -6 * dt, 9 * dt);
    n.pos.x += n.vel.x * dt; n.pos.z += n.vel.z * dt; n.pos.y = n.alt;
    const sp = Math.hypot(n.vel.x, n.vel.z);
    if (sp > 3) { let d = Math.atan2(n.vel.x, n.vel.z) - n.yaw; d = Math.atan2(Math.sin(d), Math.cos(d)); n.yaw += d * Math.min(1, dt * 1.2); n.roll += (THREE.MathUtils.clamp(-d * 1.2, -0.3, 0.3) - n.roll) * Math.min(1, dt * 2); }
    n.m.group.position.copy(n.pos);
    n.m.group.rotation.set(Math.min(0.2, sp * 0.006), n.yaw, n.roll, 'YXZ');
    animateHeli(n.m, 1, g.time, dt);
    n.snd.update(g, n.pos, 0.55, 0.92 + sp * 0.003, dt);
    if (leaving && n.pos.distanceTo(cam) > 950) { g.gfx.scene.remove(n.m.group); n.m.dispose(); n.snd.stop(); this.news = null; this.newsCd = rnd(90, 200); }
  }

  // ------------------------------------------------------------------------------------------------ jet
  private makeJet(): THREE.Group {
    const g = new THREE.Group();
    const white = new THREE.MeshBasicMaterial({ color: 0xdfe4ea });
    const fus = new THREE.CylinderGeometry(1.6, 0.7, 28, 8).rotateX(Math.PI / 2);
    const wing = new THREE.BoxGeometry(30, 0.3, 7);
    const tailG = new THREE.BoxGeometry(11, 0.3, 4);
    const fin = new THREE.BoxGeometry(0.3, 6, 5);
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, rz = 0) => { const m = new THREE.Mesh(geo, white); m.position.set(x, y, z); m.rotation.z = rz; g.add(m); return m; };
    add(fus, 0, 0, 0); const w = add(wing, 0, 0, -3); w.geometry = wing; add(tailG, 0, 0, -12); add(fin, 0, 3, -12);
    this.jetParts.geo.push(fus, wing, tailG, fin); this.jetParts.mat.push(white);
    // contrail: two crossing gradient planes behind the jet
    const c = document.createElement('canvas'); c.width = 256; c.height = 4;
    const x = c.getContext('2d')!; const gr = x.createLinearGradient(0, 0, 256, 0);
    gr.addColorStop(0, 'rgba(255,255,255,0.9)'); gr.addColorStop(0.6, 'rgba(255,255,255,0.35)'); gr.addColorStop(1, 'rgba(255,255,255,0)');
    x.fillStyle = gr; x.fillRect(0, 0, 256, 4);
    const tex = new THREE.CanvasTexture(c);
    const tm = new THREE.MeshBasicMaterial({ map: tex, transparent: true, depthWrite: false, side: THREE.DoubleSide, fog: false });
    const L = 1400;
    const tg1 = new THREE.PlaneGeometry(L, 9).rotateY(Math.PI / 2).translate(0, 0, -L / 2 - 14);
    const tg2 = new THREE.PlaneGeometry(L, 9).rotateX(Math.PI / 2).rotateY(Math.PI / 2).translate(0, 0, -L / 2 - 14);
    g.add(new THREE.Mesh(tg1, tm), new THREE.Mesh(tg2, tm));
    this.jetParts.geo.push(tg1, tg2); this.jetParts.mat.push(tm, { dispose: () => tex.dispose() } as THREE.Material);
    g.traverse((o) => { o.frustumCulled = false; });
    return g;
  }

  private updateJet(dt: number, cam: THREE.Vector3) {
    const g = this.game;
    if (!this.jet) {
      this.jetCd -= dt;
      if (this.jetCd > 0) return;
      const grp = this.makeJet();
      const a = Math.random() * 6.28, off = rnd(-500, 500);
      const dir = new THREE.Vector3(Math.cos(a), 0, Math.sin(a));
      const side = new THREE.Vector3(-dir.z, 0, dir.x);
      grp.position.set(cam.x, rnd(380, 470), cam.z).addScaledVector(dir, -1700).addScaledVector(side, off);
      grp.rotation.y = Math.atan2(dir.x, dir.z);
      g.gfx.scene.add(grp);
      this.jet = { g: grp, dir, t: 0 };
      return;
    }
    const j = this.jet;
    j.t += dt;
    j.g.position.addScaledVector(j.dir, 190 * dt);
    if (j.t > 20) {
      g.gfx.scene.remove(j.g);
      this.jetParts.geo.forEach((x) => x.dispose()); this.jetParts.mat.forEach((x) => x.dispose());
      this.jetParts = { geo: [], mat: [] };
      this.jet = null; this.jetCd = rnd(60, 130);
    }
  }
}
