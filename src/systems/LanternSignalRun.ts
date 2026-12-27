/**
 * S1013 Lantern Signal Run - light the order, wake the smuggler.
 * At (-369, 205), 20:00-02:00. An on-foot interact.offer starts a 4-minute
 * signal: 4 lantern poles in a shown order, hold to work 1.5 s at each to
 * light it (PAY.petty each, +25% while wanted). A wrong lantern resets the
 * chain. A patrol ped walks the quay - caught within 3 m costs 10 s.
 * Finishing all 4 wakes the smuggler and pays PAY.heist.
 * SkyLanternParade exposes no lantern API (verified: only debug()), so the
 * poles are built merged here as the fallback; the parade is polled with ?.
 * Perf: one merged static mesh, one InstBatch of 4 orbs, one ring, one
 * beam, one ped, one blip. Skip outside hours or when camera > 400 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -369, CZ = 205;
const NEAR = 400, DURATION = 240, HOLD_S = 1.5, WORK_R = 5, START_R = 7;
const OPEN_H = 20, CLOSE_H = 2, COOLDOWN = 20, PATROL_SPEED = 1.8, SPOT_R = 3, SPOT_COST = 10;
const COLOURS = [0xff5a5a, 0xffd23f, 0x7fe8ff, 0x9dff8a];
const LANTERNS: readonly (readonly [number, number])[] = [
  [-398, 178], [-380, 198], [-360, 214], [-341, 232],
];
const PATROL_WP: readonly (readonly [number, number])[] = [
  [-398, 164], [-340, 164], [-340, 242], [-398, 242],
];

function paint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class LanternSignalRun implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private dynGroup = new THREE.Group();
  private lanterns!: InstBatch;
  private ring!: InstHandle;
  private beam!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private geos: THREE.BufferGeometry[] = [];
  private patrol: CharacterModel | null = null;
  private patrolWp = 0;
  private spotCd = 0;
  private state: 'idle' | 'active' = 'idle';
  private order: number[] = [0, 1, 2, 3];
  private progress = 0;
  private lit = [false, false, false, false];
  private timeLeft = 0;
  private cooldown = 0;
  private showLeft = 0;
  private wrongs = 0;
  private rounds = 0;
  private pollT = 0;
  private paradeSeen = false;
  private paradeActive = false;
  private disposed = false;
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).lanternSignalRun = this;
    this.group.name = 'lantern-signal-run';
    this.group.userData.hero = true;
    this.dynGroup.name = 'lantern-signal-run-dyn';
    this.dynGroup.visible = false;
    this.buildPoles();
    this.lanterns = inst.batch('orb', LANTERNS.length, { owner: this.group });
    this.ring = inst.add('ring', { x: CX, y: 0.08, z: CZ, scale: 4, color: 0xffd23f, owner: this.group });
    this.beam = inst.add('beam', { x: CX, y: 0, z: CZ, scale: 1, color: 0xffd23f, owner: this.group });
    this.beam.setVisible(false);
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dynGroup);
    this.load();
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Signal lost - you went down'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'lantern-signal-run', name: 'LANTERN SIGNAL', glyph: 'L', bg: '#8a4a1a',
        rows: () => [
          { t: 'Lantern Signal Run', s: this.state === 'active' ? `Next lantern ${this.progress + 1}/4 - ${Math.ceil(this.timeLeft)}s left` : this.hoursOpen() ? `4 lanterns in order, each ${PAY.petty} dollars, finish ${PAY.heist} dollars` : `Closed - ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ffd23f' },
          { t: 'Start the signal', s: this.state === 'active' ? 'Signal live' : `Finish pays ${PAY.heist} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.group.visible,
      lit: this.lit.filter(Boolean).length, progress: this.progress,
      order: this.order.slice(), timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      open: this.hoursOpen(), rounds: this.rounds, wrongs: this.wrongs,
      patrolActive: !!this.patrol, paradeSeen: this.paradeSeen, paradeActive: this.paradeActive,
      x: CX, z: CZ,
    };
  }

  private hoursOpen() {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private buildPoles() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, hex: number, yaw = 0) => {
      const g = new THREE.BoxGeometry(w, h, d);
      if (yaw) g.rotateY(yaw);
      parts.push(paint(g.translate(x, y, z), hex));
    };
    const cyl = (rT: number, rB: number, h: number, x: number, y: number, z: number, hex: number, seg = 10) => {
      parts.push(paint(new THREE.CylinderGeometry(rT, rB, h, seg).translate(x, y, z), hex));
    };
    for (const [x, z] of LANTERNS) {
      box(2.4, 0.4, 2.4, x, 0.2, z, 0x5a4a3a);            // plinth
      cyl(0.09, 0.13, 3.4, x, 1.7, z, 0x4f3520, 8);        // pole
      box(1.6, 0.12, 0.12, x, 3.15, z, 0x6b4a2e);           // crossarm
      cyl(0.55, 0.65, 0.5, x, 2.9, z, 0x8a5a34, 8);          // basket
      const env = new THREE.SphereGeometry(0.5, 12, 9);
      env.scale(1, 1.25, 1); env.translate(x, 3.65, z);
      parts.push(paint(env, 0x8a6a4a));                     // unlit envelope (orb lights it)
    }
    // Start post + quay walkway at the show spot.
    cyl(0.14, 0.18, 4.2, CX, 2.1, CZ, 0x4f3520, 8);
    box(1.4, 0.7, 0.14, CX, 4.4, CZ, 0xff8c4d);
    cyl(0.3, 0.3, 0.5, CX - 2, 0.25, CZ + 2, 0x8a5a34, 8);
    cyl(0.3, 0.3, 0.5, CX + 2, 0.25, CZ + 2, 0x8a5a34, 8);
    box(30, 0.18, 4, CX - 14, 0.09, 196, 0x7a6a55, 0.35);
    box(30, 0.18, 4, CX + 14, 0.09, 222, 0x7a6a55, -0.35);
    const geo = mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8, metalness: 0.1 }));
    mesh.name = 'lantern-signal-poles';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private start() {
    if (this.disposed || this.state === 'active' || this.cooldown > 0 || this.game.dead || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('LANTERN SIGNAL', `Signals run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (this.paradeActive) { this.game.hud.toast('LANTERN SIGNAL', 'Sky Lantern Parade is in progress - signal after it'); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 8) { this.game.hud.toast('LANTERN SIGNAL', 'Go to the signal post first'); return; }
    this.state = 'active';
    this.order = LANTERNS.map((_, i) => i);
    for (let i = this.order.length - 1; i > 0; i--) {
      const j = (Math.random() * (i + 1)) | 0;
      const tmp = this.order[i]; this.order[i] = this.order[j]; this.order[j] = tmp;
    }
    this.progress = 0; this.wrongs = 0; this.timeLeft = DURATION;
    this.lit = [false, false, false, false];
    this.spotCd = 0; this.showLeft = 0;
    this.dynGroup.visible = true;
    this.spawnPatrol();
    this.game.bus.emit('crime', { kind: 'lantern-signal-run', heat: 30, position: p.clone() });
    this.game.wanted.addHeat(20);
    this.game.bus.emit('mission', { kind: 'start', id: 'lantern-signal-run', text: 'Light 4 lanterns in the shown order' });
    this.game.hud.toast('LANTERN SIGNAL', `Order: ${this.orderText()} - 4 minutes, dodge the patrol`);
    this.sound('/assets/audio/kenney-interface-sounds/select_001.ogg', 0.5);
  }

  private orderText() {
    return this.order.map((i) => i + 1).join(' -> ');
  }

  private lightLantern(i: number) {
    if (this.state !== 'active' || this.lit[i]) return;
    if (i !== this.order[this.progress]) {
      this.wrongs++;
      this.progress = 0;
      this.lit = [false, false, false, false];
      this.game.wanted.addHeat(10);
      this.game.hud.toast('WRONG ORDER', `Lantern ${i + 1} is not next - chain reset, order: ${this.orderText()}`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.6);
      return;
    }
    this.lit[i] = true;
    this.progress++;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'lantern signal lit' });
    this.game.bus.emit('crime', { kind: 'lantern-signal-run', heat: 10, position: this.game.player.position.clone() });
    this.game.wanted.addHeat(5);
    this.game.hud.toast(`LANTERN ${this.progress}/4 LIT`, wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.6);
    if (this.progress >= LANTERNS.length) this.finish(true);
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.rounds++;
      this.showLeft = 12;
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'smuggler woken - lantern signal complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'lantern-signal-run', text: 'All 4 lanterns lit - the smuggler wakes' });
      this.game.hud.toast('SMUGGLER AWAKENED', `Signal complete - bonus +${PAY.heist} dollars`);
      try { (this.game as any).missions?.bark('vex', 'Lanterns lit. Come to the quay, the boat is yours.'); } catch { /* optional */ }
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', 0.6);
      this.save();
    } else {
      this.lit = [false, false, false, false];
      this.game.bus.emit('mission', { kind: 'fail', id: 'lantern-signal-run', text: why || 'Out of time' });
      this.game.hud.toast('SIGNAL LOST', why || 'Out of time - the smuggler sleeps');
    }
    this.clearRun();
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private clearRun() {
    if (this.patrol) { this.dynGroup.remove(this.patrol.object); this.patrol = null; }
    this.dynGroup.visible = false;
    this.beam.setVisible(false);
  }

  private spawnPatrol() {
    if (this.patrol) return;
    try {
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.71));
      m.object.position.set(PATROL_WP[0][0], 0, PATROL_WP[0][1]);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.dynGroup.add(m.object);
      this.patrol = m; this.patrolWp = 0;
    } catch { this.patrol = null; }
  }

  private updatePatrol(dt: number) {
    const g = this.patrol;
    if (!g) return;
    const [tx, tz] = PATROL_WP[this.patrolWp];
    const o = g.object;
    const dx = tx - o.position.x, dz = tz - o.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) { this.patrolWp = (this.patrolWp + 1) % PATROL_WP.length; return; }
    o.position.x += (dx / dist) * PATROL_SPEED * dt;
    o.position.z += (dz / dist) * PATROL_SPEED * dt;
    o.rotation.y = Math.atan2(dx, dz);
    try { g.play('walk', 0); g.update(dt); } catch { /* clip loading */ }
    if (this.spotCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - o.position.x, p.z - o.position.z) < SPOT_R) {
      this.spotCd = 3;
      this.timeLeft = Math.max(0, this.timeLeft - SPOT_COST);
      this.game.wanted.addHeat(25);
      this.game.hud.toast('CAUGHT BY PATROL', `-${SPOT_COST} seconds - keep your distance`);
      this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
    }
  }

  private syncLanterns() {
    const t = this.game.time;
    for (let i = 0; i < LANTERNS.length; i++) {
      const [x, z] = LANTERNS[i];
      if (this.lit[i]) {
        const s = 0.62 + Math.sin(t * 5 + i * 1.4) * 0.08;
        this._m.makeTranslation(x, 3.65, z).scale(new THREE.Vector3(s, s * 1.25, s));
        this._c.setHex(COLOURS[i]);
      } else {
        this._m.makeTranslation(x, 3.65, z).scale(new THREE.Vector3(0.001, 0.001, 0.001));
        this._c.setHex(COLOURS[i]);
      }
      this.lanterns.setMatrixAt(i, this._m);
      this.lanterns.setColorAt(i, this._c);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const p = this.game.player?.position;
    if (!p || this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Signal lost - you went down');
      this.setHud('');
      return;
    }
    this.pollT -= dt;
    if (this.pollT <= 0) {
      this.pollT = 0.25;
      try {
        const parade: any = this.game.feature('SkyLanternParade');
        this.paradeSeen = !!parade;
        this.paradeActive = parade?.debug?.().active === true;
      } catch { this.paradeSeen = false; this.paradeActive = false; }
    }
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR) {
      this.group.visible = false;
      this.dynGroup.visible = false;
      this.beam.setVisible(false);
      this.setHud('');
      if (this.state === 'active') {
        this.timeLeft -= dt;
        if (this.timeLeft <= 0) this.finish(false, 'Out of time - the smuggler sleeps');
      }
      return;
    }
    this.group.visible = true;

    if (this.state !== 'active') {
      if (this.showLeft > 0) {
        this.showLeft -= dt;
        if (this.showLeft <= 0) this.lit = [false, false, false, false];
      }
      this.syncLanterns();
      this.beam.setVisible(false);
      this.ring.set(CX, 0.08, CZ, 3.4 + Math.sin(this.game.time * 3) * 0.3);
      this.ring.setColor(this.hoursOpen() && this.cooldown <= 0 ? 0xffd23f : 0x5a6a72);
      this.ring.setVisible(true);
      if (Math.hypot(p.x - CX, p.z - CZ) < 60) {
        this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ffd23f'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
      }
      const open = this.hoursOpen();
      const label = !open ? `Lantern Signal Run (${OPEN_H}:00-${CLOSE_H}:00)` : this.cooldown > 0 ? `Signal cooling down (${Math.ceil(this.cooldown)}s)` : `Start lantern signal - 4 in order, finish pays ${PAY.heist} dollars`;
      this.setHud(open && this.cooldown <= 0
        ? `LANTERN SIGNAL - light 4 in order, each ${PAY.petty} dollars, finish ${PAY.heist} dollars - dodge the patrol${this.rounds ? ` - signals ${this.rounds}` : ''}`
        : `LANTERN SIGNAL - closed ${OPEN_H}:00-${CLOSE_H}:00 - hour ${Math.floor(this.game.gfx.timeOfDay)}:00`);
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < START_R) {
        (this.game as any).interact?.offer({
          id: 'lantern-signal-start', x: CX, y: 1, z: CZ, r: START_R, priority: 4,
          label, act: () => this.start(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - the smuggler sleeps'); return; }
    this.syncLanterns();
    this.updatePatrol(dt);
    const next = this.order[this.progress];
    const [nx, nz] = LANTERNS[next];
    this.ring.set(nx, 0.08, nz, 3.6 + Math.sin(this.game.time * 4) * 0.35);
    this.ring.setColor(COLOURS[next]);
    this.ring.setVisible(true);
    this.beam.setTRS(nx, 0, nz, 1.5, 14, 1.5, 0);
    this.beam.setColor(COLOURS[next]);
    this.beam.setVisible(true);
    this.blip.x = nx; this.blip.z = nz; this.blip.color = '#ffd23f'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);

    if (!this.game.player.vehicle) {
      for (let i = 0; i < LANTERNS.length; i++) {
        const [x, z] = LANTERNS[i];
        if (Math.hypot(p.x - x, p.z - z) < WORK_R) {
          const isNext = i === next;
          const wanted = this.game.wanted.level > 0;
          (this.game as any).interact?.offer({
            id: `lantern-signal-${i}`, x, y: 1.4, z, r: WORK_R, priority: 5, hold: HOLD_S,
            label: isNext
              ? `Light lantern ${i + 1} (next in order) - hold to work - +${wanted ? Math.round(PAY.petty * 1.25) : PAY.petty} dollars`
              : `Lantern ${i + 1} - not next (${this.orderText()}) - lighting resets the chain`,
            act: () => this.lightLantern(i),
          });
        }
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
    const secs = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    const wanted = this.game.wanted.level > 0;
    this.setHud(`SIGNAL ORDER: ${this.orderText()} - NEXT LANTERN ${next + 1} - ${mins}:${secs} left - ${Math.round(Math.hypot(p.x - nx, p.z - nz))}m${wanted ? ' - wanted +25%' : ''} - finish ${PAY.heist} dollars`);
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume }); } catch { /* optional */ }
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-lantern-signal-run') ?? '{}'); this.rounds = Number(s.rounds) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-lantern-signal-run', JSON.stringify({ rounds: this.rounds })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.clearRun();
    try { this.lanterns.dispose(); this.ring.remove(); this.beam.remove(); } catch { /* already gone */ }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dynGroup);
    for (const g of this.geos) g.dispose();
    delete (this.game as any).lanternSignalRun;
  }
}
