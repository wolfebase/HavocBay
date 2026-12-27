import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 616, CZ = -4;
const ENTRY = { x: CX, z: CZ + 21 };
const GETAWAY = { x: 616, z: 34 };
const NEAR = 260;
const RUN_TIME = 240;
const OPEN_H = 22, CLOSE_H = 4;
const CATCH_DIST = 3;
const CATCH_COST = 15;
const CATCH_CD = 5;

interface Rack { x: number; z: number; name: string; mesh: THREE.Mesh; mat: THREE.MeshStandardMaterial; light: InstHandle; taken: boolean; }

export class NightDataThief implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private disposed = false;
  private state: 'idle' | 'active' = 'idle';
  private racks: Rack[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 9 };
  private targetRing!: InstHandle;
  private getawayRing!: InstHandle;
  private beacon!: InstHandle;
  private guard: CharacterModel | null = null;
  private guardWp = 0;
  private guardCd = 0;
  private taken = 0;
  private alarmOn = false;
  private timeLeft = RUN_TIME;
  private wins = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];

  private static WAYPOINTS: readonly (readonly [number, number])[] = [
    [CX - 18, CZ - 12], [CX + 18, CZ - 12], [CX + 18, CZ + 12], [CX - 18, CZ + 12],
  ];

  constructor(private game: Game) {
    (game as any).nightDataThief = this;
    this.group.name = 'night-data-thief';
    this.game.gfx.scene.add(this.group);
    this.runGroup.name = 'night-data-thief-run';
    this.group.add(this.runGroup);
    this.load();
    this.buildRoom();
    this.buildHutAndSign();
    this.buildRacks();
    this.buildGuard();
    this.targetRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xffd23f, owner: this.runGroup, visible: false });
    this.getawayRing = inst.add('ring', { x: GETAWAY.x, y: 0.06, z: GETAWAY.z, scale: 3, color: 0x3cdc5a, owner: this.runGroup, visible: false });
    this.beacon = inst.add('orb', { x: CX, y: 4.6, z: CZ, scale: 0.35, color: 0xff3333, owner: this.group, visible: false });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.fail('Busted - the security crew pounced'); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({ key: 'night-data-thief', name: 'DATA THIEF', glyph: 'D', bg: '#123a5e', rows: () => [
          { t: 'Server room', s: this.state === 'active' ? `Run live - ${this.taken}/4 drives, ${Math.max(0, Math.ceil(this.timeLeft))}s left` : `Open 22:00-04:00 - 4 drives, getaway pays ${PAY.heist} dollars`, c: '#ffd23f' },
          { t: 'Start a run', s: `${PAY.petty} dollars a drive`, act: () => { if (this.open()) this.start(); } },
        ]});
      } catch { /* phone not ready */ }
    }
  }

  private load() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-night-data-thief') ?? '{}').wins) || 0; } catch { this.wins = 0; }
  }
  private save() {
    try { localStorage.setItem('havocbay-night-data-thief', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H || h < CLOSE_H;
  }

  private box(parts: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) {
    const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
    g.translate(x, y, z);
    parts.push(g);
  }

  private buildRoom() {
    const parts: THREE.BufferGeometry[] = [];
    // Grey floor slab (run only).
    this.box(parts, 44, 0.3, 34, CX, -0.15, CZ);
    const floorGeo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (floorGeo) {
      this.myGeos.push(floorGeo);
      const floor = new THREE.Mesh(floorGeo, mats.std({ color: 0x8f9296, roughness: 0.95 }));
      floor.receiveShadow = true; floor.matrixAutoUpdate = false; floor.updateMatrix();
      this.runGroup.add(floor);
    }
    // Pale-concrete walls, 3 m high, plus roof, columns, desk, cable trays (run only).
    this.box(parts, 44, 3, 1.2, CX, 1.5, CZ - 17.1);
    this.box(parts, 44, 3, 1.2, CX, 1.5, CZ + 17.1);
    this.box(parts, 1.2, 3, 34, CX - 22.1, 1.5, CZ);
    this.box(parts, 1.2, 3, 34, CX + 22.1, 1.5, CZ);
    this.box(parts, 44, 0.4, 34, CX, 3.2, CZ);
    this.box(parts, 0.8, 2.4, 0.8, CX - 8, 1.2, CZ - 14);
    this.box(parts, 0.8, 2.4, 0.8, CX + 8, 1.2, CZ - 14);
    this.box(parts, 0.8, 2.4, 0.8, CX - 8, 1.2, CZ + 14);
    this.box(parts, 0.8, 2.4, 0.8, CX + 8, 1.2, CZ + 14);
    this.box(parts, 6, 1.1, 1.4, CX, 0.55, CZ + 3);
    this.box(parts, 4, 0.12, 0.5, CX - 6, 2.6, CZ - 6);
    this.box(parts, 4, 0.12, 0.5, CX + 6, 2.6, CZ - 6);
    this.box(parts, 4, 0.12, 0.5, CX - 6, 2.6, CZ + 6);
    this.box(parts, 4, 0.12, 0.5, CX + 6, 2.6, CZ + 6);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const room = new THREE.Mesh(merged, mats.std({ color: 0xd9d6cf, roughness: 0.9 }));
    room.receiveShadow = true;
    room.matrixAutoUpdate = false; room.updateMatrix();
    this.runGroup.add(room);
    // Teal trim strip above the door (unique: pulses while the alarm runs).
    const trimMat = mats.uniqueBasic({ color: 0x2ad8c8 });
    this.myMats.push(trimMat);
    const trimGeo = new THREE.BoxGeometry(6, 0.35, 0.3);
    this.myGeos.push(trimGeo);
    const trim = new THREE.Mesh(trimGeo, trimMat);
    trim.position.set(CX, 2.5, CZ + 17.5);
    this.runGroup.add(trim);
    this.trimMat = trimMat;
  }

  /** Always-visible server hut + entry sign: the only idle dressing. */
  private buildHutAndSign() {
    const parts: THREE.BufferGeometry[] = [];
    // Small hut north of the site.
    this.box(parts, 5, 2.8, 3.5, CX - 14, 1.4, CZ - 20.5);
    this.box(parts, 5.6, 0.25, 4.1, CX - 14, 2.95, CZ - 20.5);
    this.box(parts, 1.1, 1.9, 0.15, CX - 14, 0.95, CZ - 18.72);
    this.box(parts, 1.4, 0.5, 0.15, CX - 15.2, 2.4, CZ - 18.72);
    this.box(parts, 1.4, 0.5, 0.15, CX - 12.8, 2.4, CZ - 18.72);
    // Sign at the entry, facing south.
    this.box(parts, 0.18, 2.4, 0.18, ENTRY.x - 1.2, 1.2, ENTRY.z + 1.2);
    this.box(parts, 0.18, 2.4, 0.18, ENTRY.x + 1.2, 1.2, ENTRY.z + 1.2);
    this.box(parts, 3.6, 1.1, 0.15, ENTRY.x, 2.0, ENTRY.z + 1.2);
    this.box(parts, 3.6, 0.18, 0.18, ENTRY.x, 2.65, ENTRY.z + 1.2);
    const merged = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!merged) return;
    this.myGeos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ color: 0xcfccc2, roughness: 0.9 }));
    mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private trimMat!: THREE.MeshBasicMaterial;

  private buildRacks() {
    const defs: Array<{ dx: number; dz: number; name: string; color: number }> = [
      { dx: -14, dz: -10, name: 'RACK ALPHA', color: 0xffd23f },
      { dx: -5, dz: 7, name: 'RACK BRAVO', color: 0xff9f2e },
      { dx: 10, dz: -8, name: 'RACK CHARLIE', color: 0x3cdcff },
      { dx: 14, dz: 8, name: 'RACK DELTA', color: 0xc97aff },
    ];
    for (const d of defs) {
      const geo = new THREE.BoxGeometry(1.7, 2.3, 1.1);
      this.myGeos.push(geo);
      const mat = mats.unique({ color: 0x232a32, roughness: 0.45, metalness: 0.6, emissive: d.color, emissiveIntensity: 0.25 });
      this.myMats.push(mat);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.position.set(CX + d.dx, 1.15, CZ + d.dz);
      mesh.castShadow = false;
      this.runGroup.add(mesh);
      const light = inst.add('orb', { x: CX + d.dx, y: 2.65, z: CZ + d.dz, scale: 0.22, color: d.color, owner: this.runGroup });
      this.racks.push({ x: CX + d.dx, z: CZ + d.dz, name: d.name, mesh, mat, light, taken: false });
    }
  }

  private buildGuard() {
    const m = new CharacterModel(MODELS.man);
    m.applyLook(randomLook('police', false, () => 0.53));
    const wp = NightDataThief.WAYPOINTS[0];
    m.object.position.set(wp[0], 0, wp[1]);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.runGroup.add(m.object);
    this.guard = m;
  }

  private start() {
    if (this.state === 'active' || !this.open()) return;
    this.state = 'active';
    this.taken = 0;
    this.alarmOn = false;
    this.timeLeft = RUN_TIME;
    this.guardCd = 0;
    for (const r of this.racks) { r.taken = false; r.mesh.visible = true; r.mat.emissiveIntensity = 0.25; r.light.setVisible(true); }
    this.getawayRing.setVisible(false);
    this.beacon.setVisible(false);
    this.game.bus.emit('mission', { kind: 'start', id: 'night-data-thief', text: 'Lift 4 drives in order, then reach the getaway' });
    this.game.hud.toast('NIGHT DATA THIEF', '4 drives - 4 minutes - alarm on the second rack');
  }

  private lift(r: Rack) {
    if (r.taken || this.state !== 'active') return;
    r.taken = true;
    r.mesh.visible = false;
    r.light.setVisible(false);
    this.taken++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'server drive' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.taken === 2) {
      this.alarmOn = true;
      this.game.hud.toast('ALARM TRIPPED', 'Security patrol is on high alert - keep clear of the guard');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
    } else if (this.taken >= this.racks.length) {
      this.game.hud.toast('ALL 4 DRIVES', 'Reach the green getaway blip now');
    } else {
      this.game.hud.toast(`${r.name} LIFTED`, `${this.taken} of 4 - +${PAY.petty} dollars`);
    }
  }

  private escape() {
    this.state = 'idle';
    this.alarmOn = false;
    this.getawayRing.setVisible(false);
    this.targetRing.setVisible(false);
    this.beacon.setVisible(false);
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'night data thief getaway' });
    this.game.wanted.addHeat(200);
    this.game.bus.emit('mission', { kind: 'pass', id: 'night-data-thief' });
    this.game.hud.toast('CLEAN GETAWAY', `+${PAY.heist} dollars - two stars of heat`);
    this.wins++; this.save();
    for (const r of this.racks) { r.taken = false; r.mesh.visible = true; r.light.setVisible(true); }
  }

  private fail(why: string) {
    this.state = 'idle';
    this.alarmOn = false;
    this.getawayRing.setVisible(false);
    this.targetRing.setVisible(false);
    this.beacon.setVisible(false);
    for (const r of this.racks) { r.taken = false; r.mesh.visible = true; r.light.setVisible(true); }
    this.game.bus.emit('mission', { kind: 'fail', id: 'night-data-thief' });
    this.game.hud.toast('HEIST FAILED', why);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private updateGuard(dt: number) {
    const g = this.guard;
    if (!g) return;
    const wp = NightDataThief.WAYPOINTS[this.guardWp];
    const dx = wp[0] - g.object.position.x, dz = wp[1] - g.object.position.z;
    const dist = Math.hypot(dx, dz);
    if (dist < 1.2) {
      this.guardWp = (this.guardWp + 1) % NightDataThief.WAYPOINTS.length;
      g.play('idle', 0.2);
      g.update(dt);
      return;
    }
    const speed = this.alarmOn && this.state === 'active' ? 3.4 : this.state === 'active' ? 2.4 : 1.6;
    g.object.position.x += (dx / dist) * speed * dt;
    g.object.position.z += (dz / dist) * speed * dt;
    g.object.rotation.y = Math.atan2(dx, dz);
    g.play('walk', 0.15);
    g.update(dt);
    if (this.state !== 'active' || !this.alarmOn || this.guardCd > 0) return;
    const p = this.game.player.position;
    if (Math.hypot(p.x - g.object.position.x, p.z - g.object.position.z) < CATCH_DIST) {
      this.guardCd = CATCH_CD;
      this.timeLeft -= CATCH_COST;
      this.game.hud.toast('CAUGHT BY THE GUARD', `-${CATCH_COST} seconds - break line of sight`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.6 });
      if (this.timeLeft <= 0) this.fail('Caught with no time left on the clock');
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    const open = this.open();
    this.group.visible = near || this.state === 'active';
    this.runGroup.visible = this.state === 'active';
    if (!near && this.state !== 'active') { this.setHud(''); return; }
    if (!open) {
      if (this.state === 'active') this.fail('The server room locked down for daylight');
      this.setHud('NIGHT DATA THIEF - 22:00 to 04:00');
      this.targetRing.setVisible(false);
      this.getawayRing.setVisible(false);
      this.beacon.setVisible(false);
      return;
    }
    if (this.guardCd > 0) this.guardCd -= dt;
    if (near) this.updateGuard(dt);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.state === 'idle') {
      this.setHud(this.wins > 0 ? `NIGHT DATA THIEF - ${this.wins} clean getaway${this.wins === 1 ? '' : 's'} - 22:00 to 04:00` : 'NIGHT DATA THIEF - 4 drives, getaway pays 5000 dollars');
      if (onFoot && interact && (p.x - ENTRY.x) ** 2 + (p.z - ENTRY.z) ** 2 < 36) {
        interact.offer({ id: 'night-data-thief-start', x: ENTRY.x, y: 1, z: ENTRY.z, r: 4, priority: 5, hold: 1, label: `Break into the server room - getaway pays ${PAY.heist} dollars`, act: () => this.start() });
      }
      return;
    }
    // Active: the 4-minute clock runs from the start, not from the alarm.
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.fail('Out of time - the drives stayed warm'); return; }
    const left = Math.max(0, Math.ceil(this.timeLeft));
    const pulse = 2 + Math.sin(this.game.time * 4) * 0.3;
    if (this.taken >= this.racks.length) {
      this.blip.x = GETAWAY.x; this.blip.z = GETAWAY.z; this.blip.color = '#3cdc5a';
      this.game.frameBlips.push(this.blip);
      this.getawayRing.set(GETAWAY.x, 0.06, GETAWAY.z, 3 + Math.sin(this.game.time * 4) * 0.35);
      this.getawayRing.setVisible(true);
      this.targetRing.setVisible(false);
      this.setHud(`GETAWAY - ${left}s left - run on foot to the green blip`);
      if (onFoot && (p.x - GETAWAY.x) ** 2 + (p.z - GETAWAY.z) ** 2 < 9) { this.escape(); return; }
    } else {
      const next = this.racks.find((r) => !r.taken);
      if (next) {
        this.blip.x = next.x; this.blip.z = next.z; this.blip.color = '#ffd23f';
        this.game.frameBlips.push(this.blip);
        this.targetRing.set(next.x, 0.06, next.z, pulse);
        this.targetRing.setVisible(true);
        this.getawayRing.setVisible(false);
        if (onFoot && interact && (p.x - next.x) ** 2 + (p.z - next.z) ** 2 < 16) {
          interact.offer({ id: `night-data-thief-${next.name}`, x: next.x, y: 1, z: next.z, r: 3, priority: 6, hold: 2, label: `Lift drive ${this.taken + 1}/4 - ${next.name} - hold to work - +${PAY.petty} dollars`, act: () => this.lift(next) });
        }
      }
      this.setHud(this.alarmOn ? `DRIVES ${this.taken}/4 - ALARM ${left}s - guard is hunting` : `DRIVES ${this.taken}/4 - ${left}s - alarm trips on drive 2`);
    }
    // Rack lights: next rack pulses, done racks stay dark, alarm beacon flashes.
    this.racks.forEach((r, i) => {
      r.mat.emissiveIntensity = r.taken ? 0 : i === this.taken ? 0.7 + 0.45 * Math.sin(this.game.time * 5) : 0.25;
    });
    this.beacon.setVisible(this.alarmOn);
    if (this.alarmOn) this.beacon.setColor(this.game.time % 0.7 < 0.35 ? 0xff3333 : 0x551111);
    this.trimMat.color.setHex(this.alarmOn ? (this.game.time % 0.7 < 0.35 ? 0xff3333 : 0x2ad8c8) : 0x2ad8c8);
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active',
      visible: this.group.visible,
      taken: this.taken,
      alarmOn: this.alarmOn,
      timeLeft: Math.max(0, Math.ceil(this.timeLeft)),
      racks: this.racks.length,
      hasGuard: !!this.guard,
      wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    for (const r of this.racks) r.light.remove();
    this.targetRing?.remove();
    this.getawayRing?.remove();
    this.beacon?.remove();
    this.hud?.remove();
    delete (this.game as any).nightDataThief;
  }
}
