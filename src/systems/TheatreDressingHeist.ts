import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { los } from '../ai/Cover';
import RAPIER from '@dimforge/rapier3d-compat';
import { Getaway } from './Getaway';

const CX = 560, CZ = -270;
const NEAR = 300;
const VIEW = 13, HALF = 0.55;
const HEIST_TIME = 240;
const DOOR = { x: CX, z: CZ - 12.5 };
const ROOMS = [
  { x: CX + 11.5, z: CZ - 13.5, name: 'Room 1 - Leading Lady' },
  { x: CX + 11.5, z: CZ - 5.5, name: 'Room 2 - Chorus' },
  { x: CX + 11.5, z: CZ + 2.5, name: 'Room 3 - The Star' },
  { x: CX + 11.5, z: CZ + 10.5, name: 'Room 4 - The Manager' },
];
const PATROL: readonly (readonly [number, number])[] = [
  [CX - 8, CZ - 13.5], [CX + 8, CZ - 13.5], [CX + 8, CZ + 12.5], [CX - 8, CZ + 12.5],
];

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();
const _m = new THREE.Matrix4();

interface Guard {
  model: CharacterModel;
  cone: THREE.Mesh;
  mat: THREE.MeshBasicMaterial;
  x: number; z: number; yaw: number;
  wp: number; pause: number; speed: number;
  distractT: number; distractYaw: number; alert: number;
}
interface Room {
  x: number; z: number; name: string; clean: boolean; ring: InstHandle;
}

export class TheatreDressingHeist implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private guards: Guard[] = [];
  private rooms: Room[] = [];
  private coneGeo: THREE.CircleGeometry | null = null;
  private cols: RAPIER.Collider[] = [];
  private crates: InstHandle[] = [];
  private doorRing!: InstHandle;
  private blip: Blip = { x: DOOR.x, z: DOOR.z, color: '#ffd23f', size: 9 };
  private timeLeft = HEIST_TIME;
  private cleaned = 0;
  private acc = 0;
  private spotCd = 0;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private best = 0;
  private getaway: Getaway;

  constructor(private game: Game) {
    this.getaway = new Getaway(game, [[464, -257, 'the coal hatch'], [382, -257, 'the laundry door'], [438, -317, 'the ice cellar']], 120, 'stage jewels');
    (game as any).theatreDressingHeist = this;
    this.group.name = 'theatre-dressing-heist';
    this.game.gfx.scene.add(this.group);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-theatre-heist') ?? '{}').best) || 0; } catch { this.best = 0; }
    this.buildYard();
    this.buildRooms();
    this.mergeStatic();
    this.buildGuards();
    this.doorRing = inst.add('ring', { x: DOOR.x, y: 0.06, z: DOOR.z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active && !this.getaway.on) this.fail('Caught on stage - heist over'); });
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'theatre', name: 'THEATRE', glyph: 'T', bg: '#8e2a4d',
      rows: () => [
        { t: 'Stage Door Heist', s: this.active ? `${this.cleaned}/4 rooms - ${Math.ceil(this.timeLeft)}s left` : 'Open 19:00-23:00, on foot', c: '#ffd23f' },
        { t: 'Start the heist', s: `${PAY.job} per room, ${PAY.heist} for all 4, then get away`, act: () => { void this.startWithDialogue(); } },
      ],
    });
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 && h < 23;
  }

  private litParts: THREE.BufferGeometry[] = [];
  private metalParts: THREE.BufferGeometry[] = [];
  private glowParts: THREE.BufferGeometry[] = [];
  private textParts = new Map<THREE.Material, THREE.BufferGeometry[]>();

  private pushBox(w: number, h: number, d: number, x: number, y: number, z: number, color: number, yaw = 0) {
    const g = new THREE.BoxGeometry(w, h, d);
    if (yaw) g.rotateY(yaw);
    g.translate(x, y, z);
    const ng = g.toNonIndexed(); g.dispose();
    ng.deleteAttribute('uv');
    const c = new THREE.Color(color);
    const cnt = ng.attributes.position.count;
    const a = new Float32Array(cnt * 3);
    for (let i = 0; i < cnt; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    ng.setAttribute('color', new THREE.BufferAttribute(a, 3));
    this.litParts.push(ng);
  }

  private collectProp(kind: Parameters<typeof props.add>[1], o: { x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }) {
    const b = props.geometry(kind, o.color);
    const place = new THREE.Matrix4().compose(
      new THREE.Vector3(o.x, o.y ?? 0, o.z),
      new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), o.rotY ?? 0),
      new THREE.Vector3(1, 1, 1));
    const put = (geo: THREE.BufferGeometry | null, sink: THREE.BufferGeometry[]) => {
      if (!geo) return;
      const c = geo.clone(); c.applyMatrix4(place); sink.push(c);
    };
    put(b.lit, this.litParts); put(b.metal, this.metalParts); put(b.glow, this.glowParts);
    if (!o.text || !b.panels.length) return;
    const probe = new THREE.Group();
    props.add(probe, kind, { x: 0, y: 0, z: 0, text: o.text, color: o.color });
    const matsFound: THREE.Material[] = [];
    for (const ch of probe.children) {
      const m = ch as THREE.Mesh;
      if (m.isMesh && m.geometry instanceof THREE.PlaneGeometry && (m.material as THREE.Material).name === 'props:sign') matsFound.push(m.material as THREE.Material);
    }
    b.panels.forEach((p, i) => {
      const mat = matsFound[i]; if (!mat) return;
      const g = new THREE.PlaneGeometry(p.w, p.h);
      const local = new THREE.Matrix4().compose(
        new THREE.Vector3(p.x, p.y, p.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), p.ry),
        new THREE.Vector3(1, 1, 1));
      g.applyMatrix4(local); g.applyMatrix4(place);
      let arr = this.textParts.get(mat); if (!arr) { arr = []; this.textParts.set(mat, arr); }
      arr.push(g);
    });
  }

  private wallCol(x: number, z: number, hx: number, hz: number) {
    try {
      this.cols.push(this.game.world.createCollider(
        RAPIER.ColliderDesc.cuboid(hx, 2.75, hz).setTranslation(x, 2.75, z).setFriction(0.8)));
    } catch { /* world gone: walls stay visual only */ }
  }

  private buildYard() {
    const BRICK = 0x5e3434, STONE = 0xa89e92;
    this.pushBox(40, 0.3, 34, CX, -0.15, CZ, 0x5a3438);
    // East / west walls, full length.
    this.pushBox(1.4, 5.5, 34, CX - 19.5, 2.75, CZ, BRICK);
    this.pushBox(1.4, 5.5, 34, CX + 19.5, 2.75, CZ, BRICK);
    this.pushBox(1.6, 0.5, 34, CX - 19.5, 5.3, CZ, STONE);
    this.pushBox(1.6, 0.5, 34, CX + 19.5, 5.3, CZ, STONE);
    // South wall, full width.
    this.pushBox(40, 5.5, 1.4, CX, 2.75, CZ + 16.5, BRICK);
    this.pushBox(40, 0.5, 0.6, CX, 5.3, CZ + 16.5, STONE);
    // North wall split around a real 6 m gate centred on the door (x CX, z CZ-16.5).
    this.pushBox(17, 5.5, 1.4, CX - 11.5, 2.75, CZ - 16.5, BRICK);
    this.pushBox(17, 5.5, 1.4, CX + 11.5, 2.75, CZ - 16.5, BRICK);
    this.pushBox(17, 0.5, 0.6, CX - 11.5, 5.3, CZ - 16.5, STONE);
    this.pushBox(17, 0.5, 0.6, CX + 11.5, 5.3, CZ - 16.5, STONE);
    this.pushBox(0.9, 5.8, 1.8, CX - 3.45, 2.9, CZ - 16.5, STONE);
    this.pushBox(0.9, 5.8, 1.8, CX + 3.45, 2.9, CZ - 16.5, STONE);
    this.pushBox(0.9, 0.4, 1.8, CX - 3.45, 5.95, CZ - 16.5, STONE);
    this.pushBox(0.9, 0.4, 1.8, CX + 3.45, 5.95, CZ - 16.5, STONE);
    this.pushBox(9, 0.4, 1.8, DOOR.x, 3.2, DOOR.z - 1, BRICK);
    this.pushBox(0.7, 3.2, 0.7, DOOR.x - 4.5, 1.6, DOOR.z - 1, BRICK);
    this.pushBox(0.7, 3.2, 0.7, DOOR.x + 4.5, 1.6, DOOR.z - 1, BRICK);
    // Colliders match the meshes above; the gate gap stays open.
    this.wallCol(CX - 19.5, CZ, 0.7, 17);
    this.wallCol(CX + 19.5, CZ, 0.7, 17);
    this.wallCol(CX, CZ + 16.5, 20, 0.7);
    this.wallCol(CX - 11.5, CZ - 16.5, 8.5, 0.7);
    this.wallCol(CX + 11.5, CZ - 16.5, 8.5, 0.7);
    this.wallCol(CX - 3.45, CZ - 16.5, 0.45, 0.9);
    this.wallCol(CX + 3.45, CZ - 16.5, 0.45, 0.9);
    this.collectProp('stage', { x: CX, z: CZ + 12.5, text: 'GRAND THEATRE', color: 0x8e2a4d });
    this.collectProp('tent', { x: CX - 10, z: CZ + 12.5, color: 0x8e2a4d });
    this.collectProp('desk', { x: CX, z: CZ - 10.5, text: 'TICKETS' });
    this.collectProp('sign', { x: DOOR.x, z: DOOR.z - 1.6, text: 'STAGE DOOR', color: 0xffd23f });
    this.collectProp('neon', { x: CX, y: 4.4, z: CZ - 14.5, text: 'STAGE DOOR', color: 0xff4d7a });
    this.collectProp('floodlight', { x: CX - 11, z: CZ - 14.5, color: 0xffe6a0 });
    this.collectProp('floodlight', { x: CX + 11, z: CZ + 14.5, color: 0xffe6a0 });
    this.collectProp('crates', { x: CX - 12, z: CZ - 9.5, rotY: 0.3 });
    this.collectProp('barrels', { x: CX - 11, z: CZ + 8.5, rotY: -0.2 });
    this.collectProp('lamp', { x: CX - 8, z: CZ - 5.5 });
    this.collectProp('lamp', { x: CX + 8, z: CZ + 6.5 });
  }

  private buildRooms() {
    for (const r of ROOMS) {
      this.pushBox(0.5, 3.2, 5.6, r.x + 1.6, 1.6, r.z, 0x3a4a5a);
      this.pushBox(4.2, 3.2, 0.5, r.x - 0.3, 1.6, r.z - 2.55, 0x3a4a5a);
      this.pushBox(4.2, 3.2, 0.5, r.x - 0.3, 1.6, r.z + 2.55, 0x3a4a5a);
      this.pushBox(4.7, 0.35, 6.1, r.x + 0.3, 3.35, r.z, 0x3a4a5a);
      this.pushBox(0.3, 0.35, 5.6, r.x + 1.75, 2.9, r.z, 0xa89e92);
      this.collectProp('desk', { x: r.x + 0.6, z: r.z, rotY: -Math.PI / 2, text: 'COSTUMES' });
    }
    for (let i = 0; i < ROOMS.length; i++) {
      const r = ROOMS[i];
      const ring = inst.add('ring', { x: r.x - 1.2, y: 0.06, z: r.z, scale: 1.8, color: 0x66ff99, owner: this.group });
      this.rooms.push({ x: r.x, z: r.z, name: r.name, clean: false, ring });
      for (let j = 0; j < 2; j++) {
        const h = inst.add('box', { x: r.x - 0.6 + j * 1.1, y: 0.45, z: r.z - 1.4 + j * 0.9, sx: 0.8, sy: 0.9, sz: 0.8, color: 0x8a6a40, owner: this.group });
        this.crates.push(h);
      }
    }
  }

  private mergeStatic() {
    const mk = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean, receive: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast; mesh.receiveShadow = receive;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mk(this.litParts, mats.std({ vertexColors: true, roughness: 0.75 }), true, true);
    mk(this.metalParts, mats.std({ vertexColors: true, roughness: 0.4, metalness: 0.6 }), false, false);
    mk(this.glowParts, mats.basic({ vertexColors: true }), false, false);
    for (const [mat, parts] of this.textParts) mk(parts, mat, false, false);
  }

  private buildGuards() {
    this.coneGeo = new THREE.CircleGeometry(VIEW, 14, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    for (let i = 0; i < 4; i++) {
      const model = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      model.applyLook(randomLook('worker', i % 2 === 1, () => 0.2 + i * 0.13));
      model.whenReady.then(() => model.play('idle', 0)).catch(() => {});
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.28, depthWrite: false });
      const cone = new THREE.Mesh(this.coneGeo, mat);
      cone.renderOrder = 3;
      this.group.add(model.object, cone);
      const wp = PATROL[(i * 1) % PATROL.length];
      this.guards.push({ model, cone, mat, x: wp[0], z: wp[1], yaw: 0, wp: i, pause: 0, speed: 1.5 + i * 0.1, distractT: 0, distractYaw: 0, alert: 0 });
    }
  }

  start() { this.beginHeist(); }

  stop() { if (this.active) this.fail('Heist called off'); }

  busy(): boolean { return this.active || this.getaway.on; }

  private async startWithDialogue() {
    if (this.active || this.disposed) return;
    const d = (this.game as any).dialogue;
    if (d && typeof d.play === 'function') {
      const pick = await d.play([
        { who: 'Stagehand', text: 'Stage door, folks only. The dressing rooms are off limits between shows.' },
        { who: 'player', text: 'You know what I need. Four rooms, quiet, before the curtain.', choice: [{ label: 'Work the wings', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (this.disposed || pick === 'no') return;
    }
    this.beginHeist();
  }

  private beginHeist() {
    if (this.active || this.disposed) return;
    this.active = true; this.timeLeft = HEIST_TIME; this.cleaned = 0; this.spotCd = 0;
    for (const r of this.rooms) { r.clean = false; r.ring.setColor(0x66ff99); r.ring.setVisible(true); }
    this.doorRing.setVisible(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'theatre-dressing-heist', text: 'Work the wings - 4 dressing rooms, then get away' });
    this.game.hud.toast('STAGE DOOR', 'Four dressing rooms. Stay out of the cones.');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(DOOR.x, 1, DOOR.z) });
  }

  private cleanRoom(i: number) {
    const r = this.rooms[i];
    if (!r || r.clean || !this.active) return;
    r.clean = true; this.cleaned++;
    r.ring.setColor(0x3cdc5a);
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'dressing room' });
    this.game.hud.toast(r.name.toUpperCase(), `+${PAY.job} dollars - ${this.cleaned}/4`);
    if (this.cleaned >= 4) {
      if (!this.getaway.on) {
        for (const room of this.rooms) room.ring.setVisible(false);
        this.doorRing.setVisible(false);
        this.setHud('');
        this.getaway.start(() => this.finish(true), () => this.fail('The getaway failed'));
      }
    }
  }

  private finish(ok: boolean) {
    if (!this.active) return;
    this.getaway.stop();
    this.active = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'theatre-dressing-heist' });
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'stage door heist' });
      this.game.hud.toast('ALL FOUR ROOMS', `Heist bonus +${PAY.heist} dollars`);
      if (this.cleaned > this.best) { this.best = this.cleaned; try { localStorage.setItem('havocbay-theatre-heist', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    }
    this.setHud('');
  }

  private fail(why: string) {
    if (!this.active) return;
    this.game.hud.toast('HEIST OVER', why);
    this.finish(false);
  }

  private distract(i: number) {
    const g = this.guards[i];
    if (!g || g.distractT > 0 || this.game.player.vehicle) return;
    g.distractT = 6;
    g.distractYaw = Math.atan2(this.game.player.position.x - g.x, this.game.player.position.z - g.z);
    this.game.hud.toast('PROP OFFERED', 'Stagehand distracted - 6 seconds');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private inCone(g: Guard, px: number, pz: number): boolean {
    const dx = px - g.x, dz = pz - g.z;
    if (dx * dx + dz * dz > VIEW * VIEW) return false;
    const off = Math.atan2(dx, dz) - g.yaw;
    return Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < HALF;
  }

  private coneCheck() {
    if (!this.active || this.disposed || this.game.dead || this.spotCd > 0) return;
    const p = this.game.player.position;
    for (const g of this.guards) {
      if (g.distractT > 0) continue;
      if (this.inCone(g, p.x, p.z) && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z))) {
        this.game.wanted?.addHeat(25);
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.spotCd = 6;
        this.game.hud.toast('SPOTTED IN A CONE', '+25 heat, 10 seconds lost');
        return;
      }
    }
  }

  private stepGuard(g: Guard, dt: number) {
    if (g.distractT > 0) {
      g.distractT -= dt;
      g.yaw += Math.atan2(Math.sin(g.distractYaw - g.yaw), Math.cos(g.distractYaw - g.yaw)) * Math.min(1, dt * 6);
      g.model.locomote(0);
    } else if (g.pause > 0) {
      g.pause -= dt;
      g.yaw += Math.sin(this.game.time * 0.8 + g.x) * dt * 0.7;
      g.model.locomote(0);
    } else {
      const target = PATROL[g.wp];
      const dx = target[0] - g.x, dz = target[1] - g.z;
      const d = Math.hypot(dx, dz);
      if (d < 0.6) { g.wp = (g.wp + 1) % PATROL.length; g.pause = 1.6; }
      else {
        g.x += (dx / d) * g.speed * dt;
        g.z += (dz / d) * g.speed * dt;
        const want = Math.atan2(dx, dz);
        g.yaw += Math.atan2(Math.sin(want - g.yaw), Math.cos(want - g.yaw)) * Math.min(1, dt * 5);
        g.model.locomote(g.speed);
      }
    }
    g.alert = Math.max(0, Math.min(1, g.alert + (this.inCone(g, this.game.player.position.x, this.game.player.position.z) && !this.game.player.vehicle ? 0.25 * dt : -0.6 * dt)));
    g.mat.color.setHex(g.distractT > 0 ? 0xffc833 : g.alert > 0.35 ? 0xff4433 : g.alert > 0.03 ? 0xffc833 : 0x66ff99);
    g.model.object.position.set(g.x, 0, g.z);
    g.model.object.rotation.y = g.yaw;
    g.model.update(dt);
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
  }

  update(dt: number) {
    if (this.getaway.tick(dt)) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    for (const g of this.guards) this.stepGuard(g, d);
    this.spotCd = Math.max(0, this.spotCd - dt);
    this.acc += dt;
    if (this.acc >= 1) { this.acc = 0; this.coneCheck(); }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const interact = (this.game as any).interact;
    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.fail('The curtain fell - the show went on'); }
      else this.setHud(`THEATRE ${this.cleaned}/4 - ${Math.ceil(this.timeLeft)}s left - stay out of the cones`);
      if (interact?.offer && onFoot) {
        for (let i = 0; i < this.rooms.length; i++) {
          const r = this.rooms[i];
          if (!r.clean && (p.x - r.x) ** 2 + (p.z - r.z) ** 2 < 16) {
            interact.offer({ id: `theatre-room-${i}`, x: r.x, y: 1, z: r.z, r: 4, priority: 4, label: `Search - ${r.name}`, hold: 1.5, act: () => this.cleanRoom(i) });
          }
        }
        for (let i = 0; i < this.guards.length; i++) {
          const g = this.guards[i];
          if (g.distractT <= 0 && (p.x - g.x) ** 2 + (p.z - g.z) ** 2 < 20) {
            interact.offer({ id: `theatre-prop-${i}`, x: g.x, y: 1, z: g.z, r: 4.5, priority: 2, label: 'Offer a prop to distract', act: () => this.distract(i) });
          }
        }
        const next = this.rooms.find((r) => !r.clean);
        if (next) { this.blip.x = next.x; this.blip.z = next.z; this.game.frameBlips.push(this.blip); }
      }
    } else {
      this.setHud('');
      if (interact?.offer && onFoot && this.open() && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 16) {
        interact.offer({ id: 'theatre-door', x: DOOR.x, y: 1, z: DOOR.z, r: 4, priority: 3, label: `Work the wings - ${PAY.heist} dollars, then get away`, act: () => { void this.startWithDialogue(); } });
      }
      if (this.open() && (p.x - DOOR.x) ** 2 + (p.z - DOOR.z) ** 2 < 6400) {
        this.blip.x = DOOR.x; this.blip.z = DOOR.z;
        this.game.frameBlips.push(this.blip);
      }
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, cleaned: this.cleaned, rooms: this.rooms.length, guards: this.guards.length, timeLeft: Math.ceil(this.timeLeft), open: this.open() };
  }

  dispose() {
    this.getaway.dispose();
    this.disposed = true;
    this.active = false;
    for (const c of this.cols) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.cols.length = 0;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.coneGeo?.dispose();
    for (const g of this.guards) g.mat.dispose();
    for (const r of this.rooms) r.ring.remove();
    for (const c of this.crates) c.remove();
    this.doorRing?.remove();
    this.hud?.remove();
    delete (this.game as any).theatreDressingHeist;
  }
}
