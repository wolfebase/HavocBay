/**
 * S89 — Groove & Vinyl: an 18 x 12 m walk-in record shop at block centre (287, 41),
 * north door at (287, 33) facing -z. Built on the Room / INTERIORS pattern (id
 * 'recordshop'), so InteriorLife opens the door and portal-culls the room.
 * Inside: 40 instanced crate boxes along both side walls, a turntable counter,
 * two listening booths, a neon sign and a display wall of original fictional
 * sleeves. DO: E at the crates to dig (20 s, A/D flip, E pull, 1-in-8 golden
 * record pays 100-300 dollars); E at the turntable for a 5 dollar listen
 * session (3 hits on a timing bar, +10 HP); E at a booth for a DJ shift
 * (8 green-zone hits pays 150-300 dollars). Open 11:00-23:00, neon at night.
 * debug() for the on-air test.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { mats } from '../render/Mats';

const CX = 287, CZ = 41;
const W = 18, D = 12, FY = 0.18, H = 3.8;
const HW = W / 2, HD = D / 2;
const WOOD = 0x7a5230, WOOD_D = 0x4a3018, CARDBOARD = 0xb89a68, CREAM = 0xe8e0cc;
const NEON = 0xff4a8a, TEAL = 0x2ab8b0, GOLD = 0xd8a838, PURPLE = 0x7a4ab8;
const SLEEVES = [0xe83a4a, 0x2a6ab8, 0xf2b81e, 0x2ab05a, 0xff6a2a, 0x9a4ad8, 0x2ab8b0, 0xe8e0cc];

type Mode = 'none' | 'dig' | 'listen' | 'dj';

export class RoomRecordShop implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pBar: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private disc!: THREE.Mesh;
  private people!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  private pSpot: { x: number; z: number; yaw: number; phase: number }[] = [];
  private crateMesh!: THREE.InstancedMesh;
  private turntablePos = { x: CX + 4.5, z: CZ - 3.4 };
  private boothPos = [{ x: CX - 4, z: CZ + 4.3 }, { x: CX + 4, z: CZ + 4.3 }];
  private cratePos = [{ x: CX - 7.2, z: CZ }, { x: CX + 7.2, z: CZ }];
  private mode: Mode = 'none';
  private modeT = 0;
  private sweep = 0;
  private sweepDir = 1;
  private digIdx = 0;
  private digPulls = 0;
  private digEarned = 0;
  private hits = 0;
  private listenCdUntil = 0;
  private visible = false;
  private dummy = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).recordshop = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(16,8,20,.95);border:1px solid #ff4a8a;border-radius:10px;padding:12px 16px;color:#ffe9f2;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(255,74,138,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ff8ab8;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:17px;text-align:center;margin-top:6px;line-height:1.4;min-height:24px';
    this.pBar = document.createElement('div');
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;border:1px solid #ff8ab8;border-radius:8px;overflow:hidden;background:linear-gradient(90deg,#3a1a28 0 42%,#2ab05a 42% 58%,#3a1a28 58% 100%)';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:0%;background:rgba(255,255,255,.35);border-right:3px solid #fff';
    this.pBar.appendChild(this.pFill);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
  }

  debug() {
    return {
      active: this.open(), visible: this.visible, x: CX, z: CZ,
      crates: this.crateMesh ? this.crateMesh.count : 40,
      digging: this.mode === 'dig', mode: this.mode,
      hits: this.hits, pulls: this.digPulls, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }
  private heal(n: number) { this.game.player.health = Math.min((this.game.player as any).maxHealth ?? 100, this.game.player.health + n); }
  private pay(amount: number, reason: string) { this.game.bus.emit('cash', { amount, reason }); }

  private build() {
    const root = new THREE.Group(); root.name = 'recordshop-root'; this.game.gfx.scene.add(root);
    const r = new Room('RecordShop', this.game.world, root, 0xffc8e0);
    this.room = r;
    const k = r.kit;
    // floor: dark checker with a gold aisle stripe
    for (let i = 0; i < 20; i++) for (let j = 0; j < 13; j++)
      k.box(this.X(-HW + 0.45 + i * 0.9), FY, this.Z(-HD + 0.46 + j * 0.92), 0.9, 0.02, 0.92, (i + j) % 2 ? 0x2e2233 : 0x3d2c44, 0, 0, 4);
    k.box(CX, FY + 0.02, CZ, 1.2, 0.02, D - 1, GOLD, 0, 0, 4);
    // south + side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, CREAM);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, CREAM); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // north wall: door gap + lintel
    k.box(this.X(-5.15), FY, this.Z(-HD), 7.7, H, 0.15, CREAM);
    k.box(this.X(5.15), FY, this.Z(-HD), 7.7, H, 0.15, CREAM);
    k.box(CX, FY + 2.7, this.Z(-HD), 2.6, H - 2.7, 0.15, CREAM);
    r.solid(this.X(-5.15), FY, this.Z(-HD), 3.85, H / 2, 0.08);
    r.solid(this.X(5.15), FY, this.Z(-HD), 3.85, H / 2, 0.08);
    r.solid(CX, FY + 2.7, this.Z(-HD), 1.3, (H - 2.7) / 2, 0.08);
    r.impostor(glowPanel(CX, FY + 1.1, this.Z(-HD - 0.25), 2.6, 1.4, 0.02, 0xff8ab8, 'recordshop-impostor'));
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x241c2e, true);
    for (const u of [-6, 0, 6]) for (const v of [-3.4, 3.4]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 5);
    r.pendant(CX, FY + H, CZ, 0.7, NEON, 4.5);
    // display wall of fictional sleeves on the south wall
    for (let row = 0; row < 3; row++) for (let i = 0; i < 10; i++)
      k.box(this.X(-7.2 + i * 1.6), FY + 1.1 + row * 1.05, this.Z(HD - 0.12), 1.1, 0.85, 0.04, SLEEVES[(i + row * 3) % SLEEVES.length], 0, 0.35);
    r.look(CX, FY, this.Z(4.2), Math.PI);
    this.buildCrates(r);
    this.buildTurntable(k, r);
    this.buildBooths(k, r);
    this.buildPeople(r);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.6, 2.7, doorMaterial(), 0xff4a8a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.turntablePos.x, y: FY, z: this.turntablePos.z - 0.8, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 35 });
    // exterior shell + neon sign
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x33233a);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, NEON, 0, 1.2); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, NEON, 0, 1.2); }
    roomShell(r, ex, 0xe8e0cc, false, 1);
    ex.flush(r.ext, 'recordshop-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 88, (g) => {
      g.fillStyle = '#1a0812'; g.fillRect(0, 0, 720, 88);
      g.font = 'bold 42px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff4a8a'; g.shadowBlur = 16; g.fillStyle = '#ffd6e8'; g.fillText('GROOVE & VINYL', 360, 46);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(11, 1.34), this.signMat);
    sign.position.set(CX, FY + H + 0.6, this.Z(-HD) - 0.12); sign.name = 'recordshop-sign';
    sign.rotation.y = Math.PI; r.ext.add(sign);
  }

  private buildCrates(r: Room) {
    const geo = new THREE.BoxGeometry(0.85, 0.48, 0.42);
    const mat = mats.std({ color: 0xffffff, roughness: 0.8 });
    const mesh = new THREE.InstancedMesh(geo, mat, 40);
    let ci = 0;
    for (const xs of [[-8.3, -7.15], [7.15, 8.3]]) for (const x of xs) for (let i = 0; i < 10; i++) {
      const z = this.Z(-4.5 + i * 1.0);
      this.dummy.position.set(this.X(x), FY + 0.24, z);
      this.dummy.rotation.set(0, x < 0 ? Math.PI / 2 : -Math.PI / 2, 0);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      mesh.setMatrixAt(ci, this.dummy.matrix);
      mesh.setColorAt(ci, this.col.setHex(ci % 5 === 4 ? GOLD : SLEEVES[ci % SLEEVES.length]).lerp(new THREE.Color(CARDBOARD), 0.45));
      ci++;
    }
    mesh.name = 'recordshop-crates'; mesh.instanceMatrix.needsUpdate = true;
    r.group.add(mesh); this.crateMesh = mesh;
    for (const x of [-7.7, 7.7]) r.solid(this.X(x), FY, CZ, 0.8, 0.24, 5.1);
    r.look(this.X(-6.4), FY, CZ, Math.PI / 2);
    r.look(this.X(6.4), FY, CZ, -Math.PI / 2);
  }

  private buildTurntable(k: DressKit, r: Room) {
    const t = this.turntablePos;
    k.box(t.x, FY, t.z, 3.6, 1.05, 1.0, WOOD);
    k.box(t.x, FY + 1.05, t.z, 3.8, 0.05, 1.1, WOOD_D);
    for (let i = 0; i < 4; i++) k.box(t.x - 1.3 + i * 0.85, FY + 1.12, t.z - 0.2, 0.55, 0.3, 0.5, SLEEVES[i * 2 % SLEEVES.length], 0, 0.4);
    this.disc = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.05, 24),
      mats.std({ color: 0x111114, roughness: 0.25, metalness: 0.4 }));
    this.disc.position.set(t.x + 1.15, FY + 1.13, t.z + 0.1); this.disc.name = 'recordshop-turntable';
    r.group.add(this.disc);
    k.box(t.x + 1.15, FY + 1.12, t.z - 0.28, 0.5, 0.06, 0.06, GOLD, 0.6); // tonearm
    r.solid(t.x, FY, t.z, 1.8, 0.52, 0.5);
    r.seat(t.x, FY, t.z + 1.1, Math.PI);
  }

  private buildBooths(k: DressKit, r: Room) {
    for (const b of this.boothPos) {
      k.box(b.x, FY, b.z - 0.8, 2.6, 2.2, 0.12, PURPLE);
      k.box(b.x - 1.3, FY, b.z, 0.12, 2.2, 1.8, TEAL);
      k.box(b.x + 1.3, FY, b.z, 0.12, 2.2, 1.8, TEAL);
      k.box(b.x, FY, b.z - 0.35, 0.9, 0.45, 0.7, WOOD); // seat
      k.box(b.x, FY + 0.55, b.z - 0.7, 1.4, 0.12, 0.12, NEON, 0, 1.2); // headphone rail glow
      r.solid(b.x, FY, b.z - 0.8, 1.3, 1.1, 0.06);
      r.solid(b.x - 1.3, FY, b.z, 0.06, 1.1, 0.9);
      r.solid(b.x + 1.3, FY, b.z, 0.06, 1.1, 0.9);
      r.seat(b.x, FY, b.z - 0.35, Math.PI);
      r.look(b.x, FY, b.z + 0.8, Math.PI);
    }
  }

  private buildPeople(r: Room) {
    const spots: [number, number, number][] = [
      [4.5, -4.4, Math.PI], [-6.45, -3.2, 1.57], [6.45, 1.6, -1.57], [-6.45, 3.4, 1.57], // clerk behind the counter, three at the crates
      [-4, 4.22, Math.PI], [4, 4.22, Math.PI], [-1.5, -1.2, 0.6], // two on the seats of the listening booths, one in the aisle
    ];
    const body = new THREE.CylinderGeometry(0.22, 0.3, 1.35, 8);
    const head = new THREE.SphereGeometry(0.17, 10, 8); head.translate(0, 0.9, 0);
    const mesh = new THREE.InstancedMesh(mergeGeo([body, head]),
      mats.std({ vertexColors: true, roughness: 0.7 }), spots.length);
    mesh.name = 'recordshop-people';
    const cols = [0x2a6a72, 0xff4a8a, 0xd8a838, 0x3a6ab8, 0x6b4a8a, 0x2f8a6b, 0xb85a2a];
    spots.forEach((s, i) => {
      this.pSpot.push({ x: this.X(s[0]), z: this.Z(s[1]), yaw: Math.PI + s[2], phase: i * 1.3 });
      mesh.setColorAt(i, this.col.setHex(cols[i % cols.length]));
    });
    r.group.add(mesh); this.people = mesh;
    this.folk = dressPeople(mesh, 'casual', { trial: true, owner: mesh, still: () => true, act: (i) => (i === 4 || i === 5 ? 'sit' : i < 4 ? 'work' : 'stand'), look: () => ({ bag: null }) });
  }

  private tickRoom(t: number, dt: number) {
    void dt;
    if (this.disc) this.disc.rotation.y += dt * 6;
    const near = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 600;
    if (!this.open() || !near) { this.people.visible = false; return; }
    this.people.visible = true;
    for (let i = 0; i < this.pSpot.length; i++) {
      const s = this.pSpot[i];
      const sits = i === 4 || i === 5; // the booth seats are 0.45 m high
      this.dummy.position.set(s.x, FY - (sits ? 0.07 : 0), s.z);
      this.dummy.rotation.set(0, s.yaw + Math.sin(t * 1.4 + s.phase) * (sits ? 0.04 : 0.18), Math.sin(t * 2.2 + s.phase) * 0.04);
      this.dummy.scale.setScalar(1); this.dummy.updateMatrix();
      this.people.setMatrixAt(i, this.dummy.matrix);
    }
    this.people.instanceMatrix.needsUpdate = true;
  }

  private show(title: string, body: string, bar: boolean) {
    this.pTitle.textContent = title; this.pBody.textContent = body;
    this.pBar.style.display = bar ? '' : 'none';
    this.panel.style.display = 'block';
  }
  private endMode() { this.mode = 'none'; this.panel.style.display = 'none'; this.hits = 0; }
  private inGreen() { return this.sweep >= 0.42 && this.sweep <= 0.58; }

  private startDig() { this.mode = 'dig'; this.modeT = 20; this.digIdx = 0; this.digPulls = 0; this.digEarned = 0; this.show('DIG THE CRATES', 'A / D flip through crates, E pull one. 20 s. Golden records pay big.', false); }
  private startListen() {
    if (this.game.player.cash < 5) { this.game.bus.emit('toast', { big: 'TURNTABLE', small: 'A listen session is 5 dollars' }); return; }
    this.pay(-5, 'listen session'); this.mode = 'listen'; this.modeT = 0; this.hits = 0; this.sweep = 0; this.sweepDir = 1;
    this.show('DROP THE NEEDLE', 'Press E when the marker is in the green. 3 hits for +10 HP.', true);
  }
  private startDj() {
    this.mode = 'dj'; this.modeT = 300; this.hits = 0; this.sweep = 0; this.sweepDir = 1;
    this.show('DJ SHIFT', 'Press E in the green zone 8 times. Finish fast for a bigger payout.', true);
  }

  private pullCrate() {
    this.digPulls++;
    const golden = Math.random() < 1 / 8;
    const amt = golden ? 100 + Math.floor(Math.random() * 201) : 15 + Math.floor(Math.random() * 21);
    this.digEarned += amt; this.pay(amt, golden ? 'golden record' : 'record sale');
    this.game.bus.emit('toast', { big: golden ? 'GOLDEN RECORD!' : 'RECORD SOLD', small: `Crate ${this.digIdx + 1} — ${amt} dollars` });
    this.show('DIG THE CRATES', `Pulled ${this.digPulls} — earned ${this.digEarned} dollars. A / D flip, E pull.`, false);
  }

  private updateMode(dt: number) {
    const inp = this.game.input;
    if (this.mode === 'dig') {
      this.modeT -= dt;
      if (inp.pressed('KeyA')) { this.digIdx = (this.digIdx + 39) % 40; this.show('DIG THE CRATES', `Crate ${this.digIdx + 1} of 40 — E to pull it. ${Math.ceil(this.modeT)} s left.`, false); }
      else if (inp.pressed('KeyD')) { this.digIdx = (this.digIdx + 1) % 40; this.show('DIG THE CRATES', `Crate ${this.digIdx + 1} of 40 — E to pull it. ${Math.ceil(this.modeT)} s left.`, false); }
      else if (inp.pressed('KeyE')) this.pullCrate();
      else if (this.modeT <= 0 || this.digPulls >= 10) {
        const n = this.endModeToast(`DIG OVER — ${this.digPulls} pulls, ${this.digEarned} dollars earned`);
        void n;
      }
      return;
    }
    // timing-bar modes: sweep ping-pongs, E scores only in the green zone
    this.sweep += this.sweepDir * dt * (this.mode === 'dj' ? 1.15 : 0.85);
    if (this.sweep > 1) { this.sweep = 1; this.sweepDir = -1; } else if (this.sweep < 0) { this.sweep = 0; this.sweepDir = 1; }
    this.pFill.style.width = `${(this.sweep * 100).toFixed(1)}%`;
    const need = this.mode === 'dj' ? 8 : 3;
    if (inp.pressed('KeyE')) {
      if (this.inGreen()) {
        this.hits++;
        if (this.hits >= need) {
          if (this.mode === 'listen') {
            this.heal(10); this.listenCdUntil = this.game.time + 30;
            this.game.bus.emit('toast', { big: 'NEEDLE DROPPED', small: 'Perfect listen — +10 HP' });
          } else {
            const bonus = Math.round(Math.max(0, this.modeT) / 300 * 150);
            this.pay(150 + bonus, 'dj shift');
            this.game.bus.emit('toast', { big: 'DJ SHIFT DONE', small: `${150 + bonus} dollars — the floor kept moving` });
          }
          this.endMode(); return;
        }
        this.pBody.textContent = `${this.hits}/${need} — keep the needle in the green.`;
      } else this.pBody.textContent = `Miss — ${this.hits}/${need}. Wait for the green zone.`;
    }
    if (this.mode === 'dj') {
      this.modeT -= dt;
      if (this.modeT <= 0) { this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `Only ${this.hits}/8 hits — no pay` }); this.endMode(); }
    }
  }

  private endModeToast(msg: string) { this.game.bus.emit('toast', { big: 'DIG OVER', small: msg }); this.endMode(); return msg; }

  update(dt: number) {
    this.visible = this.room.group.visible;
    if (Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 150)
      this.game.frameBlips.push({ x: CX, z: CZ, color: '#ff4a8a' });
    this.signMat.emissiveIntensity = 1.2 + this.game.gfx.night * 0.5;
    if (this.mode !== 'none') { this.updateMode(dt); return; }
    if (this.game.player.vehicle || Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) > 600) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'GROOVE & VINYL — CLOSED (11:00-23:00)';
      this.hint.style.opacity = Math.hypot(this.game.player.position.x - CX, this.game.player.position.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearBooth = this.boothPos.some((b) => this.dist(b.x, b.z) < 2.2);
    const nearDeck = this.dist(this.turntablePos.x, this.turntablePos.z + 1.2) < 2.4;
    const nearCrate = this.cratePos.some((c) => this.dist(c.x, c.z) < 2.4);
    this.hint.textContent = nearBooth ? 'E — DJ shift (8 hits, 150-300 dollars)' : nearDeck ? (this.game.time < this.listenCdUntil ? 'TURNTABLE — take a breather' : 'E — Listen session · 5 dollars · +10 HP') : nearCrate ? 'E — Dig the crates (20 s)' : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearBooth) this.startDj();
    else if (nearDeck && this.game.time >= this.listenCdUntil) this.startListen();
    else if (nearCrate) this.startDig();
  }
}

function mergeGeo(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const geo = new THREE.BufferGeometry();
  const pos: number[] = [], col: number[] = [];
  const c = new THREE.Color(0xffffff);
  for (const g of parts) {
    const gg = g.index ? g.toNonIndexed() : g;
    const p = gg.getAttribute('position');
    for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), p.getZ(i)); col.push(c.r, c.g, c.b); }
  }
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  geo.computeVertexNormals();
  return geo;
}
