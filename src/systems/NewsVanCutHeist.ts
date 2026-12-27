import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { Getaway } from './Getaway';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';

const CX = 41, CZ = -164; // road centre (z is a multiple of 82)
const SX = 41, SZ = -153; // sidewalk, 11 m off the road centre
const VX = 52, VZ = -153; // news van, parked on the sidewalk strip
const NEAR = 120;
const ON_AIR = 14, CUT = 6, HEIST_TIME = 180, NEED = 3;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const CASE_X = [49.6, 52, 54.4];
const SPOTS: readonly (readonly [number, number])[] = [[48.5, -151.5], [50, -150.2], [46.5, -152.2]];

export class NewsVanCutHeist implements System {
  static anchor = { x: 41, z: -164, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'running' | 'banking' = 'idle';
  private phase: 'on' | 'cut' = 'on';
  private phaseT = ON_AIR;
  private swapped = 0;
  private timeLeft = HEIST_TIME;
  private acc = 0;
  private van: Vehicle | null = null;
  private vanMesh: THREE.Mesh | null = null;
  private reporter: CharacterModel | null = null;
  private wp = 0;
  private ring!: InstHandle;
  private cases!: InstBatch;
  private camLightMat = mats.uniqueBasic({ color: 0xff2222 });
  private camLight!: THREE.Mesh;
  private blip: Blip = { x: VX, z: VZ, color: '#ff4444', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private best = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[41, -257, 'the news stand'], [-11, -356, 'the coal hatch'], [-71, -438, 'the violin shop']], 120, 'news tape');
    (game as any).newsVanCutHeist = this;
    this.group.name = 'news-van-cut-heist';
    this.group.userData.noBatch = true;
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-news-van') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildStatic();
    this.buildReporter();
    this.cases = inst.batch('box', NEED, { owner: this.group, base: new THREE.Matrix4().makeScale(0.75, 0.45, 0.55) });
    this.resetCases();
    this.ring = inst.add('ring', { x: VX, y: 0.06, z: VZ, scale: 2.2, color: 0xff4444, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state !== 'idle') this.stop(); });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 16 && h < 22;
  }

  private tintedBox(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const geo = g.toNonIndexed(); g.dispose();
    const n = geo.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
    geo.deleteAttribute('uv');
    parts.push(geo);
  }

  private buildStatic() {
    // Every standing part (prop lit/metal/glow buckets, the case platform and the
    // camera tripod) is cloned, moved into world space and merged into ONE mesh
    // with ONE shared vertex-colour material. Only the two text panels stay
    // separate, merged per their one cached sign material each.
    const specs: { kind: Parameters<typeof props.add>[1]; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'stall', x: SX, z: SZ, rotY: Math.PI, text: 'LIVE CREW', color: 0xd8322a },
      { kind: 'lamp', x: SX + 3, z: SZ - 1.5 },
      { kind: 'lamp', x: SX - 3, z: SZ - 1.5 },
      { kind: 'neon', x: SX, y: 4.2, z: SZ - 1.6, rotY: Math.PI, text: 'LIVE', color: 0xff2222 },
      { kind: 'crates', x: SX - 4.5, z: SZ - 0.5, rotY: 0.3 },
      { kind: 'barrels', x: SX + 4.5, z: SZ + 0.5, rotY: -0.2, color: 0x2a6fd8 },
      { kind: 'bench', x: SX - 2, z: SZ + 2.6, rotY: Math.PI },
    ];
    const staticParts: THREE.BufferGeometry[] = [];
    const textParts = new Map<THREE.Material, THREE.BufferGeometry[]>();
    const _up = new THREE.Vector3(0, 1, 0), _one = new THREE.Vector3(1, 1, 1);
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const place = new THREE.Matrix4().compose(new THREE.Vector3(s.x, s.y ?? 0, s.z), new THREE.Quaternion().setFromAxisAngle(_up, s.rotY ?? 0), _one);
      for (const k of ['lit', 'metal', 'glow'] as const) {
        const src = b[k]; if (!src) continue;
        // deep-copy attribute arrays: clone() shares them, so applyMatrix4 would corrupt the cached prop
        const g = src.clone();
        for (const name in g.attributes) { const a = g.attributes[name]; g.setAttribute(name, new THREE.BufferAttribute(a.array.slice(), a.itemSize, a.normalized)); }
        g.applyMatrix4(place); staticParts.push(g);
      }
      if (!s.text || !b.panels.length) continue;
      const probe = new THREE.Group();
      props.add(probe, s.kind, { x: 0, y: 0, z: 0, text: s.text, color: s.color });
      const found: THREE.Material[] = [];
      probe.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry instanceof THREE.PlaneGeometry && (m.material as THREE.Material).name === 'props:sign') found.push(m.material as THREE.Material); });
      b.panels.forEach((p, i) => {
        const mat = found[i]; if (!mat) return;
        const g = new THREE.PlaneGeometry(p.w, p.h);
        g.applyMatrix4(new THREE.Matrix4().compose(new THREE.Vector3(p.x, p.y, p.z), new THREE.Quaternion().setFromAxisAngle(_up, p.ry), _one));
        g.applyMatrix4(place);
        let arr = textParts.get(mat); if (!arr) { arr = []; textParts.set(mat, arr); }
        arr.push(g);
      });
    }
    // case platform + camera tripod, in the same merged mesh
    this.tintedBox(staticParts, 3.4, 0.18, 3.4, VX, 0.09, VZ + 4.2, 0x5a5e66);
    this.tintedBox(staticParts, 0.5, 0.9, 0.5, VX - 1.3, 0.45, VZ + 3.2, 0x5a5e66);
    this.tintedBox(staticParts, 0.5, 0.9, 0.5, VX + 1.3, 0.45, VZ + 3.2, 0x5a5e66);
    this.tintedBox(staticParts, 0.12, 1.5, 0.12, 47, 0.75, -151, 0x1c1e24, 0.2);
    this.tintedBox(staticParts, 0.12, 1.5, 0.12, 47.5, 0.75, -151.6, 0x1c1e24, -0.2);
    this.tintedBox(staticParts, 0.7, 0.15, 0.7, 47.25, 1.55, -151.3, 0x1c1e24);
    this.tintedBox(staticParts, 0.55, 0.35, 0.4, 47.25, 1.85, -151.3, 0x1c1e24);
    this.tintedBox(staticParts, 0.12, 0.12, 0.7, 47.25, 2.15, -151.3, 0x1c1e24, 0.5);
    this.tintedBox(staticParts, 0.45, 0.3, 0.45, 47.25, 1.85, -150.8, 0x1c1e24);
    const geo = mergeGeometries(staticParts, false);
    staticParts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0xffffff, vertexColors: true }));
      mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    for (const [mat, parts] of textParts) {
      const g = mergeGeometries(parts, false);
      parts.forEach((p) => p.dispose());
      if (!g) continue;
      this.myGeos.push(g);
      const mesh = new THREE.Mesh(g, mat);
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const lg = new THREE.SphereGeometry(0.09, 10, 8);
    this.myGeos.push(lg);
    this.camLight = new THREE.Mesh(lg, this.camLightMat);
    this.camLight.position.set(47.25, 1.85, -150.55);
    this.group.add(this.camLight);
  }

  private buildReporter() {
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.37));
    m.object.position.set(48.5, 0, -151.5);
    m.object.rotation.y = Math.PI / 2;
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    this.reporter = m;
  }

  private resetCases() {
    if (!this.cases) return;
    this.cases.visible = this.state !== 'idle';
    for (let i = 0; i < NEED; i++) {
      _m.makeTranslation(CASE_X[i], 2.5, VZ);
      this.cases.setMatrixAt(i, _m);
      this.cases.setColorAt(i, _c.setHex(0xd8b13a));
    }
    this.cases.count = NEED;
  }

  private spawnVan() {
    if (this.van || this.vanMesh) return;
    try {
      const sv = (this.game as any).spawnVehicle as Game['spawnVehicle'] | undefined;
      if (typeof sv === 'function' && 'van' in VEHICLE_SPECS) {
        this.van = sv.call(this.game, 'van', new THREE.Vector3(VX, 0.9, VZ), Math.PI / 2, 0xd8322a);
        this.van.input.handbrake = true;
        return;
      }
    } catch { /* fall through to the procedural van */ }
    const parts: THREE.BufferGeometry[] = [];
    this.tintedBox(parts, 5.4, 1.9, 2.2, VX, 1.25, VZ, 0xd8322a);
    this.tintedBox(parts, 1.4, 1.5, 2.1, VX + 2.4, 1.1, VZ, 0x9c2a20);
    this.tintedBox(parts, 5.2, 0.25, 2.3, VX, 2.3, VZ, 0xd8322a);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.vanMesh = new THREE.Mesh(geo, mats.std({ color: 0xffffff, vertexColors: true }));
    this.vanMesh.castShadow = false;
    this.vanMesh.matrixAutoUpdate = false; this.vanMesh.updateMatrix();
    this.group.add(this.vanMesh);
  }

  private removeVan() {
    if (this.van && !this.van.destroyed && this.game.player.vehicle !== this.van) {
      try { this.game.removeVehicle(this.van); } catch { /* already gone */ }
    }
    this.van = null;
    if (this.vanMesh) { this.group.remove(this.vanMesh); this.vanMesh = null; }
  }

  start() {
    if (this.state !== 'idle' || !this.open()) return;
    this.state = 'running';
    this.swapped = 0;
    this.timeLeft = HEIST_TIME;
    this.phase = 'on'; this.phaseT = ON_AIR;
    this.acc = 0;
    this.resetCases();
    this.spawnVan();
    this.game.bus.emit('mission', { kind: 'start', id: 'news-van-cut-heist', text: 'Swap 3 cases only during the 6 second camera cuts, then get away' });
    this.game.hud.toast('NEWS VAN CUT HEIST', 'Swap 3 cases during cuts - never on air');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    const dlg = (this.game as any).dialogue;
    if (dlg && typeof dlg.play === 'function') {
      try { const r = dlg.play([{ who: 'Reporter', text: 'We are live in ten - those cases are not leaving this roof until the cut!' }]); if (r && typeof r.catch === 'function') r.catch(() => {}); } catch { /* flavour only */ }
    }
  }

  stop() {
    this.getaway.stop();
    if (this.state === 'idle') return;
    this.state = 'idle';
    this.resetCases();
    this.ring.setVisible(false);
    this.setHud('');
    this.game.bus.emit('mission', { kind: 'fail', id: 'news-van-cut-heist' });
    this.game.hud.toast('HEIST CALLED OFF', 'The crew packed up and drove away');
  }

  private swap() {
    if (this.state !== 'running') return;
    if (this.phase !== 'cut') {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      try { this.game.wanted?.addHeat(20); } catch { /* heat is a bonus */ }
      this.game.hud.toast('ON AIR!', 'Caught on camera - case dropped, -10 seconds');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/back_001.ogg', { volume: 0.4 });
      return;
    }
    this.swapped++;
    _m.makeTranslation(CASE_X[this.swapped - 1], 0.35, VZ + 4.4);
    this.cases.setMatrixAt(this.swapped - 1, _m);
    this.cases.setColorAt(this.swapped - 1, _c.setHex(0x2fd8ff));
    this.game.hud.toast(`CASE SWAPPED ${this.swapped}/${NEED}`, this.swapped >= NEED ? 'All cases yours - bank at the LIVE stall' : 'Hidden during the cut - next cut, wait');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.swapped >= NEED) {
      this.state = 'banking';
      this.ring.setVisible(false);
      this.game.bus.emit('mission', { kind: 'objective', id: 'news-van-cut-heist', text: 'Bank the heist at the LIVE stall, then get away' });
    }
  }

  private bank() {
    if (this.state !== 'banking') return;
    this.getaway.stop();
    this.state = 'idle';
    this.resetCases();
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'news van cut heist' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'news-van-cut-heist' });
    this.game.hud.toast('HEIST BANKED', `+${PAY.heist} dollars - the story broke without you`);
    if (this.best === 0) { this.best = 1; try { localStorage.setItem('havocbay-news-van', JSON.stringify({ best: 1 })); } catch { /* private mode */ } }
    this.setHud('');
  }

  private tick1Hz() {
    if (this.state === 'running') {
      this.phaseT--;
      if (this.phaseT <= 0) {
        this.phase = this.phase === 'on' ? 'cut' : 'on';
        this.phaseT = this.phase === 'on' ? ON_AIR : CUT;
      }
      this.timeLeft--;
      if (this.timeLeft <= 0) { this.stop(); return; }
    }
    this.camLightMat.color.setHex(this.phase === 'on' && this.open() ? 0xff2222 : 0x330000);
  }

  private updateReporter(dt: number) {
    const r = this.reporter;
    if (!r) return;
    const s = SPOTS[this.wp];
    const dx = s[0] - r.object.position.x, dz = s[1] - r.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 0.6) {
      this.wp = (this.wp + 1) % SPOTS.length;
      r.play('idle', 0.2);
    } else {
      const speed = 1.4;
      r.object.position.x += (dx / dist) * speed * dt;
      r.object.position.z += (dz / dist) * speed * dt;
      r.object.rotation.y = Math.atan2(dx, dz);
      r.locomote(speed, 0.15);
    }
    r.update(dt);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const open = this.open();
    if (!open && this.state !== 'idle') this.stop();
    if (open && !this.van && !this.vanMesh && this.state === 'idle') this.spawnVan();
    if (!open && (this.van || this.vanMesh)) this.removeVan();
    if ((cam.x - VX) ** 2 + (cam.z - VZ) ** 2 < 120 * 120) this.updateReporter(dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.state === 'running') {
      this.blip.x = VX; this.blip.z = VZ; this.blip.color = this.phase === 'cut' ? '#3cdc5a' : '#ff4444';
      this.game.frameBlips.push(this.blip);
      this.ring.set(VX, 0.06, VZ, 2.2 + Math.sin(this.game.time * 4) * 0.3);
      this.ring.setVisible(true);
      if (onFoot && interact && (p.x - VX) ** 2 + (p.z - VZ) ** 2 < 25) {
        interact.offer({
          id: 'news-van-swap', x: VX, y: 1, z: VZ, r: 5, priority: 6,
          label: this.phase === 'cut' ? `SWAP CASE ${this.swapped + 1}/${NEED} - CAMERA CUT!` : `SWAP CASE ON AIR ${this.swapped + 1}/${NEED} - risky!`,
          act: () => this.swap(),
        });
      }
      this.setHud(this.phase === 'cut' ? `CAMERA CUT! SWAP NOW - ${this.swapped}/${NEED} - ${Math.max(0, this.timeLeft)}s` : `ON AIR - WAIT FOR CUT - ${this.swapped}/${NEED} - ${Math.max(0, this.timeLeft)}s`);
      return;
    }
    if (this.state === 'banking') {
      this.blip.x = SX; this.blip.z = SZ; this.blip.color = '#ffd23f';
      this.game.frameBlips.push(this.blip);
      if (onFoot && interact && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        interact.offer({ id: 'news-van-bank', x: SX, y: 1, z: SZ, r: 4, priority: 6, label: `Bank the heist, then get away - ${PAY.heist} dollars`, act: () => { if (!this.getaway.on) { this.ring.setVisible(false); this.setHud(''); this.getaway.start(() => this.bank(), () => this.stop()); } } });
      }
      this.setHud(`BANK AT THE LIVE STALL - ${PAY.heist} dollars`);
      return;
    }
    this.ring.setVisible(false);
    if (!open) { this.setHud(''); return; }
    if (onFoot && interact && (p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        interact.offer({ id: 'news-van-start', x: SX, y: 1, z: SZ, r: 4, priority: 5, label: `Steal the story, then get away - ${PAY.heist} dollars`, act: () => this.start() });
      this.setHud('NEWS VAN CUT HEIST - swap 3 cases during cuts');
    } else {
      this.setHud('');
    }
  }

  busy(): boolean { return this.state !== 'idle'; }

  debug() {
    return {
      active: this.state !== 'idle',
      visible: this.group.visible,
      state: this.state,
      phase: this.phase,
      swapped: this.swapped,
      timeLeft: Math.max(0, this.timeLeft),
      open: this.open(),
      hasVan: !!this.van || !!this.vanMesh,
      hasReporter: !!this.reporter,
    };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.removeVan();
    this.state = 'idle';
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.camLightMat.dispose();
    this.cases?.dispose();
    this.ring?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).newsVanCutHeist;
  }
}
