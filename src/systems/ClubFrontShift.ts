/**
 * S749/S2665 - Club Front Shift, now the queue is the show.
 * Velvet-rope front on the x=17 pavement of street x = 0, facing the road
 * (moved from 82,41, inside a block). A DJ booth glows behind glass, a valet
 * car waits door-open on the road, and 4 peds queue in a single file.
 * Show spot: 31,2,-263,26,12,2,-267. Start a shift (20:00-02:00), then
 * READ the queue: gold ring = VIP, pink = on-list guest, red = off-list,
 * gang look = rowdy. Wave a VIP/guest in: sign pulses green and the valet
 * tips you. Wave an off-list guest in: the music stops for 10 s. Calm a
 * rowdy guest first. Every exit shuffles the queue forward. Finish pays
 * PAY.gig (3+ good waves) plus a day of club front income.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import type { MusicBus } from '../audio/MusicBus';

const CX = 17, CZ = -267;
const VALET_BAY = { x: -11, z: -267 }; // kerb bay on the west pavement of street x=0, parallel to it
const VALET_LANE = { x: 2, z: -267 }; // door-side lane, only while a shift runs
const FX = CX; // facade / queue line, on the east pavement of street x=0
const NEAR = 300;
const SHIFT_SECONDS = 240;
const PATRONS = 4;
const CLUB_INCOME = 1700;
const STASH_DAYS = 3;
const PATIENCE = 75;
const ROWDY_PATIENCE = 40;

type Kind = 'vip' | 'guest' | 'off' | 'rowdy';
const slot = (i: number) => ({ x: FX, z: CZ + 6 + i * 4.5 });
const ringColor = (k: Kind) => (k === 'vip' ? 0xffd23f : k === 'off' || k === 'rowdy' ? 0xff4444 : 0xff4fd8);
const kindName = (k: Kind) => (k === 'vip' ? 'VIP' : k === 'guest' ? 'GUEST' : k === 'off' ? 'OFF-LIST' : 'ROWDY');

interface Patron {
  model: CharacterModel;
  kind: Kind;
  calmed: boolean;
  patience: number;
  tx: number; tz: number; // target slot
}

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

export class ClubFrontShift implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private marker!: InstHandle;
  private blip: Blip = { x: FX, z: CZ + 6, color: '#ff4fd8', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private patrons: Patron[] = [];
  private checked = 0;
  private good = 0;
  private timeLeft = 0;
  private shifts = 0;
  private frontDays = 0;
  private signMat = mats.unique({ color: 0x1a0a24, emissive: 0xcc5fa8, emissiveIntensity: 0.5, roughness: 0.4 });
  private glassMat = mats.unique({ color: 0x9fd8ff, transparent: true, opacity: 0.32, roughness: 0.1, metalness: 0.3, depthWrite: false });
  private signMood: 'pink' | 'green' | 'red' = 'pink';
  private signT = 0;
  private pulse = false;
  private tickAcc = 0;
  private musicOutUntil = 0;
  private savedStation: string | null = null;
  private valet: Vehicle | null = null;

  constructor(private game: Game) {
    (game as any).clubFrontShift = this;
    this.group.name = 'club-front-shift';
    game.gfx.scene.add(this.group);
    this.buildFront();
    this.ring = inst.add('ring', { x: FX, y: 0.06, z: CZ + 6, scale: 2, color: 0xff4fd8, owner: this.group, visible: false });
    this.marker = inst.add('beam', { x: FX, y: 0, z: CZ + 6, sx: 0.3, sy: 4, sz: 0.3, color: 0xff4fd8, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3ec;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endShift(false, 'You went down mid-shift'); });
    this.spawnValet();
    this.spawnQueue(['vip', 'guest', 'off', 'guest'], false);
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'club-front', name: 'CLUB FRONT', glyph: 'C', bg: '#8e1f6e',
        rows: () => [
          { t: 'Club Front Shift', s: this.active ? `Queue ${this.patrons.length} left - ${Math.ceil(this.timeLeft)}s` : '20:00-02:00, read the queue, finish pays gig', c: '#ff4fd8' },
          { t: 'Start a front shift', s: this.active ? 'Shift live' : `Finish pays ${PAY.gig} dollars`, act: () => this.startShift() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const wallZ0 = CZ - 7, wallZ1 = CZ + 9;
    // facade wall along x=FX (west face), door + glass window cut by segments
    // wall with gaps for the glass window (CZ-5.2..CZ+0.2) and the door (CZ+1.45..CZ+2.55)
    part(parts, new THREE.BoxGeometry(0.3, 3.2, 1.8), 0x5e2f2f, FX, 1.6, CZ - 6.1);
    part(parts, new THREE.BoxGeometry(0.3, 3.2, 1.7), 0x5e2f2f, FX, 1.6, CZ + 1.05);
    part(parts, new THREE.BoxGeometry(0.3, 3.2, 6.5), 0x5e2f2f, FX, 1.6, CZ + 5.8);
    part(parts, new THREE.BoxGeometry(0.3, 3.2, 1.6), 0x5e2f2f, FX, 1.6, CZ + 2); // door pillar
    part(parts, new THREE.BoxGeometry(0.4, 0.4, wallZ1 - wallZ0 + 0.6), 0xc9a24a, FX, 3.25, (wallZ0 + wallZ1) / 2); // brass trim beam
    part(parts, new THREE.BoxGeometry(0.9, 0.25, wallZ1 - wallZ0 + 1.4), 0x7a5a2a, FX, 3.6, (wallZ0 + wallZ1) / 2); // brass canopy
    part(parts, new THREE.BoxGeometry(0.15, 2.5, 1.1), 0x241a12, FX + 0.15, 1.25, CZ + 2); // door leaf
    part(parts, new THREE.SphereGeometry(0.09, 8, 6), 0xc9a24a, FX + 0.35, 1.25, CZ + 2.4);
    // DJ booth inside, behind the glass (x < FX)
    part(parts, new THREE.BoxGeometry(3.2, 1.1, 2.4), 0x241c18, FX - 3.4, 0.55, CZ - 2.5);
    part(parts, new THREE.BoxGeometry(1.1, 0.35, 1.5), 0x4a9aa8, FX - 3.4, 1.3, CZ - 2.5); // console glow
    part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.1, 14).rotateX(Math.PI / 2), 0xd8d8d8, FX - 4, 1.45, CZ - 3);
    part(parts, new THREE.CylinderGeometry(0.32, 0.32, 0.1, 14).rotateX(Math.PI / 2), 0xd8d8d8, FX - 2.8, 1.45, CZ - 3);
    part(parts, new THREE.BoxGeometry(0.9, 1.8, 0.9), 0x111111, FX - 5.4, 0.9, CZ - 4.2); // speaker stacks
    part(parts, new THREE.BoxGeometry(0.9, 1.8, 0.9), 0x111111, FX - 5.4, 0.9, CZ - 1.2);
    part(parts, new THREE.BoxGeometry(0.15, 0.15, 0.15), 0xc9a24a, FX - 5.4, 1.6, CZ - 4.2);
    part(parts, new THREE.BoxGeometry(0.15, 0.15, 0.15), 0xc9a24a, FX - 5.4, 1.6, CZ - 1.2);
    // velvet rope: posts east of the queue + sagging ropes between them
    for (let i = 0; i < 5; i++) {
      const z = CZ + 4.5 + i * 4.5;
      part(parts, new THREE.CylinderGeometry(0.06, 0.08, 0.95, 8), 0x8a6a3a, FX + 1.3, 0.48, z);
      part(parts, new THREE.SphereGeometry(0.11, 8, 6), 0xc9a24a, FX + 1.3, 1.02, z);
      if (i < 4) part(parts, new THREE.BoxGeometry(0.05, 0.05, 4.4), 0x7a1f2b, FX + 1.3, 0.82, z + 2.25);
    }
    // planters + steps
    part(parts, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0x2e6b4a, FX + 1, 0.25, wallZ0 - 1);
    part(parts, new THREE.BoxGeometry(1.1, 0.5, 1.1), 0x2e6b4a, FX + 1, 0.25, wallZ1 + 1);
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.7 }));
      mesh.name = 'club-front'; mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // glass window over the DJ booth (separate: transparent, never merged)
    const glass = new THREE.Mesh(new THREE.PlaneGeometry(5.4, 2.6), this.glassMat);
    glass.position.set(FX + 0.16, 1.6, CZ - 2.5); glass.rotation.y = Math.PI / 2; glass.castShadow = false;
    this.group.add(glass);
    // pulsing club sign on the facade
    const sign = new THREE.Mesh(new THREE.BoxGeometry(0.12, 1.3, 6.4), this.signMat);
    sign.position.set(FX + 0.22, 2.3, CZ - 1); sign.castShadow = false;
    this.group.add(sign);
    props.add(this.group, 'neon', { x: FX + 0.3, y: 4.3, z: CZ - 1, rotY: Math.PI / 2, text: 'HAVOC CLUB', color: 0xcc5fa8 });
    props.add(this.group, 'sign', { x: FX + 0.3, y: 0, z: CZ - 2, rotY: Math.PI / 2, text: 'CLUB\nFRONT', color: 0xcc5fa8 });
    props.add(this.group, 'lamp', { x: FX + 1.5, z: CZ - 8 });
    props.add(this.group, 'lamp', { x: FX + 1.5, z: CZ + 2 });
    props.add(this.group, 'barrier', { x: FX + 1.5, z: CZ - 12, rotY: Math.PI / 2, color: 0x9a8a6a });
  }

  private spawnValet(pos: { x: number; z: number } = VALET_BAY) {
    if (this.valet && !this.valet.destroyed && this.game.player?.vehicle !== this.valet) {
      try { this.game.removeVehicle(this.valet); } catch { /* gone */ }
    }
    this.valet = null;
    const kind = 'sports' in VEHICLE_SPECS ? 'sports' : 'sedan';
    try {
      this.valet = this.game.spawnVehicle(kind, new THREE.Vector3(pos.x, 0.9, pos.z), Math.PI, 0x1a1a22);
      this.valet.input.handbrake = true;
      this.valet.doorsOpen = true;
      this.valet.hazards = true;
    } catch { this.valet = null; }
  }

  private makePatron(kind: Kind, i: number): Patron {
    const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
    try {
      const lookKind = kind === 'vip' ? 'business' : kind === 'rowdy' || kind === 'off' ? 'gang' : 'casual';
      m.applyLook(randomLook(lookKind, i % 2 === 1, () => 0.15 + i * 0.11));
    } catch { /* default look */ }
    const s = slot(i);
    m.object.position.set(s.x, 0, s.z);
    m.object.rotation.y = Math.PI; // face the door (-z)
    m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
    this.group.add(m.object);
    return { model: m, kind, calmed: false, patience: kind === 'rowdy' ? ROWDY_PATIENCE : PATIENCE, tx: s.x, tz: s.z };
  }

  private spawnQueue(kinds: Kind[], live: boolean) {
    for (const p of this.patrons) this.group.remove(p.model.object);
    this.patrons = kinds.map((k, i) => this.makePatron(k, i));
    if (live) this.retarget();
  }

  private retarget() {
    for (let i = 0; i < this.patrons.length; i++) { const s = slot(i); this.patrons[i].tx = s.x; this.patrons[i].tz = s.z; }
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 2; }

  private startShift() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - CX, p.z - CZ) > 7) { this.game.hud.toast('CLUB FRONT', 'Go to the club front first'); return; }
    if (!this.openHours()) { this.game.hud.toast('CLUB CLOSED', 'Open 20:00-02:00'); return; }
    const kinds: Kind[] = ['vip', 'guest', 'rowdy', 'off'];
    for (let i = kinds.length - 1; i > 0; i--) { const j = (Math.random() * (i + 1)) | 0; [kinds[i], kinds[j]] = [kinds[j], kinds[i]]; }
    this.spawnValet(VALET_LANE);
    this.spawnQueue(kinds, true);
    this.checked = 0; this.good = 0; this.timeLeft = SHIFT_SECONDS; this.active = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'club-front-shift', text: 'Read the queue - wave in VIPs and guests, calm the rowdy one' });
    this.game.hud.toast('FRONT SHIFT', `Read the rings - gold VIP, pink guest, red off-list - finish pays ${PAY.gig} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private ringAt(p: Patron) {
    const o = p.model.object;
    this.blip.x = o.position.x; this.blip.z = o.position.z;
    this.blip.color = p.kind === 'vip' ? '#ffd23f' : p.kind === 'off' || p.kind === 'rowdy' ? '#ff4444' : '#ff4fd8';
    this.blip.size = 10;
    this.ring.set(o.position.x, 0.06, o.position.z, 2.4); this.ring.setColor(ringColor(p.kind)); this.ring.setVisible(true);
    this.marker.setTRS(o.position.x, 0, o.position.z, 0.3, 4, 0.3); this.marker.setColor(ringColor(p.kind)); this.marker.setVisible(true);
  }

  private setSign(mood: 'green' | 'red') {
    this.signMood = mood; this.signT = 3;
    this.signMat.emissive.setHex(mood === 'green' ? 0x3cdc5a : 0xff4444);
  }

  private waveIn(p: Patron) {
    const i = this.patrons.indexOf(p); if (i < 0 || !this.active) return;
    this.patrons.splice(i, 1);
    this.group.remove(p.model.object);
    this.checked++;
    if (p.kind === 'off' && !p.calmed) {
      // wrong guest: music dies for 10 s, no pay, sign flashes red
      this.setSign('red');
      this.musicOutUntil = this.game.time + 10;
      const m = (this.game as any).music as MusicBus | undefined;
      if (m?.available && m.station) { this.savedStation = m.station; try { m.stop(0.5); } catch { /* optional */ } }
      this.game.hud.toast('OFF-LIST!', 'Wrong guest - the music is dead for 10 seconds');
      try { (this.game as any).audio?.play('/assets/audio/kenney-impact-sounds/click_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    } else {
      const vip = p.kind === 'vip';
      const pay = vip ? PAY.petty * 2 : PAY.petty;
      const tip = vip ? PAY.petty : 20;
      this.good++;
      this.game.bus.emit('cash', { amount: pay, reason: 'club front: guest waved in' });
      this.game.bus.emit('cash', { amount: tip, reason: 'club front: valet tip' });
      this.setSign('green');
      this.game.hud.toast(`${kindName(p.kind)} IN`, `+${pay} dollars plus ${tip} dollar valet tip`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    }
    this.retarget();
    if (this.patrons.length === 0) this.finishShift();
  }

  private calm(p: Patron) {
    if (!p.calmed) { p.calmed = true; p.patience = PATIENCE; this.game.hud.toast('ROWDY CALMED', 'Bottle down - now wave them in'); }
  }

  private leaveUnpaid(p: Patron, why: string) {
    const i = this.patrons.indexOf(p); if (i < 0) return;
    this.patrons.splice(i, 1);
    this.group.remove(p.model.object);
    this.game.hud.toast('GUEST LEFT UNPAID', why);
    this.retarget();
    if (this.patrons.length === 0) this.finishShift();
  }

  private finishShift() {
    if (!this.active) return;
    if (this.good >= 3) {
      this.shifts++;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'club front shift complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'club-front-shift', text: `${this.good} good waves - +${PAY.gig} dollars` });
      this.game.hud.toast('FRONT BANKED!', `${this.good} good waves - +${PAY.gig} dollars and one day of front income`);
      this.creditFrontIncome();
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'club-front-shift', text: `${this.good}/4 good waves` });
      this.game.hud.toast('SHIFT OVER', `${this.good}/4 good waves - no gig payout`);
    }
    this.endShift(true);
  }

  private endShift(_ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    try { this.ring.setVisible(false); this.marker.setVisible(false); } catch { /* gone */ }
    for (const p of this.patrons) this.group.remove(p.model.object);
    this.patrons = [];
    this.setHud('');
    if (!_ok && why) { this.game.bus.emit('mission', { kind: 'fail', id: 'club-front-shift', text: why }); this.game.hud.toast('SHIFT OVER', why); }
    this.spawnValet(VALET_BAY);
    this.spawnQueue(['vip', 'guest', 'off', 'guest'], false);
  }

  private creditFrontIncome() {
    this.frontDays++;
    try {
      const biz = (this.game as any).businesses as any;
      if (biz) {
        if (typeof biz.addIncome === 'function') { biz.addIncome('club', CLUB_INCOME); return; }
        if (typeof biz.creditFront === 'function') { biz.creditFront('club', CLUB_INCOME); return; }
        const owned = biz.owned as Map<string, { stash: number }> | undefined;
        if (owned instanceof Map && owned.has('club')) {
          const st = owned.get('club')!;
          st.stash = Math.min(CLUB_INCOME * STASH_DAYS, (st.stash || 0) + CLUB_INCOME);
          if (typeof biz.save === 'function') biz.save();
          this.game.hud.toast('FRONT INCOME', `+${CLUB_INCOME} dollars added to the club stash`);
          return;
        }
      }
    } catch { /* businesses optional */ }
    this.game.hud.toast('FRONT INCOME', `+${CLUB_INCOME} dollars a day banked for the front (buy the club to stash it)`);
  }

  /** 1 Hz: sign pulse, music restore, idle ring breath. */
  private tick() {
    if (this.signT > 0) {
      this.signT--;
      this.pulse = !this.pulse;
      this.signMat.emissiveIntensity = this.pulse ? 1.5 : 0.3;
      if (this.signT === 0) { this.signMood = 'pink'; this.signMat.emissive.setHex(0xcc5fa8); this.signMat.emissiveIntensity = 0.5; }
    } else if (this.openHours()) {
      this.signMat.emissiveIntensity = 0.5;
    }
    if (this.musicOutUntil && this.game.time >= this.musicOutUntil && this.savedStation) {
      const m = (this.game as any).music as MusicBus | undefined;
      const st = this.savedStation; this.savedStation = null; this.musicOutUntil = 0;
      if (m?.available && !m.station) { try { m.play(st, 1.5); } catch { /* optional */ } }
      this.game.hud.toast('MUSIC BACK', 'The DJ is spinning again');
    }
  }

  private stepQueue(dt: number) {
    const cam = this.game.gfx.camera.position;
    for (const p of this.patrons) {
      const o = p.model.object;
      const dx = p.tx - o.position.x, dz = p.tz - o.position.z;
      const dist = Math.hypot(dx, dz);
      if (dist > 0.05) {
        const step = Math.min(dist, 1.7 * dt);
        o.position.x += (dx / dist) * step; o.position.z += (dz / dist) * step;
        o.rotation.y = Math.atan2(dx, dz);
        if (Math.hypot(cam.x - o.position.x, cam.z - o.position.z) < 120) {
          try { p.model.locomote(1.7); p.model.update(dt); } catch { /* not ready */ }
        }
      } else if (Math.hypot(cam.x - o.position.x, cam.z - o.position.z) < 120) {
        try { if (p.model.current !== 'idle') p.model.play('idle', 0.15); p.model.update(dt); } catch { /* not ready */ }
      }
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    this.tickAcc += dt;
    if (this.tickAcc >= 1) { this.tickAcc = 0; this.tick(); }
    const p = this.game.player.position;

    if (!this.active) {
      const head = this.patrons[0];
      if (head && camNear) { this.ringAt(head); this.ring.set(head.model.object.position.x, 0.06, head.model.object.position.z, 2.4 + Math.sin(this.game.time * 3) * 0.3); }
      if (this.openHours() && camNear) { this.blip.x = FX; this.blip.z = CZ + 6; this.blip.color = '#ff4fd8'; this.blip.size = 8; this.game.frameBlips.push(this.blip); }
      if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 49) {
        (this.game as any).interact?.offer({
          id: 'club-front-shift-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: this.openHours() ? `Start front shift - read the queue, finish pays ${PAY.gig} dollars` : `Club closed - open 20:00-02:00`,
          act: () => this.startShift(),
        });
      }
      this.setHud('');
      if (camNear) this.stepQueue(dt);
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endShift(false, 'Out of time - the queue drifted away'); return; }
    for (let i = this.patrons.length - 1; i >= 0; i--) {
      const pt = this.patrons[i];
      pt.patience -= dt;
      if (pt.patience <= 0) { this.leaveUnpaid(pt, pt.kind === 'rowdy' && !pt.calmed ? 'Rowdy guest stormed out uncalmed' : 'Waited too long'); if (!this.active) return; }
    }
    if (!this.patrons.length) return;
    const head = this.patrons[0];
    if (head) { this.ringAt(head); }
    this.game.frameBlips.push(this.blip);
    if (camNear) this.stepQueue(dt);
    if (!this.game.dead && !this.game.player.vehicle) {
      for (const pt of this.patrons) {
        const o = pt.model.object;
        if ((p.x - o.position.x) ** 2 + (p.z - o.position.z) ** 2 >= 12.25) continue;
        const label = pt.kind === 'rowdy' && !pt.calmed
          ? `Calm the rowdy guest - hold to work - ${Math.ceil(pt.patience)}s or they leave unpaid`
          : pt.kind === 'off' && !pt.calmed
            ? `Wave in off-list guest (red ring) - risky, +0 dollars`
            : `Wave in ${kindName(pt.kind)}${pt.kind === 'vip' ? ' - VIP, pays double plus tip' : ''} - +${pt.kind === 'vip' ? PAY.petty * 2 : PAY.petty} dollars`;
        (this.game as any).interact?.offer({
          id: `club-front-${pt.kind}-${Math.round(o.position.z)}`, x: o.position.x, y: 1.2, z: o.position.z, r: 3.5,
          priority: pt.kind === 'rowdy' && !pt.calmed ? 8 : 6, hold: pt.kind === 'rowdy' && !pt.calmed ? 1 : 0.5,
          label,
          act: () => { if (pt.kind === 'rowdy' && !pt.calmed) this.calm(pt); else this.waveIn(pt); },
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`QUEUE ${this.patrons.map((q) => kindName(q.kind)).join(' ')} - ${this.good} GOOD - ${mins}:${String(secs).padStart(2, '0')} LEFT`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, checked: this.checked, good: this.good, queued: this.patrons.length,
      queue: this.patrons.map((q) => q.kind), timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), shifts: this.shifts,
      frontDays: this.frontDays, open: this.openHours(), sign: this.signMood, musicOut: this.musicOutUntil > this.game.time,
      x: CX, z: CZ,
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.marker.remove(); } catch { /* already gone */ }
    for (const p of this.patrons) { try { this.group.remove(p.model.object); } catch { /* gone */ } }
    this.patrons = [];
    if (this.valet && !this.valet.destroyed && this.game.player.vehicle !== this.valet) { try { this.game.removeVehicle(this.valet); } catch { /* gone */ } }
    this.valet = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.signMat.dispose();
    this.glassMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).clubFrontShift;
  }
}
