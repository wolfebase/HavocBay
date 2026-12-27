import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 656, CZ = 41;          // road centre (x = 8 * 82); drop sits 11 m east on the sidewalk
const DX = 667, DZ = 41;          // drop point
const NEAR = 300;
const RUN_SECS = 240, NEED = 3, WINDOW_SECS = 60, FIRST_WAIT = 12, GAP_SECS = 12;
const VIEW = 13, HALF = 0.55;

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Ped { m: CharacterModel; x: number; z: number; yaw: number }

export class DeadDropCurfew implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DX, z: DZ, color: '#ff5a3c', size: 9 };
  private ring: InstHandle;
  private crate: InstBatch;
  private beaconMat = mats.unique({ color: 0x220a06, emissive: 0xff4422, emissiveIntensity: 0.4 });
  private beacon: THREE.Mesh;
  private guard: Ped | null = null;
  private bystanders: Ped[] = [];
  private wp: { x: number; z: number }[] = [
    { x: 667, z: 29 }, { x: 679, z: 35 }, { x: 679, z: 47 }, { x: 667, z: 53 }, { x: 660, z: 41 },
  ];
  private wpIdx = 0;
  private running = false;
  private left = 0;
  private drops = 0;
  private windowOpen = false;
  private windowLeft = 0;
  private seenT = 0;
  private alert = 0;
  private curfew = false;
  private acc = 0;
  private phoneOpen = false;

  constructor(private game: Game) {
    (game as any).deadDropCurfew = this;
    this.group.name = 'dead-drop-curfew';
    this.game.gfx.scene.add(this.group);
    props.add(this.group, 'stall', { x: DX, z: DZ - 6, rotY: Math.PI / 2, text: 'NIGHT DROP', color: 0xff5a3c });
    props.add(this.group, 'lamp', { x: DX + 3, z: DZ + 4 });
    props.add(this.group, 'neon', { x: DX, y: 4.2, z: DZ - 6, rotY: Math.PI / 2, text: 'DROP', color: 0xff5a3c });
    props.add(this.group, 'crates', { x: DX + 2, z: DZ + 7, rotY: 0.4 });
    props.add(this.group, 'barrels', { x: DX - 1, z: DZ + 8, rotY: -0.3 });
    this.ring = inst.add('ring', { x: DX, y: 0.06, z: DZ, scale: 2.4, color: 0xff5a3c, owner: this.group });
    this.crate = inst.batch(prop('crateUnit'), 1, { owner: this.group, base: new THREE.Matrix4().makeScale(1.3, 0.9, 1.3) });
    _m.makeTranslation(DX, 0.55, DZ); this.crate.setMatrixAt(0, _m); this.crate.instanceMatrix.needsUpdate = true;
    this.crate.setColorAt(0, new THREE.Color(0x2a2f38));
    if (this.crate.instanceColor) this.crate.instanceColor.needsUpdate = true;
    this.beacon = new THREE.Mesh(new THREE.BoxGeometry(0.5, 0.5, 0.5), this.beaconMat);
    this.beacon.position.set(DX, 2.2, DZ); this.beacon.castShadow = false;
    this.beacon.userData.hero = true;
    this.group.add(this.beacon);
    this.makePeds();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ff8a6a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(d);
      this.hud = d;
    } catch { this.hud = null; }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'deaddrop', name: 'DEAD DROP', glyph: 'D', bg: '#3a0f0a',
          rows: () => this.rows() });
      } catch { /* phone app is optional */ }
    }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
  }

  private makePeds() {
    const guard = new CharacterModel(MODELS.man);
    guard.applyLook(randomLook('police', false, () => 0.42));
    guard.object.position.set(this.wp[0].x, 0, this.wp[0].z);
    guard.whenReady.then(() => guard.play('walk', 0)).catch(() => {});
    this.group.add(guard.object);
    this.guard = { m: guard, x: this.wp[0].x, z: this.wp[0].z, yaw: 0 };
    for (let i = 0; i < 2; i++) {
      const m = new CharacterModel(i ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('casual', i === 1, () => 0.2 + i * 0.13));
      const bx = DX - 2 + i * 4, bz = DZ + 10 + i * 2;
      m.object.position.set(bx, 0, bz); m.object.rotation.y = Math.PI;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.bystanders.push({ m, x: bx, z: bz, yaw: Math.PI });
    }
  }

  private inCurfew(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 22 || h < 3;
  }

  private rows() {
    if (this.disposed) return [{ t: 'Drop line closed', dim: true }];
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [
      { t: this.curfew ? 'CURFEW - streetlights dim' : 'Curfew 22:00-03:00', s: this.curfew ? 'Windows open 60 s at a time' : 'Windows still run once you phone in', c: '#ff8a6a' },
      { t: this.running ? `RUN LIVE - ${this.drops}/${NEED} drops` : 'Phone the drop',
        s: this.running ? `${Math.ceil(this.left)} s left - ${this.windowOpen ? `${Math.ceil(this.windowLeft)} s in window` : `window in ${Math.ceil(this.windowLeft)} s`}` : `Grab ${NEED} in ${RUN_SECS / 60} min for ${PAY.big} dollars`,
        c: '#ffd23f', act: () => (this.running ? this.stop() : this.start()) },
    ];
    if (this.running) rows.push({ t: 'Cancel run', s: 'Walk away unseen', act: () => this.stop() });
    return rows;
  }

  start() {
    if (this.running || this.disposed) return;
    this.running = true; this.left = RUN_SECS; this.drops = 0;
    this.windowOpen = false; this.windowLeft = FIRST_WAIT; this.alert = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'dead-drop-curfew', text: `Grab ${NEED} drops before curfew ends` });
    this.game.hud.toast('DROP PHONED IN', `First window in ${FIRST_WAIT} s - stay unseen`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
  }

  stop() {
    if (!this.running) return;
    this.running = false; this.windowOpen = false; this.setHud('');
    this.game.bus.emit('mission', { kind: 'abandon', id: 'dead-drop-curfew' });
  }

  busy(): boolean { return this.running; }

  private grab() {
    if (!this.running) return;
    if (!this.windowOpen) {
      this.left = Math.max(0, this.left - 10);
      this.game.hud.toast('LATE GRAB', '-10 s - wait for the window');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      if (this.left <= 0) this.fail('Time up');
      return;
    }
    this.drops++;
    const p = this.game.player.position;
    const g = this.guard;
    if (g && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 25) {
      try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
      this.game.hud.toast('SEEN TOO CLOSE', 'Guard within 5 m - +15 heat');
    } else {
      this.game.hud.toast(`DROP ${this.drops}/${NEED}`, 'Unseen - clean');
    }
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.55 });
    if (this.drops >= NEED) {
      this.running = false; this.windowOpen = false;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'dead drop curfew' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'dead-drop-curfew' });
      this.game.hud.toast('CURFEW BEATEN', `+${PAY.big} dollars`);
      this.setHud('');
    }
  }

  private fail(why: string) {
    if (!this.running) return;
    this.running = false; this.windowOpen = false;
    this.game.bus.emit('mission', { kind: 'fail', id: 'dead-drop-curfew' });
    this.game.hud.toast('DROP RUN FAILED', `${why} - ${this.drops}/${NEED}`);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private stepGuard(d: number) {
    const g = this.guard; if (!g) return;
    const t = this.wp[this.wpIdx];
    const dx = t.x - g.x, dz = t.z - g.z, dist = Math.hypot(dx, dz);
    if (dist < 0.6) { this.wpIdx = (this.wpIdx + 1) % this.wp.length; return; }
    const sp = 2.3 * d;
    g.x += (dx / dist) * sp; g.z += (dz / dist) * sp;
    g.yaw = Math.atan2(dx, dz);
    g.m.object.position.set(g.x, 0, g.z);
    g.m.object.rotation.y = g.yaw;
    g.m.locomote(2.3);
    this.seenT -= d;
    if (this.seenT <= 0) {
      this.seenT = 0.2;
      const p = this.game.player.position;
      const pdx = p.x - g.x, pdz = p.z - g.z, pd = Math.hypot(pdx, pdz);
      const off = Math.atan2(pdx, pdz) - g.yaw;
      const inCone = pd < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF && !this.game.player.vehicle && !this.game.dead;
      this.alert = inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))
        ? Math.min(1, this.alert + d * 4) : Math.max(0, this.alert - d * 2);
      if (this.alert >= 1) {
        this.alert = 0; this.wpIdx = (this.wpIdx + 1) % this.wp.length;
        try { this.game.wanted.addHeat(15); } catch { /* wanted optional */ }
        this.left = Math.max(0, this.left - 10);
        this.game.hud.toast('GUARD SPOTTED YOU', '+15 heat -10 s');
        (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
        if (this.left <= 0) this.fail('Spotted');
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.curfew = this.inCurfew();
    const phone = (this.game as any).phone;
    this.phoneOpen = !!phone?.open && phone?.app === 'deaddrop';
    // 1 Hz window/curfew check while the app is open (run timers themselves tick every frame)
    this.acc += dt;
    if (this.phoneOpen && this.acc >= 1) { this.acc = 0; this.curfew = this.inCurfew(); }
    // Streetlights dim in curfew: the beacon stays bright only while a window is live.
    this.beaconMat.emissiveIntensity = this.windowOpen ? 1.6 + Math.sin(this.game.time * 6) * 0.5 : this.curfew ? 0.25 : 0.8;
    this.beacon.visible = this.curfew || this.windowOpen;
    if (this.guard) this.stepGuard(d);
    if (this.guard) this.guard.m.update(dt);
    for (const b of this.bystanders) { b.m.object.position.set(b.x, 0, b.z); b.m.object.rotation.y = b.yaw; b.m.update(dt); }
    if (!this.running) { this.ring.setVisible(false); return; }
    this.left -= d;
    if (this.left <= 0) { this.fail('Time up'); return; }
    this.windowLeft -= d;
    if (this.windowLeft <= 0) {
      this.windowOpen = !this.windowOpen;
      this.windowLeft = this.windowOpen ? WINDOW_SECS : GAP_SECS;
      if (this.windowOpen) this.game.hud.toast('WINDOW OPEN', 'Grab now - guard on patrol');
    }
    const p = this.game.player.position;
    this.ring.setVisible(this.windowOpen);
    this.crate.visible = this.windowOpen;
    if (this.windowOpen) this.game.frameBlips.push(this.blip);
    this.setHud(`DROP ${this.drops}/${NEED} - ${Math.ceil(this.left)}s - ${this.windowOpen ? 'WINDOW ' + Math.ceil(this.windowLeft) + 's' : 'SHUT ' + Math.ceil(this.windowLeft) + 's'}`);
    if (!this.game.player.vehicle && !this.game.dead && (p.x - DX) ** 2 + (p.z - DZ) ** 2 < 20.25) {
      (this.game as any).interact?.offer({
        id: 'dead-drop-grab', x: DX, y: 1, z: DZ, r: 4.5, priority: 4,
        label: this.windowOpen ? 'Grab the drop' : 'Grab (window shut, -10s)',
        hold: 1.2, act: () => this.grab(),
      });
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, drops: this.drops, windowOpen: this.windowOpen, curfew: this.curfew, left: Math.ceil(this.left) };
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.ring.remove();
    this.crate.dispose();
    this.beacon.geometry.dispose();
    this.beaconMat.dispose();
    this.game.gfx.scene.remove(this.group);
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).deadDropCurfew;
  }
}
