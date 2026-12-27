import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = 1016, CZ = -1343, GY = 84.4;
const NEAR = 300;
const BEAT = 0.625;
const THUMP = 0.2;
const OPEN_H = 14, CLOSE_H = 21;
const CYCLE = 360;
const NEED = 6;

function paint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = geo.getAttribute('position').count;
  const c = new Float32Array(n * 3);
  const r = ((hex >> 16) & 255) / 255, g = ((hex >> 8) & 255) / 255, b = (hex & 255) / 255;
  for (let i = 0; i < n; i++) { c[i * 3] = r; c[i * 3 + 1] = g; c[i * 3 + 2] = b; }
  geo.setAttribute('color', new THREE.BufferAttribute(c, 3));
  return geo;
}

export class CountryDanceCrew implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private dancers: CharacterModel[] = [];
  private drummer: CharacterModel | null = null;
  private ring: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#d9a72e', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private joined = false;
  private thumps = 0;
  private penalty = 0;
  private elapsed = 0;
  private dur = 75;
  private nextStart = 0;
  private checkAcc = 0;
  private dancing = false;
  private ringHot = false;
  private myGeo: THREE.BufferGeometry | null = null;

  constructor(private game: Game) {
    (game as any).countryDanceCrew = this;
    this.group.name = 'country-dance-crew';
    this.group.position.set(0, 0, 0);
    this.game.gfx.scene.add(this.group);
    this.nextStart = this.game.time + 12;
    this.buildStage();
    this.buildCrew();
    this.ring = inst.add('ring', { x: CX, y: GY + 0.06, z: CZ, scale: 4.5, color: 0xd9a72e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private buildStage() {
    props.add(this.group, 'neon', { x: CX, y: GY + 2.9, z: CZ - 6.5, text: 'DANCE', color: 0xd9a72e });
    props.add(this.group, 'lamp', { x: CX + 7, y: GY, z: CZ + 5, color: 0xffd98a });
    props.add(this.group, 'stall', { x: CX - 7.5, y: GY, z: CZ + 4.5, rotY: 0.4, text: 'DANCE', color: 0xa0522d });
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
      if (rx) geo.rotateX(rx); if (ry) geo.rotateY(ry); if (rz) geo.rotateZ(rz);
      geo.translate(x, y, z);
      parts.push(paint(geo.toNonIndexed(), hex));
    };
    add(new THREE.BoxGeometry(1.2, 2.0, 0.8), 0x8a8f96, -1.15, 1.0, 0);
    add(new THREE.BoxGeometry(1.2, 2.0, 0.8), 0x8a8f96, 1.15, 1.0, 0);
    add(new THREE.BoxGeometry(0.9, 1.3, 0.1), 0x2e3136, -1.15, 1.0, 0.42);
    add(new THREE.BoxGeometry(0.9, 1.3, 0.1), 0x2e3136, 1.15, 1.0, 0.42);
    add(new THREE.BoxGeometry(1.7, 0.9, 0.7), 0x8f4426, 0, 0.45, 0.1);
    add(new THREE.BoxGeometry(1.7, 0.14, 0.7), 0xd9a72e, 0, 0.93, 0.1);
    add(new THREE.CylinderGeometry(0.58, 0.58, 0.45, 20), 0xa0522d, 0, 0.95, 0.75, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.5, 0.5, 0.05, 20), 0xd9a72e, 0, 0.95, 0.99, Math.PI / 2);
    add(new THREE.CylinderGeometry(0.06, 0.06, 1.0, 8), 0x8c9096, 0, 0.5, 0.55);
    add(new THREE.BoxGeometry(0.9, 0.12, 0.9), 0xd9a72e, 0, 0.06, 0.75);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return;
    this.myGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.35 }));
    mesh.position.set(CX, GY, CZ - 5.2);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    mesh.name = 'country-drum-speakers';
    this.group.add(mesh);
  }

  private buildCrew() {
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.3;
      const x = CX + Math.sin(a) * 3.4, z = CZ + Math.cos(a) * 3.4;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.2 + i * 0.11));
      m.object.position.set(x, GY, z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      this.dancers.push(m);
      this.group.add(m.object);
    }
    this.drummer = new CharacterModel(MODELS.man);
    this.drummer.applyLook(randomLook('worker', false, () => 0.45));
    this.drummer.object.position.set(CX, GY, CZ - 4.2);
    this.drummer.object.rotation.y = 0;
    this.group.add(this.drummer.object);
  }

  start() {
    if (this.live || this.disposed) return;
    this.live = true;
    this.joined = false;
    this.thumps = 0;
    this.penalty = 0;
    this.elapsed = 0;
    this.dur = 60 + Math.random() * 30;
    this.checkAcc = 0;
    this.dancing = false;
    this.game.hud.toast('COUNTRY DANCE', 'Join on the thump');
    this.setHud('Watch the drum - join on the thump');
  }

  stop() { this.endDance(); }

  private endDance() {
    if (!this.live) return;
    this.live = false;
    this.joined = false;
    this.thumps = 0;
    this.penalty = 0;
    this.nextStart = this.game.time + CYCLE;
    if (this.dancing) this.setDancing(false);
    this.ringHot = false;
    this.ring.set(CX, GY + 0.06, CZ, 4.5);
    this.setHud('');
  }

  busy() { return this.live; }

  private phase() { return this.live ? this.elapsed % BEAT : 1; }

  private setDancing(on: boolean) {
    this.dancing = on;
    for (const d of this.dancers) d.dance(on ? 2 : 0, 96);
    if (this.drummer) this.drummer.dance(on ? 2 : 0, 96);
  }

  private onThump() {
    this.ringHot = true;
    this.ring.set(CX, GY + 0.06, CZ, 5.4);
    try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/impactSoft_heavy_001.ogg', { volume: 0.55, position: _v.set(CX, GY + 1, CZ - 5) }); } catch { /* no audio */ }
    if (this.joined && this.penalty <= 0) {
      this.thumps++;
      if (this.thumps >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'country dance' });
        this.game.hud.toast('DANCE PAID', `${PAY.job} dollars - 6 thumps`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 }); } catch { /* no audio */ }
        this.joined = false; this.thumps = 0;
        return;
      }
    }
  }

  private join() {
    if (!this.live || this.joined || this.disposed) return;
    this.joined = true;
    this.thumps = 0;
    if (this.phase() < THUMP) {
      this.game.hud.toast('ON THE THUMP', 'Dance - 6 thumps pay');
    } else {
      this.penalty = 10;
      this.game.hud.toast('OFF THE THUMP', '10 seconds lost');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.4 }); } catch { /* no audio */ }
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
    const d = Math.min(dt, 0.05);
    if (!this.live && this.game.time >= this.nextStart) {
      const h = this.game.gfx.timeOfDay;
      if (h >= OPEN_H && h < CLOSE_H) this.start();
      else this.nextStart = this.game.time + 30;
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const p = this.game.player.position;
    const pdx = p.x - CX, pdz = p.z - CZ;
    const playerNear = pdx * pdx + pdz * pdz < 100;

    if (this.live) {
      this.elapsed += d;
      if (this.penalty > 0) this.penalty -= d;
      if (this.joined && !playerNear) { this.joined = false; this.thumps = 0; this.game.hud.toast('LEFT THE DANCE', 'Come back on the thump'); }
      this.checkAcc += d;
      if (this.checkAcc >= 0.1) {
        this.checkAcc = 0;
        const inThump = this.phase() < THUMP;
        if (inThump && !this.dancing) { this.setDancing(true); this.onThump(); }
        else if (!inThump && this.dancing) {
          this.setDancing(false);
          if (this.ringHot) { this.ringHot = false; this.ring.set(CX, GY + 0.06, CZ, 4.5); }
        }
      }
      if (this.elapsed >= this.dur) { this.game.hud.toast('DANCE OVER', 'Next set in about 6 minutes'); this.endDance(); }
      else this.game.frameBlips.push(this.blip);
    }

    if (dx * dx + dz * dz < 120 * 120) {
      for (const m of this.dancers) m.update(d);
      this.drummer?.update(d);
    }

    if (this.live && !this.game.dead && !this.game.player.vehicle && pdx * pdx + pdz * pdz < 36) {
      const offer = (this.game as any).interact?.offer;
      if (typeof offer === 'function') {
        if (!this.joined) offer({ id: 'country-dance-join', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4, label: `Join the dance - ${NEED} thumps pay ${PAY.job} dollars`, act: () => this.join() });
        else offer({ id: 'country-dance-leave', x: CX, y: GY + 1, z: CZ, r: 6, priority: 4, label: `Leave the dance (${this.thumps}/${NEED} thumps)`, act: () => { this.joined = false; this.thumps = 0; } });
      }
    }

    if (this.live && playerNear) {
      this.setHud(this.joined ? `Dancing ${this.thumps}/${NEED} - ${Math.ceil(this.dur - this.elapsed)}s left` : `Join on the thump - ${NEED} thumps pay ${PAY.job} dollars`);
    } else if (!this.live && playerNear && this.game.gfx.timeOfDay >= OPEN_H && this.game.gfx.timeOfDay < CLOSE_H) {
      this.setHud('Drum starts soon - watch for the thump');
    } else this.setHud('');
  }

  debug() {
    return { active: this.live, visible: this.group.visible, thumps: this.thumps, joined: this.joined, dancing: this.dancing, remaining: this.live ? Math.ceil(this.dur - this.elapsed) : 0 };
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.game.gfx.scene.remove(this.group);
    this.myGeo?.dispose();
    this.ring.remove();
    this.hud?.remove();
    delete (this.game as any).countryDanceCrew;
  }
}

const _v = new THREE.Vector3();
