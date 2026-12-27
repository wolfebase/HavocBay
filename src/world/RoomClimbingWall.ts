/**
 * S303 - The Bayline Climbing Wall: a 20 x 12 m walk-in gym at block centre (386, 26), north door
 * at (386, 20) facing -z. Built on the Room / INTERIORS pattern (name 'Climbing' -> id 'climbing'),
 * so InteriorLife opens the door and portal-culls the room. A 6 m wall with 4 colour-coded routes
 * and 40 instanced holds, crash mats, chalk station, belay desk, shoe rack and viewing ledge.
 * DO: E at the chalk station for a 10 dollar route attempt (W rises, A/D sways, hold E to lock a
 * hold, reach the top in 4 min for 150-300 dollars); E at the belay desk for a 5-minute belay shift
 * (hold E for 2 s on 6 marked climbers in order); E at the shoe rack for a 5 dollar rental (+10 HP).
 * Perf: room kit + holds + climbers are 3 draws; climber loops skip when the player is > 600 m away.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex, mergeGeos, tint } from './Materials';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 386, CZ = 26;
const W = 20, D = 12, FY = 0.18, H = 7.0, HW = W / 2, HD = D / 2;
const WALL_Z = CZ - HD + 0.35; // climbing face plane
const ROUTE_COLS = [0xff5544, 0x33cc88, 0x3399ff, 0xffcc33];
const WOOD = 0x7a5a38, WOOD_D = 0x46331e, PALE = 0xd8d2c0, DARK = 0x30343a, GREY = 0x8a8f96;

interface HoldPos { x: number; y: number; route: number; }
interface Climber { x: number; z: number; yaw: number; kind: 'instructor' | 'belayer' | 'wall' | 'spot'; phase: number; baseY: number; }

export class RoomClimbingWall implements System {
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private roomRef!: THREE.Group;
  private matsGroup!: THREE.Group;
  private doorRing!: InstHandle;
  private holds!: THREE.InstancedMesh;
  private climbers!: THREE.InstancedMesh;
  private holdList: HoldPos[] = [];
  private people: Climber[] = [];
  private chalkPos = { x: CX - 8.2, z: CZ - 3.2 };
  private belayPos = { x: CX + 8.2, z: CZ - 3.2 };
  private shoePos = { x: CX - 4, z: CZ + 4.6 };
  private visible = false;
  private dimmed = false;
  private shoeReady = 0;
  private lastBody = '';
  private readonly dummy = new THREE.Object3D();
  private readonly col = new THREE.Color();
  // climb minigame
  private climbing = false;
  private climbT = 0; private climbY = 0.5; private sway = 0; private nextHold = 0; private lockT = 0;
  private routeHolds: number[] = [];
  // belay shift
  private belaying = false;
  private belayT = 0; private belayIdx = 0; private belayHoldT = 0; private belayTimer = 12;

  constructor(private game: Game) {
    (game as any).climbingWall = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(22,24,28,.92);border:1px solid #ffcc33;border-radius:10px;padding:12px 16px;color:#ffe9b8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,204,51,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffcc33;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#33cc88,#ffcc33)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#26302a;border:1px solid #ffcc33;border-radius:7px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildHolds();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible, x: CX, z: CZ, climbers: this.people.length, climbing: this.climbing, belaying: this.belaying, holds: this.holdList.length, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 9 && h < 22; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private near(cx: number, cz: number, r: number) { return this.dist(cx, cz) < r; }
  private pay(n: number, reason: string) { this.game.bus.emit('cash', { amount: n, reason }); }
  private toast(big: string, small: string) { this.game.bus.emit('toast', { big, small }); }

  private build() {
    const root = new THREE.Group(); root.name = 'climbing-wall-root'; this.game.gfx.scene.add(root);
    const r = new Room('Climbing', this.game.world, root, 0xffe2b8);
    this.roomRef = r.group;
    const k = r.kit;
    // floor: rubber mats in checkerboard
    for (let i = 0; i < 20; i++) for (let j = 0; j < 12; j++)
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, (i + j) % 2 ? 0x565b63 : 0x6a7078, 0, 0, 4);
    // south wall with door opening at centre (door at Z(-HD)?? no: north is -z, so door wall is Z(-HD))
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xc9bfa8); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // south wall (behind viewer)
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xc9bfa8); r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    // north wall segments either side of door + lintel above door
    for (const s of [-1, 1]) { k.box(this.X(s * 5.1), FY, this.Z(-HD), 4.9, H, 0.15, 0xc9bfa8); r.solid(this.X(s * 5.1), FY, this.Z(-HD), 2.45, H / 2, 0.08); }
    k.box(CX, FY + 3.4, this.Z(-HD), 2.2, H - 3.4, 0.15, 0xc9bfa8); r.solid(CX, FY + 3.4, this.Z(-HD), 1.1, (H - 3.4) / 2, 0.08);
    // climbing wall face: big slab + route tapes + top bar, slightly proud of north wall
    k.box(CX, FY + 3, WALL_Z, 17, 6, 0.3, 0x4a4f57);
    k.box(CX, FY + 6.05, WALL_Z, 17.4, 0.25, 0.5, WOOD_D);
    r.solid(CX, FY + 3, WALL_Z, 8.5, 3, 0.15);
    for (let ri = 0; ri < 4; ri++) {
      const x = this.X(-6.3 + ri * 4.2);
      k.box(x, FY + 3, WALL_Z + 0.18, 0.12, 6, 0.04, ROUTE_COLS[ri], 0, 1.2);
      k.box(x, FY + 6.1, WALL_Z + 0.18, 0.5, 0.18, 0.06, ROUTE_COLS[ri], 0, 1.2);
    }
    // crash mats under the wall: own group, shown only while a climb or belay run is on
    this.matsGroup = new THREE.Group();
    this.matsGroup.name = 'climbing-crash-mats';
    this.matsGroup.visible = false;
    const matCols = [0x8a3030, 0x2f6f6a, 0x2a4a8a, 0x9a8a20, 0x6a3a8a];
    for (let i = 0; i < 5; i++) {
      const mat = new THREE.Mesh(new THREE.BoxGeometry(3.0, 0.24, 2.2), mats.std({ color: matCols[i], roughness: 0.9 }));
      mat.position.set(this.X(-6.4 + i * 3.2), FY + 0.12, WALL_Z + 1.1);
      mat.castShadow = false; mat.receiveShadow = true;
      this.matsGroup.add(mat);
    }
    r.group.add(this.matsGroup);
    // chalk station (west): table, chalk bags, brush
    k.box(this.chalkPos.x, FY, this.chalkPos.z, 2.6, 0.08, 1.2, WOOD);
    for (const dx of [-1.2, 1.2]) for (const dz of [-0.5, 0.5]) k.box(this.chalkPos.x + dx, FY, this.chalkPos.z + dz, 0.09, 0.85, 0.09, WOOD_D);
    for (let i = 0; i < 5; i++) k.lump(this.chalkPos.x - 1 + i * 0.5, FY + 0.9, this.chalkPos.z, 0.14, 0.18, 0.14, 0xf4f2e8, i, 0.1);
    k.box(this.chalkPos.x + 0.8, FY + 0.9, this.chalkPos.z + 0.3, 0.5, 0.06, 0.3, GREY);
    r.solid(this.chalkPos.x, FY, this.chalkPos.z, 1.3, 0.45, 0.6); r.look(this.chalkPos.x + 1.6, FY, this.chalkPos.z, Math.PI / 2);
    // belay desk (east): desk, rope coil, device rack
    k.box(this.belayPos.x, FY, this.belayPos.z, 2.6, 0.08, 1.2, WOOD);
    for (const dx of [-1.2, 1.2]) for (const dz of [-0.5, 0.5]) k.box(this.belayPos.x + dx, FY, this.belayPos.z + dz, 0.09, 0.85, 0.09, WOOD_D);
    k.prism(this.belayPos.x - 0.7, FY + 0.95, this.belayPos.z, 0.28, 0.16, 0xffcc33, 8, 0.4);
    k.box(this.belayPos.x + 0.7, FY + 0.9, this.belayPos.z, 0.7, 0.04, 0.5, DARK);
    for (let i = 0; i < 4; i++) k.lump(this.belayPos.x + 0.4 + (i % 2) * 0.25, FY + 0.95, this.belayPos.z - 0.2 + Math.floor(i / 2) * 0.4, 0.07, 0.07, 0.07, i % 2 ? 0xff5544 : 0x33cc88, i, 0.5);
    r.solid(this.belayPos.x, FY, this.belayPos.z, 1.3, 0.45, 0.6); r.look(this.belayPos.x - 1.6, FY, this.belayPos.z, -Math.PI / 2);
    // shoe rack (south-west): slats + shoes
    for (let i = 0; i < 6; i++) {
      const x = this.shoePos.x - 2.5 + i * 1.0;
      k.box(x, FY + 0.35, this.shoePos.z, 0.9, 0.06, 0.4, WOOD_D);
      k.box(x, FY + 0.72, this.shoePos.z, 0.9, 0.06, 0.4, WOOD_D);
      k.lump(x, FY + 0.4, this.shoePos.z, 0.16, 0.08, 0.12, [0xff5544, 0x33cc88, 0x3399ff, 0xffcc33, 0xffffff, 0x30343a][i], i, 0.2);
    }
    r.solid(this.shoePos.x, FY, this.shoePos.z, 3, 0.4, 0.25); r.look(this.shoePos.x, FY, this.shoePos.z + 1, Math.PI);
    // viewing ledge (south-east): rail + steps
    k.box(this.X(5.5), FY, this.Z(4.6), 7, 0.7, 1.4, WOOD);
    k.box(this.X(5.5), FY + 0.75, this.Z(4.6), 7, 0.06, 1.4, WOOD_D);
    for (const dx of [-3.4, 3.4]) { k.box(this.X(5.5 + dx), FY + 1.3, this.Z(4.6), 0.09, 1.1, 0.09, WOOD_D); k.box(this.X(5.5 + dx), FY + 1.85, this.Z(4.6), 0.09, 0.06, 1.4, WOOD_D); }
    r.solid(this.X(5.5), FY, this.Z(4.6), 3.5, 0.35, 0.7);
    // east window + impostor (street side view)
    pane(r.ext, this.X(HW), FY + 1.6, this.Z(0), 0.05, 1.4, 3.4, 'climbing-glass');
    r.window(this.X(HW), FY + 2.3, this.Z(0), 1, 0, 1.7);
    r.impostor(glowPanel(this.X(HW + 0.2), FY + 1.6, this.Z(0), 0.05, 1.4, 3.4, 0xffd9a0, 'climbing-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0ede4, true);
    for (const u of [-7, 0, 7]) for (const v of [-3, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.4);
    r.pendant(this.X(-4), FY + H, this.Z(-2), 0.8, WOOD_D, 4.0);
    r.pendant(this.X(4), FY + H, this.Z(2), 0.8, WOOD_D, 4.0);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#1a2028'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 38px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffcc33'; g.shadowBlur = 16; g.fillStyle = '#fff6d0'; g.fillText('BAYLINE CLIMBING WALL', 320, 42);
    });
    this.signMat = mats.unique({ map: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 }); this.signMat.emissiveMap = signTex;
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.1), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'climbing-sign'; r.ext.add(sign);
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: CZ - HD - 1.5, scale: 3, color: 0xffcc33, owner: r.ext });
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.6, doorMaterial(), 0xffcc33);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.belayPos.x - 1.6, y: FY, z: this.belayPos.z, yaw: -Math.PI / 2 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    const sk = new DressKit(256); // outside: the room itself is hidden at a distance
    sk.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x4a4f57);
    roomShell(r, sk, 0xc9bfa8, false, 2);
    sk.flush(r.ext, 'climbingwall-shell', sharedDressMaterial(), 420, true);
    r.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Climbing')) this.kitMat = m.material as THREE.MeshStandardMaterial; });
  }

  private holdGeo(): THREE.BufferGeometry {
    const a = tint(new THREE.BoxGeometry(0.22, 0.14, 0.12), 0xffffff);
    const b = tint(new THREE.BoxGeometry(0.12, 0.2, 0.12).translate(0, 0.08, 0), 0xdddddd);
    return mergeGeos([a, b], true);
  }

  private buildHolds() {
    // 40 holds: 4 routes x 10, zig-zag up the wall face
    for (let ri = 0; ri < 4; ri++) for (let i = 0; i < 10; i++) {
      const x = this.X(-6.3 + ri * 4.2 + ((i % 2) ? 0.45 : -0.45) + Math.sin(i * 1.7 + ri) * 0.2);
      this.holdList.push({ x, y: FY + 0.6 + i * 0.55, route: ri });
    }
    const mat = mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.05, emissive: 0x222222, emissiveIntensity: 0.3 });
    this.holds = new THREE.InstancedMesh(this.holdGeo(), mat, this.holdList.length);
    this.holds.name = 'climbing-holds'; this.holds.frustumCulled = false;
    this.holds.castShadow = false;
    this.game.gfx.scene.add(this.holds);
    for (let i = 0; i < this.holdList.length; i++) {
      const h = this.holdList[i];
      this.dummy.position.set(h.x, h.y, WALL_Z + 0.24);
      this.dummy.rotation.set(0, 0, (i % 3 - 1) * 0.2); this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.holds.setMatrixAt(i, this.dummy.matrix);
      this.holds.setColorAt(i, this.col.setHex(ROUTE_COLS[h.route]));
    }
    if (this.holds.instanceColor) this.holds.instanceColor.needsUpdate = true;
    this.holds.instanceMatrix.needsUpdate = true;
  }

  private climberGeo(): THREE.BufferGeometry {
    const torso = tint(new THREE.BoxGeometry(0.42, 0.62, 0.24).translate(0, 0.95, 0), 0xffffff);
    const head = tint(new THREE.SphereGeometry(0.14, 8, 6).translate(0, 1.42, 0), 0xf0c8a0);
    const legL = tint(new THREE.BoxGeometry(0.16, 0.75, 0.18).translate(-0.11, 0.38, 0), 0x333344);
    const legR = tint(new THREE.BoxGeometry(0.16, 0.75, 0.18).translate(0.11, 0.38, 0), 0x333344);
    const armL = tint(new THREE.BoxGeometry(0.12, 0.55, 0.12).translate(-0.28, 1.05, 0.1), 0xffffff);
    const armR = tint(new THREE.BoxGeometry(0.12, 0.55, 0.12).translate(0.28, 1.05, 0.1), 0xffffff);
    return mergeGeos([torso, head, legL, legR, armL, armR], true);
  }

  private addPerson(x: number, z: number, yaw: number, kind: Climber['kind'], baseY = FY) {
    this.people.push({ x, z, yaw, kind, phase: this.people.length * 1.31, baseY });
  }

  private buildPeople() {
    this.addPerson(this.X(-6.3), WALL_Z + 1.0, Math.PI, 'wall', FY);          // instructor at route 0
    this.addPerson(this.belayPos.x - 1.6, this.belayPos.z, -Math.PI / 2, 'belayer');
    this.addPerson(this.X(-4.2), WALL_Z + 0.9, Math.PI, 'wall');               // route 1 climber
    this.addPerson(this.X(-0.1), WALL_Z + 0.9, Math.PI, 'wall');               // route 2 climber
    this.addPerson(this.X(4.2), WALL_Z + 0.9, Math.PI, 'wall');                // route 3 climber
    this.addPerson(this.X(-3), this.Z(2.5), Math.PI, 'spot');                 // spotters
    this.addPerson(this.X(2), this.Z(2.8), Math.PI, 'spot');
    this.addPerson(this.X(5.5), this.Z(3.4), Math.PI, 'spot');
    const mat = mats.std({ vertexColors: true, roughness: 0.7, metalness: 0.02 });
    this.climbers = new THREE.InstancedMesh(this.climberGeo(), mat, this.people.length);
    this.climbers.name = 'climbing-people'; this.climbers.frustumCulled = false;
    this.game.gfx.scene.add(this.climbers); this.climbers.count = 0; // nobody stands at (0, 0) before the first update
    const palette = [0xff5544, 0x33cc88, 0x3399ff, 0xffcc33, 0xd06ad0, 0x33cccc, 0xff8c42, 0x8a8f96];
    for (let i = 0; i < this.people.length; i++) this.climbers.setColorAt(i, this.col.setHex(palette[i % palette.length]));
    if (this.climbers.instanceColor) this.climbers.instanceColor.needsUpdate = true;
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.climbers.visible = open;
    if (!open) return;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!near && !this.climbing && !this.belaying) return;
    for (let i = 0; i < this.people.length; i++) {
      const p = this.people[i];
      let y = p.baseY, yaw = p.yaw, pitch = 0, swayX = 0;
      if (p.kind === 'wall') {
        y = p.baseY + 0.8 + (0.5 + 0.5 * Math.sin(t * 0.35 + p.phase)) * 3.4; // slow climb loop
        swayX = Math.sin(t * 0.8 + p.phase) * 0.3; pitch = 0.15;
      } else if (p.kind === 'belayer') {
        yaw = p.yaw + Math.sin(t * 1.2 + p.phase) * 0.25;
      } else if (p.kind === 'spot') {
        swayX = Math.sin(t * 0.6 + p.phase) * 0.15; yaw = p.yaw + Math.sin(t * 0.4 + p.phase) * 0.1;
      } else { yaw = p.yaw + Math.sin(t * 0.9 + p.phase) * 0.2; }
      // during a climb minigame, person 0 IS the player on the wall
      if (this.climbing && i === 0) { y = FY + this.climbY; swayX = this.sway; pitch = 0.2; }
      this.dummy.position.set(p.x + swayX, y, p.z);
      this.dummy.rotation.set(pitch, yaw, Math.sin(t * 1.3 + p.phase) * 0.04);
      this.dummy.scale.setScalar(i === this.belayIdx && this.belaying ? 1.12 : 1);
      this.dummy.updateMatrix();
      this.climbers.setMatrixAt(i, this.dummy.matrix);
    }
    this.climbers.count = this.people.length; this.climbers.instanceMatrix.needsUpdate = true;
    // highlight current target hold (route 0, index nextHold)
    if (this.climbing) {
      const idx = this.routeHolds[this.nextHold];
      if (idx !== undefined) {
        this.dummy.position.set(this.holdList[idx].x, this.holdList[idx].y, WALL_Z + 0.24);
        this.dummy.rotation.set(0, 0, Math.sin(t * 6) * 0.15); this.dummy.scale.setScalar(1.35);
        this.dummy.updateMatrix(); this.holds.setMatrixAt(idx, this.dummy.matrix); this.holds.instanceMatrix.needsUpdate = true;
      }
    }
  }

  private startClimb() {
    if (this.game.player.cash < 10) { this.toast('NOT ENOUGH CASH', 'A route attempt costs 10 dollars'); return; }
    this.pay(-10, 'climbing attempt');
    this.climbing = true; this.climbT = 0; this.climbY = 0.5; this.sway = 0; this.nextHold = 0; this.lockT = 0;
    this.routeHolds = this.holdList.filter((h) => h.route === 0).map((h) => this.holdList.indexOf(h));
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.pTitle.textContent = 'CLIMB - ROUTE RED';
    this.toast('ON THE WALL', 'W rises - A/D sway - hold E at a glowing hold');
  }

  private endClimb(win: boolean) {
    this.climbing = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (win) {
      const gain = 150 + Math.round(150 * Math.max(0, 1 - this.climbT / 240));
      this.pay(gain, 'climb route'); this.toast('TOP OUT!', `Route red cleared - +${gain} dollars`);
    } else {
      this.toast('FALL!', 'Back on the crash mats - the 10 dollars stays');
    }
  }

  private updateClimb(dt: number) {
    this.climbT += dt;
    const inp = this.game.input;
    if (inp.down('KeyW')) this.climbY = Math.min(6.0, this.climbY + dt * 1.1);
    this.sway += dt * Math.sin(this.climbT * 1.1) * 0.25;
    if (inp.down('KeyA')) this.sway -= dt * 1.4;
    if (inp.down('KeyD')) this.sway += dt * 1.4;
    this.sway = Math.max(-1.2, Math.min(1.2, this.sway));
    if (Math.abs(this.sway) > 1.05) { this.endClimb(false); return; }
    const target = this.routeHolds[this.nextHold];
    let lockMsg = '';
    if (target !== undefined) {
      const hy = this.holdList[target].y - FY;
      if (inp.down('KeyE') && Math.abs(this.climbY - hy) < 0.55 && Math.abs(this.sway) < 0.55) {
        this.lockT += dt;
        if (this.lockT >= 1) { this.nextHold++; this.lockT = 0; this.climbY = hy + 0.3; lockMsg = ' LOCKED'; }
      } else this.lockT = Math.max(0, this.lockT - dt * 2);
      // fall if pushed too far above the next hold without locking
      if (this.climbY > hy + 1.1 && !inp.down('KeyE')) { this.endClimb(false); return; }
    }
    if (this.climbT >= 240) { this.endClimb(false); return; }
    const body = `${this.nextHold}/${this.routeHolds.length} HOLDS${lockMsg} - ${Math.ceil(240 - this.climbT)} s left - sway ${Math.abs(this.sway).toFixed(1)}`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.nextHold / Math.max(1, this.routeHolds.length)) * 100}%`;
    if (this.nextHold >= this.routeHolds.length) this.endClimb(true);
  }

  private startBelay() {
    this.belaying = true; this.belayT = 0; this.belayIdx = 0; this.belayHoldT = 0; this.belayTimer = 12;
    this.panel.style.display = 'block'; this.hint.style.opacity = '0';
    this.pTitle.textContent = 'BELAY SHIFT - 6 CLIMBERS';
    this.toast('BELAY ON', 'Hold E at the desk for 2 s per climber - do not let the timer run out');
  }

  private endBelay(pay: boolean) {
    this.belaying = false; this.panel.style.display = 'none'; this.lastBody = '';
    if (pay) {
      const gain = 120 + Math.round(130 * Math.max(0, 1 - this.belayT / 300));
      this.pay(gain, 'belay shift'); this.toast('SHIFT DONE', `All 6 climbers safe - +${gain} dollars`);
    } else this.toast('BELAY FAILED', 'A climber was left hanging - no pay');
  }

  private updateBelay(dt: number) {
    this.belayT += dt;
    this.belayTimer -= dt;
    if (this.belayTimer <= 0) { this.belayTimer = 12; this.belayHoldT = 0; this.toast('LATE BELAY', 'That climber resets - keep the rope moving'); }
    if (this.game.input.down('KeyE') && this.near(this.belayPos.x, this.belayPos.z, 3.2)) {
      this.belayHoldT += dt;
      if (this.belayHoldT >= 2) {
        this.belayIdx++; this.belayHoldT = 0; this.belayTimer = 12;
        if (this.belayIdx >= 6) { this.endBelay(true); return; }
      }
    } else this.belayHoldT = Math.max(0, this.belayHoldT - dt * 2);
    if (this.belayT >= 300) { this.endBelay(false); return; }
    const body = `CLIMBER ${Math.min(6, this.belayIdx + 1)}/6 - hold E ${this.belayHoldT.toFixed(1)}/2.0 s - timer ${Math.max(0, this.belayTimer).toFixed(0)} s - ${Math.ceil(300 - this.belayT)} s left`;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.pFill.style.width = `${(this.belayIdx / 6) * 100 + (this.belayHoldT / 2) * (100 / 6)}%`;
  }

  private buyShoes() {
    if (this.game.time < this.shoeReady) { this.toast('SHOES STILL LACED', 'Grab them again in a few seconds'); return; }
    if (this.game.player.cash < 5) { this.toast('NOT ENOUGH CASH', 'A shoe rental costs 5 dollars'); return; }
    this.pay(-5, 'shoe rental');
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.shoeReady = this.game.time + 30;
    this.toast('SHOES FIT', '+10 HP - chalk up and climb');
  }

  update(dt: number) {
    const p = this.game.player.position;
    if (!this.roomRef) return;
    this.visible = this.roomRef.visible || this.climbing || this.belaying;
    if (this.matsGroup) this.matsGroup.visible = this.climbing || this.belaying;
    if (this.doorRing) this.doorRing.setVisible(this.open() && !this.climbing && !this.belaying && Math.hypot(p.x - CX, p.z - CZ) < 150);
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffcc33' });
    if (this.signMat) this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.6;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.35 : 1); }
    this.holds.visible = Math.hypot(p.x - CX, p.z - CZ) < 600;
    if (this.climbing) { this.updateClimb(dt); return; }
    if (this.belaying) { this.updateBelay(dt); return; }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'BAYLINE CLIMBING WALL - CLOSED (09:00-22:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearChalk = this.near(this.chalkPos.x, this.chalkPos.z, 2.8);
    const nearBelay = this.near(this.belayPos.x, this.belayPos.z, 2.8);
    const nearShoe = this.near(this.shoePos.x, this.shoePos.z, 2.8);
    this.hint.textContent = nearChalk ? 'E - Route attempt: 10 dollars, 4 min to the top'
      : nearBelay ? 'E - Belay shift: 5 min, 6 climbers'
      : nearShoe ? (this.game.time < this.shoeReady ? 'Shoe rack - shoes still laced' : 'E - Shoe rental: 5 dollars, +10 HP') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearChalk) this.startClimb();
    else if (nearBelay) this.startBelay();
    else if (nearShoe) this.buyShoes();
  }
}
