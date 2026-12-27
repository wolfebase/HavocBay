/**
 * S1826 Ferry Deck Medic - triage by colour, not by queue.
 * The fun is triage order: each patient shows a colour symptom and only the
 * matching kit cures them. Grab a kit at the desk (tap offer), then rush the
 * patient of that colour before their 20 s patience runs out. A wrong kit
 * locks the medic out for 10 s; a walk-away costs PAY.job for that patient.
 * 8 cures in a 5-minute shift banks PAY.gig (minus walk-away costs).
 * 09:00-17:00, on foot, at (441, -51) - 31 m off x=410 and 31 m off
 * z=-82. At most 6 patients, one kit batch, one blip, 1 Hz
 * triage tick, camera > 300 m returns early. Local patient peds (R9) are
 * the fallback when game.pedestrians is absent; cash goes through game.bus.
 */
import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 441, CZ = -51;
const OPEN_H = 9, CLOSE_H = 17;
const GOAL = 8, SHIFT_LEN = 300, PATIENCE = 20, WRONG_LOCK = 10, MAX_PATIENTS = 6;
const MAX_SPAWNS = 18, REACH = 3.6, FAR = 300;

const KITS = [
  { name: 'RED', color: 0xff3b3b, hex: '#ff3b3b' },
  { name: 'CYAN', color: 0x2fd8ff, hex: '#2fd8ff' },
  { name: 'GOLD', color: 0xffc93d, hex: '#ffc93d' },
  { name: 'GREEN', color: 0x3cdc5a, hex: '#3cdc5a' },
] as const;

interface Patient {
  model: CharacterModel;
  slot: number;
  x: number; z: number;
  kit: number;          // symptom colour index
  patience: number;     // seconds left before walking away
  state: 'wait' | 'leaving';
  leaveT: number;
  urgent: boolean;       // orb pulsing flag (set by the 1 Hz tick)
}

const _m = new THREE.Matrix4();
const _scale = new THREE.Matrix4();
const _c = new THREE.Color();

export class FerryDeckMedic implements System {
  static anchor = { x: CX, z: CZ, r: 140 };

  private group = new THREE.Group();
  private ring: InstHandle;
  private kits: InstBatch;
  private orbs: InstBatch;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b3b', size: 9 };
  private patients: Patient[] = [];
  private disposed = false;

  private active = false;
  private shiftT = 0;
  private cured = 0;
  private missed = 0;
  private wrong = 0;
  private spawned = 0;
  private spawnT = 0;
  private lockout = 0;
  private selectedKit = -1;
  private wins = 0;
  private acc = 0;
  private lastKit = -1;

  constructor(private game: Game) {
    (game as any).ferryDeckMedic = this;
    this.group.name = 'ferry-deck-medic';
    this.game.gfx.scene.add(this.group);
    this.buildDressing();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 6, color: 0xff3b3b, owner: this.group });
    // One kit batch: 4 coloured kit boxes on the desk front.
    this.kits = inst.batch('box', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.9, 0.4) });
    for (let i = 0; i < 4; i++) {
      _m.makeTranslation(CX - 1.35 + i * 0.9, 0.55, CZ + 1.35);
      this.kits.setMatrixAt(i, _m);
      this.kits.setColorAt(i, _c.setHex(KITS[i].color));
    }
    // One orb batch: symptom markers above the patients.
    this.orbs = inst.batch('orb', MAX_PATIENTS, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.35, 0.35) });
    this.orbs.count = 0;
    if (this.game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'ferrymedic', name: 'MEDIC', glyph: 'M', bg: '#c0392b',
        rows: () => [
          { t: 'Ferry Deck Medic', s: this.active ? `Shift: ${this.cured}/${GOAL} cured, ${Math.ceil(this.shiftT)}s left` : `Open ${OPEN_H}:00-${CLOSE_H}:00 - cure ${GOAL} by colour`, c: '#ff3b3b' },
          { t: 'Start a shift', s: `${PAY.gig} dollars for ${GOAL} cures`, act: () => this.start() },
        ],
      });
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible,
      cured: this.cured, goal: GOAL, shiftLeft: Math.ceil(this.shiftT),
      patients: this.patients.length, missed: this.missed, wrong: this.wrong,
      selectedKit: this.selectedKit, lockout: Math.ceil(this.lockout),
      hoursOpen: this.hoursOpen(), wins: this.wins,
      cash: (this.game as any).player?.cash ?? -1,
    };
  }

  start() {
    if (this.disposed || this.active) return;
    if (!this.hoursOpen()) { this.game.hud.toast('MEDIC CLOSED', `Shift runs ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.shiftT = SHIFT_LEN; this.cured = 0; this.missed = 0;
    this.wrong = 0; this.spawned = 0; this.spawnT = 0; this.lockout = 0; this.selectedKit = -1;
    this.clearPatients();
    this.game.bus.emit('mission', { kind: 'start', id: 'ferry-deck-medic', text: `Cure ${GOAL} patients by matching colour` });
    this.game.hud.toast('SHIFT STARTED', `${GOAL} cures in 5 minutes - match the colour, beat the clock`);
    this.sound('bong_001.ogg');
  }

  stop() {
    if (!this.active) return;
    this.active = false; this.lockout = 0; this.selectedKit = -1;
    this.clearPatients();
    this.setHud('');
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return 0;
  }
  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private sound(file: string) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${file}`, { volume: 0.5 }); } catch { /* optional */ }
  }
  private pay(amount: number, reason: string) {
    try { this.game.bus?.emit('cash', { amount, reason }); } catch { /* cash optional */ }
  }

  private buildDressing() {
    props.add(this.group, 'desk', { x: CX, z: CZ, rotY: Math.PI, text: 'MEDIC', color: 0xff3b3b });
    props.add(this.group, 'lamp', { x: CX + 3.2, z: CZ + 1.5 });
    props.add(this.group, 'neon', { x: CX - 1, y: 4.2, z: CZ - 1.2, rotY: Math.PI, text: 'MEDIC', color: 0xff3b3b });
    props.add(this.group, 'crates', { x: CX - 4.2, z: CZ + 1, rotY: 0.35 });
    props.add(this.group, 'barrier', { x: CX + 4.5, z: CZ - 1, rotY: -0.2, color: 0xff3b3b });
    props.add(this.group, 'bench', { x: CX - 3.5, z: CZ - 2.5, rotY: 0.4 });
  }

  private freeSlot(): number {
    const used = new Set<number>();
    for (const p of this.patients) used.add(p.slot);
    for (let i = 0; i < MAX_PATIENTS; i++) if (!used.has(i)) return i;
    return -1;
  }

  private spawnPatient() {
    const slot = this.freeSlot();
    if (slot < 0 || this.spawned >= MAX_SPAWNS) return;
    let kit = (Math.random() * 4) | 0;
    if (kit === this.lastKit) kit = (kit + 1 + ((Math.random() * 3) | 0)) % 4;
    this.lastKit = kit;
    const x = CX - 6 + slot * 2.8, z = CZ - 1.5;
    const m = new CharacterModel(MODELS[slot % 2 ? 'woman' : 'man']);
    m.applyLook(randomLook('worker', slot % 2 === 1, () => 0.2 + slot * 0.13));
    m.object.position.set(x, this.groundY(x, z), z);
    m.object.rotation.y = Math.PI;
    m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
    this.group.add(m.object);
    this.patients.push({ model: m, slot, x, z, kit, patience: PATIENCE, state: 'wait', leaveT: 0, urgent: false });
    this.spawned++;
    this.refreshOrbs();
  }

  private refreshOrbs() {
    // Orbs are indexed by slot, so keep all handles live and park unused ones at scale 0.
    this.orbs.count = MAX_PATIENTS;
    for (let i = 0; i < MAX_PATIENTS; i++) this.hideOrb(i);
    for (const p of this.patients) {
      _m.makeTranslation(p.x, 2.35, p.z);
      this.orbs.setMatrixAt(p.slot, _m);
      this.orbs.setColorAt(p.slot, _c.setHex(KITS[p.kit].color));
    }
  }

  private hideOrb(slot: number) {
    _m.makeScale(0, 0, 0);
    this.orbs.setMatrixAt(slot, _m);
  }

  private clearPatients() {
    for (const p of this.patients) this.group.remove(p.model.object);
    this.patients.length = 0;
    for (let i = 0; i < MAX_PATIENTS; i++) this.hideOrb(i);
    this.orbs.count = 0;
  }

  private pickKit(i: number) {
    if (!this.active || this.lockout > 0) return;
    this.selectedKit = i;
    this.game.hud.toast(`${KITS[i].name} KIT READY`, `Now treat a ${KITS[i].name} patient before they walk away`);
    this.sound('click_001.ogg');
  }

  private treat(p: Patient) {
    if (!this.active || this.lockout > 0) return;
    if (this.selectedKit < 0) return;
    if (this.selectedKit === p.kit) {
      this.cured++;
      this.selectedKit = -1;
      p.state = 'leaving'; p.leaveT = 0;
      this.hideOrb(p.slot);
      this.game.hud.toast(`CURED ${this.cured}/${GOAL}`, `${KITS[p.kit].name} kit matched - patient on their way`);
      this.sound('success_001.ogg');
      if (this.cured >= GOAL) this.finish(true);
    } else {
      this.wrong++;
      this.lockout = WRONG_LOCK;
      this.selectedKit = -1;
      this.game.hud.toast('WRONG KIT!', `${KITS[p.kit].name} needed - ${WRONG_LOCK} s lockout, patience still drains`);
      this.sound('error_001.ogg');
    }
  }

  private walkAway(p: Patient) {
    this.missed++;
    p.state = 'leaving'; p.leaveT = 0;
    this.hideOrb(p.slot);
    this.game.hud.toast('PATIENT WALKED AWAY', `Lost ${PAY.job} dollars for that patient`);
    this.sound('error_001.ogg');
  }

  private finish(win: boolean) {
    if (!this.active) return;
    this.active = false; this.lockout = 0; this.selectedKit = -1;
    if (win) {
      this.wins++;
      const pay = Math.max(PAY.petty, PAY.gig - this.missed * PAY.job);
      this.pay(pay, 'ferry deck medic shift');
      this.game.bus.emit('mission', { kind: 'pass', id: 'ferry-deck-medic' });
      this.game.hud.toast('SHIFT BANKED!', `${this.cured} cures - banked ${pay} dollars${this.missed ? ` (${this.missed} walk-aways)` : ''}`);
      this.sound('bong_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'ferry-deck-medic' });
      this.game.hud.toast('SHIFT ENDED', `Only ${this.cured}/${GOAL} cured - walk-aways cost ${PAY.job} dollars each`);
    }
    this.clearPatients();
    this.setHud('');
  }

  /** 1 Hz triage: shift clock, spawns, walk-aways, urgency pulse. */
  private tick1Hz() {
    if (!this.active) return;
    this.shiftT--;
    if (this.shiftT <= 0) { this.finish(false); return; }
    this.spawnT--;
    if (this.spawnT <= 0 && this.patients.filter((p) => p.state === 'wait').length < MAX_PATIENTS) {
      this.spawnPatient();
      this.spawnT = 3 + ((Math.random() * 3) | 0);
    }
    let changed = false;
    for (const p of this.patients) {
      if (p.state !== 'wait') continue;
      const urg = p.patience < 6;
      if (urg !== p.urgent) { p.urgent = urg; changed = true; }
      if (p.patience <= 0) this.walkAway(p);
    }
    if (changed) {
      for (const p of this.patients) if (p.state === 'wait') {
        const s = p.urgent ? 1.5 : 1;
        _m.makeTranslation(p.x, 2.35, p.z).multiply(_scale.makeScale(s, s, s));
        this.orbs.setMatrixAt(p.slot, _m);
      }
    }
  }

  private updatePatients(dt: number) {
    for (let i = this.patients.length - 1; i >= 0; i--) {
      const p = this.patients[i];
      if (p.state === 'wait') {
        p.model.update(dt);
      } else {
        p.leaveT += dt;
        p.x += 2.6 * dt;
        p.model.object.position.set(p.x, this.groundY(p.x, p.z), p.z);
        p.model.object.rotation.y = Math.PI / 2;
        p.model.locomote(2.6);
        p.model.update(dt);
        if (p.leaveT > 3.5 || p.x > CX + 13) {
          this.group.remove(p.model.object);
          this.patients.splice(i, 1);
          this.refreshOrbs();
        }
      }
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.lockout > 0) this.lockout -= dt;
    if (this.game.dead) { if (this.active) this.stop(); this.setHud(''); return; }
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > FAR * FAR;
    this.group.visible = !camFar;
    if (camFar) { this.setHud(''); return; }
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.tick1Hz(); }
    const open = this.hoursOpen();
    this.ring.setColor(this.active ? 0x3cdc5a : 0xff3b3b);
    if (open && this.active) this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const playerNear = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 22 * 22;
    const camNear = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120;
    if (this.active) for (const q of this.patients) if (q.state === 'wait') q.patience -= dt;
    if (this.active && camNear) this.updatePatients(dt);
    if (!open || this.game.player.vehicle) {
      this.setHud(this.active ? `MEDIC ${this.cured}/${GOAL} - ${Math.ceil(this.shiftT)}s` : playerNear ? `FERRY MEDIC ${OPEN_H}:00-${CLOSE_H}:00` : '');
      return;
    }
    const inter = (this.game as any).interact;
    if (!playerNear || !inter) {
      if (this.active) {
        const urg = this.patients.filter((q) => q.state === 'wait').sort((a, b) => a.patience - b.patience)[0];
        this.setHud(this.lockout > 0
          ? `MEDIC ${this.cured}/${GOAL} - WRONG KIT LOCKOUT ${Math.ceil(this.lockout)}s`
          : urg ? `MEDIC ${this.cured}/${GOAL} - ${Math.ceil(this.shiftT)}s - ${KITS[urg.kit].name} patient ${Math.ceil(urg.patience)}s!` : `MEDIC ${this.cured}/${GOAL} - ${Math.ceil(this.shiftT)}s`);
      } else this.setHud('');
      return;
    }
    if (!this.active) {
      inter.offer({
        id: 'ferry-medic-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
        label: `Start medic shift - ${GOAL} cures by colour for ${PAY.gig} dollars`,
        act: () => this.start(),
      });
      this.setHud(`MEDIC - cure ${GOAL} by colour, bank ${PAY.gig} dollars`);
      return;
    }
    // Kit picks: one tap offer per kit box on the desk.
    if (this.lockout <= 0) {
      for (let i = 0; i < 4; i++) {
        inter.offer({
          id: `ferry-medic-kit-${i}`, x: CX - 1.35 + i * 0.9, y: 1, z: CZ + 1.35, r: 1.8, priority: 5,
          label: this.selectedKit === i ? `${KITS[i].name} kit - selected` : `Pick ${KITS[i].name} kit`,
          act: () => this.pickKit(i),
        });
      }
    }
    // Nearest waiting patient: treat with the selected kit.
    let nearest: Patient | null = null, best = REACH * REACH;
    for (const q of this.patients) {
      if (q.state !== 'wait') continue;
      const d2 = (p.x - q.x) ** 2 + (p.z - q.z) ** 2;
      if (d2 < best) { best = d2; nearest = q; }
    }
    if (nearest) {
      const q = nearest;
      inter.offer({
        id: 'ferry-medic-treat', x: q.x, y: 1, z: q.z, r: REACH + 1, priority: 6,
        label: this.lockout > 0 ? `Wrong kit lockout - ${Math.ceil(this.lockout)} s`
          : this.selectedKit < 0 ? `${KITS[q.kit].name} patient - pick a kit at the desk first`
          : `Treat ${KITS[q.kit].name} patient with ${KITS[this.selectedKit].name} kit`,
        act: () => this.treat(q),
      });
    }
    const urg = this.patients.filter((q) => q.state === 'wait').sort((a, b) => a.patience - b.patience)[0];
    this.setHud(this.lockout > 0
      ? `MEDIC ${this.cured}/${GOAL} - LOCKOUT ${Math.ceil(this.lockout)}s - ${Math.ceil(this.shiftT)}s left`
      : urg ? `MEDIC ${this.cured}/${GOAL} - ${Math.ceil(this.shiftT)}s - soonest: ${KITS[urg.kit].name} ${Math.ceil(urg.patience)}s${this.selectedKit >= 0 ? ` - ${KITS[this.selectedKit].name} kit held` : ''}`
      : `MEDIC ${this.cured}/${GOAL} - ${Math.ceil(this.shiftT)}s left`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearPatients();
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    this.kits.dispose();
    this.orbs.dispose();
    this.hud?.remove();
    delete (this.game as any).ferryDeckMedic;
  }
}
