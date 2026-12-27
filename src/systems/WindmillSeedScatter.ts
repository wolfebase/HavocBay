import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 1620, CZ = -600;
const GATE_X = 1632, GATE_Z = -600;
const NEAR = 300;
const DURATION = 300;
const FIELD_NEED = 3.5;
const SEED_N = 40;
const FIELDS: { x: number; z: number }[] = [
  { x: 1654, z: -600 }, { x: 1674, z: -600 }, { x: 1694, z: -600 }, { x: 1714, z: -600 },
];
const _m = new THREE.Matrix4();

interface Particle { on: boolean; x: number; y: number; z: number; vx: number; vy: number; vz: number; life: number }

export class WindmillSeedScatter implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private disposed = false;
  private sails: THREE.Group | null = null;
  private gateMesh: THREE.Mesh | null = null;
  private ring: InstHandle;
  private fieldRings: InstHandle[] = [];
  private fieldDiscs: InstHandle[] = [];
  private spillRing: InstHandle;
  private seedBatch: InstBatch;
  private particles: Particle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#e8c84a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private gateOpen = false;
  private fieldIdx = 0;
  private progress = 0;
  private timeLeft = DURATION;
  private gust = false;
  private phaseT = 8;
  private gustProgressMade = false;
  private gustWasOpen = false;
  private spillGrace = 0;
  private acc1 = 0;
  private windMag = 2;
  private windX = 1;
  private windZ = 0;
  private sailSpin = 0;
  private elapsed = 0;
  private runs = 0;

  constructor(private game: Game) {
    (game as any).windmillSeedScatter = this;
    this.group.name = 'windmill-seed-scatter';
    this.game.gfx.scene.add(this.group);
    const gy = (x: number, z: number) => { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return 66.4; };
    this.buildWindmill(gy);
    this.buildDressing(gy);
    this.ring = inst.add('ring', { x: GATE_X, y: gy(GATE_X, GATE_Z) + 0.06, z: GATE_Z, scale: 2.2, color: 0xe8c84a, owner: this.group });
    this.spillRing = inst.add('ring', { x: GATE_X, y: gy(GATE_X, GATE_Z - 14) + 0.06, z: GATE_Z - 14, scale: 3, color: 0xff5555, owner: this.group });
    this.spillRing.setVisible(false);
    for (const f of FIELDS) {
      this.fieldRings.push(inst.add('ring', { x: f.x, y: gy(f.x, f.z) + 0.06, z: f.z, scale: 9, color: 0x9a8a6a, owner: this.group }));
      this.fieldDiscs.push(inst.add('disc', { x: f.x, y: gy(f.x, f.z) + 0.04, z: f.z, scale: 8, color: 0x8a7a55, owner: this.group }));
    }
    this.seedBatch = inst.batch('sphere', SEED_N, { owner: this.group, base: _m.makeScale(0.16, 0.16, 0.16), color: 0xd8c98a });
    this.seedBatch.visible = false;
    for (let i = 0; i < SEED_N; i++) this.particles.push({ on: false, x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, life: 0 });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    try { this.game.hud.region('bc').appendChild(this.hud); } catch { /* hud gone */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private buildWindmill(gy: (x: number, z: number) => number) {
    const baseY = gy(CX, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry) => { parts.push(g.toNonIndexed()); };
    push(new THREE.CylinderGeometry(2.6, 3.4, 9, 10).translate(CX, baseY + 4.5, CZ));
    push(new THREE.ConeGeometry(3.1, 2.2, 10).translate(CX, baseY + 10.1, CZ));
    push(new THREE.BoxGeometry(4.4, 1.2, 3).translate(CX, baseY + 0.6, CZ + 3.2));
    push(new THREE.CylinderGeometry(0.35, 0.35, 3.4, 6).translate(CX, baseY + 9.6, CZ));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ color: 0xd8cdb4, roughness: 0.85 }));
    mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
    const trim = new THREE.Mesh(new THREE.BoxGeometry(0.7, 1.1, 0.7), mats.basic({ color: 0xe8c84a }));
    trim.position.set(CX, baseY + 9.2, CZ); trim.castShadow = false; this.group.add(trim);
    this.sails = new THREE.Group();
    this.sails.position.set(CX, baseY + 9.4, CZ + 0.9);
    for (let i = 0; i < 4; i++) {
      const blade = new THREE.Mesh(new THREE.BoxGeometry(0.5, 4.2, 0.12), mats.std({ color: 0xb89a6a, roughness: 0.7 }));
      blade.position.y = 2.3; blade.castShadow = false;
      const holder = new THREE.Group(); holder.rotation.z = i * Math.PI / 2; holder.add(blade);
      this.sails.add(holder);
    }
    const hub = new THREE.Mesh(new THREE.SphereGeometry(0.5, 10, 8), mats.std({ color: 0x555a60, roughness: 0.4, metalness: 0.7 }));
    hub.castShadow = false; this.sails.add(hub);
    this.group.add(this.sails);
    const gateGeo = new THREE.BoxGeometry(2.6, 1.1, 0.25);
    this.gateMesh = new THREE.Mesh(gateGeo, mats.std({ color: 0x8a5a2a, roughness: 0.8 }));
    this.gateMesh.position.set(GATE_X, gy(GATE_X, GATE_Z) + 1.0, GATE_Z + 2.2);
    this.gateMesh.castShadow = false;
    this.group.add(this.gateMesh);
    const postGeo = new THREE.BoxGeometry(0.3, 2.2, 0.3);
    for (const dx of [-1.3, 1.3]) {
      const p = new THREE.Mesh(postGeo, mats.std({ color: 0x6a5a42, roughness: 0.8 }));
      p.position.set(GATE_X + dx, gy(GATE_X, GATE_Z) + 1.1, GATE_Z + 2.2); p.castShadow = false; this.group.add(p);
    }
  }

  private buildDressing(gy: (x: number, z: number) => number) {
    props.add(this.group, 'stall', { x: 1627, y: gy(1627, -607), z: -607, rotY: 0.4, text: 'SEED', color: 0xe8c84a });
    props.add(this.group, 'crates', { x: 1637, y: gy(1637, -606), z: -606, rotY: -0.3, color: 0xa07a44 });
    props.add(this.group, 'neon', { x: CX, y: gy(CX, CZ) + 4.6, z: CZ - 3.4, rotY: Math.PI, text: 'SEED', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: 1630, y: gy(1630, -594), z: -594, color: 0xffd98a });
    props.add(this.group, 'barrels', { x: 1624, y: gy(1624, -594), z: -594, rotY: 0.2, color: 0x4a7a4a });
    props.add(this.group, 'cones', { x: GATE_X + 3, y: gy(GATE_X + 3, GATE_Z - 6), z: GATE_Z - 6, rotY: -0.5, color: 0xff7722 });
  }

  private groundY(x: number, z: number) { try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ } return 66.4; }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 16; }

  busy() { return this.active; }

  start() {
    if (this.active || this.disposed) return;
    this.active = true; this.runs++;
    this.gateOpen = false; this.fieldIdx = 0; this.progress = 0;
    this.timeLeft = DURATION; this.gust = false; this.phaseT = 5;
    this.gustProgressMade = false; this.gustWasOpen = false; this.spillGrace = 0; this.acc1 = 0;
    this.game.hud.toast('SEED SCATTER', `Seed ${FIELDS.length} fields in ${DURATION / 60} minutes - open the gate on a gust`);
    this.sound('confirmation_001.ogg');
    this.busMission('start', 'Seed 4 fields');
    this.refreshFields();
  }

  stop() {
    if (!this.active) { this.setHud(''); return; }
    this.active = false; this.gateOpen = false; this.gust = false;
    this.seedBatch.visible = false;
    for (const p of this.particles) p.on = false;
    if (this.gateMesh) this.gateMesh.rotation.x = 0;
    this.spillRing.setVisible(false);
    this.setHud('');
  }

  private fail() {
    this.game.hud.toast('OUT OF TIME', 'The fields went unsown');
    this.sound('back_002.ogg');
    this.busMission('fail', 'Seed scatter');
    this.stop();
  }

  private win() {
    this.game.bus.emit('cash', { amount: PAY.gig, reason: 'windmill seed scatter' });
    this.game.hud.toast('ALL FIELDS SOWN', `+${PAY.gig} dollars`);
    this.sound('bong_001.ogg');
    this.busMission('pass', 'Seed scatter');
    this.stop();
  }

  private busMission(kind: string, text: string) {
    try { this.game.bus.emit('mission', { kind, id: 'windmill-seed-scatter', text }); } catch { /* bus gone */ }
  }

  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5, position: new THREE.Vector3(GATE_X, this.groundY(GATE_X, GATE_Z) + 2, GATE_Z) }); } catch { /* no audio */ }
  }

  private toggleGate() {
    if (!this.active) return;
    this.gateOpen = !this.gateOpen;
    if (this.gateOpen && this.gust) this.gustProgressMade = true;
    if (this.gateOpen) this.spillGrace = 1.0;
    if (this.gateOpen) this.sound('click_001.ogg'); else this.sound('close_001.ogg');
    this.game.hud.toast(this.gateOpen ? 'GATE OPEN' : 'GATE SHUT', this.gateOpen ? (this.gust ? 'Seed is flying!' : 'Careful - no gust') : '');
  }

  private refreshFields() {
    for (let i = 0; i < FIELDS.length; i++) {
      this.fieldRings[i]?.setColor(i < this.fieldIdx ? 0x3cdc5a : i === this.fieldIdx ? 0xffd23f : 0x9a8a6a);
      this.fieldDiscs[i]?.setColor(i < this.fieldIdx ? 0x4a8a3a : 0x8a7a55);
    }
  }

  private penalize(seconds: number, big: string, small: string) {
    this.timeLeft = Math.max(0, this.timeLeft - seconds);
    this.game.hud.toast(big, `${small} -${seconds} s`);
    this.sound('back_001.ogg');
  }

  private startGust() {
    this.gust = true;
    this.gustProgressMade = false; this.gustWasOpen = false;
    this.phaseT = 4 + Math.random() * 2 + (this.windMag > 4 ? 1.5 : this.windMag < 1.5 ? -1 : 0);
    this.game.hud.toast('GUST!', 'Open the gate - seed flies');
    this.sound('bong_001.ogg');
  }

  private endGust() {
    this.gust = false;
    this.phaseT = 6 + Math.random() * 5;
    if (this.gateOpen) {
      this.spillGrace = 1.0;
      this.spillRing.setVisible(true);
    } else if (!this.gustProgressMade) {
      this.penalize(10, 'GUST MISSED', 'Gate was shut on the gust');
    }
  }

  private sampleWeather() {
    const w = (this.game as any).weather?.wind as THREE.Vector3 | undefined;
    if (w) { this.windX = w.x; this.windZ = w.z; this.windMag = Math.hypot(w.x, w.z); }
    else { this.windMag = this.windMag > 0 ? this.windMag : 2; }
  }

  private spawnSeed(spill: boolean) {
    for (const p of this.particles) {
      if (p.on) continue;
      const gy = this.groundY(GATE_X, GATE_Z);
      p.on = true; p.life = 2.2 + Math.random() * 0.8;
      p.x = GATE_X + (Math.random() - 0.5) * 1.5; p.y = gy + 2.6; p.z = GATE_Z + (Math.random() - 0.5) * 1.5;
      if (spill) {
        p.vx = (Math.random() - 0.5) * 2; p.vy = 1 + Math.random(); p.vz = -3 - Math.random() * 3;
      } else {
        const f = FIELDS[this.fieldIdx];
        const dx = f.x - p.x, dz = f.z - p.z, d = Math.max(1, Math.hypot(dx, dz));
        const spd = 10 + Math.random() * 5 + this.windMag * 1.2;
        p.vx = dx / d * spd + this.windX * 1.5; p.vz = dz / d * spd + this.windZ * 1.5;
        p.vy = 2.5 + Math.random() * 2;
      }
      break;
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz > NEAR * NEAR) { this.group.visible = false; return; }
    this.group.visible = true;
    const d = Math.min(dt, 0.05);
    this.elapsed += d;
    const gyGate = this.groundY(GATE_X, GATE_Z);
    if (this.sails) {
      this.sailSpin += d * (this.gust ? 3.2 : this.active ? 1.4 : 0.8);
      this.sails.rotation.z = this.sailSpin;
    }
    if (this.gateMesh) this.gateMesh.rotation.x = this.gateOpen ? -0.9 : 0;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail(); return; }
      this.acc1 += d;
      if (this.acc1 >= 1) { this.acc1 = 0; this.sampleWeather(); }
      this.phaseT -= d;
      if (this.phaseT <= 0) { if (this.gust) this.endGust(); else this.startGust(); }
      if (this.gateOpen && !this.gust) {
        this.spillGrace -= d;
        if (this.spillGrace <= 0) {
          this.spillGrace = 1.0;
          this.spillRing.setVisible(true);
          this.penalize(10, 'LULL SPILL', 'Seed wasted on the track');
        }
      } else if (this.gateOpen && this.gust) {
        this.spillRing.setVisible(false);
        this.gustWasOpen = true;
        this.progress += d;
        if (this.progress >= FIELD_NEED) {
          this.progress = 0; this.fieldIdx++;
          this.game.hud.toast(`FIELD ${this.fieldIdx}/${FIELDS.length} SOWN`, this.fieldIdx >= FIELDS.length ? 'All done!' : 'Next field');
          this.sound('confirmation_002.ogg');
          this.refreshFields();
          if (this.fieldIdx >= FIELDS.length) { this.win(); return; }
        }
      }
      if (this.gateOpen) for (let i = 0; i < 3; i++) this.spawnSeed(!this.gust);
      if (this.gust) {
        const f = FIELDS[this.fieldIdx];
        this.fieldRings[this.fieldIdx]?.set(f.x, this.groundY(f.x, f.z) + 0.06, f.z, Math.sin(this.elapsed * 8) > 0 ? 9.2 : 8.6);
      }
      this.setHud(`FIELD ${Math.min(this.fieldIdx + 1, FIELDS.length)}/${FIELDS.length} - ${this.gust ? (this.gateOpen ? 'SEED FLYING' : 'GUST! OPEN GATE') : `GUST IN ${Math.max(0, Math.ceil(this.phaseT))}s`} - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.seedBatch.visible = false;
      const p = this.game.player.position;
      const nearGate = !this.game.player.vehicle && !this.game.dead && (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 30;
      if (nearGate && this.hoursOpen()) this.setHud(`SEED SCATTER - ${FIELDS.length} fields, ${PAY.gig} dollars`);
      else this.setHud('');
    }
    let w = 0;
    for (const pt of this.particles) {
      if (!pt.on) continue;
      pt.life -= d; pt.vy -= 4 * d;
      pt.x += pt.vx * d; pt.y += pt.vy * d; pt.z += pt.vz * d;
      if (pt.life <= 0 || pt.y < this.groundY(pt.x, pt.z) + 0.1) { pt.on = false; continue; }
      _m.makeTranslation(pt.x, pt.y, pt.z);
      this.seedBatch.setMatrixAt(w++, _m);
    }
    this.seedBatch.count = w;
    this.seedBatch.visible = w > 0;
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const nearGate = (p.x - GATE_X) ** 2 + (p.z - GATE_Z) ** 2 < 20.25 && !this.game.dead;
    if (!nearGate || this.game.player.vehicle) return;
    if (!this.active) {
      if (!this.hoursOpen()) return;
      (this.game as any).interact?.offer({
        id: 'windmill-seed-gate', x: GATE_X, y: gyGate + 1, z: GATE_Z, r: 4.5, priority: 3,
        label: `Start seed scatter - ${PAY.gig} dollars`, act: () => this.start(),
      });
    } else {
      (this.game as any).interact?.offer({
        id: 'windmill-seed-gate', x: GATE_X, y: gyGate + 1, z: GATE_Z, r: 4.5, priority: 4,
        label: this.gateOpen ? 'Close the gate' : (this.gust ? 'OPEN THE GATE - GUST!' : 'Open the gate'), act: () => this.toggleGate(),
      });
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, fields: this.fieldIdx, gateOpen: this.gateOpen, gust: this.gust, timeLeft: Math.max(0, Math.round(this.timeLeft)), runs: this.runs };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.stop();
    this.seedBatch.dispose();
    this.ring.remove();
    this.spillRing.remove();
    for (const h of this.fieldRings) h.remove();
    for (const h of this.fieldDiscs) h.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && mm.geometry) mm.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).windmillSeedScatter;
  }
}
