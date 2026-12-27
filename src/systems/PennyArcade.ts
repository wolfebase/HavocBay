import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// The fun is claw physics: the claw sways on its cable, you drop it on a prize,
// then steady it while it lifts - drop too fast / let the sway run and the prize slips.
const CX = 95, CZ = -364;
const MX = 95; // sidewalk, 13 m off the x=82 road centre
const GY = 0.18;
const NEAR = 300;
const OPEN_H = 12, CLOSE_H = 21;
const TRY_COST = 25;
const SESSION_T = 180;
const MACHINES = [
  { x: MX, z: CZ - 12 },
  { x: MX, z: CZ },
  { x: MX, z: CZ + 12 },
];
const PRIZE_COLOURS = [0xff3cac, 0xffd23f, 0x35e0ff, 0x3cdc5a, 0xff6b35, 0xb86bff, 0xffe95a, 0x2fd8ff, 0xff5a7a];
const _m = new THREE.Matrix4();

type Phase = 'idle' | 'aim' | 'down' | 'lift' | 'return' | 'fall';

function tinted(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(color);
  const n = (g.attributes.position.count) * 3;
  const arr = new Float32Array(n);
  for (let i = 0; i < n; i += 3) { arr[i] = c.r; arr[i + 1] = c.g; arr[i + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class PennyArcade implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: MX, z: CZ, color: '#c85a4a', size: 9 };
  private geos: THREE.BufferGeometry[] = [];
  private prizes!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private clawHead!: THREE.Mesh;
  private cable!: THREE.Mesh;
  private clawY = 2.9;
  private peds: CharacterModel[] = [];

  private session = false;
  private left = 0;
  private machine = 0;
  private wins = 0;
  private drops = 0;
  private phase: Phase = 'idle';
  private phaseT = 0;
  private swayT = 0;
  private swayAmp = 1.05;
  private swayFreq = 1.5;
  private held = -1; // prize batch index held by the claw
  private fallPrize = -1;
  private fallY = 1.0;
  private steadyCd = 0;
  private tickAcc = 0;
  private pedCount = 0;

  constructor(private game: Game) {
    (game as any).pennyArcade = this;
    this.group.name = 'penny-arcade';
    this.group.userData.noBatch = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.spawnAttendants();
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(tinted(g, color));
    };
    for (const m of MACHINES) {
      add(1.5, 1.1, 3.0, m.x, GY + 0.55, m.z, 0x6e1f1f); // cabinet foot (dark red)
      add(1.6, 0.25, 3.1, m.x, GY + 1.22, m.z, 0xe8dcc0); // trim (cream)
      add(1.5, 1.55, 3.0, m.x, GY + 2.0, m.z, 0x8a2323); // glass housing shell (dark red)
      add(1.66, 0.22, 3.16, m.x, GY + 2.85, m.z, 0xe8dcc0); // top rail (cream)
      add(1.4, 0.35, 2.8, m.x, GY + 0.35, m.z, 0x3a2320); // prize chute floor
      for (const dz of [-1.35, 0, 1.35]) add(0.08, 1.55, 0.08, m.x - 0.72, GY + 2.0, m.z + dz, 0xcbbfa0);
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh); this.geos.push(geo);
    }
    // glass fronts (facing the road, -x)
    const glassGeo = new THREE.PlaneGeometry(2.8, 1.5);
    this.geos.push(glassGeo);
    for (const m of MACHINES) {
      const glass = new THREE.Mesh(glassGeo, mats.std({ color: 0x6aa0c8, roughness: 0.1, transparent: true, opacity: 0.28, side: THREE.DoubleSide }));
      glass.position.set(m.x - 0.76, GY + 2.0, m.z); glass.rotation.y = -Math.PI / 2;
      glass.castShadow = false; this.group.add(glass);
    }
    // one claw head + one cable, reused on every machine
    const hp: THREE.BufferGeometry[] = [];
    const hub = new THREE.CylinderGeometry(0.16, 0.2, 0.18, 10); hub.translate(0, 0, 0); hp.push(tinted(hub, 0xdfe4e8));
    for (let i = 0; i < 3; i++) {
      const a = (i / 3) * Math.PI * 2;
      const finger = new THREE.BoxGeometry(0.07, 0.42, 0.07);
      finger.translate(Math.sin(a) * 0.16, -0.26, Math.cos(a) * 0.16);
      finger.rotateY(a); finger.rotateZ(Math.sin(a) * 0.28); finger.rotateX(-Math.cos(a) * 0.28);
      hp.push(tinted(finger, 0x2fd8ff));
    }
    const hgeo = mergeGeometries(hp, false);
    hp.forEach((g) => g.dispose());
    if (hgeo) {
      this.clawHead = new THREE.Mesh(hgeo, mats.std({ vertexColors: true, roughness: 0.35, metalness: 0.7 }));
      this.clawHead.castShadow = false; this.clawHead.visible = false; this.group.add(this.clawHead); this.geos.push(hgeo);
    }
    const cableGeo = new THREE.CylinderGeometry(0.03, 0.03, 1, 6);
    this.cable = new THREE.Mesh(cableGeo, mats.std({ color: 0x9aa0a6, roughness: 0.4, metalness: 0.8 }));
    this.cable.castShadow = false; this.cable.visible = false; this.group.add(this.cable); this.geos.push(cableGeo);
    // prize batch: 3 per machine
    this.prizes = inst.batch('sphere', 9, { owner: this.group, base: new THREE.Matrix4().makeScale(0.32, 0.32, 0.32) });
    for (let i = 0; i < 9; i++) {
      this.prizes.setColorAt(i, new THREE.Color(PRIZE_COLOURS[i]));
      const m = MACHINES[Math.floor(i / 3)];
      _m.makeTranslation(m.x, GY + 1.0, m.z + (i % 3 - 1) * 1.0);
      this.prizes.setMatrixAt(i, _m);
      this.prizes.handles[i].setVisible(true);
    }
    this.ring = inst.add('ring', { x: MX, y: GY + 0.05, z: CZ, scale: 2.2, color: 0xc85a4a, owner: this.group, visible: false });
    // dressing kept off the lanes: one lamp and a bench beside the machines
    props.add(this.group, 'lamp', { x: MX - 1.5, z: CZ - 8, color: 0xd9b86a });
    props.add(this.group, 'bench', { x: MX - 1.5, z: CZ + 6, rotY: Math.PI / 2, color: 0x8a5a3a });
  }

  private spawnAttendants() {
    for (let i = 0; i < 2; i++) {
      try {
        const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
        model.applyLook(randomLook('casual', i % 2 === 1, () => 0.25 + i * 0.13));
        model.object.position.set(MX - 1.6, GY, CZ - 4 + i * 8);
        model.object.rotation.y = Math.PI / 2;
        model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
        this.group.add(model.object);
        this.peds.push(model);
      } catch { /* procedural fallback: machines stay dressed without peds */ }
    }
  }

  private sound(path: string, x: number, z: number) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(x, 1, z) }); } catch { /* optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  busy() { return this.session; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private startSession() {
    if (this.session || !this.open() || this.game.player.vehicle || this.game.dead) return;
    if (this.game.player.cash < TRY_COST) { this.game.hud.toast('NOT ENOUGH CASH', `${TRY_COST} dollars per try`); return; }
    this.session = true; this.left = SESSION_T; this.machine = 0; this.wins = 0; this.drops = 0;
    this.phase = 'idle'; this.phaseT = 0; this.swayAmp = 1.05;
    this.resetPrizes();
    this.game.bus.emit('mission', { kind: 'start', id: 'penny-arcade', text: 'Win 3 prizes in 3 minutes' });
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', MX, CZ);
    this.game.hud.toast('PENNY ARCADE', '3 machines - 25 dollars a try');
  }

  private resetPrizes() {
    for (let i = 0; i < 9; i++) {
      const m = MACHINES[Math.floor(i / 3)];
      _m.makeTranslation(m.x, GY + 1.0, m.z + (i % 3 - 1) * 1.0);
      this.prizes.setMatrixAt(i, _m);
      this.prizes.handles[i].setVisible(true);
    }
    this.fallPrize = -1; this.held = -1;
  }

  private charge(amount: number, reason: string) {
    if (this.game.player.cash < amount) { this.game.hud.toast('NOT ENOUGH CASH', `${amount} dollars needed`); return false; }
    this.game.bus.emit('cash', { amount: -amount, reason });
    return true;
  }

  private nextMachine() {
    this.machine++;
    this.phase = 'idle'; this.phaseT = 0; this.held = -1; this.swayAmp = 1.05;
    if (this.machine >= MACHINES.length) this.endSession(true);
  }

  private endSession(finished: boolean) {
    if (!this.session) return;
    this.session = false; this.phase = 'idle'; this.held = -1; this.fallPrize = -1;
    this.clawHead.visible = false; this.cable.visible = false;
    if (finished && this.wins >= 3) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'penny arcade gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'penny-arcade' });
      this.game.hud.toast('THREE PRIZES!', `Gig paid: +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', MX, CZ);
    } else if (finished) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'penny-arcade' });
      this.game.hud.toast('SESSION OVER', `${this.wins} of 3 prizes won`);
    }
    this.setHud('');
  }

  private startAim() {
    this.phase = 'aim'; this.phaseT = 0; this.swayT = 0; this.swayAmp = 1.05;
  }

  private dropClaw() {
    const m = MACHINES[this.machine];
    if (!this.charge(TRY_COST, 'penny arcade try')) return;
    this.phase = 'down'; this.phaseT = 0;
    this.clawHead.visible = true; this.cable.visible = true;
    this.sound('/assets/audio/kenney-interface-sounds/drop_001.ogg', m.x, m.z);
  }

  private resolveGrab() {
    const m = MACHINES[this.machine];
    const sway = Math.sin(this.swayT) * this.swayAmp;
    let best = -1, bestD = 1e9;
    for (let k = 0; k < 3; k++) {
      const idx = this.machine * 3 + k;
      if (!this.prizes.handles[idx].visible) continue;
      const d = Math.abs(sway - (k - 1) * 1.0);
      if (d < bestD) { bestD = d; best = idx; }
    }
    if (best >= 0 && bestD < 0.55) {
      this.held = best; this.phase = 'lift'; this.phaseT = 0; this.swayAmp = 1.05;
      this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', m.x, m.z);
    } else {
      this.phase = 'return'; this.phaseT = 0;
      this.game.hud.toast('EMPTY GRAB', 'Time the sway - retry costs 25');
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', m.x, m.z);
    }
  }

  private slipPrize() {
    const m = MACHINES[this.machine];
    this.drops++;
    this.charge(TRY_COST, 'penny arcade dropped prize');
    this.fallPrize = this.held; this.fallY = GY + 1.6; this.held = -1;
    this.phase = 'return'; this.phaseT = 0;
    this.game.hud.toast('PRIZE SLIPPED!', `Dropped prize costs ${TRY_COST} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', m.x, m.z);
  }

  private winPrize() {
    const m = MACHINES[this.machine];
    if (this.held >= 0) this.prizes.handles[this.held].setVisible(false);
    this.held = -1; this.wins++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'penny arcade prize' });
    this.game.hud.toast('PRIZE WON!', `+${PAY.job} dollars - ${this.wins} of 3`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', m.x, m.z);
    if (this.wins >= 3) { this.endSession(true); return; }
    this.nextMachine();
  }

  private swayZ(): number {
    return Math.sin(this.swayT) * this.swayAmp;
  }

  private placeClaw(m: { x: number; z: number }, y: number) {
    const cz = m.z + this.swayZ() * 0.9;
    this.clawHead.position.set(m.x, y, cz);
    const top = GY + 2.95;
    const len = Math.max(0.1, top - y);
    this.cable.scale.set(1, len, 1);
    this.cable.position.set(m.x, y + len / 2, cz);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - MX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    this.ring?.setVisible(this.session);
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const playerNear = (p.x - MX) ** 2 + (p.z - CZ) ** 2 < 100;
    if (playerNear) {
      this.blip.x = this.session ? MACHINES[this.machine].x : MX;
      this.blip.z = this.session ? MACHINES[this.machine].z : CZ;
      this.game.frameBlips.push(this.blip);
    }
    // 1 Hz: sway-slip check + ped census, per spec
    this.tickAcc += d;
    if (this.tickAcc >= 1) {
      this.tickAcc = 0;
      try { this.pedCount = (this.game as any).pedestrians?.peds?.length ?? 0; } catch { this.pedCount = 0; }
      if (this.session && this.phase === 'lift' && this.swayAmp > 1.35) this.slipPrize();
    }
    // attendants idle when close
    if (dx * dx + dz * dz < 120 * 120) for (const ped of this.peds) ped.update(d);

    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (interact && typeof interact.offer === 'function' && onFoot) {
      if (!this.session && this.open() && (p.x - MX) ** 2 + (p.z - CZ) ** 2 < 36) {
        interact.offer({ id: 'penny-arcade-start', x: MX, y: GY, z: CZ, r: 5, priority: 3, label: 'Start Penny Arcade - 3 minutes', act: () => this.startSession() });
      }
      if (this.session) {
        const m = MACHINES[this.machine];
        const at = (p.x - m.x) ** 2 + (p.z - m.z) ** 2 < 25;
        if (at && this.phase === 'idle') {
          interact.offer({ id: 'penny-arcade-play', x: m.x, y: GY, z: m.z, r: 4, priority: 4, label: `Insert ${TRY_COST} dollars - play the claw`, act: () => this.startAim() });
        } else if (at && this.phase === 'aim') {
          interact.offer({ id: 'penny-arcade-drop', x: m.x, y: GY, z: m.z, r: 4, priority: 4, label: `Drop the claw - ${TRY_COST} dollars`, act: () => this.dropClaw() });
        } else if (at && this.phase === 'lift' && this.steadyCd <= 0) {
          interact.offer({ id: 'penny-arcade-steady', x: m.x, y: GY, z: m.z, r: 4, priority: 4, label: 'Steady the claw', act: () => { this.swayAmp = Math.max(0.7, this.swayAmp - 0.5); this.steadyCd = 1.2; } });
        }
      }
    }

    if (!this.session) { this.setHud(''); return; }
    this.left -= d;
    if (this.left <= 0) { this.endSession(false); return; }
    this.steadyCd = Math.max(0, this.steadyCd - d);
    const m = MACHINES[this.machine];
    const secs = Math.ceil(this.left);
    this.setHud(`ARCADE ${this.wins}/3 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - machine ${this.machine + 1}/3`);
    switch (this.phase) {
      case 'idle':
        this.clawHead.visible = false; this.cable.visible = false;
        this.swayT += d * 0.8;
        break;
      case 'aim': {
        this.swayT += d * this.swayFreq;
        this.swayAmp = 1.05 + Math.sin(this.game.time * 0.5) * 0.08;
        this.clawHead.visible = true; this.cable.visible = true;
        this.placeClaw(m, GY + 2.9);
        this.phaseT += d;
        if (this.phaseT > 14) { this.phase = 'idle'; this.phaseT = 0; } // aim timed out, no charge
        break;
      }
      case 'down': {
        this.swayT += d * this.swayFreq;
        this.phaseT += d;
        const k = Math.min(1, this.phaseT / 1.1);
        this.placeClaw(m, GY + 2.9 - k * 1.9);
        if (k >= 1) this.resolveGrab();
        break;
      }
      case 'lift': {
        this.swayT += d * (this.swayFreq + this.phaseT * 0.12);
        this.swayAmp = Math.min(1.75, this.swayAmp + d * 0.16);
        this.phaseT += d;
        const k = Math.min(1, this.phaseT / 4.2);
        this.placeClaw(m, GY + 1.0 + k * 1.9);
        if (this.held >= 0) {
          const pz = m.z + this.swayZ() * 0.9;
          _m.makeTranslation(m.x, GY + 1.15 + k * 1.9, pz);
          this.prizes.setMatrixAt(this.held, _m);
        }
        if (k >= 1) this.winPrize();
        break;
      }
      case 'return': {
        this.swayT += d * this.swayFreq;
        this.phaseT += d;
        const k = Math.min(1, this.phaseT / 0.9);
        this.placeClaw(m, GY + 1.0 + k * 1.9);
        if (k >= 1) {
          this.clawHead.visible = false; this.cable.visible = false;
          if (this.fallPrize >= 0) {
            const idx = this.fallPrize;
            _m.makeTranslation(m.x, GY + 0.32, m.z + (idx % 3 - 1) * 1.0);
            this.prizes.setMatrixAt(idx, _m);
            this.prizes.handles[idx].setVisible(true);
            this.fallPrize = -1;
            this.nextMachine();
          } else this.phase = 'idle';
          this.phaseT = 0;
        }
        break;
      }
      case 'fall':
        this.phase = 'idle';
        break;
    }
  }

  debug() {
    return { active: this.session, visible: this.group.visible, machine: this.machine + 1, wins: this.wins, drops: this.drops, phase: this.phase, open: this.open(), peds: this.pedCount, localPeds: this.peds.length };
  }

  stop() { this.endSession(false); }

  dispose() {
    this.disposed = true;
    this.endSession(false);
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.prizes.dispose();
    this.ring?.remove();
    delete (this.game as any).pennyArcade;
  }
}
