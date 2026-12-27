/**
 * S321 - The Human Library: a 20 x 12 m walk-in human library on Sunset Shore.
 * The spec plot (82, 287) is already taken by RoomToyStore, so the room uses the
 * nearest free pad, block centre (212, 348), north door at (212, 342) facing -z.
 * Built on the Room / INTERIORS pattern (id 'humanlibrary'), so InteriorLife
 * opens the door and portal-culls the room. Inside: 6 person-shelves with name
 * cards, 4 reading tables, a borrowing desk, a quiet room with a tea counter
 * and a return trolley; a librarian and 6 borrowable people on 10:00-21:00
 * routines. DO: E at the desk borrows a person for 10 dollars for 15 real
 * minutes - sit beside them and answer a 3-question chat (A/D to pick, E to
 * answer); 2+ correct pays 50-100 dollars plus a hint blip, returning early
 * refunds half. E at the tea counter: 5 dollars, +10 HP. debug() for the test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';

const CX = 212, CZ = 348;
const W = 20, D = 12, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5a38, WOOD_D = 0x543e24, CREAM = 0xe8e0d0, TEAL = 0x1f8a96, GOLD = 0xd8a838, PLUM = 0x6b4a6b;
const TABLES: [number, number][] = [[-5, -2.2], [5, -2.2], [-5, 2.2], [5, 2.2]];
const TARGETS = [
  { name: 'JEWELRY STORE', x: 205, z: 123 }, { name: 'THE FENCE', x: -164, z: -82 },
  { name: 'IRONWORKS GYM', x: -123, z: 41 }, { name: 'HARBOR MARKET', x: -287, z: 41 },
  { name: 'KART CIRCUIT', x: 451, z: -41 }, { name: 'FERRY PIER', x: 262, z: 640 },
];
interface Borrowable {
  name: string; title: string; female: boolean; x: number; z: number; yaw: number;
  model: CharacterModel; phase: number;
  qs: { q: string; opts: string[]; ok: number }[];
}
const PEOPLE: { name: string; title: string; female: boolean; qs: Borrowable['qs'] }[] = [
  { name: 'MARLOWE', title: 'Retired Sailor', female: false, qs: [
    { q: 'What did the tide teach you first?', opts: ['It never asks twice', 'It always comes back', 'It only takes'], ok: 1 },
    { q: 'Best harbour in the bay?', opts: ['Rust Docks', 'Fortuna', 'Sunset Shore'], ok: 1 },
    { q: 'A good sailor trusts...', opts: ['Charts alone', 'The wind and the hull', 'Shouted orders'], ok: 1 } ] },
  { name: 'NURSE INES', title: 'Night-Shift Nurse', female: true, qs: [
    { q: 'First rule on a night shift?', opts: ['Coffee first, always', 'Sleep is a myth', 'Charts before gossip'], ok: 0 },
    { q: 'What keeps you calm at 3 AM?', opts: ['Bright lights', 'A slow breath', 'Loud music'], ok: 1 },
    { q: 'Best advice for a bad night?', opts: ['Push through', 'Rest, then help', 'Ignore it'], ok: 1 } ] },
  { name: 'DANNY', title: 'Retired Getaway Driver', female: false, qs: [
    { q: 'Your best escape route?', opts: ['The long way round', 'Straight, then gone', 'Through the market'], ok: 1 },
    { q: 'Why did you quit?', opts: ['Boredom', 'The sirens got personal', 'A better garage'], ok: 1 },
    { q: 'One rule for any chase?', opts: ['Never brake early', 'Watch the mirrors', 'Floor it'], ok: 1 } ] },
  { name: 'CHEF ROSA', title: 'Street Chef', female: true, qs: [
    { q: 'Secret ingredient?', opts: ['Salt, always', 'Smoke', 'Patience'], ok: 0 },
    { q: 'Favourite dish to feed a crowd?', opts: ['Soup', 'Grilled corn', 'Whatever is left'], ok: 1 },
    { q: 'What does a busy stall teach?', opts: ['Speed is everything', 'Listen to the crowd', 'Never sit'], ok: 1 } ] },
  { name: 'ASTRONOMER ODD', title: 'Harbour Astronomer', female: false, qs: [
    { q: 'Best night to watch the sky?', opts: ['Full moon', 'Clear and dark', 'Stormy'], ok: 1 },
    { q: 'What do shooting stars do?', opts: ['Grant wishes', 'Mark old comets', 'Warn sailors'], ok: 1 },
    { q: 'Your favourite constellation?', opts: ['The bay lights', 'The Southern Cross', 'None, just stars'], ok: 1 } ] },
  { name: 'TRAINER BEL', title: 'Rescue Dog Trainer', female: true, qs: [
    { q: 'First step with a stray?', opts: ['Feed fast', 'Sit still and wait', 'Whistle loud'], ok: 1 },
    { q: 'What do dogs read first?', opts: ['Your words', 'Your hands and heart', 'Your shoes'], ok: 1 },
    { q: 'Best reward for a good fetch?', opts: ['A treat', 'A game', 'A pat and a run'], ok: 2 } ] },
];

export class RoomHumanLibrary implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pOpts: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private doorRing!: InstHandle;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private librarian!: CharacterModel;
  private people: Borrowable[] = [];
  private ring!: THREE.Mesh;
  private deskPos = { x: CX + 6.5, z: CZ - 4.4 };
  private teaPos = { x: CX + 8.2, z: CZ + 4.6 };
  private borrowed = -1; // index into people, -1 = none
  private borrowedUntil = 0;
  private chatting = false;
  private chatQ = 0;
  private chatSel = 0;
  private chatScore = 0;
  private chatDone = false;
  private hintUntil = 0;
  private hintIdx = 0;
  private lastTea = 0;
  private visible = false;
  private dimmed = false;
  private lastTod = 0;

  constructor(private game: Game) {
    (game as any).humanLibrary = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:nowrap';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(12,16,20,.94);border:1px solid #d8a838;border-radius:10px;padding:12px 16px;color:#f4e8c8;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(216,168,56,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;min-height:24px';
    this.pOpts = document.createElement('div');
    this.pOpts.style.cssText = 'font-size:15px;text-align:center;margin-top:8px;line-height:1.5;color:#c8b888';
    this.panel.append(this.pTitle, this.pBody, this.pOpts);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      people: this.people.length, borrowed: this.borrowed >= 0, borrowedName: this.borrowed >= 0 ? this.people[this.borrowed].name : '',
      chatting: this.chatting, chatQ: this.chatQ, chatScore: this.chatScore,
      hint: this.game.time < this.hintUntil ? TARGETS[this.hintIdx].name : '',
      tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 21; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }

  private build() {
    const root = new THREE.Group(); root.name = 'human-library-root'; this.game.gfx.scene.add(root);
    const r = new Room('Human Library', this.game.world, root, 0xffe8c8);
    this.room = r;
    const k = r.kit;
    for (let i = 0; i < 10; i++) for (let j = 0; j < 6; j++)
      k.box(this.X(-HW + 1 + i * 2), FY, this.Z(-HD + 1 + j * 2), 2, 0.02, 2, (i + j) % 2 ? 0xc4b28a : 0xb09a72, 0, 0, 4);
    // north wall with door gap + 2 window gaps, south + side walls
    k.box(this.X(-7.4), FY, this.Z(-HD), 6.1, H, 0.15, 0xdccfb2);
    k.box(this.X(7.4), FY, this.Z(-HD), 6.1, H, 0.15, 0xdccfb2);
    k.box(CX, FY + 2.6, this.Z(-HD), 2.6, H - 2.6, 0.15, 0xdccfb2);
    r.solid(this.X(-7.4), FY, this.Z(-HD), 3.05, H / 2, 0.08);
    r.solid(this.X(7.4), FY, this.Z(-HD), 3.05, H / 2, 0.08);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.3, (H - 2.6) / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * 4.5), FY, this.Z(-HD), 2.4, 1.1, 0.15, 0xdccfb2);
      k.box(this.X(s * 4.5), FY + 2.5, this.Z(-HD), 2.4, H - 2.5, 0.15, 0xdccfb2);
      pane(r.ext, this.X(s * 4.5), FY + 1.1, this.Z(-HD), 2.4, 1.4, 0.03, 'human-library-glass');
      r.window(this.X(s * 4.5), FY + 1.8, this.Z(-HD), 0, -1, 1.2);
      r.impostor(glowPanel(this.X(s * 4.5), FY + 1.1, this.Z(-HD - 0.25), 2.4, 1.4, 0.02, 0xffe8b8, 'human-library-impostor'));
    }
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0xdccfb2);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0xdccfb2); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf0ead8, true);
    for (const u of [-7, -2.5, 2.5, 7]) for (const v of [-3.6, 3.6]) r.panel(this.X(u), FY + H, this.Z(v), 1.5, 0.7, 4.6);
    // 6 person-shelves along the west wall, each with a glowing name card
    const shelfZ = [-4.5, -2.7, -0.9, 0.9, 2.7, 4.5];
    shelfZ.forEach((v, i) => {
      const z = this.Z(v);
      k.box(this.X(-9.45), FY, z, 0.5, 2.3, 1.7, WOOD_D);
      k.box(this.X(-9.45), FY + 2.3, z, 0.56, 0.07, 1.76, GOLD, 0, 0.6);
      for (let sIdx = 0; sIdx < 4; sIdx++) k.box(this.X(-9.45), FY + 0.35 + sIdx * 0.5, z, 0.42, 0.06, 1.5, WOOD);
      k.box(this.X(-9.15), FY + 1.95, z, 0.04, 0.28, 1.1, PEOPLE[i] ? [0xd8a838, 0x2f8a6b, 0x9a3a5a, 0x3a6ab8, 0xb85a2a, 0x6b4a6b][i] : WOOD, 0, 0.7);
      r.solid(this.X(-9.45), FY, z, 0.25, 1.15, 0.85);
    });
    // 4 reading tables with chairs, books and armchairs
    for (const [u, v] of TABLES) {
      const x = this.X(u), z = this.Z(v);
      k.box(x, FY, z, 1.9, 0.05, 0.9, WOOD, 0, 0, 4);
      for (const [dx, dz] of [[-0.85, -0.35], [0.85, -0.35], [-0.85, 0.35], [0.85, 0.35]]) k.box(x + dx, FY, z + dz, 0.07, 0.72, 0.07, WOOD_D);
      k.box(x - 0.35, FY + 0.05, z, 0.5, 0.03, 0.35, 0xf4f0e0, -0.1);
      k.box(x + 0.4, FY + 0.05, z - 0.05, 0.42, 0.03, 0.32, 0x9ac8d8, 0.08);
      k.lump(x, FY, z + 1.05, 0.24, 0.18, 0.24, 0x8a4a3a);
      k.box(x, FY, z - 1.05, 0.5, 0.45, 0.5, PLUM);
      r.solid(x, FY, z, 0.95, 0.4, 0.45);
      r.seat(x, FY, z + 1.05, Math.PI);
    }
    // borrowing desk (north-east) + return trolley
    k.box(this.deskPos.x, FY, this.deskPos.z, 3.2, 1.05, 0.8, TEAL);
    k.box(this.deskPos.x, FY + 1.05, this.deskPos.z, 3.4, 0.05, 0.95, WOOD);
    for (let i = 0; i < 5; i++) k.box(this.deskPos.x - 1.1 + i * 0.32, FY + 1.1, this.deskPos.z - 0.15, 0.22, 0.26, 0.18, [0x7a2f2f, 0x2f4a6d, 0x2e6b4a, 0xd9b24a, 0x4a3a6b][i]);
    k.box(this.deskPos.x + 1.15, FY + 1.1, this.deskPos.z, 0.42, 0.24, 0.36, GOLD, 0, 1.0);
    k.box(this.deskPos.x + 1.15, FY + 0.6, this.deskPos.z, 0.4, 0.1, 0.34, 0x1c2a30);
    r.solid(this.deskPos.x, FY, this.deskPos.z, 1.6, 0.52, 0.4);
    const tr = { x: this.X(8.6), z: this.Z(-2.6) };
    k.box(tr.x, FY + 0.5, tr.z, 1.0, 0.06, 0.7, 0x3a3f46);
    for (const [dx, dz] of [[-0.45, -0.3], [0.45, -0.3], [-0.45, 0.3], [0.45, 0.3]]) k.box(tr.x + dx, FY, tr.z + dz, 0.05, 0.5, 0.05, 0x3a3f46);
    for (let i = 0; i < 4; i++) k.box(tr.x - 0.3 + i * 0.2, FY + 0.6, tr.z, 0.15, 0.22, 0.3, [0x9a3a5a, 0x3a6ab8, 0xd8a838, 0x2e6b4a][i]);
    r.solid(tr.x, FY, tr.z, 0.5, 0.3, 0.35);
    // quiet-room partition (east half, south side) with a door gap + tea counter
    k.box(this.X(4.0), FY, this.Z(2.5), 8.0, H, 0.12, 0xcabf9e);
    k.box(this.X(9.0), FY, this.Z(2.5), 2.0, H, 0.12, 0xcabf9e);
    k.box(this.X(7.0), FY + 2.6, this.Z(2.5), 2.0, H - 2.6, 0.12, 0xcabf9e);
    r.solid(this.X(4.0), FY, this.Z(2.5), 4.0, H / 2, 0.06);
    r.solid(this.X(9.0), FY, this.Z(2.5), 1.0, H / 2, 0.06);
    r.solid(this.X(7.0), FY + 2.6, this.Z(2.5), 1.0, (H - 2.6) / 2, 0.06);
    k.box(this.X(6), FY, this.Z(4.4), 4.2, 0.03, 2.6, 0xc84a5a, 0, 0, 4);
    k.box(this.teaPos.x, FY, this.teaPos.z, 2.6, 0.9, 0.7, WOOD);
    k.box(this.teaPos.x, FY + 0.9, this.teaPos.z, 2.8, 0.05, 0.8, CREAM);
    k.lump(this.teaPos.x - 0.6, FY + 0.95, this.teaPos.z, 0.12, 0.12, 0.12, 0xd8e8e8, 0, 1.2);
    k.lump(this.teaPos.x + 0.5, FY + 0.95, this.teaPos.z, 0.12, 0.12, 0.12, 0xd8e8e8, 0, 1.2);
    r.solid(this.teaPos.x, FY, this.teaPos.z, 1.3, 0.45, 0.35);
    r.lamp(this.X(7), FY + 2.4, this.Z(4.4), 3.2);
    // borrowed-person highlight ring
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(0.9, 0.05, 8, 32),
      new THREE.MeshStandardMaterial({ color: 0x201606, emissive: GOLD, emissiveIntensity: 1.6, roughness: 0.4 }));
    this.ring.rotation.x = Math.PI / 2; this.ring.name = 'human-library-ring'; this.ring.visible = false;
    r.group.add(this.ring);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.4, 2.6, doorMaterial(), 0x1f8a96);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.deskPos.x, y: FY, z: this.deskPos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Human Library@')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x6a5a44);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, TEAL); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, TEAL); }
    roomShell(r, ex, 0xdccfb2, false, 2);
    ex.flush(r.ext, 'human-library-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#10201c'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#fff0c8'; g.fillText('THE HUMAN LIBRARY', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.2, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(12, 1.47), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'human-library-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
    // At rest the north front is only the HUMAN LIBRARY sign and one 2.2 m ring on the pavement by the door.
    this.doorRing = inst.add('ring', { x: CX, y: 0.06, z: this.Z(-HD) - 1.6, scale: 2.2, color: 0xd8a838, owner: r.ext });
  }

  private makePerson(female: boolean, x: number, z: number, yaw: number, clip: 'idle' | 'sit'): CharacterModel {
    const m = new CharacterModel(female ? MODELS.woman : MODELS.man);
    m.applyLook(randomLook('casual', female, () => 0.2 + this.people.length * 0.13));
    m.object.position.set(x, FY, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    return m;
  }

  private buildPeople() {
    this.librarian = this.makePerson(true, this.deskPos.x + 0.2, this.deskPos.z - 0.9, 0, 'idle');
    const seats: [number, number][] = [[-5, -1.2], [-5, 3.3], [5, -1.2], [5, 3.3], [-7.5, -4.2], [7.5, 4.9]];
    const yaws = [Math.PI, Math.PI, Math.PI, Math.PI, 0, Math.PI];
    this.people = PEOPLE.map((def, i) => ({
      ...def, x: this.X(seats[i][0]), z: this.Z(seats[i][1]), yaw: yaws[i],
      model: this.makePerson(def.female, this.X(seats[i][0]), this.Z(seats[i][1]), yaws[i], 'sit'),
      phase: i * 1.37,
    }));
  }

  private endBorrow(refund: boolean, note: string) {
    if (this.borrowed >= 0 && refund) this.game.bus.emit('cash', { amount: 5, reason: 'early return refund' });
    this.borrowed = -1; this.chatting = false; this.chatDone = false; this.chatQ = 0; this.chatScore = 0;
    this.panel.style.display = 'none';
    if (note) this.game.bus.emit('toast', { big: 'RETURNED', small: note });
  }

  private showChat() {
    if (this.borrowed < 0) return;
    const p = this.people[this.borrowed];
    if (this.chatQ >= p.qs.length) return;
    const q = p.qs[this.chatQ];
    this.pTitle.textContent = `${p.name} - ${p.title}`;
    this.pBody.textContent = `Q${this.chatQ + 1}/3  ${q.q}`;
    this.pOpts.innerHTML = q.opts.map((o, i) => `<div style="color:${i === this.chatSel ? '#7dff8a' : '#c8b888'}">${i === this.chatSel ? '>' : ' '} ${o}</div>`).join('');
    this.panel.style.display = 'block';
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    this.librarian.object.visible = open;
    if (open) { this.librarian.update(dt); this.librarian.object.rotation.y = Math.sin(t * 0.45) * 0.3; }
    for (const p of this.people) {
      p.model.object.visible = open;
      if (!open) continue;
      p.model.update(dt);
      if (this.borrowed >= 0 && this.people[this.borrowed] === p) {
        const dx = this.game.player.position.x - p.x, dz = this.game.player.position.z - p.z;
        if (Math.hypot(dx, dz) < 5) p.model.object.rotation.y = Math.atan2(dx, dz) + Math.sin(t * 0.8 + p.phase) * 0.05;
      } else p.model.object.rotation.y = p.yaw + Math.sin(t * 0.7 + p.phase) * 0.06;
    }
    const active = open && this.borrowed >= 0;
    this.ring.visible = active;
    if (active) {
      const p = this.people[this.borrowed];
      this.ring.position.set(p.x, FY + 0.06, p.z);
      const s = 1 + Math.sin(t * 3) * 0.08; this.ring.scale.set(s, s, s);
    }
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dRoom = Math.hypot(p.x - CX, p.z - CZ);
    if (dRoom < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.hintUntil > this.game.time && dRoom < 600) this.game.frameBlips.push({ x: TARGETS[this.hintIdx].x, z: TARGETS[this.hintIdx].z, color: '#7dff8a' });
    const tod = this.game.gfx.timeOfDay;
    if (this.lastTod > tod + 12) { /* new day: nothing day-keyed to reset */ }
    this.lastTod = tod;
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const dim = !this.open();
    if (dim !== this.dimmed) { this.dimmed = dim; if (this.kitMat) this.kitMat.color.setScalar(dim ? 0.3 : 1); }
    // borrow expiry
    if (this.borrowed >= 0 && this.game.time >= this.borrowedUntil) { this.endBorrow(false, 'Time is up - back on the shelf'); }
    if (dRoom > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; if (this.chatting) this.panel.style.display = 'none'; return; }
    if (!this.open()) {
      if (this.borrowed >= 0) this.endBorrow(false, 'The library closed');
      this.hint.textContent = 'THE HUMAN LIBRARY - CLOSED (10:00-21:00)';
      this.hint.style.opacity = dRoom < 60 ? '1' : '0';
      return;
    }
    // ---- active chat minigame: A/D to pick, E to answer ----
    if (this.chatting && this.borrowed >= 0) {
      const person = this.people[this.borrowed];
      const near = this.dist(person.x, person.z) < 4;
      if (!near) {
        this.pTitle.textContent = person.name; this.pBody.textContent = 'Sit beside them to keep chatting...';
        this.pOpts.textContent = ''; this.panel.style.display = 'block';
      } else {
        this.showChat();
        if (this.game.input.pressed('KeyA')) { this.chatSel = (this.chatSel + 2) % 3; this.showChat(); }
        if (this.game.input.pressed('KeyD')) { this.chatSel = (this.chatSel + 1) % 3; this.showChat(); }
        if (this.game.input.pressed('KeyE')) {
          const q = person.qs[this.chatQ];
          if (this.chatSel === q.ok) this.chatScore++;
          this.chatQ++;
          if (this.chatQ >= person.qs.length) {
            this.chatting = false; this.chatDone = true; this.panel.style.display = 'none';
            if (this.chatScore >= 2) {
              const pay = 50 + ((this.chatScore * 25 + Math.floor(this.game.time)) % 51);
              this.game.bus.emit('cash', { amount: pay, reason: 'human library chat' });
              this.hintIdx = (this.hintIdx + 1) % TARGETS.length; this.hintUntil = this.game.time + 600;
              this.game.bus.emit('toast', { big: 'GREAT CONVERSATION', small: `${pay} dollars - hint blip for 10 min` });
            } else { this.heal(10); this.game.bus.emit('toast', { big: 'NICE TO MEET YOU', small: 'A quiet chat - +10 HP' }); }
          } else this.showChat();
        }
      }
      this.hint.textContent = ''; this.hint.style.opacity = '0';
      return;
    }
    const nearDesk = this.dist(this.deskPos.x, this.deskPos.z + 1.4) < 2.4;
    const nearTea = this.dist(this.teaPos.x, this.teaPos.z + 1.0) < 2.2;
    const nearBorrowed = this.borrowed >= 0 && this.dist(this.people[this.borrowed].x, this.people[this.borrowed].z) < 3;
    this.hint.textContent = nearBorrowed ? `E - Chat with ${this.people[this.borrowed].name}` :
      nearDesk ? (this.borrowed >= 0 ? 'E - Return them early (5 dollars back)' : 'E - Borrow a person - 10 dollars, 15 min') :
      nearTea ? 'E - Tea - 5 dollars - +10 HP' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBorrowed && !this.chatDone) { this.chatting = true; this.chatQ = 0; this.chatSel = 0; this.chatScore = 0; this.showChat(); return; }
    if (nearDesk) {
      if (this.borrowed >= 0) this.endBorrow(!this.chatDone, this.chatDone ? 'Thanks for borrowing' : 'Early return - 5 dollars back');
      else if (this.game.player.cash < 10) this.game.bus.emit('toast', { big: 'BORROWING DESK', small: 'Borrowing a person is 10 dollars' });
      else {
        let best = 0, bd = Infinity;
        this.people.forEach((person, i) => { const d = this.dist(person.x, person.z); if (d < bd) { bd = d; best = i; } });
        this.borrowed = best; this.chatDone = false; this.borrowedUntil = this.game.time + 900;
        this.game.bus.emit('cash', { amount: -10, reason: 'borrowed a person' });
        this.game.bus.emit('toast', { big: 'BORROWED: ' + this.people[0].name.toUpperCase(), small: `${this.people[0].title} - sit beside them and press E to chat` });
      }
      return;
    }
    if (nearTea && this.game.time - this.lastTea >= 30) {
      if (this.game.player.cash < 5) this.game.bus.emit('toast', { big: 'QUIET ROOM', small: 'Tea is 5 dollars' });
      else {
        this.lastTea = this.game.time;
        this.game.bus.emit('cash', { amount: -5, reason: 'library tea' });
        this.heal(10);
        this.game.bus.emit('toast', { big: 'TEA, QUIETLY', small: '+10 HP' });
      }
    }
  }
}
