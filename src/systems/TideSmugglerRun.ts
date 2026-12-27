/**
 * S1107 - Tide Smuggler Run: run the crates past the coast guard.
 * 20:00-03:00 at the beach (320, 720), an interact.offer on foot boards a
 * smuggler boat for a 4-minute run: 4 blipped drop crates in order, hold to
 * work 1 s at each (+PAY.petty, +25% while wanted), finishing pays PAY.heist.
 * A coast-guard boat shadows you - inside 3 m costs 10 s - and a checkpoint
 * flash every 30 s costs 10 s if you are still picking. Boats is consulted
 * first (game.feature('Boats')); there is no public boarding API, so the run
 * uses one merged smuggler mesh + one merged guard mesh, falling back to
 * (320, 720) regardless. Perf: two merged boats, one ring, instanced crates,
 * one blip; idle work skips outside hours or camera > 400 m.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { waterHeight } from '../entities/Boat';

const BX = 320, BZ = 720;
const NEAR = 400;
const RUN_S = 240, HOLD_S = 1, COUNT = 4;
const CRATE_COST = 10, FLASH_EVERY = 30;
const BOAT_SPEED = 15, GUARD_SPEED = 13.5, GUARD_BURST = 16.5;
const CRATES: { name: string; x: number; z: number }[] = [
  { name: 'CRATE 1 - EAST REEF', x: 348, z: 768 },
  { name: 'CRATE 2 - NORTH HOOK', x: 296, z: 824 },
  { name: 'CRATE 3 - THE SHOAL', x: 342, z: 880 },
  { name: 'CRATE 4 - OPEN WATER', x: 300, z: 936 },
];
const KEY = 'havocbay-tide-smuggler-run';

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.attributes.position.count;
  const arr = new Float32Array(n * 3);
  const c = new THREE.Color(hex);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}
function part(list: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number, x: number, y: number, z: number, ry = 0) {
  if (ry) g.rotateY(ry);
  g.translate(x, y, z);
  list.push(tint(g.toNonIndexed(), hex));
}
function boatMesh(hull: number, stripe: number, deck: number): THREE.Mesh | null {
  const parts: THREE.BufferGeometry[] = [];
  part(parts, new THREE.BoxGeometry(3.2, 0.9, 8), hull, 0, 0.45, 0);
  part(parts, new THREE.BoxGeometry(3.4, 0.35, 8.4), hull, 0, 0.9, 0);
  part(parts, new THREE.BoxGeometry(3.3, 0.5, 1.2), stripe, 0, 1.05, 2.6);
  part(parts, new THREE.BoxGeometry(3.3, 0.5, 1.2), stripe, 0, 1.05, -2.6);
  part(parts, new THREE.BoxGeometry(2.2, 0.9, 2.4), deck, 0, 1.35, -1.4);
  part(parts, new THREE.BoxGeometry(1.4, 1.1, 1.0), deck, 0, 1.9, -1.4);
  part(parts, new THREE.BoxGeometry(0.9, 0.35, 0.9), 0x1a1d20, 0, 2.6, -1.4);
  part(parts, new THREE.CylinderGeometry(0.28, 0.34, 0.8, 10), 0x22252a, -0.9, 1.2, 3.6);
  part(parts, new THREE.CylinderGeometry(0.28, 0.34, 0.8, 10), 0x22252a, 0.9, 1.2, 3.6);
  const geo = mergeGeometries(parts, false);
  parts.forEach((g) => g.dispose());
  if (!geo) return null;
  const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.25 }));
  mesh.castShadow = false; mesh.receiveShadow = false;
  return mesh;
}

export class TideSmugglerRun implements System {
  static anchor = { x: BX, z: BZ, r: 90 };
  private group = new THREE.Group();
  private boat: THREE.Group | null = null;
  private guardBoat: THREE.Group | null = null;
  private beacon: THREE.Mesh | null = null;
  private ring!: InstHandle;
  private crates: InstHandle[] = [];
  private blip: Blip = { x: BX, z: BZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_S;
  private flashT = FLASH_EVERY;
  private guardCd = 0;
  private flashFx = 0;
  private wins = 0;
  private bx = BX;
  private bz = BZ + 6;
  private byaw = 0;
  private gx = BX + 14;
  private gz = BZ - 6;
  private gyaw = 0;
  private lastPlaced = new THREE.Vector3(1e9, 0, 0);

  constructor(private game: Game) {
    (game as any).tideSmugglerRun = this;
    this.group.name = 'tide-smuggler-run';
    game.gfx.scene.add(this.group);
    const bm = boatMesh(0x20242c, 0xff5a1f, 0xb9c0c7);
    if (bm) { this.boat = new THREE.Group(); this.boat.add(bm); this.group.add(this.boat); }
    const gm = boatMesh(0xf2f4f6, 0xd8262c, 0x2a6fd8);
    if (gm) {
      this.guardBoat = new THREE.Group(); this.guardBoat.add(gm);
      const mat = mats.unique({ color: 0x331111, emissive: 0xff2222, emissiveIntensity: 1.6 });
      this.beacon = new THREE.Mesh(new THREE.SphereGeometry(0.28, 10, 8), mat);
      this.beacon.position.set(0, 3.1, -1.4); this.beacon.castShadow = false;
      this.guardBoat.add(this.beacon);
      this.group.add(this.guardBoat);
    }
    this.ring = inst.add('ring', { x: BX, y: 0.1, z: BZ, scale: 3, color: 0xffd23f, owner: this.group, visible: false });
    for (const c of CRATES) this.crates.push(inst.add('box', { x: c.x, y: 0.7, z: c.z, scale: 1.3, color: 0x8a6a40, owner: this.group, visible: false }));
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.load();
    game.bus.on('playerDied', () => { if (!this.disposed) this.end(false, 'You went down in the surf'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'smuggler', name: 'SMUGGLER', glyph: 'S', bg: '#12332a',
        rows: () => [
          { t: 'Tide Smuggler Run', s: this.active ? `${this.idx}/${COUNT} crates - ${Math.ceil(this.timeLeft)}s left` : '20:00-03:00, 4 crates, finish pays heist', c: '#ffd23f' },
          { t: 'Board at the beach', s: `${BX}, ${BZ} - ${PAY.heist} dollars finish`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 3; }
  private boatsPresent(): boolean {
    try { return !!(this.game.feature('Boats') ?? (this.game as any).boats); } catch { return false; }
  }
  private wantedLevel(): number { try { return this.game.wanted?.level ?? 0; } catch { return 0; } }
  private load() { try { this.wins = Number(JSON.parse(localStorage.getItem(KEY) ?? '{}').wins) || 0; } catch { /* first run */ } }
  private save() { try { localStorage.setItem(KEY, JSON.stringify({ wins: this.wins })); } catch { /* private mode */ } }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }
  private placePlayer(x: number, z: number) {
    if (Math.hypot(x - this.lastPlaced.x, z - this.lastPlaced.z) < 0.3) return;
    this.lastPlaced.set(x, 0, z);
    const p = this.game.player;
    const y = waterHeight(x, z, this.game.time) + 1.15;
    p.position.set(x, y, z);
    try { (p as any).body?.setTranslation({ x, y: y + 0.9, z }, true); } catch { /* body optional */ }
    try { p.velocity?.set(0, 0, 0); } catch { /* optional */ }
  }
  private syncBoat(b: THREE.Group | null, x: number, z: number, yaw: number, phase: number) {
    if (!b) return;
    b.position.set(x, waterHeight(x, z, this.game.time) - 0.25 + Math.sin(this.game.time * 1.3 + phase) * 0.08, z);
    b.rotation.set(Math.sin(this.game.time * 1.1 + phase) * 0.03, yaw, Math.sin(this.game.time * 0.9 + phase) * 0.03);
  }

  private start() {
    if (this.active || !this.open() || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_S;
    this.flashT = FLASH_EVERY; this.guardCd = 4; this.flashFx = 0;
    this.bx = BX; this.bz = BZ + 6; this.byaw = Math.PI / 2;
    this.gx = BX + 18; this.gz = BZ - 8; this.gyaw = 0;
    if (this.boat) this.boat.visible = true;
    if (this.guardBoat) this.guardBoat.visible = true;
    this.crates.forEach((c, i) => c.setVisible(i === 0));
    this.game.bus.emit('mission', { kind: 'start', id: 'tide-smuggler-run', text: 'Run 4 drop crates past the coast guard' });
    try { this.game.wanted?.addHeat(80); } catch { /* wanted optional */ }
    this.game.hud.toast('SMUGGLER RUN', `Boarded - 4 crates in ${RUN_S / 60} minutes, finish pays ${PAY.heist} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(BX, 2, BZ) });
  }

  private pickCrate() {
    if (!this.active || this.idx >= COUNT) return;
    const wanted = this.wantedLevel() > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'smuggler crate' });
    this.crates[this.idx]?.setVisible(false);
    this.game.hud.toast(`${CRATES[this.idx].name} TAKEN`, `+${pay} dollars${wanted ? ' (wanted bonus +25%)' : ''} - ${this.idx + 1}/${COUNT}`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(this.bx, 1.5, this.bz) });
    this.idx++;
    if (this.idx >= COUNT) { this.finish(); return; }
    this.crates[this.idx]?.setVisible(true);
    this.guardCd = Math.max(this.guardCd, 3);
  }

  private finish() {
    this.active = false;
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    this.crates.forEach((c) => c.setVisible(false));
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'tide smuggler run' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'tide-smuggler-run' });
    try { this.game.wanted?.addHeat(-40); } catch { /* wanted optional */ }
    this.wins++; this.save();
    this.game.hud.toast('RUN COMPLETE!', `All ${COUNT} crates banked - +${PAY.heist} dollars`);
    this.placePlayer(BX, BZ);
    this.lastPlaced.set(1e9, 0, 0);
  }

  private end(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false;
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    this.crates.forEach((c) => c.setVisible(false));
    if (!ok) {
      this.game.bus.emit('mission', { kind: 'fail', id: 'tide-smuggler-run' });
      this.game.hud.toast('RUN LOST', why);
    }
    this.lastPlaced.set(1e9, 0, 0);
    if (this.game.dead) return;
    this.placePlayer(BX, BZ);
  }

  busy(): boolean { return this.active; }
  debug() {
    return { active: this.active, visible: this.group.visible, crate: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), wins: this.wins, boats: this.boatsPresent(), x: Math.round(this.bx), z: Math.round(this.bz) };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = (cam.x - BX) ** 2 + (cam.z - BZ) ** 2 > NEAR * NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    if (this.active) { this.updateRun(dt); return; }
    // Run only: no boats, ring or crates in the sea when idle - just the blip and the start offer.
    if (this.boat) this.boat.visible = false;
    if (this.guardBoat) this.guardBoat.visible = false;
    if (this.beacon) this.beacon.visible = false;
    this.ring.setVisible(false);
    if (this.open()) this.blip.color = '#ffd23f';
    if (this.open()) this.game.frameBlips.push(this.blip);
    if (this.open()) {
      const p = this.game.player.position;
      if (!this.game.dead && !this.game.player.vehicle && (p.x - BX) ** 2 + (p.z - BZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'tide-smuggler-board', x: BX, y: 1, z: BZ, r: 4, priority: 5,
          label: `Board smuggler boat - 4 crates, finish pays ${PAY.heist} dollars`,
          act: () => this.start(),
        });
      }
      this.setHud(`TIDE SMUGGLER - 4 drop crates past the coast guard - finish pays ${PAY.heist} dollars - ${this.wins} runs banked`);
    } else {
      this.setHud('TIDE SMUGGLER RUN - 20:00-03:00 only - 4 crates, finish pays ' + PAY.heist + ' dollars');
    }
  }

  private updateRun(dt: number) {
    const target = CRATES[this.idx];
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.end(false, 'Out of time - the tide turned'); return; }
    if (this.game.dead) { this.end(false, 'You went down in the surf'); return; }
    if (this.game.player.vehicle) { this.end(false, 'Left the boat'); return; }

    // Player boat steers itself to the current crate (hands-free for phones).
    const dx = target.x - this.bx, dz = target.z - this.bz;
    const d = Math.hypot(dx, dz) || 1;
    const wantYaw = Math.atan2(dx, dz);
    let dyaw = wantYaw - this.byaw;
    while (dyaw > Math.PI) dyaw -= Math.PI * 2;
    while (dyaw < -Math.PI) dyaw += Math.PI * 2;
    this.byaw += THREE.MathUtils.clamp(dyaw, -1.4 * dt, 1.4 * dt);
    const spd = d < 6 ? Math.max(3, BOAT_SPEED * d / 6) : BOAT_SPEED;
    this.bx += Math.sin(this.byaw) * spd * dt;
    this.bz += Math.cos(this.byaw) * spd * dt;
    this.syncBoat(this.boat, this.bx, this.bz, this.byaw, 0);
    this.placePlayer(this.bx, this.bz);

    // Coast guard shadows the player boat; inside 3 m it costs 10 s.
    const gdx = this.bx - this.gx, gdz = this.bz - this.gz;
    const gd = Math.hypot(gdx, gdz) || 1;
    this.gyaw = Math.atan2(gdx, gdz);
    const gspd = gd > 14 ? GUARD_BURST : gd > 5 ? BOAT_SPEED * 0.98 : GUARD_SPEED;
    this.gx += (gdx / gd) * gspd * dt;
    this.gz += (gdz / gd) * gspd * dt;
    this.guardCd -= dt;
    if (gd < 3 && this.guardCd <= 0) {
      this.guardCd = 8;
      this.timeLeft = Math.max(1, this.timeLeft - CRATE_COST);
      this.game.shake = Math.max(this.game.shake, 0.3);
      this.game.hud.toast('COAST GUARD ON YOU!', `Boarding attempt - ${CRATE_COST} seconds lost`);
      this.gx = this.bx - Math.sin(this.byaw) * 14; this.gz = this.bz - Math.cos(this.byaw) * 14;
    }
    this.syncBoat(this.guardBoat, this.gx, this.gz, this.gyaw, 2.1);
    if (this.beacon) {
      this.beacon.visible = true;
      const m = this.beacon.material as THREE.MeshStandardMaterial;
      m.emissiveIntensity = 1.2 + Math.sin(this.game.time * 6) * 1.2;
    }

    // Checkpoint flash every 30 s: still picking (near the crate) costs 10 s.
    this.flashT -= dt;
    if (this.flashT <= 0) {
      this.flashT = FLASH_EVERY;
      this.flashFx = 1.2;
      const p = this.game.player.position;
      if (Math.hypot(p.x - target.x, p.z - target.z) < 4.5) {
        this.timeLeft = Math.max(1, this.timeLeft - CRATE_COST);
        this.game.shake = Math.max(this.game.shake, 0.25);
        this.game.hud.toast('CHECKPOINT FLASH!', `Spotted while picking - ${CRATE_COST} seconds lost`);
      } else {
        this.game.hud.toast('CHECKPOINT FLASH', 'Patrol sweep - keep moving');
      }
    }

    this.flashFx = Math.max(0, this.flashFx - dt);
    const near = d < 4.5;
    this.ring.set(target.x, waterHeight(target.x, target.z, this.game.time) + 0.15, target.z, 2.4 + Math.sin(this.game.time * 5) * 0.3);
    this.ring.setColor(this.flashFx > 0 ? 0xff3333 : near ? 0x7dff9a : 0xffd23f);
    this.ring.setVisible(true);
    this.blip.x = target.x; this.blip.z = target.z; this.blip.color = '#ffd23f'; this.blip.size = 9;
    this.game.frameBlips.push(this.blip);

    // Hold offer at the current crate (player is carried on the boat).
    const p = this.game.player.position;
    if (!this.game.dead && Math.hypot(p.x - target.x, p.z - target.z) < 4.5) {
      (this.game as any).interact?.offer({
        id: `tide-smuggler-crate-${this.idx}`, x: target.x, y: 1.2, z: target.z, r: 4.5, priority: 6, hold: HOLD_S,
        label: `Grab ${target.name} - hold to work - +${PAY.petty} dollars${this.wantedLevel() > 0 ? ' (wanted bonus +25%)' : ''}`,
        act: () => this.pickCrate(),
      });
    }
    const mins = Math.floor(Math.max(0, this.timeLeft) / 60), secs = Math.floor(Math.max(0, this.timeLeft) % 60);
    this.setHud(`SMUGGLER RUN - ${target.name} ${this.idx + 1}/${COUNT} - ${mins}:${String(secs).padStart(2, '0')} left - guard ${Math.round(gd)}m away`);
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) { m.geometry.dispose(); const mat = m.material as THREE.Material; if (mat === this.beacon?.material) mat.dispose(); } });
    this.game.gfx.scene.remove(this.group);
    this.ring.remove();
    for (const c of this.crates) c.remove();
    this.hud?.remove();
    delete (this.game as any).tideSmugglerRun;
  }
}
