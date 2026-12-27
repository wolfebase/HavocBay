import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 82, CZ = -123;
const START = { x: 88, z: -96 };
const GATES = [
  { x: 85, z: -118 },
  { x: 85, z: -152 },
  { x: 85, z: -186 },
  { x: 85, z: -220 },
];
const RUN_TIME = 240;
const FAST = 14;
const NEAR = 280;

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
function box(w: number, h: number, d: number, x: number, y: number, z: number, hex: number): THREE.BufferGeometry {
  return paint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), hex);
}

export class TunnelHydroplane implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private water: THREE.Mesh;
  private waterMat: THREE.MeshBasicMaterial;
  private hoops: InstHandle[] = [];
  private startRing: InstHandle;
  private blip: Blip = { x: CX, z: START.z, color: '#38e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private running = false;
  private timeLeft = 0;
  private gate = 0;
  private bonus = 0;
  private surgeT = 0;
  private elapsed = 0;
  private best = 0;
  private lastGauge = -1;

  constructor(private game: Game) {
    (game as any).tunnelHydroplane = this;
    this.group.name = 'tunnel-hydroplane';
    this.runGroup.name = 'tunnel-hydroplane-run';
    this.runGroup.visible = false;
    this.game.gfx.scene.add(this.group);
    this.game.gfx.scene.add(this.runGroup);
    props.add(this.group, 'sign', { x: 94, z: -96, rotY: -Math.PI / 2, text: 'HYDROPLANE', color: 0x2c7a8a });
    this.buildStatic();
    this.waterMat = mats.uniqueBasic({ color: 0x1c2a30, transparent: true, opacity: 0.45, depthWrite: false });
    this.water = new THREE.Mesh(new THREE.PlaneGeometry(6, 150), this.waterMat);
    this.water.rotation.x = -Math.PI / 2;
    this.water.position.set(85, 0.05, -158);
    this.water.renderOrder = 2;
    this.water.name = 'tunnel-hydroplane-water';
    this.runGroup.add(this.water);
    for (const g of GATES) {
      this.hoops.push(inst.add('hoop', { x: g.x, y: 2.6, z: g.z, scale: 3.6, color: 0x38e0ff, owner: this.runGroup }));
    }
    this.startRing = inst.add('ring', { x: START.x, y: 0.06, z: START.z, scale: 5, color: 0xffd23f, owner: this.runGroup });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#aef2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;white-space:pre-line';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-tunnel-hydroplane') ?? '{}').best) || 0; } catch {}
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Run-only kit on the east lanes only (x 82..88): chevron edging, gate bars, gantries.
    for (let z = -84; z >= -232; z -= 12) {
      if (Math.abs(z + 82) < 12 || Math.abs(z + 164) < 12) continue; // the crossings stay open
      parts.push(box(0.5, 0.9, 2.2, 82.2, 0.8, z, 0xffc93c));
      parts.push(box(0.5, 0.9, 2.2, 87.8, 0.8, z, 0xffc93c));
      parts.push(box(0.35, 1.6, 0.35, 81.7, 1.2, z, 0x9aa6ad));
      parts.push(box(0.35, 1.6, 0.35, 88.3, 1.2, z, 0x9aa6ad));
      parts.push(box(0.7, 0.4, 0.7, 81.7, 2.1, z, 0x38e0ff));
      parts.push(box(0.7, 0.4, 0.7, 88.3, 2.1, z, 0x38e0ff));
    }
    for (const gz of GATES.map((g) => g.z)) {
      parts.push(box(6.6, 0.5, 0.7, 85, 0.6, gz - 4.2, 0xff8a3c));
      parts.push(box(6.6, 0.5, 0.7, 85, 0.6, gz + 4.2, 0xff8a3c));
    }
    parts.push(box(0.6, 5.4, 0.6, 82, 2.7, START.z, 0x2c333a));
    parts.push(box(0.6, 5.4, 0.6, 88, 2.7, START.z, 0x2c333a));
    parts.push(box(6.6, 0.9, 0.8, 85, 5.6, START.z, 0x0e7d94));
    parts.push(box(6.6, 0.25, 0.9, 85, 5.05, START.z, 0xffd23f));
    parts.push(box(0.8, 7, 0.8, 81.5, 3.5, GATES[3].z - 7, 0x2c333a));
    parts.push(box(0.8, 7, 0.8, 88.5, 3.5, GATES[3].z - 7, 0x2c333a));
    parts.push(box(7.6, 1.1, 1, 85, 7.2, GATES[3].z - 7, 0x1f8a9e));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.15 }));
    mesh.receiveShadow = true;
    mesh.name = 'tunnel-hydroplane-causeway';
    this.runGroup.add(mesh);
  }

  private open() {
    const h = this.game.gfx.timeOfDay;
    return h >= 18 && h < 24;
  }

  private gauge(): number {
    const v = this.game.player.vehicle;
    return v ? THREE.MathUtils.clamp(Math.abs(v.speed) / 28, 0, 1) : 0;
  }

  private start() {
    if (this.running || !this.open() || !this.game.player.vehicle) return;
    this.running = true;
    this.timeLeft = RUN_TIME;
    this.elapsed = 0;
    this.gate = 0;
    this.bonus = 0;
    this.surgeT = 0;
    for (const h of this.hoops) h.setColor(0x38e0ff);
    this.game.bus.emit('mission', { kind: 'start', id: 'tunnel-hydroplane', text: 'Hydroplane the flooded causeway' });
    this.game.bus.emit('toast', { big: 'HYDROPLANE RUN', small: '4 depth gates, 4 minutes. Stay over 14 m/s.' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(START.x, 1, START.z) });
  }

  private finish(ok: boolean) {
    const wasRunning = this.running;
    this.running = false;
    this.surgeT = 0;
    if (!wasRunning) return;
    if (ok) {
      const pay = PAY.gig + this.bonus;
      this.game.bus.emit('cash', { amount: pay, reason: 'tunnel hydroplane finish' });
      this.game.bus.emit('toast', { big: 'HYDROPLANED!', small: `Finish +${pay} dollars (gig ${PAY.gig} + hydroplane bonus ${this.bonus}).` });
      this.game.bus.emit('mission', { kind: 'pass', id: 'tunnel-hydroplane' });
      if (pay > this.best) { this.best = pay; try { localStorage.setItem('havocbay-tunnel-hydroplane', JSON.stringify({ best: this.best })); } catch {} }
    } else {
      this.game.bus.emit('toast', { big: 'RUN LOST', small: this.gate >= GATES.length ? 'Out of time at the last gate.' : 'Out of time. Gates reset.' });
      this.game.bus.emit('mission', { kind: 'fail', id: 'tunnel-hydroplane' });
    }
  }

  private passGate() {
    const g = GATES[this.gate];
    const v = this.game.player.vehicle;
    const speed = v ? Math.abs(v.speed) : 0;
    const gauge = this.gauge();
    const fast = speed > FAST && gauge > 0.5;
    if (fast) {
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'hydroplane depth gate' });
      this.bonus += 15;
      this.game.bus.emit('toast', { big: `GATE ${this.gate + 1} HYDROPLANED`, small: `+${PAY.petty} dollars, bonus +15. Water gauge ${Math.round(gauge * 100)}%.` });
    } else {
      const half = Math.floor(PAY.petty / 2);
      this.game.bus.emit('cash', { amount: half, reason: 'slow depth gate' });
      this.game.bus.emit('toast', { big: `GATE ${this.gate + 1} SLOW`, small: `${speed.toFixed(1)} m/s - half pay +${half} dollars. Need over ${FAST} m/s.` });
    }
    this.hoops[this.gate]?.setColor(0x3cdc5a);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(g.x, 2, g.z) });
    this.gate++;
    if (this.gate >= GATES.length) { this.finish(true); return; }
    if (Math.random() < 0.3) {
      this.surgeT = 5;
      this.game.bus.emit('toast', { big: 'FLOOD SURGE', small: 'Water piles up - slowed to 8 m/s for 5 s.' });
    }
  }

  private applySurge(dt: number) {
    if (this.surgeT <= 0) return;
    this.surgeT -= dt;
    const v = this.game.player.vehicle;
    if (v && !v.destroyed) {
      const lv = v.body.linvel();
      const len = Math.hypot(lv.x, lv.z);
      if (len > 8) {
        const k = 8 / len;
        v.body.setLinvel({ x: lv.x * k, y: lv.y, z: lv.z * k }, true);
      }
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    if (this.group.visible !== near) this.group.visible = near;
    const isOpen = this.open();
    const show = near && this.running;
    if (show !== this.visible) { this.visible = show; this.runGroup.visible = show; }
    if (!near || !isOpen) { if (!this.running) this.setHud(''); return; }
    const t = this.game.time;
    if (this.running && this.waterMat) this.waterMat.opacity = 0.45 + Math.sin(t * 3) * 0.04;
    if (this.running && this.water) this.water.position.y = 0.05 + Math.sin(t * 2.2) * 0.01;

    const p = this.game.player.position;
    const veh = this.game.player.vehicle;
    const inStart = (p.x - START.x) ** 2 + (p.z - START.z) ** 2 < 49;
    if (!this.running && veh && !this.game.dead && inStart) {
      (this.game as any).interact?.offer({
        id: 'tunnel-hydroplane', x: START.x, y: 1, z: START.z, r: 7, priority: 3,
        label: `Start hydroplane run - ${PAY.gig} dollars finish`,
        vehicleOk: true,
        act: () => this.start(),
      });
    }
    if (!this.running && !veh && inStart) {
      this.setHud(isOpen ? 'FLOODED TUNNEL HYDROPLANE\nDrive in to start - 4 gates, 18:00-24:00' : 'FLOODED TUNNEL HYDROPLANE\nOpen 18:00-24:00');
    }

    if (this.running) {
      this.elapsed += dt;
      this.timeLeft = Math.max(0, RUN_TIME - this.elapsed);
      if (this.timeLeft <= 0) { this.finish(false); return; }
      if (!veh || this.game.dead) { this.finish(false); return; }
      this.applySurge(dt);
      if (this.gate < GATES.length) {
        const g = GATES[this.gate];
        const d2 = (p.x - g.x) ** 2 + (p.z - g.z) ** 2;
        if (d2 < 49) this.passGate();
      }
      const g = this.gauge();
      if (Math.abs(g - this.lastGauge) > 0.02 || this.surgeT > 0) this.lastGauge = g;
      const next = GATES[this.gate];
      if (next) this.blip.x = next.x, this.blip.z = next.z;
      this.game.frameBlips.push(this.blip);
      this.setHud(
        `HYDROPLANE ${this.gate}/4  ${this.timeLeft.toFixed(0)}s\n` +
        `Speed ${Math.abs(veh.speed).toFixed(1)} m/s  Water ${Math.round(g * 100)}%  Bonus ${this.bonus} dollars` +
        (this.surgeT > 0 ? `\nSURGE ${this.surgeT.toFixed(1)}s` : ''),
      );
      return;
    }
    this.setHud(this.best ? `HYDROPLANE BEST ${this.best} dollars - drive in to run` : '');
  }

  busy() { return this.running; }

  debug() {
    return { active: this.running, visible: this.group.visible || this.runGroup.visible, gate: this.gate, timeLeft: +this.timeLeft.toFixed(1), bonus: this.bonus, surge: this.surgeT > 0, open: this.open(), best: this.best };
  }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.runGroup);
    this.runGroup.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m !== this.water) m.geometry.dispose(); });
    this.water?.geometry.dispose();
    this.waterMat?.dispose();
    for (const h of this.hoops) h.remove();
    this.startRing?.remove();
    this.hoops = [];
    this.hud?.remove();
    this.hud = null;
    delete (this.game as any).tunnelHydroplane;
  }
}
