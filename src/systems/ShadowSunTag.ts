/**
 * S1435 - Shadow Sun Tag: hide where the light is not.
 * The fun is stealth by SUN, not by sight cones: five shadow pockets around
 * (-205, 177) turn shaded / sunny as game.gfx.timeOfDay swings the sun
 * across the sky (10:00-16:00), so you plan the next pocket before the
 * current shadow ends. An interact.offer starts a 3-minute round: cross a
 * pocket while it is shaded for PAY.petty, stand in the sun 3 s for +25
 * heat, bank all 5 for PAY.gig. The hunter ped only spots you outside a
 * shadow aura and grabbing you costs 10 s. One hunter, one pocket batch,
 * one blip, 1 Hz sun check.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -205, CZ = 177; // 13 m north of the z=164 road: pavement, anchor / start kiosk
const NEAR = 300;
const ROUND_SECONDS = 180;
const COUNT = 5;
const POCKET_R = 7;      // capture radius
const AURA_R = 20;       // shadow aura: inside this of a shaded pocket you are hidden
const SUN_HIT_S = 3;     // seconds standing in the sun before +25 heat
const GRAB_R = 1.7;
const SPOT_R = 18;       // hunter only spots you this close, and only in the sun
const HUNT_SPEED = 4.6;
const PATROL_SPEED = 3.1;
const SHADE_COS = 0.82;  // shaded while cos(sunAngle - bearing) above this (~+-35 deg)

const POCKETS: { x: number; z: number; bearing: number; name: string }[] = [
  { x: -216, z: 177, bearing: 0, name: 'WEST GATE' },        // 13 m off z=164
  { x: -185, z: 177, bearing: 1.257, name: 'EAST GATE' },    // 13 m off z=164, 21 m off x=-164
  { x: -177, z: 205, bearing: 2.513, name: 'HARBOUR CORNER' }, // 13 m off x=-164
  { x: -205, z: 233, bearing: 3.77, name: 'SOUTH GATE' },    // 13 m off z=246
  { x: -233, z: 214, bearing: 5.027, name: 'FAR WEST' },     // 13 m off x=-246
];

const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  g.rotateY(ry); g.translate(x, y, z); list.push(tint(g.toNonIndexed(), hex));
}

export class ShadowSunTag implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private discs!: InstBatch;
  private rings!: InstBatch;
  private startRing!: ReturnType<typeof inst.add>;
  private sunArrow!: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ, color: '#7dd7ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private done: boolean[] = new Array(COUNT).fill(false);
  private shaded: boolean[] = new Array(COUNT).fill(false);
  private got = 0;
  private timeLeft = 0;
  private sunAcc = 0;
  private sunAngle = 0;
  private localHour = 12;
  private sunT = 0;       // continuous seconds in the sun
  private heatCd = 0;
  private wins = 0;
  private hunter: CharacterModel | null = null;
  private hx = CX + 8; private hz = CZ + 6;
  private patrolIdx = 0;
  private chasing = false;
  private signMat = mats.unique({ color: 0x0b1420, emissive: 0x7dd7ff, emissiveIntensity: 0.9, roughness: 0.4 });

  constructor(private game: Game) {
    (game as any).shadowSunTag = this;
    this.group.name = 'shadow-sun-tag';
    game.gfx.scene.add(this.group);
    this.buildKiosk();
    this.discs = inst.batch('disc', COUNT, { owner: this.group, color: 0x2a4a7a });
    this.rings = inst.batch('ring', COUNT, { owner: this.group, color: 0x7dd7ff });
    for (let i = 0; i < COUNT; i++) {
      _m.makeScale(POCKET_R, 1, POCKET_R); _m.setPosition(POCKETS[i].x, 0.05, POCKETS[i].z);
      this.discs.setMatrixAt(i, _m);
      _m.makeScale(POCKET_R + 1.2, 1, POCKET_R + 1.2); _m.setPosition(POCKETS[i].x, 0.06, POCKETS[i].z);
      this.rings.setMatrixAt(i, _m);
    }
    this.startRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.6, color: 0x7dd7ff, owner: this.group });
    this.sunArrow = inst.add('arrow', { x: CX, y: 1.6, z: CZ, scale: 1.2, color: 0xffd23f, owner: this.group });
    this.hunter = new CharacterModel(MODELS.man);
    try { this.hunter.applyLook(randomLook('gang', false, () => 0.41)); } catch { /* default look */ }
    this.hunter.object.position.set(this.hx, 0, this.hz);
    this.hunter.whenReady.then(() => { try { this.hunter?.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(this.hunter.object);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bfeaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'You went down mid-round'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadow-sun', name: 'SHADOW SUN', glyph: 'S', bg: '#1d4e6e',
        rows: () => [
          { t: 'Shadow Sun Tag', s: this.active ? `${this.got}/${COUNT} pockets - ${Math.ceil(this.timeLeft)}s left` : '10:00-16:00, 5 pockets, finish pays gig', c: '#7dd7ff' },
          { t: 'Start a round', s: this.active ? 'Round live' : `Finish pays ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
    this.refreshSun(true);
  }

  private buildKiosk() {
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(6, 1.1, 1.1), 0x4a5a6a, CX, 0.55, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(6.4, 0.12, 1.3), 0x2a3644, CX, 1.16, CZ - 2.2);
    part(parts, new THREE.BoxGeometry(6.4, 2.8, 0.25), 0x8a939c, CX, 1.4, CZ - 3.1);
    part(parts, new THREE.BoxGeometry(1.2, 2.1, 0.2), 0x1d3a52, CX - 2, 1.05, CZ - 2.95);
    part(parts, new THREE.BoxGeometry(1.2, 2.1, 0.2), 0x1d3a52, CX + 2, 1.05, CZ - 2.95);
    for (const dx of [-3, 3]) part(parts, new THREE.BoxGeometry(0.22, 3.4, 0.22), 0x8a939c, CX + dx, 1.7, CZ - 1.6);
    part(parts, new THREE.BoxGeometry(6.6, 0.22, 2.6), 0x3d4a58, CX, 3.5, CZ - 2.4);
    part(parts, new THREE.BoxGeometry(1.1, 1.1, 1.1), 0x2a4a7a, CX - 4.6, 0.55, CZ + 0.6);
    part(parts, new THREE.BoxGeometry(0.9, 0.9, 0.9), 0xffd23f, CX - 4.6, 1.55, CZ + 0.6);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.2 }));
      mesh.name = 'shadow-sun-kiosk'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.18, 0.9, 5.6), this.signMat);
    sign.position.set(CX - 3.2, 4.15, CZ - 2.4); sign.castShadow = false;
    this.group.add(sign);
  }

  private hour(): number {
    const h = (this.game.gfx as any)?.timeOfDay;
    return typeof h === 'number' && Number.isFinite(h) ? h : this.localHour;
  }
  private openHours(): boolean { const h = this.hour(); return h >= 10 && h < 16; }

  /** 1 Hz: swing the sun with timeOfDay (or the local fallback timer) and shade the pockets. */
  private refreshSun(force = false) {
    if (!force) return;
    this.sunAngle = ((this.hour() - 10) / 6) * Math.PI * 2;
    for (let i = 0; i < COUNT; i++) this.shaded[i] = Math.cos(this.sunAngle - POCKETS[i].bearing) > SHADE_COS;
  }

  private inShadow(p: { x: number; z: number }): boolean {
    for (let i = 0; i < COUNT; i++) {
      if (!this.shaded[i]) continue;
      const dx = p.x - POCKETS[i].x, dz = p.z - POCKETS[i].z;
      if (dx * dx + dz * dz < AURA_R * AURA_R) return true;
    }
    return false;
  }

  private start() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('SHADOW SUN TAG', 'Go to the kiosk first'); return; }
    if (!this.openHours()) { this.game.hud.toast('SUN TOO LOW', 'Rounds run 10:00-16:00'); return; }
    this.done.fill(false); this.got = 0; this.timeLeft = ROUND_SECONDS;
    this.sunT = 0; this.heatCd = 0; this.chasing = false; this.active = true;
    this.hx = CX + 30; this.hz = CZ + 20;
    this.refreshSun(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-sun-tag', text: 'Cross 5 shadow pockets before the sun moves on' });
    this.game.hud.toast('SHADOW SUN TAG', `5 pockets in 3 minutes - each ${PAY.petty} dollars, all 5 pay ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private finish() {
    if (this.got >= COUNT) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'shadow sun tag complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'shadow-sun-tag', text: `5 shadow pockets crossed - +${PAY.gig} dollars` });
      this.game.hud.toast('GIG BANKED!', `All 5 pockets in shadow - +${PAY.gig} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-sun-tag', text: `${this.got}/${COUNT} pockets crossed` });
      this.game.hud.toast('ROUND OVER', `${this.got}/${COUNT} pockets - no gig payout`);
    }
    this.endRound(true);
  }

  private endRound(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false; this.chasing = false;
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'shadow-sun-tag', text: why }); this.game.hud.toast('ROUND OVER', why); }
  }

  private stepHunter(dt: number) {
    const h = this.hunter; if (!h) return;
    const p = this.game.player.position;
    let tx = POCKETS[this.patrolIdx].x, tz = POCKETS[this.patrolIdx].z;
    let speed = PATROL_SPEED;
    if (this.active && !this.inShadow(p)) {
      const d = Math.hypot(p.x - this.hx, p.z - this.hz);
      if (d < SPOT_R) { this.chasing = true; tx = p.x; tz = p.z; speed = HUNT_SPEED; }
      else this.chasing = false;
    } else this.chasing = false;
    const dx = tx - this.hx, dz = tz - this.hz, dist = Math.hypot(dx, dz);
    if (dist > 0.6) {
      this.hx += (dx / dist) * speed * dt; this.hz += (dz / dist) * speed * dt;
      h.object.rotation.y = Math.atan2(dx, dz);
      try { h.locomote(speed); } catch { /* not ready */ }
    } else if (!this.chasing) { this.patrolIdx = (this.patrolIdx + 1) % COUNT; try { h.play('idle', 0.15); } catch { /* not ready */ } }
    h.object.position.set(this.hx, 0, this.hz);
    if (this.active && this.chasing && dist < GRAB_R && !this.inShadow(p)) {
      this.timeLeft -= 10; this.chasing = false; this.sunT = 0;
      this.hx = CX - 30; this.hz = CZ + 20;
      this.game.hud.toast('HUNTER GRABBED YOU!', 'Caught in the sun - the clock lost 10 seconds');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    // Local sun fallback only advances when gfx has no clock.
    if (typeof (this.game.gfx as any)?.timeOfDay !== 'number') this.localHour = (this.localHour + dt * (1 / 60)) % 24;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.signMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 3) * 0.3;

    // 1 Hz sun check.
    this.sunAcc += dt;
    if (this.sunAcc >= 1) { this.sunAcc = 0; this.refreshSun(true); }
    this.sunArrow.set(CX, 1.6, CZ, 1.2, this.sunAngle);

    // Pocket visuals from cached shade (only repaint when the sun tick changed state).
    for (let i = 0; i < COUNT; i++) {
      const pk = POCKETS[i];
      this.discs.setColorAt(i, _c.setHex(this.done[i] ? 0x3cdc5a : this.shaded[i] ? 0x2a6aa8 : 0xffd98a));
      _m.makeScale(POCKET_R, 1, POCKET_R); _m.setPosition(pk.x, 0.05, pk.z);
      this.discs.setMatrixAt(i, _m);
      const pulse = this.shaded[i] && !this.done[i] ? 1 + Math.sin(this.game.time * 5) * 0.08 : 1;
      _m.makeScale((POCKET_R + 1.2) * pulse, 1, (POCKET_R + 1.2) * pulse); _m.setPosition(pk.x, 0.06, pk.z);
      this.rings.setMatrixAt(i, _m);
      this.rings.handles[i].setVisible(camNear || this.active);
      this.discs.handles[i].setVisible(camNear || this.active);
    }
    this.startRing.set(CX, 0.06, CZ, 2.6 + Math.sin(this.game.time * 3) * 0.3);
    this.startRing.setVisible(camNear || this.active);

    if (!this.active) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.openHours() ? '#7dd7ff' : '#888888'; this.blip.size = 8;
      if (camNear) this.game.frameBlips.push(this.blip);
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'shadow-sun-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Start shadow sun tag - 5 pockets, finish pays ${PAY.gig} dollars` : 'Sun too low - rounds 10:00-16:00',
          act: () => this.start(),
        });
      }
      if (camNear && this.hunter) { try { this.hunter.update(dt); } catch { /* not ready */ } this.stepHunter(dt); }
      this.setHud(camNear ? `SHADOW SUN TAG - 5 shadow pockets, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - wins ${this.wins}` : '');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false, 'Out of time - the sun moved on'); return; }
    const p = this.game.player.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) < 130 && this.hunter) { try { this.hunter.update(dt); } catch { /* not ready */ } }
    this.stepHunter(dt);

    // Sun exposure: 3 s in open sun = +25 heat (with a short cooldown).
    this.heatCd = Math.max(0, this.heatCd - dt);
    if (this.inShadow(p)) this.sunT = 0;
    else {
      this.sunT += dt;
      if (this.sunT >= SUN_HIT_S && this.heatCd <= 0) {
        this.sunT = 0; this.heatCd = 4;
        try { this.game.wanted.addHeat(25); } catch { /* wanted optional */ }
        this.game.hud.toast('CAUGHT IN THE SUN!', '+25 heat - get into a shadow pocket');
      }
    }

    // Capture: crossing a pocket while it is shaded pays.
    for (let i = 0; i < COUNT; i++) {
      if (this.done[i] || !this.shaded[i]) continue;
      const dx = p.x - POCKETS[i].x, dz = p.z - POCKETS[i].z;
      if (dx * dx + dz * dz < POCKET_R * POCKET_R) {
        this.done[i] = true; this.got++;
        this.game.bus.emit('cash', { amount: PAY.petty, reason: `shadow pocket ${i + 1} crossed` });
        this.game.hud.toast(`${POCKETS[i].name} IN SHADOW - ${this.got}/${COUNT}`, `+${PAY.petty} dollars`);
        try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
        if (this.got >= COUNT) { this.finish(); return; }
      }
    }
    // One blip: next shaded pocket, else the nearest uncrossed one.
    let bi = -1;
    for (let i = 0; i < COUNT; i++) if (!this.done[i] && this.shaded[i]) { bi = i; break; }
    if (bi < 0) for (let i = 0; i < COUNT; i++) if (!this.done[i]) { bi = i; break; }
    if (bi >= 0) {
      this.blip.x = POCKETS[bi].x; this.blip.z = POCKETS[bi].z;
      this.blip.color = this.shaded[bi] ? '#7dd7ff' : '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SHADOW SUN ${this.got}/${COUNT} - ${this.inShadow(p) ? 'IN SHADOW' : 'IN THE SUN'} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, got: this.got, done: this.got,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins,
      open: this.openHours(), hour: Math.round(this.hour() * 100) / 100,
      sunAngle: Math.round(this.sunAngle * 100) / 100, shaded: this.shaded.join(','), chasing: this.chasing, x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-shadow-sun-tag') ?? '{}').wins) || 0; } catch { this.wins = 0; } }
  private save() { try { localStorage.setItem('havocbay-shadow-sun-tag', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  dispose() {
    this.disposed = true; this.active = false;
    try { this.discs.dispose(); this.rings.dispose(); this.startRing.remove(); this.sunArrow.remove(); } catch { /* already gone */ }
    if (this.hunter) { try { this.group.remove(this.hunter.object); (this.hunter as any).dispose?.(); } catch { /* gone */ } this.hunter = null; }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).shadowSunTag;
  }
}
