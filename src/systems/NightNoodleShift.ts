/**
 * S1723 - Night Noodle Shift: cook it before the queue boils.
 * At the noodle stall (-533, -658; 19:00-24:00, on foot, dry ground) start a 4-minute
 * shift. Customers join a queue of at most 8 and each wants a bowl in 20 s.
 * Serving the front customer starts a 2.5 s cook: finish before their timer
 * runs out for PAY.job (plus a PAY.petty tip if they waited patiently),
 * let the timer run out mid-cook and the bowl burns for PAY.petty.
 * Serve 8 in the shift for PAY.gig. Phone app NOODLE shows the queue and
 * the shift timer. Queue peds are local (R9); game.pedestrians / phone /
 * dialogue are always consulted with ?. One stall kit, one blip, queue
 * spawn/expiry checks at 1 Hz, update() returns early past 300 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -533, CZ = -658;        // stall (dry ground, ground y 0.5; old sea centre was -369, 831)
const FRONT = { x: CX, z: CZ + 2.5 }; // where the player stands to serve
const NEAR = 300;
const SHIFT_SECONDS = 240;
const GOAL = 8;
const MAX_QUEUE = 8;
const POOL = 12;                    // customers available over a shift
const PATIENCE = 20;
const COOK_SECONDS = 2.5;
const SPAWN_EVERY = 6;

interface Customer { model: CharacterModel; patience: number; }

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number) {
  g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}
const slot = (i: number) => ({ x: CX + (i % 2 ? 0.5 : -0.5), z: CZ + 3.5 + i * 2.4 });

export class NightNoodleShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private gy = 0; // ground height at the stall (props without y auto-ground; wok / peds / markers use this)
  private group = new THREE.Group();
  private ring!: InstHandle;
  private steam!: InstBatch;
  private _m = new THREE.Matrix4();
  private blip: Blip = { x: CX, z: CZ, color: '#ff7a3a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private queue: Customer[] = [];
  private ambient: CharacterModel[] = [];
  private spawned = 0;
  private served = 0;
  private lost = 0;
  private burned = 0;
  private timeLeft = 0;
  private shifts = 0;
  private cooking: { cust: Customer; t: number } | null = null;
  private tickAcc = 0;
  private spawnAcc = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).nightNoodleShift = this;
    this.group.name = 'night-noodle-shift';
    try { const h = game.city.heightAt(CX, CZ); if (Number.isFinite(h)) this.gy = Math.max(0, h); } catch { /* ground 0 fallback */ }
    game.gfx.scene.add(this.group);
    this.buildStall();
    this.ring = inst.add('ring', { x: FRONT.x, y: this.gy + 0.06, z: FRONT.z, scale: 2.2, color: 0xff7a3a, owner: this.group, visible: false });
    this.steam = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18) });
    this._m.makeTranslation(0, -1, 0);
    for (let i = 0; i < 6; i++) this.steam.setMatrixAt(i, this._m);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd9a0;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    this.spawnAmbient();
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'noodle', name: 'NOODLE', glyph: 'N', bg: '#c0392b',
        rows: () => [
          { t: 'Night Noodle Shift', s: this.active
            ? `Served ${this.served}/${GOAL} - queue ${this.queue.length} - ${Math.ceil(this.timeLeft)}s left`
            : this.openHours() ? `Open 19:00-24:00 - serve ${GOAL} bowls` : 'Closed - open 19:00-24:00', c: '#ff7a3a' },
          { t: this.active ? `Front customer: ${this.queue[0] ? Math.ceil(this.queue[0].patience) + 's left' : 'no queue'}` : 'Serve the front customer', s: this.active ? 'Cook takes 2.5s - burnt costs ' + PAY.petty + ' dollars' : `Each bowl pays ${PAY.job} dollars`, act: () => this.active ? this.serveFront() : this.startShift() },
          { t: 'Start a shift', s: this.active ? 'Shift live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private groundY(x: number, z: number): number {
    try { const h = this.game.city.heightAt(x, z); if (Number.isFinite(h)) return Math.max(0, h); } catch { /* fallback */ }
    return this.gy;
  }

  private buildStall() {
    props.add(this.group, 'stall', { x: CX, z: CZ, text: 'NOODLE BAR', color: 0xff7a2a });
    props.add(this.group, 'neon', { x: CX, y: 4.2 + this.gy, z: CZ - 1.2, text: 'NOODLES', color: 0xff7a2a });
    props.add(this.group, 'lamp', { x: CX + 3.4, z: CZ + 1.2, rotY: 0.3 });
    props.add(this.group, 'lamp', { x: CX - 3.4, z: CZ + 1.2, rotY: -0.3 });
    props.add(this.group, 'crates', { x: CX + 3.6, z: CZ - 2.2, rotY: 0.25, color: 0xff7a2a });
    props.add(this.group, 'cart', { x: CX - 3.6, z: CZ - 2.4, rotY: -0.2, color: 0xffd23f });
    // Wok pot on a burner in front of the stall counter (own merged mesh).
    const gy = this.gy;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(1.2, 0.35, 0.9), 0x1c1e24, FRONT.x, 0.95 + gy, FRONT.z);
    part(parts, new THREE.CylinderGeometry(0.52, 0.4, 0.34, 12), 0x8a939c, FRONT.x, 1.3 + gy, FRONT.z);
    part(parts, new THREE.CylinderGeometry(0.46, 0.46, 0.06, 12), 0xff9a3a, FRONT.x, 1.49 + gy, FRONT.z);
    for (let i = 0; i < 4; i++) part(parts, new THREE.CylinderGeometry(0.2, 0.15, 0.09, 10), i % 2 ? 0xe8e2d4 : 0xd8cfba, FRONT.x - 0.9, 1.12 + gy + i * 0.1, FRONT.z + 0.4);
    part(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x2f8f5b, FRONT.x + 0.9, 1.2 + gy, FRONT.z + 0.3);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.3 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 && h < 24; }

  private makePed(i: number): CharacterModel {
    const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
    try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.41 + i * 0.13)); } catch { /* default look */ }
    const s = slot(i % MAX_QUEUE);
    m.object.position.set(s.x, this.groundY(s.x, s.z), s.z);
    m.object.rotation.y = Math.PI; // face the stall (north)
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private spawnAmbient() {
    this.ambient = [];
    for (let i = 0; i < 3; i++) this.ambient.push(this.makePed(i));
  }

  private clearPeople() {
    for (const c of this.queue) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    for (const m of this.ambient) { try { this.group.remove(m.object); } catch { /* gone */ } }
    this.queue = []; this.ambient = []; this.cooking = null;
  }

  /** Test / programmatic start: no distance or hours gate. */
  start() { this.beginShift(); }

  private async startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('NOODLE BAR', 'Go to the stall first'); return; }
    if (!this.openHours()) { this.game.hud.toast('NOODLE BAR CLOSED', 'Open 19:00-24:00'); return; }
    const dialogue = (this.game as any).dialogue;
    if (dialogue && typeof dialogue.play === 'function') {
      try {
        const pick = await dialogue.play([
          { who: 'Noodle cook', text: 'Queue is boiling. Eight bowls in four minutes - you in?' },
          { who: 'player', text: 'What is in it for me?', choice: [{ label: 'Work the shift', value: 'yes' }, { label: 'Not now', value: 'no' }] },
        ]);
        if (this.disposed || pick === 'no') return;
      } catch { /* dialogue optional: fall through and start */ }
    }
    this.beginShift();
  }

  private beginShift() {
    if (this.disposed || this.active || this.game.dead) return;
    this.clearPeople();
    this.spawned = 0; this.served = 0; this.lost = 0; this.burned = 0;
    this.timeLeft = SHIFT_SECONDS; this.tickAcc = 0; this.spawnAcc = 0;
    this.active = true;
    for (let i = 0; i < 3; i++) this.spawnCustomer();
    this.game.bus.emit('mission', { kind: 'start', id: 'night-noodle-shift', text: `Serve ${GOAL} bowls in 4 minutes` });
    this.game.hud.toast('NOODLE SHIFT', `${GOAL} bowls in 4 minutes - each pays ${PAY.job} dollars, finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private spawnCustomer() {
    if (this.queue.length >= MAX_QUEUE || this.spawned >= POOL) return;
    const model = this.makePed(this.spawned);
    this.queue.push({ model, patience: PATIENCE });
    this.spawned++;
  }

  private serveFront() {
    if (!this.active || this.cooking || !this.queue[0]) return;
    this.cooking = { cust: this.queue[0], t: 0 };
    this.game.hud.toast('COOKING', 'Bowl on the wok - 2.5s');
  }

  private finishCook() {
    const cook = this.cooking; if (!cook) return;
    this.cooking = null;
    const idx = this.queue.indexOf(cook.cust);
    if (idx < 0) return;
    this.queue.splice(idx, 1);
    this.relayout();
    this.served++;
    const tip = cook.cust.patience > 8 ? PAY.petty : 0;
    this.game.bus.emit('cash', { amount: PAY.job + tip, reason: 'noodle bowl served' });
    this.game.hud.toast(tip ? `SERVED ${this.served}/${GOAL} - TIP!` : `SERVED ${this.served}/${GOAL}`, `+${PAY.job + tip} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.served >= GOAL) this.finishShift(true);
  }

  private relayout() {
    for (let i = 0; i < this.queue.length; i++) {
      const s = slot(i);
      this.queue[i].model.object.position.set(s.x, this.groundY(s.x, s.z), s.z);
      this.queue[i].model.object.rotation.y = Math.PI;
    }
  }

  private tick() {
    if (!this.active) return;
    // Queue check at 1 Hz: spawn pressure, then expire anyone out of patience.
    this.spawnAcc += 1;
    if (this.spawnAcc >= SPAWN_EVERY) {
      this.spawnAcc = 0;
      if (this.served < GOAL) this.spawnCustomer();
    }
    for (let i = this.queue.length - 1; i >= 0; i--) {
      const c = this.queue[i];
      if (c.patience > 0) continue;
      this.queue.splice(i, 1);
      try { this.group.remove(c.model.object); } catch { /* gone */ }
      if (this.cooking?.cust === c) {
        this.cooking = null; this.burned++;
        this.game.bus.emit('cash', { amount: -PAY.petty, reason: 'noodle bowl burnt' });
        this.game.hud.toast('BOWL BURNT!', `The customer walked - -${PAY.petty} dollars`);
      } else {
        this.lost++;
        this.game.hud.toast('CUSTOMER LEFT', 'Out of patience - no bowl, no pay');
      }
    }
    if (this.queue.length) this.relayout();
  }

  private finishShift(ok: boolean) {
    if (!this.active) return;
    if (ok && this.served >= GOAL) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'noodle shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-noodle-shift', text: `${GOAL} bowls served` });
      this.game.hud.toast('SHIFT BANKED!', `${GOAL} bowls - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-noodle-shift', text: `${this.served}/${GOAL} bowls served` });
      this.game.hud.toast('SHIFT OVER', `${this.served}/${GOAL} bowls - no gig payout`);
    }
    this.stop();
  }

  stop() {
    if (!this.active) { this.ring.setVisible(false); return; }
    this.active = false; this.cooking = null;
    this.ring.setVisible(false);
    this.clearPeople();
    this.spawnAmbient();
    this.setHud('');
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, served: this.served, goal: GOAL,
      queued: this.queue.length, lost: this.lost, burned: this.burned,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shifts: this.shifts,
      open: this.openHours(), x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0; // consulted, local queue stays authoritative
    void cityPeds;

    if (!this.active) {
      this.ring.set(CX, this.gy + 0.06, CZ + 1.5, 2.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.openHours() ? 0xff7a2a : 0x888888);
      this.ring.setVisible(near);
      this.blip.color = this.openHours() ? '#ff7a2a' : '#888888';
      this.game.frameBlips.push(this.blip);
      if (near && dx * dx + dz * dz < 64 && !this.game.dead && !this.game.player.vehicle) {
        (this.game as any).interact?.offer({
          id: 'night-noodle-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
          label: this.openHours() ? `Start noodle shift - ${GOAL} bowls, finish pays ${PAY.gig} dollars` : 'Noodle bar closed - open 19:00-24:00',
          act: () => this.startShift(),
        });
      }
      this.setHud((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 64
        ? (this.openHours() ? `NOODLE BAR - ${GOAL} bowls in 4 minutes, each ${PAY.job} dollars` : 'NOODLE BAR - open 19:00-24:00') : '');
      if (dx * dx + dz * dz < 14400) for (const m of this.ambient) { try { m.update(d); } catch { /* not ready */ } }
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.game.hud.toast('OUT OF TIME', `The queue walked away - ${this.served}/${GOAL} served`); this.finishShift(false); return; }
    this.tickAcc += d;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); if (!this.active) return; }
    for (const c of this.queue) c.patience -= d;
    if (this.cooking) {
      this.cooking.t += d;
      for (let i = 0; i < 6; i++) {
        this._m.makeTranslation(FRONT.x + Math.sin(this.game.time * 3 + i * 1.7) * 0.15, this.gy + 1.7 + ((this.game.time * 0.7 + i * 0.22) % 0.8), FRONT.z);
        this.steam.setMatrixAt(i, this._m);
      }
      if (this.cooking.t >= COOK_SECONDS) this.finishCook();
    } else {
      this._m.makeTranslation(0, -1, 0);
      for (let i = 0; i < 6; i++) this.steam.setMatrixAt(i, this._m);
    }
    if (dx * dx + dz * dz < 14400) for (const c of this.queue) { try { c.model.update(d); } catch { /* not ready */ } }
    const front = this.queue[0];
    if (front) {
      this.game.frameBlips.push(this.blip);
      this.ring.set(front.model.object.position.x, this.groundY(front.model.object.position.x, front.model.object.position.z) + 0.06, front.model.object.position.z, 2.2 + Math.sin(this.game.time * 5) * 0.2);
      this.ring.setColor(front.patience < 6 ? 0xff3333 : front.patience < 12 ? 0xffcc33 : 0xff7a2a);
      this.ring.setVisible(true);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - FRONT.x) ** 2 + (p.z - FRONT.z) ** 2 < 20.25) {
        (this.game as any).interact?.offer({
          id: 'night-noodle-serve', x: FRONT.x, y: 1, z: FRONT.z, r: 4.5, priority: 6,
          label: this.cooking ? `Cooking - ${Math.max(0, COOK_SECONDS - this.cooking.t).toFixed(1)}s - front customer ${Math.ceil(front.patience)}s`
            : `Serve front customer - cook 2.5s, ${Math.ceil(front.patience)}s left, +${PAY.job} dollars`,
          act: () => this.serveFront(),
        });
      }
      const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
      this.setHud(`${this.cooking ? 'COOKING' : 'NOODLE SHIFT'} - served ${this.served}/${GOAL} - queue ${this.queue.length} - front ${Math.max(0, Math.ceil(front.patience))}s - ${mins}:${String(secs).padStart(2, '0')} left`);
    } else {
      this.setHud(`NOODLE SHIFT - served ${this.served}/${GOAL} - queue empty - ${Math.ceil(this.timeLeft)}s left`);
    }
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.steam.dispose(); } catch { /* already gone */ }
    for (const c of this.queue) { try { this.group.remove(c.model.object); } catch { /* gone */ } }
    for (const m of this.ambient) { try { this.group.remove(m.object); } catch { /* gone */ } }
    this.queue = []; this.ambient = [];
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos = [];
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).nightNoodleShift;
  }
}
