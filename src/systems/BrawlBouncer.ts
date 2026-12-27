/**
 * S1225 Brawl Bouncer - break it up before the club closes you.
 * Club at (280, -59), 20:00-02:00, on foot: a 4-minute bouncer shift.
 * Break up 12 blipped brawls in order - three rounds of 4 places (hold 1.5 s
 * at each, PAY.petty each, double when separated under 6 s). A troublemaker starts a side fight
 * every 25 s - a missed one costs 10 s. The manager patrols; being caught
 * within 3 m costs 10 s. All 12 brawls pay PAY.big. StreetFighterPit /
 * src/ai/Combat expose no reusable fight API, so local brawler peds
 * (pooled, at most 6 peds total) play the fights.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 280, CZ = -59;
const NEAR = 260;
const DURATION = 240;
const HOLD_S = 1.5;
const FAST_S = 6;
const TOTAL = 12;
const PENALTY = 10;
const BRAWL_R = 4.5;
const SPOT_R = 3;
const COOLDOWN = 20;
const TROUBLE_PERIOD = 25;
const TROUBLE_WINDOW = 20;
const MANAGER_SPEED = 2.4;

const BRAWLS: readonly (readonly [number, number])[] = [
  [CX + 13, CZ + 7], [CX - 15, CZ + 9], [CX + 11, CZ - 13], [CX - 13, CZ - 14],
];
const DISTURB_SPOTS: readonly (readonly [number, number])[] = [
  [CX + 6, CZ + 12], [CX - 7, CZ - 11], [CX + 17, CZ - 3], [CX - 18, CZ - 2],
];
const MANAGER_WP: readonly (readonly [number, number])[] = [
  [CX + 16, CZ + 8], [CX - 16, CZ + 8], [CX - 16, CZ - 12], [CX + 16, CZ - 12],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, ry = 0) {
  if (ry) g.rotateY(ry); g.translate(x, y, z);
  return tint(flat(g), hex);
}

type PairMode = 'idle' | 'fight' | 'leaving';

export class BrawlBouncer implements System {
  static anchor = { x: CX, z: CZ, r: 110 };

  private group = new THREE.Group();
  private dyn = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private doorRing: InstHandle | null = null;
  private brawlRing: InstHandle | null = null;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3d6e', size: 9 };
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private brawlAge = 0;
  private cooldown = 0;
  private pollT = 0;
  private troubleT = TROUBLE_PERIOD;
  private troubleAge = 0;
  private troubleSpot = -1;
  private spotCd = 0;
  private managerWp = 0;
  private disposed = false;
  private pairs: { a: CharacterModel | null; b: CharacterModel | null; mode: PairMode; x: number; z: number; leaveT: number; swing: number }[] = [
    { a: null, b: null, mode: 'idle', x: CX, z: CZ, leaveT: 0, swing: 0 },
    { a: null, b: null, mode: 'idle', x: CX, z: CZ, leaveT: 0, swing: 0 },
  ];
  private manager: CharacterModel | null = null;
  private troublemaker: CharacterModel | null = null;

  constructor(private game: Game) {
    (game as any).brawlBouncer = this;
    this.group.name = 'brawl-bouncer';
    this.dyn.name = 'brawl-bouncer-dyn';
    this.dyn.visible = false;
    this.buildClub();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.dyn);
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff3d6e, owner: this.group });
    this.brawlRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.dyn, visible: false });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible || this.dyn.visible,
      brawlsBroken: this.idx,
      timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      hoursOpen: this.hoursOpen(),
      peds: this.pedCount(),
    };
  }

  private pedCount(): number {
    let n = 0;
    for (const p of this.pairs) if (p.a && p.b) n += 2;
    if (this.manager) n++; if (this.troublemaker) n++;
    return n;
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private buildClub() {
    // At rest: only the one lettered BOUNCER sign (plus the 2.5 m ring).
    // Brawlers and the manager appear only while a shift is live (dyn group).
    props.add(this.group, 'sign', { x: CX, z: CZ, text: 'BOUNCER', color: 0xff3d6e });
  }

  private makePed(female: boolean, kind: 'gang' | 'casual' | 'business', seed: number): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook(kind, female, () => 0.1 + seed * 0.13));
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* not ready */ } }).catch(() => {});
    this.dyn.add(m.object);
    return m;
  }

  private ensurePeds() {
    if (!this.pairs[0].a) {
      this.pairs[0].a = this.makePed(false, 'gang', 1);
      this.pairs[0].b = this.makePed(true, 'gang', 3);
      this.pairs[1].a = this.makePed(true, 'casual', 5);
      this.pairs[1].b = this.makePed(false, 'casual', 7);
    }
    if (!this.manager) {
      this.manager = this.makePed(false, 'business', 11);
      this.manager.object.position.set(MANAGER_WP[0][0], 0, MANAGER_WP[0][1]);
    }
    if (!this.troublemaker) {
      this.troublemaker = this.makePed(true, 'gang', 13);
      this.troublemaker.object.position.set(CX + 4, 0, CZ + 6);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private sound(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* optional */ }
  }

  private start() {
    if (this.state === 'active' || this.cooldown > 0 || this.game.player.vehicle) return;
    if (!this.hoursOpen()) { this.game.hud.toast('CLUB CLOSED', 'Bouncer shifts run 20:00-02:00'); return; }
    try {
      const pit = this.game.feature<{ debug?: () => { active?: boolean } }>('StreetFighterPit');
      if (pit?.debug?.().active) { this.game.hud.toast('PIT FIGHT LIVE', 'Wait for the pit fight to end'); return; }
    } catch { /* pit optional */ }
    this.ensurePeds();
    this.state = 'active';
    this.idx = 0; this.timeLeft = DURATION; this.brawlAge = 0;
    this.troubleT = TROUBLE_PERIOD; this.troubleAge = 0; this.troubleSpot = -1;
    this.spotCd = 0; this.pollT = 0;
    this.dyn.visible = true;
    this.placeFight(this.pairs[0], BRAWLS[this.idx % BRAWLS.length][0], BRAWLS[this.idx % BRAWLS.length][1]);
    this.markBrawl();
    this.game.bus.emit('mission', { kind: 'start', id: 'brawl-bouncer', text: 'Break up 12 brawls - keep the club open' });
    this.game.hud.toast('BOUNCER SHIFT', `Break up 12 brawls in ${DURATION / 60} minutes - finish pays ${PAY.big} dollars`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.6);
  }

  private placeFight(pair: (typeof this.pairs)[number], x: number, z: number) {
    pair.mode = 'fight'; pair.x = x; pair.z = z; pair.leaveT = 0; pair.swing = 0;
    if (pair.a) { pair.a.object.visible = true; pair.a.object.position.set(x - 0.9, 0, z); }
    if (pair.b) { pair.b.object.visible = true; pair.b.object.position.set(x + 0.9, 0, z); }
  }

  private markBrawl() {
    if (this.idx >= TOTAL) { this.brawlRing?.setVisible(false); return; }
    const [x, z] = BRAWLS[this.idx % BRAWLS.length];
    this.brawlRing?.set(x, 0.06, z, 2.5); this.brawlRing?.setVisible(true);
    this.blip.x = x; this.blip.z = z;
  }

  private separate(pair: (typeof this.pairs)[number]) {
    pair.mode = 'leaving'; pair.leaveT = 4;
    for (const m of [pair.a, pair.b]) {
      if (!m) continue;
      try { m.play('hit', 0.05, true); } catch { /* not ready */ }
    }
    this.sound('/assets/audio/kenney-interface-sounds/success_001.ogg', 0.5);
  }

  private breakBrawl() {
    if (this.state !== 'active' || this.idx >= TOTAL || this.pairs[0].mode !== 'fight') return;
    const fast = this.brawlAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    this.separate(this.pairs[0]);
    this.game.bus.emit('cash', { amount: pay, reason: 'brawl broken up' });
    this.game.hud.toast(`BRAWL ${this.idx + 1}/12 BROKEN UP`, `+${pay} dollars${fast ? ' (under 6 s - double)' : ''}`);
    this.idx++;
    if (this.idx >= TOTAL) { this.finish(true); return; }
    this.brawlAge = 0;
    this.placeFight(this.pairs[0], BRAWLS[this.idx % BRAWLS.length][0], BRAWLS[this.idx % BRAWLS.length][1]);
    this.markBrawl();
  }

  private separateDisturbance() {
    if (this.troubleSpot < 0 || this.pairs[1].mode !== 'fight') return;
    this.separate(this.pairs[1]);
    this.game.hud.toast('TROUBLE SETTLED', 'The side fight is over - no penalty');
    this.troubleSpot = -1; this.troubleAge = 0; this.troubleT = TROUBLE_PERIOD;
    this.brawlRing?.setVisible(this.idx < TOTAL);
    if (this.idx < TOTAL) this.markBrawl();
  }

  private spawnDisturbance() {
    const spots = DISTURB_SPOTS;
    let pick = spots[(Math.random() * spots.length) | 0];
    if (this.idx < TOTAL && Math.hypot(pick[0] - BRAWLS[this.idx % BRAWLS.length][0], pick[1] - BRAWLS[this.idx % BRAWLS.length][1]) < 8) {
      pick = spots[(spots.indexOf(pick) + 1) % spots.length];
    }
    this.troubleSpot = spots.indexOf(pick);
    this.troubleAge = 0;
    this.placeFight(this.pairs[1], pick[0], pick[1]);
    this.brawlRing?.set(pick[0], 0.06, pick[1], 2.5); this.brawlRing?.setVisible(true);
    this.blip.x = pick[0]; this.blip.z = pick[1];
    this.game.hud.toast('TROUBLE!', 'The troublemaker started a new fight - break it up');
    this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
  }

  private missDisturbance() {
    this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
    this.game.hud.toast('MISSED BREAK-UP', `The side fight ran wild - -${PENALTY} seconds`);
    if (this.pairs[1].mode === 'fight') this.separate(this.pairs[1]);
    this.troubleSpot = -1; this.troubleAge = 0; this.troubleT = TROUBLE_PERIOD;
    if (this.idx < TOTAL) this.markBrawl();
    if (this.timeLeft <= 0) this.finish(false, 'Out of time');
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'bouncer shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'brawl-bouncer' });
      this.game.hud.toast('CLUB KEPT OPEN', `All 12 brawls broken up - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'brawl-bouncer' });
      this.game.hud.toast('SHIFT OVER', why || 'Out of time - the club closed early');
    }
    for (const pair of this.pairs) if (pair.mode === 'fight') this.separate(pair);
    this.troubleSpot = -1;
    this.dyn.visible = false;
    this.brawlRing?.setVisible(false);
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updatePair(pair: (typeof this.pairs)[number], dt: number, t: number) {
    if (!pair.a || !pair.b) return;
    const a = pair.a.object, b = pair.b.object;
    if (pair.mode === 'fight') {
      pair.swing -= dt;
      const jx = Math.sin(t * 9 + pair.x) * 0.12, jz = Math.cos(t * 7 + pair.z) * 0.12;
      a.position.set(pair.x - 0.9 + jx, 0, pair.z + jz);
      b.position.set(pair.x + 0.9 - jx, 0, pair.z - jz);
      a.rotation.y = Math.atan2(1.8, 0); b.rotation.y = Math.atan2(-1.8, 0);
      if (pair.swing <= 0) {
        pair.swing = 0.45;
        try { (pair.a.current === 'punch' ? pair.b : pair.a).play('punch', 0.05, true); } catch { /* not ready */ }
      }
      try { pair.a.update(dt); pair.b.update(dt); } catch { /* not ready */ }
    } else if (pair.mode === 'leaving') {
      pair.leaveT -= dt;
      const away = a.position.x < pair.x ? -1 : 1;
      a.position.x += away * 1.6 * dt; b.position.x -= away * 1.6 * dt;
      a.rotation.y = away > 0 ? Math.PI / 2 : -Math.PI / 2;
      b.rotation.y = -a.rotation.y;
      try { pair.a.play('walk', 0.1); pair.b.play('walk', 0.1); pair.a.update(dt); pair.b.update(dt); } catch { /* not ready */ }
      if (pair.leaveT <= 0) {
        pair.mode = 'idle';
        a.visible = false; b.visible = false;
      }
    }
  }

  private updatePatrols(dt: number) {
    if (this.manager) {
      const o = this.manager.object;
      const [tx, tz] = MANAGER_WP[this.managerWp];
      const dx = tx - o.position.x, dz = tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist < 1.2) this.managerWp = (this.managerWp + 1) % MANAGER_WP.length;
      else {
        o.position.x += (dx / dist) * MANAGER_SPEED * dt;
        o.position.z += (dz / dist) * MANAGER_SPEED * dt;
        o.rotation.y = Math.atan2(dx, dz);
        try { this.manager.play('walk', 0.1); this.manager.update(dt); } catch { /* not ready */ }
      }
      o.visible = this.state === 'active';
    }
    if (this.troublemaker) {
      const o = this.troublemaker.object;
      const tx = CX + Math.sin(this.game.time * 0.25) * 10, tz = CZ + Math.cos(this.game.time * 0.19) * 8;
      const dx = tx - o.position.x, dz = tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.4) {
        const sp = Math.min(dist, 1.9 * dt);
        o.position.x += (dx / dist) * sp; o.position.z += (dz / dist) * sp;
        o.rotation.y = Math.atan2(dx, dz);
        try { this.troublemaker.play('walk', 0.1); this.troublemaker.update(dt); } catch { /* not ready */ }
      }
      o.visible = this.state === 'active';
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.spotCd > 0) this.spotCd -= dt;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ) < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const p = this.game.player;
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Shift over');
      this.setHud('');
      return;
    }
    if (this.state === 'active') {
      this.timeLeft -= dt; this.brawlAge += dt;
      if (this.troubleSpot >= 0) this.troubleAge += dt;
      if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
      // 1 Hz fight / hazard bookkeeping.
      this.pollT -= dt;
      if (this.pollT <= 0) {
        this.pollT = 1;
        if (this.troubleSpot >= 0 && this.troubleAge >= TROUBLE_WINDOW) this.missDisturbance();
        else if (this.troubleSpot < 0) {
          this.troubleT -= 1;
          if (this.troubleT <= 0 && this.pairs[1].mode !== 'fight') this.spawnDisturbance();
        }
        if (this.spotCd <= 0 && this.manager) {
          const o = this.manager.object;
          if (Math.hypot(p.position.x - o.position.x, p.position.z - o.position.z) < SPOT_R) {
            this.spotCd = 4;
            this.timeLeft = Math.max(0, this.timeLeft - PENALTY);
            this.game.hud.toast('MANAGER CAUGHT YOU', `You spooked the manager - -${PENALTY} seconds`);
            this.sound('/assets/audio/kenney-interface-sounds/error_001.ogg', 0.5);
            if (this.timeLeft <= 0) { this.finish(false, 'Out of time'); return; }
          }
        }
      }
      const cd2 = (cam.x - CX) * (cam.x - CX) + (cam.z - CZ) * (cam.z - CZ);
      if (cd2 < 130 * 130) {
        this.updatePair(this.pairs[0], dt, this.game.time);
        if (this.troubleSpot >= 0 || this.pairs[1].mode === 'leaving') this.updatePair(this.pairs[1], dt, this.game.time);
        this.updatePatrols(dt);
      }
      const secs = Math.ceil(this.timeLeft);
      const fast = this.brawlAge < FAST_S;
      this.setHud(`BOUNCER ${this.idx + 1}/12 - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left - ${this.troubleSpot >= 0 ? 'TROUBLE FIGHT LIVE' : fast ? 'fast break-up pays double' : 'brawl heating up'}`);
      const inter = (this.game as any).interact;
      if (inter && !p.vehicle) {
        const [bx, bz] = BRAWLS[this.idx % BRAWLS.length];
        if (Math.hypot(p.position.x - bx, p.position.z - bz) < BRAWL_R && this.pairs[0].mode === 'fight') {
          inter.offer({
            id: 'brawl-bouncer-break', x: bx, y: 1, z: bz, r: BRAWL_R, priority: 9, hold: HOLD_S,
            label: `Hold to break up brawl ${this.idx + 1}/12 - ${fast ? PAY.petty * 2 : PAY.petty} dollars`,
            act: () => this.breakBrawl(),
          });
        }
        if (this.troubleSpot >= 0) {
          const [dx, dz] = DISTURB_SPOTS[this.troubleSpot];
          if (Math.hypot(p.position.x - dx, p.position.z - dz) < BRAWL_R && this.pairs[1].mode === 'fight') {
            inter.offer({
              id: 'brawl-bouncer-trouble', x: dx, y: 1, z: dz, r: BRAWL_R, priority: 10, hold: HOLD_S,
              label: 'Hold to settle the trouble fight',
              act: () => this.separateDisturbance(),
            });
          }
        }
      }
      this.game.frameBlips.push(this.blip);
      return;
    }

    this.setHud(this.hoursOpen()
      ? (this.cooldown > 0 ? `BOUNCER - next shift in ${Math.ceil(this.cooldown)}s` : `BOUNCER SHIFT - 12 brawls, finish pays ${PAY.big} dollars`)
      : 'BRAWL BOUNCER - open 20:00-02:00');
    const inter = (this.game as any).interact;
    if (inter && !p.vehicle && Math.hypot(p.position.x - CX, p.position.z - CZ) < 6) {
      inter.offer({
        id: 'brawl-bouncer-start', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.hoursOpen()
          ? (this.cooldown > 0 ? `Bouncer shift in ${Math.ceil(this.cooldown)}s` : `Take the bouncer shift - 12 brawls, ${PAY.big} dollars`)
          : 'Bouncer shift - open 20:00-02:00',
        act: () => this.start(),
      });
    }
  }

  dispose() {
    this.disposed = true;
    this.state = 'idle';
    this.setHud('');
    this.hud?.remove();
    this.hud = null;
    this.doorRing?.remove(); this.doorRing = null;
    this.brawlRing?.remove(); this.brawlRing = null;
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.dyn);
    for (const g of this.geos) g.dispose();
    this.geos.length = 0;
    for (const pair of this.pairs) { pair.a = null; pair.b = null; pair.mode = 'idle'; }
    this.manager = null;
    this.troublemaker = null;
    delete (this.game as any).brawlBouncer;
  }
}
