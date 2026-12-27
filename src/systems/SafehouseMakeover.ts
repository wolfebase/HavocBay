/**
 * S817 [E2] - Safehouse Makeover: paint, plants, lights, door.
 * At the safehouse (Properties.respawnPoint, fallback -41,-41, 08:00-22:00) a
 * hold-free offer opens a 3-minute makeover: 4 blipped rooms in order, hold to
 * work 1 s to redecorate each for PAY.petty (showpiece rooms pay double).
 * A fussy tenant (35% per room) objects - hold to negotiate or lose the room.
 * Finishing all 4 pays PAY.job and saves the scheme via Profile under
 * player.safehouse. CreatorMirror is consulted with ?. for the player look.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS } from '../entities/CharacterModel';

const FALLBACK = { x: -41, z: -41 };
const NEAR = 300;
const SESSION = 180;
const COUNT = 4;
const RETRY_SECONDS = 15;
const OPEN_HOUR = 8;
const CLOSE_HOUR = 22;

const ROOMS = ['WALLS', 'PLANTS', 'LIGHTS', 'DOOR'] as const;
const OFFSET: [number, number][] = [[0, -3], [-3, 0], [3, 0], [0, 3]];
const SCHEMES: { name: string; wall: number; plant: number; light: number; door: number }[] = [
  { name: 'Harbour Gold', wall: 0xd9b24a, plant: 0x3a7a4a, light: 0xffd98a, door: 0x8a2f2f },
  { name: 'Neon Teal', wall: 0x2a6f7a, plant: 0x4a9a6a, light: 0x7ae8ff, door: 0x1b2a4a },
  { name: 'Sunset Brick', wall: 0xb85a3a, plant: 0x7a9a3a, light: 0xff9a5a, door: 0x4a2a1a },
  { name: 'Midnight Plum', wall: 0x4a3a6a, plant: 0x6a4a8a, light: 0xd9a8ff, door: 0x232d42 },
  { name: 'Fresh Lime', wall: 0x9ac46a, plant: 0x2e6b4a, light: 0xffffff, door: 0xcfd2d6 },
  { name: 'Crimson Velvet', wall: 0x8a2f2f, plant: 0x3a7a4a, light: 0xff6a6a, door: 0x2a1a1a },
];
const PLANT_NAMES = ['Fern', 'Palm', 'Cactus', 'Orchid', 'Bonsai'];
const DOOR_NAMES = ['Oak', 'Steel', 'Glass', 'Painted', 'Ornate'];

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

export class SafehouseMakeover implements System {
  static anchor = { x: FALLBACK.x, z: FALLBACK.z, r: 60 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private orb!: InstHandle;
  private blip: Blip = { x: FALLBACK.x, z: FALLBACK.z, color: '#7ae8ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private index = 0;
  private timeLeft = 0;
  private doneCount = 0;
  private sessions = 0;
  private spot = { ...FALLBACK };
  private spotAcc = 0;
  private dressing: THREE.Group | null = null;
  private wallMat = mats.unique({ color: 0xd9b24a, roughness: 0.85 });
  private plantMat = mats.unique({ color: 0x3a7a4a, roughness: 0.9 });
  private lampMat = mats.unique({ color: 0x2a2118, emissive: 0xffd98a, emissiveIntensity: 0.9, roughness: 0.4 });
  private doorMat = mats.unique({ color: 0x8a2f2f, roughness: 0.7 });
  private picks = [0, 0, 0, 0];
  private showpiece = false;
  private pending: number | null = null;
  private fussy = false;
  private retryLeft = 0;
  private anyFussy = false;
  private anyShowpiece = false;
  private tenant: CharacterModel | null = null;
  private savedScheme = '';

  constructor(private game: Game) {
    (game as any).safehouseMakeover = this;
    this.group.name = 'safehouse-makeover';
    game.gfx.scene.add(this.group);
    this.loadSaved();
    this.ring = inst.add('ring', { x: this.spot.x, y: 0.06, z: this.spot.z, scale: 2.4, color: 0x7ae8ff, owner: this.group, visible: false });
    this.orb = inst.add('orb', { x: this.spot.x, y: 2.4, z: this.spot.z, scale: 0.18, color: 0x7ae8ff, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#c9f2ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('tc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.endSession(false, 'You went down mid-makeover'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'makeover', name: 'SAFEHOUSE MAKEOVER', glyph: 'H', bg: '#2a6f7a',
        rows: () => [
          { t: 'Safehouse Makeover', s: this.active ? `Room ${this.index + 1}/${COUNT} - ${Math.ceil(this.timeLeft)}s left` : `4 rooms - finish pays ${PAY.job} dollars`, c: '#7ae8ff' },
          { t: 'Start makeover', s: this.active ? 'Makeover live' : 'Hold to redecorate each room', act: () => this.startSession() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private profile() {
    return (this.game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T; set?: (ns: string, k: string, v: unknown) => boolean } | undefined;
  }

  private loadSaved() {
    try {
      const s = this.profile()?.get?.('player', 'safehouse', null) as { picks?: unknown; scheme?: unknown; sessions?: unknown } | null;
      if (Array.isArray(s?.picks)) for (let i = 0; i < COUNT; i++) if (typeof s.picks[i] === 'number' && Number.isFinite(s.picks[i])) this.picks[i] = Math.floor(s.picks[i] as number);
      if (typeof s?.scheme === 'string') this.savedScheme = s.scheme;
      if (typeof s?.sessions === 'number') this.sessions = Math.max(0, Math.floor(s.sessions));
    } catch { /* profile optional */ }
    this.applyScheme();
  }

  private applyScheme() {
    const s = SCHEMES[this.picks[0] % SCHEMES.length];
    this.wallMat.color.setHex(s.wall);
    this.plantMat.color.setHex(s.plant);
    this.lampMat.emissive.setHex(s.light);
    this.doorMat.color.setHex(s.door);
    this.savedScheme = s.name;
  }

  private refreshSpot() {
    try {
      const rp = (this.game as any).properties?.respawnPoint?.() as THREE.Vector3 | null | undefined;
      if (rp && (Math.abs(rp.x - this.spot.x) > 0.5 || Math.abs(rp.z - this.spot.z) > 0.5)) {
        this.spot = { x: rp.x, z: rp.z };
        this.dressing = null;
      }
    } catch { /* properties optional: keep fallback */ }
  }

  private buildDress() {
    if (this.dressing) {
      this.group.remove(this.dressing);
      this.dressing.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
      this.dressing = null;
    }
    const g = new THREE.Group();
    const { x: mx, z: mz } = this.spot;
    const parts: THREE.BufferGeometry[] = [];
    part(parts, new THREE.BoxGeometry(3, 2.6, 0.18), 0x6a5a4a, mx, 1.3, mz - 3.2);
    part(parts, new THREE.BoxGeometry(0.5, 0.5, 0.5), 0x8a6a3a, mx - 3.4, 0.25, mz);
    part(parts, new THREE.BoxGeometry(2.4, 0.12, 0.9), 0x6a4a2a, mx + 3.4, 0.9, mz);
    part(parts, new THREE.BoxGeometry(0.9, 1.9, 0.14), 0x4a3a2a, mx, 0.95, mz + 3.2);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      g.add(mesh);
    }
    const wall = new THREE.Mesh(new THREE.PlaneGeometry(2.6, 2.2), this.wallMat);
    wall.position.set(mx, 1.3, mz - 3.1); wall.castShadow = false; g.add(wall);
    const pot = new THREE.Mesh(new THREE.CylinderGeometry(0.32, 0.24, 0.5, 10), mats.std({ color: 0xb85a3a, roughness: 0.8 }));
    pot.position.set(mx - 3.4, 0.55, mz); pot.castShadow = false; g.add(pot);
    const foliage = new THREE.Mesh(new THREE.SphereGeometry(0.55, 12, 10), this.plantMat);
    foliage.position.set(mx - 3.4, 1.15, mz); foliage.castShadow = false; g.add(foliage);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.8, 8), mats.std({ color: 0x333333, roughness: 0.5, metalness: 0.6 }));
    pole.position.set(mx + 3.4, 0.9, mz); pole.castShadow = false; g.add(pole);
    const lamp = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 10), this.lampMat);
    lamp.position.set(mx + 3.4, 1.9, mz); lamp.castShadow = false; g.add(lamp);
    const door = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.8, 0.1), this.doorMat);
    door.position.set(mx, 0.9, mz + 3.2); door.castShadow = false; g.add(door);
    this.group.add(g);
    this.dressing = g;
  }

  private roomPos(i: number) {
    const [dx, dz] = OFFSET[i % COUNT];
    return { x: this.spot.x + dx, z: this.spot.z + dz };
  }

  private startSession() {
    if (this.disposed || this.active || this.game.dead || this.game.player.vehicle || !this.game.started) return;
    const h = this.game.gfx.timeOfDay;
    if (h < OPEN_HOUR || h >= CLOSE_HOUR) { this.game.hud.toast('MAKEOVER CLOSED', `Open ${OPEN_HOUR}:00-${CLOSE_HOUR}:00 - come back in daylight`); return; }
    const p = this.game.player.position;
    if (Math.hypot(p.x - this.spot.x, p.z - this.spot.z) > 6) { this.game.hud.toast('SAFEHOUSE MAKEOVER', 'Stand at the safehouse first'); return; }
    const mirror = this.game.feature<{ debug?: () => { body?: string } }>('CreatorMirror');
    const look = mirror?.debug?.();
    this.active = true; this.index = 0; this.doneCount = 0; this.timeLeft = SESSION;
    this.anyFussy = false; this.anyShowpiece = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'safehouse-makeover', text: `Redecorate 4 rooms${look?.body ? ` - ${look.body} look` : ''}` });
    this.game.hud.toast('MAKEOVER SESSION', `4 rooms in 3 minutes - finish pays ${PAY.job} dollars`);
    this.showRoom();
  }

  private showRoom() {
    this.pending = null; this.fussy = false;
    this.showpiece = Math.random() < 0.2 || (this.index === COUNT - 1 && !this.anyShowpiece);
    if (this.showpiece) this.anyShowpiece = true;
    const pos = this.roomPos(this.index);
    this.blip.x = pos.x; this.blip.z = pos.z;
    this.blip.color = this.showpiece ? '#ffd23f' : '#7ae8ff'; this.blip.size = 10;
    this.ring.set(pos.x, 0.06, pos.z, 2.2); this.ring.setColor(this.showpiece ? 0xffd23f : 0x7ae8ff); this.ring.setVisible(true);
    this.orb.set(this.spot.x, 2.6, this.spot.z, 0.18); this.orb.setColor(this.showpiece ? 0xffd23f : 0x7ae8ff); this.orb.setVisible(true);
  }

  private attempt() {
    if (!this.active || this.fussy) return;
    const pickCount = this.index === 1 ? PLANT_NAMES.length : this.index === 3 ? DOOR_NAMES.length : SCHEMES.length;
    this.pending = (this.picks[this.index] + 1) % pickCount;
    const grumpy = Math.random() < 0.35 || (this.index === COUNT - 1 && !this.anyFussy);
    if (grumpy) {
      this.anyFussy = true; this.fussy = true; this.retryLeft = RETRY_SECONDS;
      this.spawnTenant();
      this.game.hud.toast('FUSSY TENANT', `${ROOMS[this.index]} rejected - hold to negotiate, or lose the room`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
      return;
    }
    this.commit(this.pending);
  }

  private negotiate() {
    if (!this.active || !this.fussy || this.pending === null) return;
    this.commit(this.pending);
  }

  private commit(choice: number) {
    this.picks[this.index] = choice;
    this.applyScheme();
    this.doneCount++;
    const pay = this.showpiece ? PAY.petty * 2 : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: `makeover: ${ROOMS[this.index].toLowerCase()}` });
    const label = this.index === 1 ? PLANT_NAMES[choice % PLANT_NAMES.length] : this.index === 3 ? DOOR_NAMES[choice % DOOR_NAMES.length] : SCHEMES[choice % SCHEMES.length].name;
    this.game.hud.toast(this.showpiece ? `SHOWPIECE - DOUBLE PAY - ${this.doneCount}/${COUNT}` : `ROOM DONE - ${this.doneCount}/${COUNT}`, `${ROOMS[this.index]}: ${label} - +${pay} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.fussy = false; this.pending = null; this.clearTenant();
    this.advance();
  }

  private loseRoom() {
    this.game.hud.toast('ROOM LOST', `The tenant kept ${ROOMS[this.index]} - moving on`);
    this.fussy = false; this.pending = null; this.clearTenant();
    this.advance();
  }

  private advance() {
    this.index++;
    if (this.index >= COUNT) { this.finishSession(); return; }
    this.showRoom();
  }

  private spawnTenant() {
    if (this.tenant) return;
    try {
      const m = new CharacterModel(MODELS.man);
      const pos = this.roomPos(this.index);
      m.object.position.set(pos.x + 1.2, 0, pos.z);
      m.object.rotation.y = -Math.PI / 2;
      m.whenReady.then(() => { try { m.play('idle', 0); } catch { /* clip optional */ } }).catch(() => {});
      this.group.add(m.object);
      this.tenant = m;
    } catch { /* tenant optional */ }
  }

  private clearTenant() {
    if (!this.tenant) return;
    try { this.group.remove(this.tenant.object); } catch { /* gone */ }
    this.tenant = null;
  }

  private finishSession() {
    const mirror = this.game.feature<{ debug?: () => { body?: string } }>('CreatorMirror');
    const saved = {
      picks: [...this.picks], scheme: this.savedScheme, done: this.doneCount,
      rooms: ROOMS.join(','), body: mirror?.debug?.().body ?? 'man', sessions: this.sessions + 1,
    };
    try { this.profile()?.set?.('player', 'safehouse', saved); } catch { /* profile optional */ }
    this.sessions++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'makeover session complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'safehouse-makeover', text: `${this.doneCount}/${COUNT} rooms - scheme saved: ${this.savedScheme}` });
    this.game.hud.toast('MAKEOVER SAVED', `${this.doneCount}/${COUNT} rooms - +${PAY.job} dollars - ${this.savedScheme} locked in`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_002.ogg', { volume: 0.5 }); } catch { /* optional */ }
    this.endSession(true);
  }

  private endSession(ok = false, why = '') {
    if (!this.active) return;
    this.active = false;
    this.ring.setVisible(false); this.orb.setVisible(false);
    this.clearTenant();
    this.setHud('');
    if (!ok && why) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'safehouse-makeover', text: why });
      this.game.hud.toast('MAKEOVER OVER', why);
    }
  }

  private isOpen(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_HOUR && h < CLOSE_HOUR;
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const camNear = Math.hypot(cam.x - this.spot.x, cam.z - this.spot.z) < NEAR;
    this.group.visible = camNear || this.active;
    if (!camNear && !this.active) return;
    if (!this.active) {
      this.spotAcc += dt;
      if (this.spotAcc >= 1) { this.spotAcc = 0; this.refreshSpot(); }
      if (!this.dressing) this.buildDress();
      this.lampMat.emissiveIntensity = 0.7 + Math.sin(this.game.time * 2.4) * 0.3;
      if (camNear) {
        this.ring.set(this.spot.x, 0.06, this.spot.z, 2.4 + Math.sin(this.game.time * 3) * 0.3);
        this.ring.setColor(0x7ae8ff); this.ring.setVisible(true);
        this.blip.x = this.spot.x; this.blip.z = this.spot.z; this.blip.color = '#7ae8ff'; this.blip.size = 8;
        this.game.frameBlips.push(this.blip);
        this.setHud(this.isOpen()
          ? `SAFEHOUSE MAKEOVER - 4 rooms, each ${PAY.petty} dollars (showpiece double), finish ${PAY.job} dollars - sessions ${this.sessions}${this.savedScheme ? ` - scheme: ${this.savedScheme}` : ''}`
          : `SAFEHOUSE MAKEOVER - closed ${OPEN_HOUR}:00-${CLOSE_HOUR}:00 - daylight only`);
      }
      const p = this.game.player.position;
      if (this.isOpen() && !this.game.dead && !this.game.player.vehicle && (p.x - this.spot.x) ** 2 + (p.z - this.spot.z) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'safehouse-makeover-start', x: this.spot.x, y: 1, z: this.spot.z, r: 4, priority: 4,
          label: `Makeover session - 4 rooms, finish pays ${PAY.job} dollars`,
          act: () => this.startSession(),
        });
      }
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endSession(false, 'Out of time - the paint dried'); return; }
    if (this.game.dead || this.game.player.vehicle) { this.endSession(false, 'Makeover interrupted'); return; }
    if (this.fussy) {
      this.retryLeft -= dt;
      if (this.retryLeft <= 0) { this.loseRoom(); if (!this.active) return; }
    }
    const pos = this.roomPos(this.index);
    this.game.frameBlips.push(this.blip);
    this.ring.set(pos.x, 0.06, pos.z, 2.2 + Math.sin(this.game.time * 5) * 0.25);
    const p = this.game.player.position;
    if (!this.game.dead && !this.game.player.vehicle && (p.x - pos.x) ** 2 + (p.z - pos.z) ** 2 < 12.25) {
      if (this.fussy) {
        (this.game as any).interact?.offer({
          id: 'safehouse-makeover-negotiate', x: pos.x, y: 1.2, z: pos.z, r: 3.5, priority: 7, hold: 1,
          label: `Fussy tenant - negotiate ${ROOMS[this.index]} - hold to work - ${Math.ceil(this.retryLeft)}s or lose the room`,
          act: () => this.negotiate(),
        });
      } else {
        (this.game as any).interact?.offer({
          id: `safehouse-makeover-room-${this.index}`, x: pos.x, y: 1.2, z: pos.z, r: 3.5, priority: 6, hold: 1,
          label: `Redecorate ${ROOMS[this.index]} ${this.index + 1}/${COUNT} - hold to work - +${this.showpiece ? PAY.petty * 2 : PAY.petty} dollars${this.showpiece ? ' (showpiece)' : ''}`,
          act: () => this.attempt(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(this.fussy
      ? `FUSSY TENANT - ${ROOMS[this.index]} REJECTED - NEGOTIATE IN ${Math.ceil(this.retryLeft)}s - ${mins}:${String(secs).padStart(2, '0')} left`
      : `REDECORATE ${ROOMS[this.index]} ${this.index + 1}/${COUNT} - ${this.doneCount} done${this.showpiece ? ' - SHOWPIECE: DOUBLE PAY' : ''} - ${mins}:${String(secs).padStart(2, '0')} left - ${Math.round(Math.hypot(p.x - pos.x, p.z - pos.z))}m to the room`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, room: this.index, done: this.doneCount,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), fussy: this.fussy,
      showpiece: this.showpiece, sessions: this.sessions, scheme: this.savedScheme,
      spot: { x: this.spot.x, z: this.spot.z }, open: this.isOpen(),
    };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    try { this.ring.remove(); this.orb.remove(); } catch { /* already gone */ }
    this.clearTenant();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.wallMat.dispose(); this.plantMat.dispose(); this.lampMat.dispose(); this.doorMat.dispose();
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).safehouseMakeover;
  }
}
