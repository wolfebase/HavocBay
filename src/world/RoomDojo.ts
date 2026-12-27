/**
 * S372 — The Tidewater Dojo: 20 x 12 m walk-in martial-arts hall at block
 * centre (-41, 287), north door at (-41, 279) facing -z. Room pattern
 * (id 'dojo'): sprung mat floor, centre ring, 6 weapon racks, kata wall,
 * dummy row, locker bench, tea counter. Sensei, assistant and 6 students
 * practise kata in pairs. DO: E at the mat for a 5-minute training shift
 * (A/D stance, hold E 2 s, 6 techniques in order); E in the ring for a
 * 3-round spar (A/D dodge, hold E to charge a strike); E at the tea
 * counter for a 5 dollar tea (+10 HP). Open 07:00-21:00.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from '../systems/Bank';
import { charge } from '../core/Wallet';

const CX = -41, CZ = 287;
const W = 20, D = 12, FY = 0.18, H = 3.6;
const HW = W / 2, HD = D / 2;
const WOOD = 0x8a6238, WOOD_D = 0x5e4426, CREAM = 0xf2e6c8, MAT_A = 0xd8d0b8, MAT_B = 0xc2b48f;
const STANCES = ['guard', 'jab', 'cross', 'block', 'sweep'] as const;
const TECH: { name: string; stance: number }[] = [
  { name: 'Bow and guard', stance: 0 }, { name: 'Forward jab', stance: 1 },
  { name: 'Cross strike', stance: 2 }, { name: 'High block', stance: 3 },
  { name: 'Low sweep', stance: 4 }, { name: 'Finishing guard', stance: 0 },
];
interface Person { model: CharacterModel; phase: number; role: 'sensei' | 'assistant' | 'student'; s: number; pair: number; }

export class RoomDojo implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private dummyModel: CharacterModel | null = null;
  private dummyState: 'wait' | 'lunge' | 'feint' | 'retreat' = 'wait';
  private dummyT = 2; private dummyDur = 1;
  private dummyX = CX - 1.5; private dummyZ = CZ - 1; private dummyFx = CX - 1.5; private dummyFz = CZ - 1;
  private dummyTx = CX - 1.5; private dummyTz = CZ - 1;
  private duelLeft = 0; private duelHits = 0; private duelFeints = 0;
  private people: Person[] = [];
  private opponent: Person | null = null;
  private ringPos = { x: CX + 5.5, z: CZ - 1 };
  private matPos = { x: CX - 4.5, z: CZ - 1 };
  private teaPos = { x: CX - 7.5, z: CZ + 4.2 };
  private mode: 'none' | 'train' | 'spar' | 'dummy' = 'none';
  private trainLeft = 0; private trainNext = 0; private holdT = 0; private stance = 0;
  private sparRound = 1; private sparOppHp = 3; private sparHits = 0; private sparLanded = 0; private sparCharge = 0; private sparWasE = false;
  private sparTel = 0; private sparNextAtk = 0; private sparDodgeOk = false;
  private teaCdUntil = 0;
  private visible = false; private dimmed = false; private lastBody = '';
  private doorRing!: InstHandle;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).dojo = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe8a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:440px;max-height:82vh;overflow:auto;background:rgba(36,28,18,.96);border:1px solid #f2b81e;border-radius:10px;padding:16px 18px;color:#fff3d0;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(242,184,30,.3)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:6px;color:#ffd76a';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;line-height:1.5;text-align:center;min-height:52px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:14px;margin-top:10px;background:#2a1e0c;border:1px solid #f2b81e;border-radius:7px;overflow:hidden;display:none';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#4aa84e,#ffd23f)';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open(), visible: this.visible,
      students: this.people.filter((p) => p.role === 'student').length,
      sparring: this.mode === 'spar', training: this.mode === 'train', dummyDuel: this.mode === 'dummy', dummyState: this.dummyState, duelHits: this.duelHits,
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'dojo-root'; this.game.gfx.scene.add(root);
    const r = new Room('Dojo', this.game.world, root, 0xffe2a8);
    this.room = r;
    const k = r.kit;
    // sprung mat floor: checker tatami
    for (let i = 0; i < 33; i++) for (let j = 0; j < 20; j++)
      k.box(this.X(-HW + 0.3 + i * 0.6), FY, this.Z(-HD + 0.3 + j * 0.6), 0.6, 0.02, 0.6, (i + j) % 2 ? MAT_A : MAT_B, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xe8ddc4);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xdccfb2);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
      // windows on side walls
      k.box(this.X(s * HW), FY + 1.9, this.Z(0), 0.05, 1.4, 6, 0x9ab8c4, 0, 0.2);
      r.window(this.X(s * HW), FY + 1.9, this.Z(0), s, 0, 3);
      pane(r.ext, this.X(s * HW), FY + 1.2, this.Z(0), 0.04, 1.4, 6, 'dojo-glass');
      r.impostor(glowPanel(this.X(s * HW), FY + 1.2, this.Z(0), 0.04, 1.4, 6, 0xffd9a0, 'dojo-impostor'));
    }
    // north wall with door gap at u=0
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.2), FY, this.Z(-HD), 8.7, H, 0.15, 0xe8ddc4);
      r.solid(this.X(s * 5.2), FY, this.Z(-HD), 4.35, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0xe8ddc4);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4ecd8, true);
    for (const u of [-7, 0, 7]) r.pendant(this.X(u), FY + H, this.Z(0), 0.7, 0x3a2c14, 3.8);
    r.panel(this.X(-3), FY + H, this.Z(3.5), 1.4, 0.7, 4.2);
    r.panel(this.X(4), FY + H, this.Z(-3.5), 1.4, 0.7, 4.2);
    // centre ring: raised mat circle + rope posts
    k.box(this.ringPos.x, FY + 0.06, this.ringPos.z, 6, 0.12, 6, 0xc84a3a, 0, 0.25);
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      k.prism(this.ringPos.x + Math.cos(a) * 3.1, FY + 0.5, this.ringPos.z + Math.sin(a) * 3.1, 0.12, 0.9, WOOD_D, 8);
      k.box(this.ringPos.x + Math.cos(a) * 3.1, FY + 1.05, this.ringPos.z + Math.sin(a) * 3.1, 0.34, 0.34, 0.34, 0xf2d23a);
    }
    r.look(this.ringPos.x, FY, this.ringPos.z, 0);
    // 6 weapon racks along west wall
    for (let i = 0; i < 6; i++) {
      const z = this.Z(-4.5 + i * 1.8);
      k.box(this.X(-HW + 0.35), FY, z, 0.3, 1.1, 1.4, WOOD);
      k.box(this.X(-HW + 0.35), FY + 1.15, z, 0.3, 0.06, 1.4, WOOD_D);
      for (let j = 0; j < 3; j++) k.box(this.X(-HW + 0.4), FY + 0.55, z - 0.45 + j * 0.45, 0.04, 1.0, 0.06, j % 2 ? 0xb8b8c0 : 0x6a4a2a);
    }
    r.look(this.X(-HW + 1.2), FY, CZ, -Math.PI / 2);
    // kata wall: framed diagrams on east wall
    const kataTex = canvasTex(512, 128, (g) => {
      g.fillStyle = '#f2e6c8'; g.fillRect(0, 0, 512, 128);
      g.strokeStyle = '#8a6238'; g.lineWidth = 4; g.strokeRect(8, 8, 496, 112);
      g.font = 'bold 34px Georgia, serif'; g.textAlign = 'center'; g.fillStyle = '#3a2c14';
      g.fillText('KATA  ·  HEIAN  ·  KUSANKU  ·  BASSAI', 256, 52);
      g.font = 'bold 22px Georgia, serif'; g.fillText('BOW  ·  GUARD  ·  STRIKE  ·  BLOCK  ·  SWEEP', 256, 94);
    });
    const kata = new THREE.Mesh(new THREE.PlaneGeometry(6, 1.5),
      (() => { const m = mats.unique({ map: kataTex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.6 }); m.emissiveMap = kataTex; return m; })());
    kata.position.set(this.X(HW - 0.1), FY + 2.1, CZ); kata.rotation.y = -Math.PI / 2;
    kata.name = 'dojo-kata-wall'; r.group.add(kata);
    // belt board on south wall
    const beltTex = canvasTex(512, 128, (g) => {
      g.fillStyle = '#3a2c14'; g.fillRect(0, 0, 512, 128);
      const cols = ['#f2f2f2', '#3a6ad8', '#e8a83a', '#c84a3a', '#6a2a8a', '#1a1a1a'];
      cols.forEach((c, i) => { g.fillStyle = c; g.fillRect(24 + i * 80, 42, 56, 22); });
      g.font = 'bold 30px Georgia, serif'; g.fillStyle = '#ffd76a'; g.textAlign = 'center';
      g.fillText('BELT BOARD', 256, 34);
      g.font = 'bold 18px Georgia, serif'; g.fillStyle = '#fff3d0';
      g.fillText('WHITE  BLUE  BROWN  RED  PURPLE  BLACK', 256, 98);
    });
    const belt = new THREE.Mesh(new THREE.PlaneGeometry(5, 1.25),
      (() => { const m = mats.unique({ map: beltTex, emissive: 0xffffff, emissiveIntensity: 0.35, roughness: 0.6 }); m.emissiveMap = beltTex; return m; })());
    belt.position.set(CX, FY + 2.1, this.Z(HD - 0.1)); belt.rotation.y = Math.PI;
    belt.name = 'dojo-belt-board'; r.group.add(belt);
    // training dummies: one InstancedMesh of standing bags
    const dummyGeo = new THREE.CapsuleGeometry(0.22, 1.1, 3, 8);
    const dummyMesh = new THREE.InstancedMesh(dummyGeo, mats.std({ roughness: 0.7 }), 4);
    dummyMesh.name = 'dojo-dummies';
    for (let i = 0; i < 4; i++) {
      const x = this.X(-8.5 + i * 1.6), z = this.Z(-4.5);
      this.dummy.position.set(x, FY + 0.8, z); this.dummy.rotation.set(0, 0, 0); this.dummy.scale.setScalar(1);
      this.dummy.updateMatrix(); dummyMesh.setMatrixAt(i, this.dummy.matrix);
      dummyMesh.setColorAt(i, this.col.setHex([0x8a5a3a, 0x5a7a8a, 0x8a3a3a, 0x6a6a4a][i]));
      k.box(x, FY, z, 0.5, 0.12, 0.5, WOOD_D);
    }
    dummyMesh.instanceMatrix.needsUpdate = true;
    if (dummyMesh.instanceColor) dummyMesh.instanceColor.needsUpdate = true;
    r.group.add(dummyMesh);
    // locker bench + tea counter
    k.box(this.X(-3.5), FY, this.Z(HD - 1), 6, 0.5, 0.9, WOOD_D);
    for (let i = 0; i < 6; i++) k.box(this.X(-6 + i * 1.1), FY + 0.5, this.Z(HD - 1), 0.95, 0.9, 0.85, i % 2 ? 0x7a5a34 : 0x9a7a4a);
    k.box(this.teaPos.x, FY, this.teaPos.z, 3.4, 0.9, 1.1, WOOD);
    k.box(this.teaPos.x, FY + 0.9, this.teaPos.z, 3.6, 0.06, 1.3, CREAM, 0, 0.5);
    for (let i = 0; i < 4; i++) k.lump(this.teaPos.x - 1.2 + i * 0.8, FY + 1.02, this.teaPos.z, 0.13, 0.11, 0.13, 0x4aa84e, 0, 0.4);
    k.lump(this.teaPos.x + 1.3, FY + 1.02, this.teaPos.z, 0.14, 0.12, 0.14, 0xf2d23a, 0, 0.7);
    r.solid(this.teaPos.x, FY, this.teaPos.z, 1.7, 0.45, 0.55);
    r.look(this.teaPos.x, FY, this.teaPos.z - 1.4, Math.PI);
    // training marker
    const marker = new THREE.Mesh(new THREE.BoxGeometry(0.14, 0.8, 0.14),
      mats.std({ color: 0xffd23f, emissive: 0xffa020, emissiveIntensity: 1.8, roughness: 0.4 }));
    marker.visible = false; marker.name = 'dojo-mat-marker'; r.group.add(marker);
    this.markerRef = marker;
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), WOOD);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(-2), y: FY, z: this.Z(-3), yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Dojo@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H + 0.1, CZ, W + 0.3, 0.14, D + 0.3, WOOD_D);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.17, CZ, 0.2, 0.4, D + 0.3, 0xf2b81e); ex.box(CX, FY + H + 0.17, this.Z(s * (HD + 0.05)), W + 0.3, 0.4, 0.2, 0xf2b81e); }
    // Sunset Shore front: sand stucco north face either side of the door, gold door frame + lintel
    for (const s of [-1, 1]) ex.box(this.X(s * 5.2), FY, this.Z(-HD) - 0.12, 8.7, H + 0.1, 0.12, 0xd9b98a);
    ex.box(CX, FY + 2.6, this.Z(-HD) - 0.12, 2.6, H - 2.6, 0.12, 0xd9b98a);
    for (const s of [-1, 1]) ex.box(this.X(s * 1.18), FY, this.Z(-HD) - 0.2, 0.18, 2.5, 0.1, 0xf2b81e);
    ex.box(CX, FY + 2.52, this.Z(-HD) - 0.2, 2.6, 0.14, 0.1, 0xf2b81e);
    ex.box(CX, FY, this.Z(-HD) - 0.2, 2.6, 0.14, 0.1, 0xf2b81e);
    roomShell(r, ex, 0xd9b98a, false, 2);
    ex.flush(r.ext, 'dojo-shell', sharedDressMaterial(), 420, true);
    // At rest the north front is only the DOJO neon and one 2.2 m ring on the pavement by the door.
    props.add(r.ext, 'neon', { x: CX, y: FY + H + 0.6, z: this.Z(-HD) - 0.35, rotY: Math.PI, text: 'DOJO', color: 0xf2b81e });
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: this.Z(-HD) - 1.6, scale: 2.2, color: 0xf2b81e, owner: r.ext });
    props.add(r.group, 'desk', { x: this.X(HW - 1.2), y: FY, z: this.Z(HD - 1.4), rotY: -Math.PI / 2, text: 'KATA' });
  }
  private markerRef!: THREE.Mesh;

  private person(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'walk', role: Person['role']): Person {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z); m.object.rotation.y = yaw; m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    const p: Person = { model: m, phase: this.people.length * 1.31, role, s: this.people.length * 2.1, pair: Math.floor(this.people.length / 2) };
    this.people.push(p);
    return p;
  }

  private buildPeople() {
    // The moving dummy: one rival CharacterModel on the mat, lunging / feinting / retreating on its own
    const dm = new CharacterModel(MODELS.man);
    dm.applyLook(randomLook('worker', false, () => 0.42));
    dm.object.position.set(this.dummyX, FY, this.dummyZ);
    dm.object.visible = false;
    this.room.group.add(dm.object);
    dm.whenReady.then(() => dm.play('idle', 0)).catch(() => {});
    this.dummyModel = dm;
    this.person(false, this.X(-2), this.Z(-3), 0, 'idle', 'sensei');
    this.person(true, this.X(1), this.Z(-3), 0, 'idle', 'assistant');
    const spots: [number, number][] = [[-6, -1], [-4.5, -2.5], [-6, 2], [-4.5, 0.5], [2, 2], [3.5, 1]];
    spots.forEach(([u, v], i) => this.person(i % 2 === 1, this.X(u), this.Z(v), i % 2 ? 0 : Math.PI, 'idle', 'student'));
    this.opponent = this.people[3]; // a student steps into the ring for spars
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    for (const p of this.people) {
      p.model.object.visible = open && !(this.mode === 'spar' && p === this.opponent);
      if (!open) continue;
      p.model.update(dt);
      if (p.role === 'student') {
        p.s += dt;
        const bx = -5.25 + Math.sin(p.phase * 2) * 0.8, bz = -1.25 + Math.cos(p.phase * 3) * 0.8;
        p.model.object.position.set(this.X(bx + Math.sin(p.s * 0.9 + p.phase) * 0.35), FY, this.Z(bz + Math.cos(p.s * 0.7 + p.phase) * 0.3));
        p.model.object.rotation.y = Math.sin(p.s * 0.9 + p.phase) > 0 ? Math.PI / 2 : -Math.PI / 2;
      } else if (p.role === 'sensei') {
        p.model.object.rotation.y = Math.sin(t * 0.4 + p.phase) * 0.4;
      }
    }
    if (this.mode === 'train') {
      this.markerRef.visible = true;
      this.markerRef.position.set(this.matPos.x, FY + 0.8, this.matPos.z);
      this.markerRef.scale.setScalar(1.25 + Math.sin(t * 6) * 0.2);
    } else if (this.mode === 'spar' && this.opponent) {
      this.opponent.model.object.visible = true;
      const p = this.game.player.position;
      this.opponent.model.object.position.set(this.ringPos.x + Math.sin(t * 1.2) * 1.2, FY, this.ringPos.z + Math.cos(t * 1.1) * 1.0);
      this.opponent.model.object.rotation.y = Math.atan2(p.x - this.opponent.model.object.position.x, p.z - this.opponent.model.object.position.z);
      this.opponent.model.update(dt);
    } else this.markerRef.visible = false;
  }

  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.panel.style.display = 'block';
  }
  private setBody(s: string) { if (s !== this.lastBody) { this.pBody.textContent = s; this.lastBody = s; } }

  private startTrain() {
    this.mode = 'train'; this.trainLeft = 300; this.trainNext = 0; this.holdT = 0; this.stance = 0;
    this.pBar.style.display = 'block'; this.panel.style.display = 'block';
    this.showPanel('DOJO TRAINING', 'A/D picks a stance, hold E 2 s on the mat marker');
    this.game.bus.emit('toast', { big: 'TRAINING', small: '6 techniques in order — sensei watches' });
  }
  private endTrain(pay: boolean) {
    const done = this.trainNext;
    this.mode = 'none'; this.holdT = 0; this.pBar.style.display = 'none'; this.panel.style.display = 'none';
    if (pay && done >= TECH.length) {
      const amount = 150 + Math.round((this.trainLeft / 300) * 150);
      this.game.bus.emit('cash', { amount, reason: 'dojo training' });
      this.game.bus.emit('toast', { big: 'KATA COMPLETE', small: `All 6 techniques: +${amount} dollars` });
    } else if (pay && done > 0) {
      const amount = 20 * done;
      this.game.bus.emit('cash', { amount, reason: 'dojo training (partial)' });
      this.game.bus.emit('toast', { big: 'TRAINING DONE', small: `${done}/6 techniques: +${amount} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'TRAINING OVER', small: 'No techniques landed — no pay' });
    else this.game.bus.emit('toast', { big: 'TRAINING ABANDONED', small: 'The mat goes quiet' });
  }
  private updateTrain(dt: number) {
    this.trainLeft -= dt;
    if (this.trainLeft <= 0) { this.endTrain(true); return; }
    if (this.game.input.pressed('KeyA')) this.stance = (this.stance + STANCES.length - 1) % STANCES.length;
    if (this.game.input.pressed('KeyD')) this.stance = (this.stance + 1) % STANCES.length;
    const tech = TECH[this.trainNext];
    if (!tech) { this.endTrain(true); return; }
    if (this.dist(this.matPos.x, this.matPos.z) < 2.4 && this.game.input.down('KeyE')) {
      this.holdT += dt;
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      this.setBody(`TECHNIQUE ${this.trainNext + 1}/6 — ${tech.name.toUpperCase()} needs ${STANCES[tech.stance].toUpperCase()} — you hold ${STANCES[this.stance].toUpperCase()} — HOLD E ${(this.holdT / 2 * 100).toFixed(0)}% — ${Math.ceil(this.trainLeft)} s left`);
      if (this.holdT >= 2) {
        if (this.stance === tech.stance) {
          this.trainNext++;
          this.game.bus.emit('toast', { big: 'TECHNIQUE CLEAN', small: `${this.trainNext}/6 — ${tech.name}` });
        } else {
          this.game.bus.emit('toast', { big: 'WRONG STANCE', small: `${tech.name} needs ${STANCES[tech.stance]} — resets` });
        }
        this.holdT = 0; this.pFill.style.width = '0%';
        if (this.trainNext >= TECH.length) this.endTrain(true);
      }
    } else {
      this.holdT = Math.max(0, this.holdT - dt * 2);
      this.pFill.style.width = `${(this.holdT / 2 * 100).toFixed(0)}%`;
      this.setBody(`TECHNIQUE ${this.trainNext + 1}/6 — ${tech.name.toUpperCase()} needs ${STANCES[tech.stance].toUpperCase()} — A/D: ${STANCES[this.stance].toUpperCase()} — go to the mat marker — ${Math.ceil(this.trainLeft)} s left`);
    }
  }

  private startSpar() {
    this.mode = 'spar'; this.sparRound = 1; this.sparOppHp = 3; this.sparHits = 0; this.sparLanded = 0;
    this.sparCharge = 0; this.sparWasE = false; this.sparTel = 0; this.sparNextAtk = 2.5; this.sparDodgeOk = false;
    this.pBar.style.display = 'block'; this.panel.style.display = 'block';
    this.showPanel('SPAR — ROUND 1', 'Hold E to charge, release to strike. Dodge with A/D when the opponent telegraphs.');
    this.game.bus.emit('toast', { big: 'SPAR STARTS', small: '3 rounds — win all 3 to earn your pay' });
  }
  private endSpar(win: boolean) {
    this.mode = 'none'; this.sparCharge = 0; this.pBar.style.display = 'none'; this.panel.style.display = 'none';
    if (win) {
      const amount = 150 + this.sparLanded * 10;
      this.game.bus.emit('cash', { amount, reason: 'dojo spar win' });
      this.game.bus.emit('toast', { big: 'SPAR WON', small: `All 3 rounds: +${amount} dollars` });
    } else this.game.bus.emit('toast', { big: 'SPAR LOST', small: 'Three hits taken — the sensei shakes your hand anyway' });
  }
  private updateSpar(dt: number) {
    const eDown = this.game.input.down('KeyE');
    if (eDown && !this.sparWasE) this.sparCharge = 0;
    if (eDown) this.sparCharge += dt;
    if (!eDown && this.sparWasE && this.sparCharge > 0.35) {
      if (this.sparCharge >= 0.9) {
        this.sparOppHp--; this.sparLanded++;
        this.sparHits++;
        this.game.bus.emit('toast', { big: 'STRIKE LANDS', small: `Opponent HP ${Math.max(0, this.sparOppHp)}/3` });
        if (this.sparOppHp <= 0) {
          if (this.sparRound >= 3) { this.endSpar(true); return; }
          this.sparRound++; this.sparOppHp = 3; this.sparNextAtk = 2;
          this.showPanel(`SPAR — ROUND ${this.sparRound}`, 'Next round — hold E to charge, release to strike');
        }
      } else this.game.bus.emit('toast', { big: 'STRIKE SHORT', small: 'Charge E longer than 0.9 s to land it' });
    }
    this.sparWasE = eDown;
    // opponent telegraphs, then strikes unless dodged
    if (this.sparTel > 0) {
      this.sparTel -= dt;
      if (this.game.input.pressed('KeyA') || this.game.input.pressed('KeyD')) this.sparDodgeOk = true;
      this.setBody(`ROUND ${this.sparRound}/3 — OPPONENT TELEGRAPHS! Press A/D to dodge — HP you ${3 - this.sparHits > 0 ? 3 - this.sparHits : 3} / foe ${this.sparOppHp}`);
      if (this.sparTel <= 0) {
        if (!this.sparDodgeOk) {
          this.sparHits++;
          this.game.bus.emit('toast', { big: 'HIT TAKEN', small: `${this.sparHits}/3 hits — dodge with A/D at the telegraph` });
          if (this.sparHits >= 3) { this.endSpar(false); return; }
        } else this.game.bus.emit('toast', { big: 'DODGED', small: 'Clean footwork' });
        this.sparNextAtk = 2 + Math.random() * 1.5;
      }
    } else {
      this.sparNextAtk -= dt;
      if (this.sparNextAtk <= 0) { this.sparTel = 1.1; this.sparDodgeOk = false; }
      this.setBody(`ROUND ${this.sparRound}/3 — hold E to charge, release to strike (foe HP ${this.sparOppHp}/3, you have taken ${this.sparHits}/3)`);
    }
    this.pFill.style.width = `${Math.min(100, this.sparCharge / 1.2 * 100).toFixed(0)}%`;
  }

  private clampDummy(x: number, z: number) {
    return { x: Math.max(CX - 8.5, Math.min(CX + 8.5, x)), z: Math.max(CZ - 4.5, Math.min(CZ + 4.5, z)) };
  }
  /** The dummy lunges toward the player, feints sideways, then retreats home — every 3 to 5 s. */
  private stepDummy(dt: number) {
    const m = this.dummyModel; if (!m) return;
    const p = this.game.player.position;
    this.dummyT -= dt;
    if (this.dummyState === 'wait' && this.dummyT <= 0) {
      this.dummyFx = this.dummyX; this.dummyFz = this.dummyZ;
      const dx = p.x - this.dummyX, dz = p.z - this.dummyZ, d = Math.hypot(dx, dz) || 1;
      if (Math.random() < 0.6) {
        this.dummyState = 'lunge'; this.dummyDur = 0.9; this.dummyT = this.dummyDur;
        const step = Math.min(2.2, Math.max(0.6, d - 1.2));
        const t = this.clampDummy(this.dummyX + (dx / d) * step, this.dummyZ + (dz / d) * step);
        this.dummyTx = t.x; this.dummyTz = t.z;
      } else {
        this.dummyState = 'feint'; this.dummyDur = 0.7; this.dummyT = this.dummyDur;
        const t = this.clampDummy(this.dummyX - (dz / d) * 1.2, this.dummyZ + (dx / d) * 1.2);
        this.dummyTx = t.x; this.dummyTz = t.z;
      }
      m.play('punch', 0.08, true);
    } else if (this.dummyState === 'lunge' || this.dummyState === 'feint') {
      const k = this.dummyDur > 0 ? Math.min(1, 1 - this.dummyT / this.dummyDur) : 1;
      this.dummyX = this.dummyFx + (this.dummyTx - this.dummyFx) * k;
      this.dummyZ = this.dummyFz + (this.dummyTz - this.dummyFz) * k;
      if (this.dummyT <= 0) { this.dummyState = 'retreat'; this.dummyFx = this.dummyX; this.dummyFz = this.dummyZ; this.dummyTx = CX - 1.5; this.dummyTz = CZ - 1; this.dummyDur = 0.6; this.dummyT = this.dummyDur; m.play('walk', 0.08); }
    } else if (this.dummyState === 'retreat') {
      const k = this.dummyDur > 0 ? Math.min(1, 1 - this.dummyT / this.dummyDur) : 1;
      this.dummyX = this.dummyFx + (this.dummyTx - this.dummyFx) * k;
      this.dummyZ = this.dummyFz + (this.dummyTz - this.dummyFz) * k;
      if (this.dummyT <= 0) { this.dummyX = CX - 1.5; this.dummyZ = CZ - 1; this.dummyState = 'wait'; this.dummyT = 3 + Math.random() * 2; m.play('idle', 0.15); }
    }
    m.object.position.set(this.dummyX, FY, this.dummyZ);
    m.object.rotation.y = Math.atan2(p.x - this.dummyX, p.z - this.dummyZ);
    m.update(dt);
  }
  private startDummyDuel() {
    if (!charge(this.game, PAY.petty, 'moving dummy spar')) { this.game.bus.emit('toast', { big: 'DUMMY SPAR', small: `Needs ${PAY.petty} dollars` }); return; }
    this.mode = 'dummy'; this.duelLeft = 90; this.duelHits = 0; this.duelFeints = 0;
    this.dummyX = CX - 1.5; this.dummyZ = CZ - 1; this.dummyState = 'wait'; this.dummyT = 1;
    this.pBar.style.display = 'block'; this.panel.style.display = 'block';
    this.showPanel('MOVING DUMMY', 'Strike only when the dummy lunges. A feint costs 10 s. 6 clean hits win.');
    this.game.bus.emit('toast', { big: 'DUMMY SPAR', small: `90 seconds — ${PAY.petty} dollars in, ${PAY.job} dollars for 6 clean hits` });
  }
  private endDummyDuel(win: boolean) {
    this.mode = 'none'; this.pBar.style.display = 'none'; this.panel.style.display = 'none';
    if (win) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'moving dummy spar' });
      this.game.bus.emit('toast', { big: 'DUMMY BEATEN', small: `6 clean hits: +${PAY.job} dollars` });
    } else this.game.bus.emit('toast', { big: 'DUMMY SPAR OVER', small: `${this.duelHits}/6 clean hits — the dummy keeps the mat` });
  }
  private strikeDummy() {
    if (this.dummyState === 'lunge') {
      this.duelHits++;
      this.game.bus.emit('toast', { big: 'CLEAN HIT', small: `${this.duelHits}/6 — the dummy stumbles back` });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: this.game.player.position });
      this.dummyState = 'retreat'; this.dummyFx = this.dummyX; this.dummyFz = this.dummyZ; this.dummyTx = CX - 1.5; this.dummyTz = CZ - 1; this.dummyDur = 0.6; this.dummyT = this.dummyDur;
      if (this.dummyModel) this.dummyModel.play('walk', 0.08);
      if (this.duelHits >= 6) this.endDummyDuel(true);
    } else if (this.dummyState === 'feint') {
      this.duelFeints++; this.duelLeft -= 10;
      this.game.bus.emit('toast', { big: 'FEINT!', small: 'You swung at air — 10 seconds gone' });
      this.dummyState = 'retreat'; this.dummyFx = this.dummyX; this.dummyFz = this.dummyZ; this.dummyTx = CX - 1.5; this.dummyTz = CZ - 1; this.dummyDur = 0.6; this.dummyT = this.dummyDur;
      if (this.dummyModel) this.dummyModel.play('walk', 0.08);
      if (this.duelLeft <= 0) this.endDummyDuel(false);
    }
  }
  private updateDummyDuel(dt: number) {
    this.duelLeft -= dt;
    if (this.duelLeft <= 0) { this.endDummyDuel(false); return; }
    this.setBody(`DUMMY ${this.duelHits}/6 CLEAN — ${Math.ceil(this.duelLeft)} s left${this.dummyState === 'lunge' ? ' — STRIKE NOW!' : this.dummyState === 'feint' ? ' — strike?' : ' — wait for the lunge'}`);
    this.pFill.style.width = `${Math.min(100, Math.max(0, this.duelLeft / 90 * 100)).toFixed(0)}%`;
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#f2b81e' });
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.32 : 1); }
    if (this.dummyModel) this.dummyModel.object.visible = this.open() && Math.hypot(p.x - CX, p.z - CZ) < 600;
    if (this.mode === 'train') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endTrain(false); return; }
      this.updateTrain(dt); this.hint.style.opacity = '0'; return;
    }
    if (this.mode === 'spar') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endSpar(false); return; }
      this.updateSpar(dt); this.hint.style.opacity = '0'; return;
    }
    if (this.mode === 'dummy') {
      if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle || !this.open()) { this.endDummyDuel(false); return; }
      this.stepDummy(dt); this.updateDummyDuel(dt); this.hint.style.opacity = '0';
      if (this.mode !== 'dummy') return;
      const dDummy = Math.hypot(p.x - this.dummyX, p.z - this.dummyZ);
      if ((this.dummyState === 'lunge' || this.dummyState === 'feint') && dDummy < 3.5)
        (this.game as any).interact?.offer({ id: 'dojo-dummy-strike', x: this.dummyX, y: 1, z: this.dummyZ, r: 3.5, priority: 6,
          label: this.dummyState === 'lunge' ? `Strike the lunging dummy — ${this.duelHits}/6` : `Strike the dummy — ${this.duelHits}/6`, act: () => this.strikeDummy() });
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (this.open() && this.dummyModel) this.stepDummy(dt);
    if (!this.open()) {
      this.hint.textContent = 'TIDEWATER DOJO — SHUT (07:00-21:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    this.hint.style.opacity = '0';
    if (!this.game.player.vehicle && !this.game.dead) {
      const nearMat = this.dist(this.matPos.x, this.matPos.z) < 2.6;
      const nearRing = this.dist(this.ringPos.x, this.ringPos.z) < 3.2;
      const nearTea = this.dist(this.teaPos.x, this.teaPos.z - 1.4) < 2.6;
      const nearDummy = Math.hypot(p.x - this.dummyX, p.z - this.dummyZ) < 3.5;
      if (nearMat) (this.game as any).interact?.offer({ id: 'dojo-kata', x: this.matPos.x, y: 1, z: this.matPos.z, r: 3, priority: 3, label: 'Kata training — 6 techniques', act: () => this.startTrain() });
      if (nearDummy) (this.game as any).interact?.offer({ id: 'dojo-dummy', x: this.dummyX, y: 1, z: this.dummyZ, r: 3.5, priority: 4, label: `Moving dummy spar — ${PAY.petty} dollars, 6 clean hits`, act: () => this.startDummyDuel() });
      if (nearRing) (this.game as any).interact?.offer({ id: 'dojo-spar', x: this.ringPos.x, y: 1, z: this.ringPos.z, r: 3.5, priority: 4, label: 'Spar — 3 rounds', act: () => this.startSpar() });
      if (nearTea) (this.game as any).interact?.offer({ id: 'dojo-tea', x: this.teaPos.x, y: 1, z: this.teaPos.z - 1.4, r: 3, priority: 3, label: 'Tea · 5 dollars · +10 HP', act: () => {
        if (this.game.time < this.teaCdUntil) this.game.bus.emit('toast', { big: 'TEA', small: 'The kettle needs a moment' });
        else if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'TEA', small: 'Tea is 5 dollars' });
        else {
          this.game.bus.emit('cash', { amount: -5, reason: 'dojo tea' });
          this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + 10);
          this.teaCdUntil = this.game.time + 30;
          this.game.bus.emit('toast', { big: 'TEA', small: 'Green tea — +10 HP' });
        }
      } });
    }
  }
}
