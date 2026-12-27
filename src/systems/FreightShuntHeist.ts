/**
 * S2086 - Freight Shunt Heist. Couple the wagons, beat the buffer.
 * Airport service sidings at (770, -90), 11:00-19:00. The fun is momentum:
 * the shunter gives a wagon a push and it rolls on its own - couple it gently
 * and it stays coupled; hit a coupling hard and the wagon wrecks (-10 s), run
 * past the last slot into the buffer and you take +10 heat. Brake only at the
 * end, in taps, and couple three wagons in order in 5 minutes for PAY.big.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 770, CZ = -90;
const NEAR = 300, RUN_S = 300, FRICTION = 0.25, PUSH = 1.2, BRAKE = 1.4;
const SAFE_V = 2.6, MAX_V = 5.6, BUFFER_FACE = 803;
const STAGE_X = [774, 764.6, 755.2];
const SLOT_X = [797, 788.2, 779.4];
const WAGON_LEN = 8.4;
const COLORS = [0xc23a26, 0x1f7a8c, 0xd8a012];
const _c = new THREE.Color();

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry { return g.index ? g.toNonIndexed() : g; }
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const p = g.attributes.position as THREE.BufferAttribute, c = new THREE.Color(hex), a = new Float32Array(p.count * 3);
  for (let i = 0; i < p.count; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3)); return g;
}
function box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number, hex: number) {
  const g = flat(new THREE.BoxGeometry(w, h, d)); g.translate(x, y, z); parts.push(tint(g, hex));
}

export class FreightShuntHeist implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private wagons: THREE.Mesh[] = [];
  private shunter!: THREE.Mesh;
  private ringHandles: InstHandle[] = [];
  private myGeos: THREE.BufferGeometry[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private gy = 0;
  private timeLeft = RUN_S;
  private coupled = 0;
  private wrecks = 0;
  private wx = [...STAGE_X];
  private wv = [0, 0, 0];
  private coupledFlag = [false, false, false];
  private shunterX = 745;
  private shunterTarget = 745;
  private tickAcc = 0;
  private stopToasted = false;

  constructor(private game: Game) {
    (game as any).freightShuntHeist = this;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* flat fallback */ }
    this.group.name = 'freight-shunt-heist';
    this.group.userData.noCull = true;
    this.buildTrack();
    this.buildWagons();
    this.buildShunter();
    this.buildDressing();
    for (let i = 0; i < 3; i++) this.ringHandles.push(inst.add('ring', { x: SLOT_X[i], y: this.gy + 0.08, z: CZ, scale: 4.6, color: 0x6fb7ff, owner: this.group }));
    this.refreshRings();
    this.game.gfx.scene.add(this.group);
    const hud = document.createElement('div');
    hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    try { game.hud.region('bc').appendChild(hud); } catch { /* hud unavailable */ }
    this.hud = hud;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 19; }
  busy(): boolean { return this.active; }

  private buildTrack() {
    const parts: THREE.BufferGeometry[] = [];
    for (let x = 735; x <= 810; x += 1.6) box(parts, 0.5, 0.12, 3.4, x, 0.06, CZ, 0x4a3826);
    for (const dz of [-1.3, 1.3]) box(parts, 76, 0.16, 0.14, 772.5, 0.14, CZ + dz, 0x9aa2ab);
    box(parts, 0.9, 1.1, 3.2, BUFFER_FACE + 0.6, 0.55, CZ, 0xb03028);
    box(parts, 0.35, 1.2, 3.4, BUFFER_FACE - 0.1, 0.6, CZ, 0xf0e6cc);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
    mesh.position.set(0, this.gy, 0); mesh.castShadow = false; mesh.receiveShadow = true;
    this.group.add(mesh);
  }

  private wagonGeo(color: number): THREE.BufferGeometry | null {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, WAGON_LEN, 1.1, 2.6, 0, 1.0, 0, 0x3a3f46);            // chassis
    box(parts, 7.6, 1.5, 2.5, 0, 2.05, 0, color);                  // cargo box
    box(parts, 7.8, 0.22, 2.7, 0, 2.92, 0, 0x22262c);              // roof
    box(parts, 0.5, 0.5, 0.5, WAGON_LEN / 2 + 0.3, 1.0, 0, 0x111111); // front coupler
    box(parts, 0.5, 0.5, 0.5, -WAGON_LEN / 2 - 0.3, 1.0, 0, 0x111111); // rear coupler
    box(parts, 0.3, 0.35, 0.3, WAGON_LEN / 2 - 0.4, 2.9, 0.9, 0xffe08a); // lamp
    for (const wx of [-2.9, 2.9]) for (const wz of [-1.05, 1.05]) {
      const w = flat(new THREE.CylinderGeometry(0.48, 0.48, 0.3, 10)); w.rotateX(Math.PI / 2); w.translate(wx, 0.48, wz);
      parts.push(tint(w, 0x14161a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    return geo;
  }

  private buildWagons() {
    for (let i = 0; i < 3; i++) {
      const geo = this.wagonGeo(COLORS[i]);
      if (!geo) return;
      this.myGeos.push(geo);
      const m = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.25 }));
      m.position.set(this.wx[i], this.gy, CZ); m.castShadow = false;
      m.userData.hero = true;
      this.group.add(m); this.wagons.push(m);
    }
  }

  private buildShunter() {
    const parts: THREE.BufferGeometry[] = [];
    box(parts, 5.6, 1.2, 2.6, 0, 1.0, 0, 0x2f6fb5);
    box(parts, 2.0, 1.6, 2.4, -1.6, 2.3, 0, 0x274e78);              // cab
    box(parts, 1.8, 0.5, 2.3, -1.6, 3.25, 0, 0xffe08a);             // cab roof light
    box(parts, 1.4, 1.0, 1.6, 1.9, 2.2, 0, 0x3a3f46);               // boiler
    box(parts, 0.4, 0.9, 0.4, 2.75, 2.9, 0, 0x111111);              // stack
    box(parts, 0.3, 0.4, 0.3, 2.9, 2.1, 0, 0xffe08a);               // headlamp
    for (const wx of [-2.0, 1.9]) for (const wz of [-1.05, 1.05]) {
      const w = flat(new THREE.CylinderGeometry(0.52, 0.52, 0.3, 10)); w.rotateX(Math.PI / 2); w.translate(wx, 0.52, wz);
      parts.push(tint(w, 0x14161a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    this.shunter = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.4 }));
    this.shunter.position.set(this.shunterX, this.gy, CZ); this.shunter.castShadow = false;
    this.shunter.userData.hero = true;
    this.group.add(this.shunter);
  }

  private buildDressing() {
    const g = props.add(this.group, 'gantry', { x: 782, y: this.gy, z: CZ - 12, text: 'SHUNT', color: 0xff8c1a });
    g.userData.hero = true;
    props.add(this.group, 'neon', { x: 782, y: this.gy + 4.2, z: CZ - 9, rotY: -Math.PI / 2, text: 'SHUNT', color: 0xff8c1a });
    props.add(this.group, 'crates', { x: 776, y: this.gy, z: CZ - 7.5, rotY: 0.3 });
    props.add(this.group, 'barrels', { x: 790, y: this.gy, z: CZ - 8, rotY: 0.2 });
    props.add(this.group, 'lamp', { x: 788, y: this.gy, z: CZ - 6.5 });
    props.add(this.group, 'cones', { x: 760, y: this.gy, z: CZ - 6, rotY: Math.PI / 2 });
  }

  private refreshRings() {
    for (let i = 0; i < 3; i++) {
      const h = this.ringHandles[i]; if (!h) continue;
      h.set(SLOT_X[i], this.gy + 0.08, CZ, 4.6);
      h.setColor(this.coupledFlag[i] ? 0x3cdc5a : i === this.coupled ? 0xffd23f : 0x6fb7ff);
    }
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, this.gy + 1, CZ) }); } catch { /* no audio */ }
  }

  private addHeat(h: number) {
    try { const w = (this.game as any).wanted ?? this.game.wanted; if (w && typeof w.addHeat === 'function') w.addHeat(h); } catch { /* toast-only */ }
  }

  private resetWagons() {
    for (let i = 0; i < 3; i++) { this.wx[i] = STAGE_X[i]; this.wv[i] = 0; this.coupledFlag[i] = false; }
    this.coupled = 0; this.wrecks = 0; this.shunterX = 745; this.shunterTarget = 745;
    for (const m of this.wagons) { m.rotation.set(0, 0, 0); m.position.set(this.wx[this.wagons.indexOf(m)], this.gy, CZ); }
    this.refreshRings();
  }

  start() {
    if (this.disposed || this.active || !this.open() || this.game.dead) return;
    this.active = true; this.timeLeft = RUN_S; this.tickAcc = 0;
    this.resetWagons();
    this.game.bus.emit('mission', { kind: 'start', id: 'freight-shunt-heist', text: 'Couple 3 wagons in order, gently' });
    this.game.hud.toast('SHUNT HEIST', `Couple 3 wagons in order - ${PAY.big} dollars. Push, let it roll, brake late`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.5);
  }

  stop() { if (this.active) this.finish(false, 'Shunt called off'); }
  cancel() { this.stop(); }
  abort() { this.stop(); }

  private finish(win: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'freight shunt heist' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'freight-shunt-heist' });
      this.game.hud.toast('ALL THREE COUPLED', `+${PAY.big} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'freight-shunt-heist' });
      this.game.hud.toast('SHUNT OVER', `${why} - ${this.coupled}/3 coupled`);
    }
    this.setHud('');
    this.resetWagons();
  }

  private looseIndex(): number { return this.coupled < 3 ? this.coupled : -1; }

  private push() {
    const i = this.looseIndex(); if (!this.active || i < 0) return;
    this.stopToasted = false;
    this.wv[i] = Math.min(MAX_V, this.wv[i] + PUSH);
    this.shunterTarget = this.wx[i] - 9.2;
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_medium_003.ogg', 0.35);
    this.game.hud.toast('PUSH', `Wagon rolling ${this.wv[i].toFixed(1)} m/s - brake only at the end`);
  }

  private brake() {
    const i = this.looseIndex(); if (!this.active || i < 0 || this.wv[i] <= 0.1) return;
    this.wv[i] = Math.max(0, this.wv[i] - BRAKE);
    this.sound('/assets/audio/kenney-interface-sounds/click_002.ogg', 0.4);
  }

  private wreck(i: number) {
    this.wrecks++; this.timeLeft -= 10;
    const m = this.wagons[i]; if (m) m.rotation.z = 0.16;
    this.game.hud.toast('WAGON WRECKED', 'Too hard a coupling -10 s. Reset and go gentler');
    this.sound('/assets/audio/kenney-impact-sounds/impactMetal_medium_003.ogg', 0.6);
    this.wx[i] = STAGE_X[i]; this.wv[i] = 0;
    if (m) { m.position.set(this.wx[i], this.gy, CZ); m.rotation.set(0, 0, 0); }
  }

  private stepRoll(d: number) {
    const i = this.looseIndex(); if (i < 0) return;
    if (this.wv[i] > 0) {
      this.wv[i] = Math.max(0, this.wv[i] - FRICTION * d);
      this.wx[i] += this.wv[i] * d;
    }
    // Coupling: front reaches the slot.
    if (this.wv[i] > 0 && this.wx[i] >= SLOT_X[i] - 0.4) {
      if (this.wv[i] <= SAFE_V) {
        this.coupledFlag[i] = true; this.wx[i] = SLOT_X[i]; this.wv[i] = 0;
        this.coupled++; this.refreshRings();
        this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
        if (this.coupled >= 3) this.finish(true, 'All three coupled');
        else this.game.hud.toast(`WAGON ${this.coupled}/3 COUPLED`, 'Gentle. Next wagon is already staged - push it');
      } else this.wreck(i);
      return;
    }
    if (this.wx[i] + WAGON_LEN / 2 >= BUFFER_FACE) {
      this.timeLeft -= 10; this.addHeat(10);
      this.game.hud.toast('BUFFER STRIKE', 'You hit the buffer -10 s and +10 heat');
      this.sound('/assets/audio/kenney-impact-sounds/impactMetal_medium_003.ogg', 0.6);
      this.wx[i] = STAGE_X[i]; this.wv[i] = 0;
    }
    if (this.wv[i] <= 0 && !this.stopToasted && this.wx[i] < SLOT_X[i] - 0.4 && this.wx[i] > STAGE_X[i] + 0.1) {
      this.stopToasted = true;
      this.game.hud.toast('ROLLED TO A STOP', 'Push again - or brake earlier next time');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    // Shunter eases to the loose wagon when a push couples it.
    if (Math.abs(this.shunterTarget - this.shunterX) > 0.05) {
      this.shunterX += (this.shunterTarget - this.shunterX) * Math.min(1, d * 5);
      this.shunter.position.x = this.shunterX;
    }
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) this.finish(false, 'Out of time');
      else {
        this.tickAcc += d;
        while (this.tickAcc >= 0.1) { this.tickAcc -= 0.1; this.stepRoll(0.1); if (!this.active) break; }
        for (let i = 0; i < 3; i++) if (this.wagons[i]) this.wagons[i].position.set(this.wx[i], this.gy, CZ);
        const i = this.looseIndex();
        if (i >= 0 && this.wagons[i]) {
          const rolling = this.wv[i] > 0.3;
          const p = this.game.player;
          const inter = (this.game as any).interact;
          if (inter && p && !this.game.dead && (p.position.x - this.wx[i]) ** 2 + (p.position.z - CZ) ** 2 < 72) {
            inter.offer({ id: 'freight-shunt', x: this.wx[i], y: this.gy + 1, z: CZ, r: 7, priority: 6, vehicleOk: true,
              label: rolling ? `Brake wagon - rolling ${this.wv[i].toFixed(1)} m/s` : `Shunt wagon east - ${this.coupled}/3 coupled`,
              act: () => (rolling ? this.brake() : this.push()) });
          }
          this.setHud(`SHUNT ${this.coupled}/3 - ${Math.ceil(this.timeLeft)}s left - ${rolling ? `rolling ${this.wv[i].toFixed(1)} m/s, brake near the ring` : 'push, let it roll'}`);
        } else this.setHud('');
        this.blip.x = i >= 0 ? this.wx[i] : CX; this.blip.z = CZ;
        this.game.frameBlips.push(this.blip);
      }
    } else {
      const p = this.game.player;
      const near = p && (p.position.x - 782) ** 2 + (p.position.z - CZ) ** 2 < 64;
      if (near && !this.game.dead) {
        const inter = (this.game as any).interact;
        if (inter) inter.offer({ id: 'freight-shunt', x: 782, y: this.gy + 1, z: CZ, r: 6, priority: 5, vehicleOk: true,
          label: this.open() ? `Start shunt heist - 3 wagons, ${PAY.big} dollars` : 'Shunt heist opens 11:00-19:00', act: () => this.start() });
        this.setHud(this.open() ? `SHUNT HEIST - couple 3 wagons gently, ${PAY.big} dollars` : 'SHUNT HEIST - opens 11:00');
      } else this.setHud('');
      if (this.open()) { this.blip.x = 782; this.blip.z = CZ; this.game.frameBlips.push(this.blip); }
    }
  }

  debug() {
    const i = this.looseIndex();
    return { active: this.active, visible: this.group.visible, coupled: this.coupled, wrecks: this.wrecks,
      timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.open(),
      wagonX: i >= 0 ? +this.wx[i].toFixed(1) : -1, speed: i >= 0 ? +this.wv[i].toFixed(2) : 0, shunterX: +this.shunterX.toFixed(1) };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true; this.active = false;
    for (const h of this.ringHandles) h.remove();
    this.ringHandles.length = 0;
    this.wagons.length = 0;
    while (this.group.children.length) this.group.remove(this.group.children[0]);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    delete (this.game as any).freightShuntHeist;
  }
}
