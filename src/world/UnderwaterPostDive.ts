/**
 * S723 - Underwater Post Office Dive: letters below the bay.
 * A flooded sorting room at (-104, -433) (the UnderwaterPost office at
 * 320,760 exposes no coordinates, so this uses the brief's fallback and
 * only probes game.feature('UnderwaterPost') / ('UnderwaterMailRoom')
 * with ?. for liveliness). 09:00-17:00 a hold-free offer starts a
 * 4-minute round: 4 lockers in order, hold to work 2 s to sort each
 * (+PAY.petty), all 4 sorted pays PAY.gig. Each locker has a 40% surge:
 * it drifts sideways and must be re-anchored (hold 1 s) within 8 s or
 * that locker is lost. A rolling current drains the 60 s oxygen tank
 * 2.5x until you hold to work 1 s at the entry pad to rest (+14 s).
 * Perf: one merged kit, 4 locker meshes, one ring batch, one blip.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { PAY } from '../systems/Bank';

const CX = -104, CZ = -433;
const FLOOR = -3.5;
const OPEN_FROM = 9, OPEN_TO = 17;
const ROUND_TIME = 240;
const OXYGEN_MAX = 60;
const SORT_TIME = 2;
const ANCHOR_TIME = 1;
const REST_TIME = 1;
const SURGE_CHANCE = 0.4;
const SURGE_WINDOW = 8;
const CAM_FAR = 600;
const NEAR = 260;
const LOCKERS: { x: number; z: number; color: number; name: string }[] = [
  { x: CX - 6, z: CZ - 8, color: 0xc2262c, name: 'Red' },
  { x: CX + 6, z: CZ - 8, color: 0x2e6ac2, name: 'Blue' },
  { x: CX - 6, z: CZ + 8, color: 0x2e9e5b, name: 'Green' },
  { x: CX + 6, z: CZ + 8, color: 0xe8a020, name: 'Gold' },
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class UnderwaterPostDive implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private lockers: THREE.Mesh[] = [];
  private lockerMats: THREE.MeshStandardMaterial[] = [];
  private rings: ReturnType<typeof inst.batch>;
  private entryRing: ReturnType<typeof inst.add>;
  private blip: Blip = { x: CX, z: CZ, color: '#57e6ff', size: 8 };
  private disposed = false;
  private active = false;
  private index = 0;
  private sorted = 0;
  private lost = 0;
  private timeLeft = 0;
  private oxygen = OXYGEN_MAX;
  private surge = false;
  private surgeT = 0;
  private driftX = 0;
  private driftZ = 0;
  private currentOn = false;
  private currentT = 0;
  private restCd = 0;
  private phase = 0;
  private wins = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private _m = new THREE.Matrix4();
  private _c = new THREE.Color();

  constructor(private game: Game) {
    (game as any).underwaterPostDive = this;
    this.group.name = 'underwater-post-dive';
    this.game.gfx.scene.add(this.group);
    this.rings = inst.batch('ring', 4, { owner: this.group, base: new THREE.Matrix4().makeScale(2, 2, 2) });
    this.entryRing = inst.add('ring', { x: CX, y: FLOOR + 0.06, z: CZ, scale: 2.6, color: 0x57e6ff, owner: this.group });
    this.buildKit();
    this.buildLockers();
    this.load();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#bff3ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.endRound(false, 'Wiped out - dive over'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'underwater-post-dive', name: 'POST DIVE', glyph: 'P', bg: '#0b3d52',
        rows: () => [
          { t: 'Underwater Post Dive', s: this.active ? `Locker ${this.index + 1}/4 - oxygen ${Math.ceil(this.oxygen)}s` : `Open 09:00-17:00 at -104, -433 - finish pays ${PAY.gig} dollars`, c: '#57e6ff' },
          { t: 'Wins', s: `${this.wins} full sorts`, c: '#57e6ff' },
          { t: 'Start a dive', s: this.active ? 'Dive live' : `4 lockers, each ${PAY.petty} dollars`, act: () => this.startRound() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean {
    const tod = this.game.gfx.timeOfDay;
    return tod >= OPEN_FROM && tod < OPEN_TO;
  }

  private linked(): boolean {
    // Soft link only: UnderwaterPost / UnderwaterMailRoom have no mail or
    // locker API to reuse, so this dive owns its 4 lockers. ?. keeps it
    // safe when either feature is streamed out on phones.
    try {
      const post = this.game.feature<{ debug?: () => unknown }>('UnderwaterPost');
      const mail = this.game.feature<{ debug?: () => unknown }>('UnderwaterMailRoom');
      return !!(post?.debug || mail?.debug);
    } catch { return false; }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const y = FLOOR;
    parts.push(tint(new THREE.BoxGeometry(20, 0.6, 22).translate(CX, y - 0.3, CZ), 0x6a5a44));
    parts.push(tint(new THREE.BoxGeometry(20.6, 0.15, 22.6).translate(CX, y + 0.05, CZ), 0x9a8468));
    // walls + roof ring
    parts.push(tint(new THREE.BoxGeometry(20, 4.2, 0.5).translate(CX, y + 2.1, CZ - 10.5), 0x2e5a66));
    parts.push(tint(new THREE.BoxGeometry(20, 4.2, 0.5).translate(CX, y + 2.1, CZ + 10.5), 0x2e5a66));
    parts.push(tint(new THREE.BoxGeometry(0.5, 4.2, 22).translate(CX - 9.75, y + 2.1, CZ), 0x2e5a66));
    parts.push(tint(new THREE.BoxGeometry(0.5, 4.2, 22).translate(CX + 9.75, y + 2.1, CZ), 0x2e5a66));
    parts.push(tint(new THREE.BoxGeometry(20, 0.4, 22).translate(CX, y + 4.4, CZ), 0x3a4a58));
    // sorting table + sign
    parts.push(tint(new THREE.BoxGeometry(6, 1.0, 1.4).translate(CX, y + 0.5, CZ), 0x7a5230));
    parts.push(tint(new THREE.BoxGeometry(6.4, 0.12, 1.8).translate(CX, y + 1.05, CZ), 0xb88a50));
    parts.push(tint(new THREE.BoxGeometry(7, 1.1, 0.15).translate(CX, y + 3.3, CZ - 10.2), 0x57e6ff));
    // surface hatch ring + buoy mast, visible from the air
    parts.push(tint(new THREE.TorusGeometry(2.2, 0.14, 6, 24).rotateX(Math.PI / 2).translate(CX, 0.4, CZ), 0x57e6ff));
    parts.push(tint(new THREE.CylinderGeometry(0.14, 0.2, 3, 8).translate(CX + 8, 1.5, CZ - 8), 0xc2262c));
    parts.push(tint(new THREE.SphereGeometry(0.55, 10, 8).translate(CX + 8, 3.2, CZ - 8), 0xffd23e));
    // kelp tufts around the room
    for (let i = 0; i < 10; i++) {
      const a = (i / 10) * Math.PI * 2;
      const kx = CX + Math.cos(a) * 12.5, kz = CZ + Math.sin(a) * 13.5;
      parts.push(tint(new THREE.ConeGeometry(0.3, 2.2, 6).translate(kx, y + 1.1, kz), 0x2e9e5b));
      parts.push(tint(new THREE.ConeGeometry(0.2, 1.6, 6).translate(kx + 0.5, y + 0.8, kz + 0.3), 0xff6a8a));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85, metalness: 0.08 }));
    mesh.name = 'underwater-post-dive-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private buildLockers() {
    for (let i = 0; i < 4; i++) {
      const body = new THREE.BoxGeometry(1.8, 2.4, 1.0);
      const top = new THREE.BoxGeometry(2.0, 0.25, 1.2); top.translate(0, 1.32, 0);
      const door = new THREE.BoxGeometry(1.2, 0.6, 0.1); door.translate(0, 0.3, 0.55);
      const geo = mergeGeometries([tint(body, LOCKERS[i].color), tint(top, 0xffd23e), tint(door, 0xffe9b0)], false);
      if (!geo) continue;
      const mat = mats.unique({ vertexColors: true, roughness: 0.6, metalness: 0.3, emissive: LOCKERS[i].color, emissiveIntensity: 0.15 });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.name = `underwater-post-dive-locker-${i}`;
      mesh.castShadow = false;
      mesh.position.set(LOCKERS[i].x, FLOOR + 1.2, LOCKERS[i].z);
      this.group.add(mesh);
      this.lockers.push(mesh);
      this.lockerMats.push(mat);
    }
    for (let i = 0; i < 4; i++) {
      this._m.makeTranslation(LOCKERS[i].x, FLOOR + 0.06, LOCKERS[i].z);
      this.rings.setMatrixAt(i, this._m);
      this.rings.setColorAt(i, this._c.setHex(0x8a8f96));
    }
    this.rings.visible = false;
  }

  private load() { try { const s = JSON.parse(localStorage.getItem('havocbay-underwater-post-dive') ?? '{}'); this.wins = Number(s.wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem('havocbay-underwater-post-dive', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private sound(path: string) {
    try { (this.game as any).audio?.play(path, { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* audio optional */ }
  }

  private startRound() {
    if (this.active || !this.open() || this.disposed) return;
    if (this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.index = 0; this.sorted = 0; this.lost = 0;
    this.timeLeft = ROUND_TIME; this.oxygen = OXYGEN_MAX;
    this.currentOn = false; this.currentT = 10; this.restCd = 0;
    this.rollLocker();
    this.game.bus.emit('mission', { kind: 'start', id: 'underwater-post-dive', text: `Sort 4 lockers - finish pays ${PAY.gig} dollars` });
    this.game.hud.toast('DIVE STARTED', `4 lockers in order - oxygen ${OXYGEN_MAX}s - ${this.linked() ? 'post office linked' : 'standalone dive'}`);
    this.sound('/assets/audio/kenney-interface-sounds/bong_001.ogg');
  }

  private rollLocker() {
    this.surge = Math.random() < SURGE_CHANCE;
    this.surgeT = SURGE_WINDOW;
    const dir = Math.random() < 0.5 ? -1 : 1;
    this.driftX = this.surge ? dir * (1.6 + Math.random() * 1.4) : 0;
    this.driftZ = this.surge ? (Math.random() - 0.5) * 1.2 : 0;
    if (this.surge) this.game.hud.toast('SURGE!', `${LOCKERS[this.index].name} locker drifting - re-anchor it fast`);
  }

  private lockerPos(i: number): { x: number; z: number } {
    return i === this.index && this.surge
      ? { x: LOCKERS[i].x + this.driftX, z: LOCKERS[i].z + this.driftZ }
      : { x: LOCKERS[i].x, z: LOCKERS[i].z };
  }

  private sortLocker() {
    if (!this.active || this.surge) return;
    this.sorted++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'underwater post dive locker' });
    this.game.hud.toast(`LOCKER ${this.index + 1}/4 SORTED`, `+${PAY.petty} dollars - ${this.sorted} sorted, ${this.lost} lost`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    this.nextLocker();
  }

  private reanchor() {
    if (!this.active || !this.surge) return;
    this.surge = false; this.driftX = 0; this.driftZ = 0;
    this.game.hud.toast('RE-ANCHORED', `${LOCKERS[this.index].name} locker is steady - sort it`);
    this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
  }

  private loseLocker() {
    this.lost++; this.surge = false;
    this.game.hud.toast('LOCKER LOST', `${LOCKERS[this.index].name} locker drifted off - no pay for it`);
    this.nextLocker();
  }

  private nextLocker() {
    this.index++;
    if (this.index >= 4) { this.finishRound(); return; }
    this.rollLocker();
  }

  private rest() {
    if (!this.active || this.restCd > 0) return;
    this.restCd = 8;
    this.oxygen = Math.min(OXYGEN_MAX, this.oxygen + 14);
    this.game.hud.toast('RESTED', `+14s oxygen - ${Math.ceil(this.oxygen)}s in the tank`);
  }

  private finishRound() {
    this.active = false;
    if (this.lost === 0 && this.sorted === 4) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'underwater post dive complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'underwater-post-dive', text: `All 4 lockers sorted - +${PAY.gig} dollars` });
      this.game.hud.toast('DIVE COMPLETE', `All 4 sorted - +${PAY.gig} dollars`);
      this.sound('/assets/audio/kenney-interface-sounds/confirmation_001.ogg');
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'underwater-post-dive', text: `${this.sorted}/4 sorted, ${this.lost} lost` });
      this.game.hud.toast('DIVE OVER', `${this.sorted} sorted, ${this.lost} lost - no gig payout`);
    }
    this.setHud('');
  }

  private endRound(ok: boolean, msg: string) {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'underwater-post-dive', text: msg });
    this.game.hud.toast('DIVE OVER', msg);
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const camDist = Math.hypot(cam.x - CX, cam.z - CZ);
    if (camDist > CAM_FAR && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = camDist < CAM_FAR || this.active;
    const p = this.game.player.position;
    const playerNear = Math.hypot(p.x - CX, p.z - CZ) < NEAR;
    this.phase += dt;
    if (this.restCd > 0) this.restCd -= dt;

    if (!this.active) {
      this.rings.visible = false;
      this.entryRing.setVisible(camDist < CAM_FAR);
      const pulse = 2.6 + Math.sin(this.phase * 3) * 0.3;
      this.entryRing.set(CX, FLOOR + 0.06, CZ, pulse);
      for (let i = 0; i < this.lockerMats.length; i++) this.lockerMats[i].emissiveIntensity = 0.15;
      if (camDist < CAM_FAR) { this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.open() ? '#57e6ff' : '#888888'; this.game.frameBlips.push(this.blip); }
      if (!playerNear) { this.setHud(''); return; }
      if (!this.open()) {
        this.setHud('UNDERWATER POST DIVE - open 09:00-17:00 - the hatch rings at the surface');
        return;
      }
      this.setHud(`UNDERWATER POST DIVE - 4 lockers, each ${PAY.petty} dollars, finish ${PAY.gig} dollars - wins ${this.wins}`);
      if (!this.game.dead && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < 7) {
        (this.game as any).interact?.offer({
          id: 'underwater-post-dive-start', x: CX, y: 1, z: CZ, r: 7, priority: 4,
          label: `Start dive - 4 lockers, finish pays ${PAY.gig} dollars`,
          act: () => this.startRound(),
        });
      }
      return;
    }

    // Active round.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.endRound(false, 'Out of time - the tide took the letters'); return; }
    if (!this.open()) { this.endRound(false, 'The post room closed for the day'); return; }
    this.currentT -= dt;
    if (this.currentT <= 0) { this.currentOn = !this.currentOn; this.currentT = this.currentOn ? 10 : 8; }
    this.oxygen -= dt * (this.currentOn ? 2.5 : 1);
    if (this.oxygen <= 0) { this.oxygen = 0; this.endRound(false, 'Oxygen gone - surface and try again'); return; }
    if (this.surge) {
      this.surgeT -= dt;
      if (this.surgeT <= 0) this.loseLocker();
      if (!this.active) return;
    }

    // Locker meshes + ring batch (current locker only moves while surging).
    const cur = this.lockerPos(this.index);
    for (let i = 0; i < this.lockers.length; i++) {
      const m = this.lockers[i]; if (!m) continue;
      const pos = i === this.index ? cur : LOCKERS[i];
      m.position.set(pos.x, FLOOR + 1.2 + (i === this.index ? Math.sin(this.phase * 2.4) * 0.08 : 0), pos.z);
      const mat = this.lockerMats[i];
      if (mat) mat.emissiveIntensity = i === this.index ? (this.surge ? 1.4 + Math.sin(this.phase * 8) * 0.5 : 0.9) : (i < this.index ? 0.25 : 0.15);
    }
    this.rings.visible = true;
    for (let i = 0; i < 4; i++) {
      const pos = i === this.index ? cur : LOCKERS[i];
      this._m.makeTranslation(pos.x, FLOOR + 0.06, pos.z);
      this.rings.setMatrixAt(i, this._m);
      const col = i < this.index ? (i === this.index - 1 && this.lost > 0 ? 0x888888 : 0x3cdc5a) : i === this.index ? (this.surge ? 0xff4444 : 0x57e6ff) : 0x8a8f96;
      this.rings.setColorAt(i, this._c.setHex(col));
    }
    if (this.rings.instanceMatrix) this.rings.instanceMatrix.needsUpdate = true;
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
    this.entryRing.setVisible(false);
    this.blip.x = cur.x; this.blip.z = cur.z; this.blip.color = this.surge ? '#ff4444' : '#57e6ff'; this.blip.size = 8;
    this.game.frameBlips.push(this.blip);

    const dLocker = Math.hypot(p.x - cur.x, p.z - cur.z);
    const dEntry = Math.hypot(p.x - CX, p.z - CZ);
    const onFoot = !this.game.dead && !this.game.player.vehicle;
    if (onFoot) {
      if (this.surge && dLocker < 5) {
        (this.game as any).interact?.offer({
          id: 'underwater-post-dive-reanchor', x: cur.x, y: 1, z: cur.z, r: 5, priority: 9, hold: ANCHOR_TIME,
          label: `Re-anchor ${LOCKERS[this.index].name} locker - hold to work, ${Math.ceil(this.surgeT)}s or it is lost`,
          act: () => this.reanchor(),
        });
      } else if (!this.surge && dLocker < 5) {
        (this.game as any).interact?.offer({
          id: 'underwater-post-dive-sort', x: cur.x, y: 1, z: cur.z, r: 5, priority: 6, hold: SORT_TIME,
          label: `Sort ${LOCKERS[this.index].name} locker ${this.index + 1}/4 - hold to work, +${PAY.petty} dollars`,
          act: () => this.sortLocker(),
        });
      }
      if (dEntry < 5 && this.currentOn && this.restCd <= 0) {
        (this.game as any).interact?.offer({
          id: 'underwater-post-dive-rest', x: CX, y: 1, z: CZ, r: 5, priority: 7, hold: REST_TIME,
          label: `Rest at the entry pad - hold to work, +14s oxygen (${Math.ceil(this.oxygen)}s left)`,
          act: () => this.rest(),
        });
      }
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`POST DIVE - locker ${this.index + 1}/4 ${LOCKERS[this.index].name}${this.surge ? ' - SURGE: re-anchor now' : ''} - sorted ${this.sorted} lost ${this.lost} - oxygen ${Math.ceil(this.oxygen)}s${this.currentOn ? ' - CURRENT RUNNING' : ''} - ${mins}:${String(secs).padStart(2, '0')} left`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      index: this.index, sorted: this.sorted, lost: this.lost, surge: this.surge,
      current: this.currentOn, oxygen: Math.round(this.oxygen), timeLeft: Math.round(this.timeLeft),
      wins: this.wins, linked: this.linked(), x: CX, z: CZ,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) { m.geometry.dispose(); const mat = m.material as THREE.Material; if (this.lockerMats.includes(mat as THREE.MeshStandardMaterial)) mat.dispose(); }
    });
    this.rings?.dispose();
    try { this.entryRing?.remove(); } catch { /* already gone */ }
    this.hud?.remove();
    delete (this.game as any).underwaterPostDive;
  }
}
