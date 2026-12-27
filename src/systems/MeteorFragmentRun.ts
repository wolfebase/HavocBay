import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

// Start ring on the pavement of street z = 328 (12 m off the road). Impacts
// stay on that pavement strip so fragments land on open ground, not in
// buildings (old centre 205,369 was inside one).
const CX = 204, CZ = 340;
const RUN_LEN = 240;
const COOL_S = 25;
const LIFT_HOLD = 1.5;
const FRAGS = 4;
const IMPACT_GAP = 38;
const FIRST_IMPACT = 8;
const NEAR = 350;

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Frag {
  x: number; y: number; z: number;
  state: 'falling' | 'hot' | 'cooled' | 'gone';
  age: number;
  coolLeft: number;
  fallenAt: number;
}

export class MeteorFragmentRun implements System {
  static anchor = { x: CX, z: CZ, r: 120 };

  private group = new THREE.Group();
  private frags: InstBatch;
  private startRing: InstHandle;
  private craterRing: InstHandle;
  private beam: InstHandle;
  private fallOrb: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ff9a3d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private runLeft = 0;
  private runT = 0;
  private lifted = 0;
  private nextImpactAt = 0;
  private impactsDone = 0;
  private current = -1;
  private slots: Frag[] = [];
  private hzAcc = 0;
  private fallT = -1;
  private fallX = 0; private fallY = 0; private fallZ = 0;

  private ped: CharacterModel | null = null;
  private pedX = CX + 40; private pedZ = CZ;
  private pedTarget = 0;
  private pedCool = 0;
  private pedReady = false;

  constructor(private game: Game) {
    (game as any).meteorFragmentRun = this;
    this.group.name = 'meteor-fragment-run';
    this.game.gfx.scene.add(this.group);

    for (let i = 0; i < FRAGS; i++) {
      this.slots.push({ x: CX, y: 0, z: CZ, state: 'gone', age: 0, coolLeft: COOL_S, fallenAt: 0 });
    }

    this.frags = inst.batch('orb', FRAGS, { owner: this.group, base: _m.makeScale(0.45, 0.45, 0.45) });
    this.frags.visible = false;
    for (let i = 0; i < FRAGS; i++) {
      _m.makeTranslation(CX, -99, CZ); this.frags.setMatrixAt(i, _m);
      this.frags.setColorAt(i, _c.set(0xff7a2a));
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.2, color: 0xff9a3d, owner: this.group });
    this.craterRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0xff5a1a, owner: this.group, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 16, sz: 1.2, color: 0xff8a3a, owner: this.group, visible: false });
    this.fallOrb = inst.add('orb', { x: CX, y: -99, z: CZ, scale: 1.1, color: 0xffcc44, owner: this.group, visible: false });
    props.add(this.group, 'floodlight', { x: CX + 6, z: CZ - 2, color: 0xff9a3d });
    props.add(this.group, 'lamp', { x: CX - 6, z: CZ + 2 });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.setHud('');

    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') {
        phone.registerApp({
          key: 'meteor-run', name: 'METEOR RUN', glyph: 'M', bg: '#c0392b',
          rows: () => [
            { t: 'Meteor Fragment Run', s: this.active ? `Fragment ${this.lifted + 1}/${FRAGS} - ${Math.ceil(this.runLeft)}s left` : 'Open 21:00-04:00 at the fall field', c: '#ff9a3d' },
            { t: 'Start a run', s: `${PAY.big} dollars on finish`, act: () => this.startRun() },
          ],
        });
      }
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.active; }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 21 || h < 4;
  }

  private groundY(x: number, z: number): number {
    try { const y = (this.game as any).city?.heightAt?.(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 0;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private toast(big: string, small: string) {
    this.game.hud.toast(big, small);
  }

  private startRun() {
    if (this.active || this.disposed || !this.inHours()) return;
    this.active = true;
    this.runLeft = RUN_LEN;
    this.runT = 0;
    this.lifted = 0;
    this.impactsDone = 0;
    this.current = -1;
    this.nextImpactAt = FIRST_IMPACT;
    this.fallT = -1;
    for (const s of this.slots) { s.state = 'gone'; s.age = 0; s.coolLeft = COOL_S; }
    this.ensurePed();
    try { (this.game as any).meteors?.start?.(); } catch { /* local falls are authoritative */ }
    this.game.bus.emit('mission', { kind: 'start', id: 'meteor-fragment-run', text: 'Lift 4 meteor fragments before they cool' });
    this.toast('METEOR FALL', `4 impacts inbound - ${PAY.big} dollars on finish`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/fall_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
  }

  private ensurePed() {
    if (this.ped || this.disposed) return;
    try {
      const m = new CharacterModel(MODELS.man);
      try { m.applyLook(randomLook('worker', false, () => 0.42)); } catch { /* default look */ }
      m.object.position.set(this.pedX, this.groundY(this.pedX, this.pedZ), this.pedZ);
      m.object.name = 'meteor-night-ped';
      this.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) { this.pedReady = true; m.play('walk', 0); } }).catch(() => {});
      this.ped = m;
    } catch { /* ped optional */ }
  }

  private pickSpot(): { x: number; z: number } {
    // Pavement strip only: z 338-344 is 10-16 m off street z = 328 (road
    // edge at 337), clear of the lanes and of the block buildings.
    return { x: Math.round(CX + (Math.random() * 2 - 1) * 75), z: 338 + Math.round(Math.random() * 6) };
  }

  private scheduleImpact() {
    const idx = this.impactsDone;
    if (idx >= FRAGS) return;
    const spot = this.pickSpot();
    const s = this.slots[idx];
    s.x = spot.x; s.z = spot.z; s.y = this.groundY(spot.x, spot.z);
    s.state = 'falling'; s.age = 0; s.coolLeft = COOL_S;
    this.fallX = spot.x; this.fallZ = spot.z; this.fallY = s.y + 70;
    this.fallT = 0;
    this.current = idx;
    this.impactsDone++;
    this.nextImpactAt = this.runT + IMPACT_GAP;
    this.toast('IMPACT INBOUND', `Fragment ${idx + 1} of ${FRAGS} - follow the blip`);
    _m.makeTranslation(s.x, -99, s.z); this.frags.setMatrixAt(idx, _m);
  }

  private landImpact() {
    const idx = this.current;
    if (idx < 0 || this.fallT < 0) return;
    const s = this.slots[idx];
    s.state = 'hot'; s.age = 0; s.coolLeft = COOL_S; s.fallenAt = this.runT;
    this.fallT = -1;
    this.frags.visible = true;
    _m.makeTranslation(s.x, s.y + 0.55, s.z); this.frags.setMatrixAt(idx, _m);
    this.frags.setColorAt(idx, _c.set(0xff7a2a));
    this.craterRing.set(s.x, this.groundY(s.x, s.z) + 0.06, s.z, 3);
    this.craterRing.setVisible(true);
    this.beam.setTRS(s.x, this.groundY(s.x, s.z), s.z, 1.2, 16, 1.2);
    this.beam.setVisible(true);
    this.game.shake = Math.max(this.game.shake ?? 0, 0.25);
    (this.game as any).audio?.play?.('/assets/audio/kenney-impact-sounds/explosion_001.ogg', { volume: 0.55, position: new THREE.Vector3(s.x, 2, s.z) });
    this.toast('CRATER OPEN', `Lift fragment ${idx + 1} before it cools - ${COOL_S}s hot`);
  }

  private lift(idx: number) {
    const s = this.slots[idx];
    if (s.state !== 'hot' && s.state !== 'cooled') return;
    const hot = s.state === 'hot';
    const pay = hot && s.age < 30 ? PAY.petty * 2 : PAY.petty;
    if (!hot) this.runLeft = Math.max(0, this.runLeft - 10);
    this.game.bus.emit('cash', { amount: pay, reason: 'meteor fragment' });
    this.toast('FRAGMENT LIFTED', `+${pay} dollars${hot && s.age < 30 ? ' - fast lift double' : ''}${hot ? '' : ' - mid-cool lift: -10s'}`);
    s.state = 'gone';
    this.lifted++;
    _m.makeTranslation(s.x, -99, s.z); this.frags.setMatrixAt(idx, _m);
    this.craterRing.setVisible(false);
    this.beam.setVisible(false);
    this.current = -1;
    if (this.lifted >= FRAGS) this.finish(true);
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.active = false;
    this.fallT = -1;
    this.craterRing.setVisible(false);
    this.beam.setVisible(false);
    this.fallOrb.setVisible(false);
    this.frags.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'meteor-fragment-run' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'meteor fragment run' });
      try { this.game.wanted.addHeat(40); } catch { /* wanted optional */ }
      this.toast('RUN COMPLETE', `All 4 fragments banked - +${PAY.big} dollars`);
    } else {
      this.toast('RUN FAILED', this.lifted >= FRAGS ? 'Fragments lost' : 'The field cooled down');
    }
  }

  private coolTick() {
    if (!this.active) return;
    for (let i = 0; i < this.slots.length; i++) {
      const s = this.slots[i];
      if (s.state === 'hot') {
        s.coolLeft -= 1;
        if (s.coolLeft <= 0) {
          s.state = 'cooled';
          s.coolLeft = COOL_S;
          this.runLeft = Math.max(0, this.runLeft - 10);
          this.frags.setColorAt(i, _c.set(0x7a8aa0));
          this.toast('FRAGMENT COOLING', `Fragment ${i + 1} cooled - run -10s, lift it now`);
        }
      } else if (s.state === 'cooled') {
        s.coolLeft -= 1;
        if (s.coolLeft <= 0) {
          s.state = 'gone';
          _m.makeTranslation(s.x, -99, s.z); this.frags.setMatrixAt(i, _m);
          this.toast('FRAGMENT LOST', `Fragment ${i + 1} went cold`);
          this.finish(false);
          return;
        }
      }
    }
  }

  private updatePed(dt: number) {
    const m = this.ped;
    if (!m || !this.pedReady) return;
    try {
      // Patrol the pavement strip east / west of the start ring only.
      const tx = CX + (this.pedTarget === 0 ? -55 : 55);
      const tz = CZ;
      const dx = tx - this.pedX, dz = tz - this.pedZ;
      const d = Math.hypot(dx, dz);
      if (d < 2) {
        this.pedTarget = (this.pedTarget + 1) % 2;
      } else {
        const sp = 2.2;
        this.pedX += (dx / d) * sp * dt;
        this.pedZ += (dz / d) * sp * dt;
        m.object.position.set(this.pedX, this.groundY(this.pedX, this.pedZ), this.pedZ);
        m.object.rotation.y = Math.atan2(dx, dz);
      }
      m.update(dt);
      if (this.pedCool > 0) this.pedCool -= dt;
      else if (this.active) {
        const p = this.game.player.position;
        const px = p.x - this.pedX, pz = p.z - this.pedZ;
        if (px * px + pz * pz < 9) {
          this.pedCool = 8;
          this.runLeft = Math.max(0, this.runLeft - 10);
          try { this.game.wanted.addHeat(15); } catch { /* optional */ }
          this.toast('NIGHT PATROL SPOTTED YOU', 'Caught within 3m - run -10s');
          (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: m.object.position });
        }
      }
    } catch { /* ped optional */ }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }

    const hours = this.inHours();
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      this.craterRing.setVisible(false);
      this.beam.setVisible(false);
      this.fallOrb.setVisible(false);
      if (!hours) {
        this.startRing.setVisible(false);
        this.setHud(`Meteor Fragment Run - open 21:00-04:00`);
      } else {
        this.startRing.setVisible(true);
        if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
          (this.game as any).interact?.offer({
            id: 'meteor-fragment-run-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
            label: `Start Meteor Fragment Run - ${PAY.big} dollars`,
            act: () => this.startRun(),
          });
        }
        this.setHud(onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 400 ? 'Meteor field - start the run to catch 4 falls' : '');
      }
      if (this.ped && this.pedReady) this.updatePed(dt);
      return;
    }

    this.runLeft -= dt;
    this.runT += dt;
    if (this.runLeft <= 0) { this.finish(false); return; }

    this.hzAcc += dt;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      for (let i = 0; i < this.slots.length; i++) {
        const s = this.slots[i];
        if (s.state === 'hot' || s.state === 'cooled') s.age += 1;
      }
      this.coolTick();
      if (!this.active) return;
    }

    if (this.current < 0 && this.impactsDone < FRAGS && this.runT >= this.nextImpactAt) {
      this.scheduleImpact();
    }

    if (this.fallT >= 0) {
      this.fallT += dt;
      const s = this.slots[this.current];
      const frac = Math.min(1, this.fallT / 2);
      const y = this.fallY + (s.y + 1 - this.fallY) * frac;
      this.fallOrb.set(this.fallX, y, this.fallZ, 1.1 + frac * 0.6);
      this.fallOrb.setVisible(true);
      if (frac >= 1) {
        this.fallOrb.setVisible(false);
        this.landImpact();
      }
    }

    const cur = this.current >= 0 ? this.slots[this.current] : null;
    if (cur && cur.state !== 'gone') {
      this.blip.x = cur.x; this.blip.z = cur.z;
      this.blip.color = cur.state === 'cooled' ? '#8aa0c0' : '#ff9a3d';
      this.game.frameBlips.push(this.blip);
      if (onFoot && (p.x - cur.x) ** 2 + (p.z - cur.z) ** 2 < 16) {
        (this.game as any).interact?.offer({
          id: `meteor-lift-${this.current}`, x: cur.x, y: cur.y + 1, z: cur.z, r: 4, priority: 6, hold: LIFT_HOLD,
          label: `Lift fragment ${this.lifted + 1}/${FRAGS} - hold to work - ${cur.state === 'cooled' ? 'cooled, -10s' : `${Math.ceil(cur.coolLeft)}s hot`}`,
          act: () => this.lift(this.current),
        });
      }
    }

    if (cur && cur.state === 'hot') {
      const pulse = 2.6 + Math.sin(this.game.time * 5) * 0.4;
      this.craterRing.set(cur.x, this.groundY(cur.x, cur.z) + 0.06, cur.z, pulse);
    }

    this.setHud(`METEOR RUN  ${Math.ceil(this.runLeft)}s  fragments ${this.lifted}/${FRAGS}${cur && cur.state !== 'gone' ? `  -  ${cur.state === 'cooled' ? 'COOLED' : Math.ceil(cur.coolLeft) + 's hot'}` : '  -  next fall inbound'}`);
    this.updatePed(dt);
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      lifted: this.lifted,
      impactsDone: this.impactsDone,
      runLeft: Math.ceil(Math.max(0, this.runLeft)),
      inHours: this.inHours(),
      pedReady: this.pedReady,
      busy: this.active,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.hud?.remove();
    this.hud = null;
    this.frags.dispose();
    this.startRing.remove();
    this.craterRing.remove();
    this.beam.remove();
    this.fallOrb.remove();
    this.game.gfx.scene.remove(this.group);
    this.ped = null;
    delete (this.game as any).meteorFragmentRun;
  }
}
