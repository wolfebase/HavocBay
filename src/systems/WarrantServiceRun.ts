/**
 * S1267 Warrant Service Run - serve the paper, keep the witness quiet.
 * Process-server desk at (-153, -123), on the sidewalk 11 m east of the
 * x = -164 road line, 09:00-17:00, on foot: an interact
 * offer starts a 4-minute run. Serve 4 blipped warrants in order, holding
 * 1.5 s at each door (PAY.petty each, double under 40 s at that door).
 * A witness shouts every 25 s - serving mid-shout costs 10 s and +25 heat -
 * and a lookout ped watches the doors (within 3 m costs 10 s). Finish pays
 * PAY.gig. game.witnesses / game.dialogue are used only via ?. when present;
 * the run never depends on them.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -153, CZ = -123;
const NEAR = 300;
const DURATION = 240;
const HOLD_S = 1.5;
const SERVE_R = 4;
const FAST_S = 40;
const SHOUT_PERIOD = 25;
const SHOUT_LEN = 4;
const SPOT_R = 3;
const PENALTY = 10;
const OPEN_H = 9, CLOSE_H = 17;
const COOLDOWN = 20;
const START_R = 6;
const SPOT_CD = 4;

// Serve order: houses on the same x = -153 sidewalk (11 m from the road
// line), ~12-22 m apart. Ring, beam, blip and prompt all follow DOORS.
const DOORS: readonly (readonly [number, number])[] = [
  [-153, -123], [-153, -105], [-153, -93], [-153, -71],
];
const NAMES = ['Harlow', 'Vane', 'Okonkwo', 'Pruitt'];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class WarrantServiceRun implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private doors: THREE.Mesh[] = [];
  private doorMats: THREE.MeshStandardMaterial[] = [];
  private ring: InstHandle;
  private beam: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff5a3c', size: 10 };
  private state: 'idle' | 'active' = 'idle';
  private starting = false;
  private idx = 0;
  private timeLeft = 0;
  private doorAge = 0;
  private runT = 0;
  private shoutT = 0; // seconds since last shout started
  private shouting = false;
  private pollT = 0;
  private spotCd = 0;
  private cooldown = 0;
  private lookout: CharacterModel | null = null;
  private lookWp = 0;
  private wins = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).warrantServiceRun = this;
    this.group.name = 'warrant-service-run';
    this.dyn.name = 'warrant-service-run-dyn';
    this.dyn.visible = false;
    this.buildStatic();
    this.buildDoors();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 3, color: 0x5aa8ff, owner: this.dyn, visible: false });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, sx: 1.2, sy: 12, sz: 1.2, color: 0xff5a3c, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'warrants', name: 'WARRANTS', glyph: 'W', bg: '#5a3d9e',
        rows: () => [
          { t: 'Warrant Service', s: this.state === 'active' ? `Serving ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : `09:00-17:00 - finish pays ${PAY.gig} dollars`, c: '#ff5a3c' },
          { t: 'Start a run', s: `${PAY.petty} dollars a door, finish ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone not ready */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      served: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      shouting: this.shouting,
      wins: this.wins,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private merge(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildStatic() {
    const parts: THREE.BufferGeometry[] = [];
    // Desk slab + sign post at the start point.
    parts.push(part(new THREE.BoxGeometry(4.4, 0.9, 2.2), CX, 0.45, CZ, 0x6b4a2a));
    parts.push(part(new THREE.BoxGeometry(4.8, 0.15, 2.6), CX, 0.98, CZ, 0x8a6a3a));
    parts.push(part(new THREE.CylinderGeometry(0.09, 0.11, 3.2, 7), CX + 2.4, 1.6, CZ - 1.2, 0x39434e));
    parts.push(part(new THREE.BoxGeometry(3.4, 1.1, 0.18), CX + 2.4, 3.4, CZ - 1.2, 0x223a6e));
    parts.push(part(new THREE.BoxGeometry(3.5, 0.2, 0.3), CX + 2.4, 4.05, CZ - 1.2, 0xffd23f));
    // A short wall / awning behind each door so the doors read as houses.
    for (const [x, z] of DOORS) {
      parts.push(part(new THREE.BoxGeometry(5.4, 3.6, 0.4), x, 1.8, z - 1.6, 0x8a8f96));
      parts.push(part(new THREE.BoxGeometry(5.8, 0.25, 2.4), x, 3.75, z - 0.9, 0x9e3b2e));
      parts.push(part(new THREE.BoxGeometry(1.1, 1.5, 0.2), x - 1.7, 1.5, z - 1.35, 0xffe9b0));
      parts.push(part(new THREE.BoxGeometry(1.1, 1.5, 0.2), x + 1.7, 1.5, z - 1.35, 0xffe9b0));
    }
    // Street furniture: two lamps + a notice board.
    parts.push(part(new THREE.CylinderGeometry(0.08, 0.1, 5, 7), CX - 3, 2.5, CZ + 4, 0x3a3f4a));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.35, 0.5), CX - 3, 5.15, CZ + 4, 0xffe9b0));
    parts.push(part(new THREE.CylinderGeometry(0.08, 0.1, 5, 7), CX + 3.5, 2.5, CZ - 6, 0x3a3f4a));
    parts.push(part(new THREE.BoxGeometry(1.1, 0.35, 0.5), CX + 3.5, 5.15, CZ - 6, 0xffe9b0));
    parts.push(part(new THREE.BoxGeometry(1.4, 1.9, 0.15), CX - 3, 0.95, CZ + 3, 0x4a3a28));
    this.merge(parts, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.05 }));
  }

  private buildDoors() {
    for (const [x, z] of DOORS) {
      const geo = new THREE.BoxGeometry(1.5, 2.5, 0.28);
      this.geos.push(geo);
      const mat = mats.unique({ color: 0x6e4525, roughness: 0.7, emissive: 0x000000, emissiveIntensity: 1 });
      this.myMats.push(mat);
      const m = new THREE.Mesh(geo, mat);
      m.position.set(x, 1.25, z - 1.4);
      m.castShadow = false; m.receiveShadow = true;
      m.visible = false;
      this.dyn.add(m);
      this.doors.push(m);
      this.doorMats.push(mat);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private async start() {
    if (this.state === 'active' || this.starting || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('DESK CLOSED', `Warrant runs run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.game.player.vehicle) { this.game.hud.toast('ON FOOT ONLY', 'Park up before taking a warrant run'); return; }
    // Optional briefing via game.dialogue (R11); never required.
    this.starting = true;
    try {
      const dlg = (this.game as any).dialogue;
      if (dlg && typeof dlg.play === 'function') {
        const pick = await dlg.play([
          { who: 'brisk', text: `Four warrants on the block, server. Hand over the paper and keep the witness quiet - ${PAY.gig} dollars if all four land in four minutes.` },
          { who: 'player', text: 'What is the catch?', choice: [{ label: 'Take the run', value: 'yes' }, { label: 'Not today', value: 'no' }] },
        ]);
        if (pick === 'no' || this.disposed) return;
      }
    } catch { /* dialogue missing: run starts straight away */ }
    finally { this.starting = false; }
    if (this.disposed) return;
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.doorAge = 0; this.runT = 0;
    this.shoutT = 0; this.shouting = false; this.pollT = 0; this.spotCd = 0;
    this.dyn.visible = true;
    this.doors.forEach((d) => { d.visible = true; });
    this.markDoor();
    this.spawnLookout();
    this.game.bus.emit('mission', { kind: 'start', id: 'warrant-service-run', text: 'Serve 4 warrants in order, keep the witness quiet' });
    this.game.hud.toast('WARRANT RUN', 'Serve the blipped doors in order - hold at each door');
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private markDoor() {
    if (this.idx >= DOORS.length) { this.ring.setVisible(false); this.beam.setVisible(false); return; }
    const [x, z] = DOORS[this.idx];
    this.ring.set(x, 0.06, z, 2.6); this.ring.setColor(0xff5a3c); this.ring.setVisible(true);
    this.beam.set(x, 0, z, 1.2); this.beam.setColor(0xff5a3c); this.beam.setVisible(true);
    this.blip.x = x; this.blip.z = z;
    this.doorMats.forEach((m, i) => { m.emissive.setHex(i === this.idx ? 0xff5a3c : 0x000000); m.emissiveIntensity = i === this.idx ? 0.7 : 1; });
  }

  private spawnLookout() {
    if (this.lookout) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('worker', false, () => 0.31));
      const [x, z] = DOORS[0];
      m.object.position.set(x + 3, 0, z + 3);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dyn.add(m.object);
      this.lookout = m;
    } catch { this.lookout = null; }
  }

  private serve() {
    if (this.state !== 'active' || this.idx >= DOORS.length) return;
    const fast = this.doorAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    const midShout = this.shouting;
    const mat = this.doorMats[this.idx];
    if (mat) { mat.emissive.setHex(0x3cdc5a); mat.emissiveIntensity = 0.5; }
    this.game.bus.emit('cash', { amount: pay, reason: 'warrant served' });
    if (midShout) {
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      try { this.game.wanted.addHeat(25); } catch { /* wanted not ready */ }
      this.game.hud.toast(`WARRANT ${this.idx + 1}/4 SERVED MID-SHOUT`, `+${pay} dollars - -${PENALTY} s, witness called it in`);
    } else {
      this.game.hud.toast(`WARRANT ${this.idx + 1}/4 SERVED`, `+${pay} dollars${fast ? ' (under 40 s - double)' : ''} - ${NAMES[this.idx]}`);
    }
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.idx++;
    if (this.idx >= DOORS.length) this.finish(true);
    else { this.doorAge = 0; this.markDoor(); }
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.wins++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'warrant service run complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'warrant-service-run', text: `All 4 warrants served - +${PAY.gig} dollars` });
      this.game.hud.toast('PAPER SERVED', `All 4 warrants - bonus +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'warrant-service-run', text: why || 'Run over' });
      this.game.hud.toast('RUN OVER', why || 'Out of time');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.lookout) { this.dyn.remove(this.lookout.object); this.lookout = null; }
    this.doors.forEach((d) => { d.visible = false; });
    this.doorMats.forEach((m) => { m.emissive.setHex(0x000000); m.emissiveIntensity = 1; });
    this.dyn.visible = false;
    this.ring.setVisible(false);
    this.beam.setVisible(false);
    this.shouting = false;
  }

  // Lookout patrols between the doors; a 1 Hz poll handles the shout cycle.
  private updateLookout(dt: number) {
    const g = this.lookout;
    if (!g) return;
    const o = g.object;
    const target = DOORS[(this.lookout ? this.lookWp : 0) % DOORS.length];
    const dx = target[0] + 3 - o.position.x, dz = target[1] + 3 - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.5) { this.lookWp = (this.lookWp + 1) % DOORS.length; return; }
    o.position.x += (dx / dist) * 1.6 * dt;
    o.position.z += (dz / dist) * 1.6 * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = SPOT_CD;
      this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
      this.game.hud.toast('LOOKOUT SPOTTED YOU', `-${PENALTY} seconds`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      if (this.game.player.vehicle) { this.finish(false, 'Jumped in a car - on foot only'); return; }
      this.timeLeft -= dt; this.doorAge += dt; this.runT += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // 1 Hz shout check: shout every 25 s for SHOUT_LEN seconds.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        this.shoutT += 1;
        const prev = this.shouting;
        this.shouting = this.shoutT >= SHOUT_PERIOD && (this.shoutT - SHOUT_PERIOD) < SHOUT_LEN;
        if (this.shouting && !prev) {
          this.game.hud.toast('WITNESS SHOUTING!', 'Serving now costs 10 s and +25 heat');
          this.game.bus.emit('bark', { text: 'Hey! Hey! Someone call it in - paper server!', position: new THREE.Vector3(p.x, 2.1, p.z), kind: 'warrant' });
        }
        if (this.shoutT >= SHOUT_PERIOD + SHOUT_LEN) this.shoutT = 0;
      }
      this.updateLookout(dt);
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      const [nx, nz] = DOORS[this.idx];
      this.blip.x = nx; this.blip.z = nz;
      this.game.frameBlips.push(this.blip);
      const secs = Math.ceil(this.timeLeft);
      this.setHud(`WARRANT ${this.idx + 1}/4 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${this.shouting ? 'WITNESS SHOUTING - serve costs 10 s' : `hold at the door${this.doorAge < FAST_S ? ` - double pay for ${Math.ceil(FAST_S - this.doorAge)}s` : ''}`}`);
      const inter = (this.game as any).interact;
      if (inter && Math.hypot(p.x - nx, p.z - nz) < SERVE_R) {
        inter.offer({
          id: 'warrant-service-serve', x: nx, y: 1, z: nz, r: SERVE_R, priority: 9, hold: HOLD_S,
          label: `Hold to serve ${NAMES[this.idx]} ${this.idx + 1}/4 - ${this.doorAge < FAST_S ? PAY.petty * 2 : PAY.petty} dollars${this.shouting ? ' (mid-shout: -10 s)' : ''}`,
          act: () => this.serve(),
        });
      }
      return;
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    const inter = (this.game as any).interact;
    if (!this.hoursOpen()) {
      this.setHud(`WARRANT DESK ${OPEN_H}:00-${CLOSE_H}:00`);
      if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        inter.offer({
          id: 'warrant-service-closed', x: CX, y: 1, z: CZ, r: START_R, priority: 3,
          label: `Warrant desk ${OPEN_H}:00-${CLOSE_H}:00`,
          act: () => this.game.hud.toast('DESK CLOSED', `Warrant runs run ${OPEN_H}:00-${CLOSE_H}:00`),
        });
      }
      return;
    }
    this.setHud(this.cooldown > 0 ? `WARRANT DESK - next run in ${Math.ceil(this.cooldown)}s` : `WARRANT DESK - 4 doors, finish pays ${PAY.gig} dollars`);
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
      inter.offer({
        id: 'warrant-service-start', x: CX, y: 1, z: CZ, r: START_R, priority: 8,
        label: `Start warrant run - 4 doors, ${PAY.gig} dollars`,
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') this.state = 'idle';
    this.clearRun();
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.ring.remove();
    this.beam.remove();
    this.hud?.remove();
    delete (this.game as any).warrantServiceRun;
  }
}
