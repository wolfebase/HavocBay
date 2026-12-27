/**
 * S41 — The Moonlight Gala art heist: a 20 x 14 m walk-in gallery at (-41, -123),
 * north door facing -z, gala 20:00-23:00. Plan (DOM disguise menu: waiter /
 * guard / guest) -> swap (take the replica from the cloakroom, then hold E on
 * the target painting for 4 s while a laser sweeps the south wall; stepping in
 * the beam resets the hold and raises the alarm) -> auction (90 s to get out
 * of the gallery with the original, then reach the fence at (-164, -82) for
 * 1500-3500 dollars scaled by disguise). Caught = busted, painting lost.
 * Cooldown 10 real minutes.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { Room, doorMaterial, pane, glowPanel } from '../world/Interiors';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { roomShell } from '../world/RoomShell';
import { canvasTex } from '../world/Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { dropInteriors } from '../world/Interiors';

const CX = -41, CZ = -123;
const W = 20, D = 14, FY = 0.18, H = 4.0;
const DOOR_Z = CZ - D / 2;
const FENCE = new THREE.Vector3(-164, 0, -82);
const SWAP_TIME = 4, LEAVE_TIME = 90, ESCAPE_TIME = 120;
const GOLD = 0xc9a227, CREAM = 0xe8e2d2, DARK = 0x1c2026, WOOD = 0x5a3a24, RED = 0xa02028, PLUM = 0x3a2340, TEAL = 0x1f6b6b;

type Phase = 'idle' | 'swap' | 'auction';
interface Disguise { id: string; name: string; cost: number; pay: number; catchT: number; beam: number; desc: string; }
const DISGUISES: Disguise[] = [
  { id: 'waiter', name: 'WAITER', cost: 200, pay: 1.2, catchT: 1.4, beam: 1.5, desc: 'Trays and smiles. Guards catch you slower, pays 20% more.' },
  { id: 'guard', name: 'GUARD', cost: 400, pay: 1.4, catchT: 1.1, beam: 1.15, desc: 'The uniform fools the laser timing. Pays 40% more.' },
  { id: 'guest', name: 'GUEST', cost: 0, pay: 1.0, catchT: 2.0, beam: 1.8, desc: 'Free, but you are just another face in the crowd. Slowest swap.' },
];
const ART = [
  { title: 'TIDE & GOLD', hues: ['#0e4a5a', '#f2c94c', '#e8e2d2'] },
  { title: 'THE LAST TRAWLER', hues: ['#243b6b', '#d84a2a', '#f2c94c'] },
  { title: 'MOON OVER RUST DOCKS', hues: ['#1c2340', '#8a8f9a', '#ffd76a'] },
  { title: 'CORAL REQUIEM', hues: ['#6b1f3a', '#ff7a59', '#2ad8c8'] },
];

export class ArtHeist implements System {
  private disposed = false;
  private root: THREE.Group | null = null;
  private room!: Room;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private panelTitle = document.createElement('div');
  private panelBody = document.createElement('div');
  private objective = document.createElement('div');
  private beam!: THREE.Mesh;
  private beamX = 0; private beamDir = 1;
  private targetGlow!: THREE.Mesh;
  private replicaMesh!: THREE.Mesh;
  private fenceMesh!: THREE.Group;
  private paintings: { x: number; z: number; idx: number }[] = [];
  private guards: { m: CharacterModel; pos: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; speed: number }[] = [];
  private guests: { m: CharacterModel; pos: THREE.Vector3; to: THREE.Vector3; wait: number; phase: number }[] = [];
  private curator: CharacterModel | null = null;
  private phase: Phase = 'idle';
  private disguise: Disguise = DISGUISES[2];
  private target = 0;
  private hasReplica = false;
  private swap = 0;
  private alarmed = false;
  private catchT = 0;
  private leaveTimer = 0;
  private escapeTimer = 0;
  private haul = 0;
  private outside = false;
  private cooldownUntil = 0;
  private visible = false;
  private clock = 0;

  constructor(private game: Game) {
    (game as any).artHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:450px;background:rgba(14,10,20,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:8px;color:#ffd76a';
    this.panelTitle.textContent = 'MOONLIGHT GALA — CHOOSE A DISGUISE';
    this.panelBody.style.cssText = 'font-size:16px;line-height:1.5;text-align:center';
    const close = document.createElement('button');
    close.textContent = 'BACK OUT';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(this.panelTitle, this.panelBody, close); ui.appendChild(this.panel);
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.objective);
    this.build();
    this.buildPeople();
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase,
      disguise: this.disguise.id, target: this.target, hasReplica: this.hasReplica,
      swap: +this.swap.toFixed(2), alarmed: this.alarmed, haul: this.haul,
      leave: Math.max(0, Math.round(this.leaveTimer)), escape: Math.max(0, Math.round(this.escapeTimer)),
      guards: this.guards.length, guests: this.guests.length, tod: +this.game.gfx.timeOfDay.toFixed(2),
      cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private onCooldown() { return Date.now() < this.cooldownUntil; }
  private inGala() { const h = this.game.gfx.timeOfDay; return h >= 20 && h < 23; }

  private build() {
    const root = new THREE.Group(); root.name = 'arthiest-root'; this.root = root; this.game.gfx.scene.add(root);
    const r = new Room('Moonlight Gallery', this.game.world, root, 0xffe6c4);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    // checker marble floor, gold border
    for (let i = 0; i < 20; i++) for (let j = 0; j < 14; j++) {
      const edge = i < 1 || j < 1 || i >= 19 || j >= 13;
      k.box(this.X(-HW + 0.5 + i), FY, this.Z(-HD + 0.5 + j), 1, 0.02, 1, edge ? GOLD : (i + j) % 2 ? CREAM : 0xb8ac92, 0, 0, 4);
    }
    // north wall: glass front with door gap at centre
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.25), FY, this.Z(-HD), 8.5, 1.0, 0.15, PLUM);
      k.box(this.X(s * 5.25), FY + 2.6, this.Z(-HD), 8.5, H - 2.6, 0.15, PLUM);
      k.box(this.X(s * 5.25), FY + 1.0, this.Z(-HD - 0.05), 8.5, 0.05, 0.05, GOLD, 0, 1.2);
      r.window(this.X(s * 5.25), FY + 1.7, this.Z(-HD), 0, -1, 4.2);
      pane(r.ext, this.X(s * 5.25), FY + 1.0, this.Z(-HD), 8.5, 1.6, 0.03, 'gala-glass');
      r.impostor(glowPanel(this.X(s * 5.25), FY + 1.0, this.Z(-HD - 0.25), 8.5, 1.6, 0.02, 0xffd9a0, 'gala-impostor'));
      r.solid(this.X(s * 5.25), FY, this.Z(-HD), 4.25, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, PLUM);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    // south wall with paintings, side walls
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2a2233);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x2a2233); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0xf4efe6, false);
    for (const u of [-6, 0, 6]) for (const v of [-4.5, 0, 4.5]) r.panel(this.X(u), FY + H, this.Z(v), 1.6, 0.7, 4.6);
    for (const [u, v] of [[-8.5, -3.5], [8.5, -3.5], [-8.5, 3.5], [8.5, 3.5]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.6, GOLD, 3.6);
    // four paintings on the south wall
    for (let i = 0; i < 4; i++) {
      const u = -7.5 + i * 5, x = this.X(u), z = this.Z(HD - 0.12);
      this.paintings.push({ x, z, idx: i });
      k.box(x, FY + 1.75, this.Z(HD - 0.08), 3.4, 2.1, 0.08, GOLD);
      const a = ART[i];
      const tex = canvasTex(320, 200, (g) => {
        const grad = g.createLinearGradient(0, 0, 320, 200);
        grad.addColorStop(0, a.hues[0]); grad.addColorStop(0.6, a.hues[1]); grad.addColorStop(1, a.hues[2]);
        g.fillStyle = grad; g.fillRect(0, 0, 320, 200);
        g.globalAlpha = 0.75; g.fillStyle = a.hues[2];
        g.beginPath(); g.arc(160 + (i % 2 ? 40 : -40), 95, 42, 0, Math.PI * 2); g.fill();
        g.globalAlpha = 0.5; g.fillStyle = a.hues[0];
        g.fillRect(0, 150, 320, 50); g.globalAlpha = 1;
      });
      const m = new THREE.Mesh(new THREE.PlaneGeometry(3.1, 1.85), new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 }));
      m.position.set(x, FY + 1.75, this.Z(HD - 0.16)); m.rotation.y = Math.PI; m.name = `gala-painting-${i}`; r.group.add(m);
      k.box(x, FY + 0.55, this.Z(HD - 0.2), 3.0, 0.04, 0.2, DARK);
      // pedestal + spot pool in front
      k.box(x, FY, this.Z(HD - 1.0), 1.2, 0.95, 0.7, TEAL); r.solid(x, FY, this.Z(HD - 1.0), 0.6, 0.48, 0.35);
    }
    // pulsing gold halo on the target painting (positioned in tick)
    this.targetGlow = new THREE.Mesh(new THREE.BoxGeometry(3.7, 2.4, 0.05), mats.unique({ color: 0x664d00, emissive: GOLD, emissiveIntensity: 1.6, roughness: 0.3 }));
    this.targetGlow.name = 'gala-target-glow'; this.targetGlow.visible = false; r.group.add(this.targetGlow);
    // laser rails + posts along the south wall (live beam added below)
    for (const u of [-9, -6, -3, 0, 3, 6, 9]) k.box(this.X(u), FY + 0.9, this.Z(HD - 0.5), 0.05, 1.5, 0.05, 0xff2233, 0, 2.0);
    k.box(CX, FY + 2.2, this.Z(HD - 0.5), 18.5, 0.05, 0.05, 0xff2233, 0, 2.0);
    k.box(CX, FY + 0.9, this.Z(HD - 0.5), 18.5, 0.05, 0.05, 0xff2233, 0, 1.2);
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(0.07, 2.3, 0.07), mats.unique({ color: 0xff2233, emissive: 0xff2233, emissiveIntensity: 3, roughness: 0.3 }));
    this.beam.position.set(CX, FY + 1.55, this.Z(HD - 0.5)); this.beam.name = 'gala-beam'; r.group.add(this.beam);
    // cloakroom: west-side partition, table and the replica
    k.box(this.X(-7.2), FY, CZ, 0.12, 2.4, 7.5, WOOD); r.solid(this.X(-7.2), FY, CZ, 0.06, 1.2, 3.75);
    k.box(this.X(-8.6), FY, this.Z(-1.5), 2.0, 0.9, 1.6, WOOD); r.solid(this.X(-8.6), FY, this.Z(-1.5), 1.0, 0.45, 0.8);
    this.replicaMesh = new THREE.Mesh(new THREE.BoxGeometry(1.1, 0.8, 0.06), mats.std({ color: 0xd8c890, emissive: 0x8a6d2a, emissiveIntensity: 0.7, roughness: 0.5 }));
    this.replicaMesh.position.set(this.X(-8.6), FY + 1.35, this.Z(-1.5)); this.replicaMesh.name = 'gala-replica'; r.group.add(this.replicaMesh);
    // auction podium + roped-off VIP dais (east side)
    k.box(this.X(7.8), FY, this.Z(3.6), 2.6, 1.1, 1.2, PLUM); k.box(this.X(7.8), FY + 1.1, this.Z(3.6), 2.8, 0.05, 1.4, GOLD); r.solid(this.X(7.8), FY, this.Z(3.6), 1.3, 0.55, 0.6);
    k.box(CX + 3.2, FY + 0.01, CZ - 1.5, 8, 0.02, 5, RED, 0, 0, 4);
    for (const [u, v] of [[-3.5, -1.5], [0.5, -1.5], [-3.5, 1.5], [0.5, 1.5]] as [number, number][]) r.seat(this.X(u), FY, this.Z(v), Math.PI);
    for (const [u, v] of [[-2, 0], [2, 0], [-4, -3], [4, -3], [-1, 4], [1, 4]] as [number, number][]) r.look(this.X(u), FY, this.Z(v), Math.PI);
    r.door('swing', CX, FY, DOOR_Z, 0, -1, 2.2, 2.6, doorMaterial(), GOLD);
    r.tick = (t, dt) => {
      this.clock = t;
      this.beamX += this.beamDir * dt * this.disguise.beam;
      if (this.beamX > 9) { this.beamX = 9; this.beamDir = -1; } else if (this.beamX < -9) { this.beamX = -9; this.beamDir = 1; }
      this.beam.position.x = this.X(this.beamX);
      (this.beam.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.4 + Math.sin(t * 9) * 0.9;
      this.beam.visible = this.phase === 'swap';
      const tgt = this.paintings[this.target];
      if (this.phase !== 'idle' && tgt) {
        this.targetGlow.visible = true;
        this.targetGlow.position.set(tgt.x, FY + 1.75, this.Z(HD - 0.13));
        (this.targetGlow.material as THREE.MeshStandardMaterial).emissiveIntensity = 1.2 + Math.sin(t * 4) * 0.7;
      } else this.targetGlow.visible = false;
      this.replicaMesh.visible = this.phase === 'swap' && !this.hasReplica;
      // guards patrol, or hunt the player once the alarm trips
      const p = this.game.player.position;
      const hunting = this.alarmed && this.phase !== 'idle';
      for (const g of this.guards) {
        let tx = g.to.x, tz = g.to.z;
        if (hunting && Math.hypot(p.x - CX, p.z - CZ) < 28) { tx = p.x; tz = p.z; }
        const dx = tx - g.pos.x, dz = tz - g.pos.z, d = Math.hypot(dx, dz);
        const sp = hunting ? 2.4 : g.speed;
        if (d > 0.25) { const s = Math.min(sp * dt, d); g.pos.x += dx / d * s; g.pos.z += dz / d * s; g.m.object.rotation.y = Math.atan2(dx, dz); }
        else if (!hunting) { const tmp = g.from; g.from = g.to; g.to = tmp; }
        g.m.object.position.set(g.pos.x, FY, g.pos.z);
        g.m.update(dt);
      }
      // curator stays at the podium, turning toward guests
      if (this.curator) {
        this.curator.object.rotation.y = Math.PI + Math.sin(t * 0.4) * 0.5;
        this.curator.object.position.set(this.X(7.8), FY, this.Z(2.4));
        this.curator.update(dt);
      }
      // gala guests drift between browse spots, pausing to admire art
      for (const gu of this.guests) {
        if (gu.wait > 0) { gu.wait -= dt; gu.m.object.rotation.y = Math.PI + Math.sin(t * 0.8 + gu.phase) * 0.12; }
        else {
          const dx = gu.to.x - gu.pos.x, dz = gu.to.z - gu.pos.z, d = Math.hypot(dx, dz);
          if (d > 0.3) { const s = Math.min(0.85 * dt, d); gu.pos.x += dx / d * s; gu.pos.z += dz / d * s; gu.m.object.rotation.y = Math.atan2(dx, dz); }
          else if (Math.random() < dt * 0.5) {
            const spots: [number, number][] = [[-3, 0], [3, 0], [-6, -2.5], [6, -2.5], [-1, 4], [1, 4], [-5, 4.5], [5, 4.5], [0, -3.5]];
            const s = spots[Math.floor(Math.random() * spots.length)];
            gu.to.set(this.X(s[0]), FY, this.Z(s[1])); gu.wait = 2 + Math.random() * 4;
          }
        }
        gu.m.object.position.set(gu.pos.x, FY, gu.pos.z);
        gu.m.update(dt);
      }
    };
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(7.8), y: FY, z: this.Z(2.4), yaw: Math.PI },
      { x: CX, z: DOOR_Z, nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a2233);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD); }
    ex.box(CX, FY + 2.9, DOOR_Z - 0.7, W - 1, 0.06, 1.4, 0x3a2340, 0, 1.2);
    roomShell(r, ex, 0x9a6450);
    ex.flush(r.ext, 'gala-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(720, 90, (g) => {
      g.fillStyle = '#140e22'; g.fillRect(0, 0, 720, 90);
      g.font = 'bold 46px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ffd76a'; g.shadowBlur = 16; g.fillStyle = '#ffe9c4'; g.fillText('MOONLIGHT GALA', 360, 46);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(10, 1.25), new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    sign.position.set(CX, FY + H + 0.65, DOOR_Z - 0.12); sign.rotation.y = Math.PI; sign.name = 'gala-sign'; r.ext.add(sign);
    // fence marker: glowing ring + pole, shown only during the escape
    this.fenceMesh = new THREE.Group(); this.fenceMesh.name = 'gala-fence';
    const ringMat = mats.std({ color: 0xffd76a, emissive: 0xffc433, emissiveIntensity: 2, roughness: 0.3, transparent: true, opacity: 0.9 });
    const ring = new THREE.Mesh(new THREE.TorusGeometry(2.4, 0.12, 8, 24), ringMat);
    ring.rotation.x = Math.PI / 2; ring.position.y = 0.25; this.fenceMesh.add(ring);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 3.2, 8), mats.std({ color: GOLD, emissive: 0x8a6d2a, emissiveIntensity: 0.8 }));
    pole.position.y = 1.6; this.fenceMesh.add(pole);
    this.fenceMesh.position.set(FENCE.x, 0, FENCE.z); this.fenceMesh.visible = false;
    this.game.gfx.scene.add(this.fenceMesh);
  }

  private buildPeople() {
    const defs: [number, number, number, number, number][] = [[-6, 3.5, 6, 3.5, 1.1], [-6, -3.5, 6, -3.5, 0.9]];
    for (let i = 0; i < defs.length; i++) {
      const [fx, fz, tx, tz, sp] = defs[i];
      const m = new CharacterModel(MODELS.man);
      m.applyLook(randomLook('police', false, () => 0.31 + i * 0.23));
      m.object.position.set(this.X(fx), FY, this.Z(fz));
      this.room.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
      this.guards.push({ m, pos: new THREE.Vector3(this.X(fx), FY, this.Z(fz)), from: new THREE.Vector3(this.X(fx), FY, this.Z(fz)), to: new THREE.Vector3(this.X(tx), FY, this.Z(tz)), speed: sp });
    }
    const cm = new CharacterModel(MODELS.man);
    cm.applyLook(randomLook('business', true, () => 0.77));
    cm.object.position.set(this.X(7.8), FY, this.Z(2.4));
    this.room.group.add(cm.object);
    cm.whenReady.then(() => { if (!this.disposed) cm.play('idle', 0); }).catch(() => {});
    this.curator = cm;
    for (let i = 0; i < 6; i++) {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('business', i % 2 === 1, () => 0.13 + i * 0.17));
      const sx = -5 + i * 2, sz = i % 2 ? -2.5 : 2.5;
      m.object.position.set(this.X(sx), FY, this.Z(sz));
      this.room.group.add(m.object);
      m.whenReady.then(() => { if (!this.disposed) m.play('walk', 0); }).catch(() => {});
      this.guests.push({ m, pos: new THREE.Vector3(this.X(sx), FY, this.Z(sz)), to: new THREE.Vector3(this.X(sx), FY, this.Z(sz)), wait: Math.random() * 3, phase: i * 1.3 });
    }
  }

  private openMenu() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('The gala runs 20:00 to 23:00. Pick a disguise and mind the laser.'));
    this.panelBody.appendChild(document.createElement('br'));
    for (const d of DISGUISES) {
      const b = document.createElement('button');
      b.textContent = `${d.name} — ${d.cost} dollars · pays x${d.pay}`;
      b.title = d.desc;
      b.style.cssText = 'display:block;margin:8px auto 0;padding:8px 16px;background:#2c1f3a;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
      b.addEventListener('click', () => {
        if (this.game.player.cash < d.cost) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `You need ${d.cost} dollars for the ${d.name.toLowerCase()} disguise` }); return; }
        if (d.cost > 0) this.game.bus.emit('cash', { amount: -d.cost, reason: `gala disguise: ${d.id}` });
        this.disguise = d; this.panel.style.display = 'none';
        this.target = Math.floor(Math.random() * 4);
        this.phase = 'swap'; this.hasReplica = false; this.swap = 0; this.alarmed = false; this.catchT = 0;
        this.haul = Math.round((1500 + Math.floor(Math.random() * 2001)) * d.pay);
        this.game.bus.emit('mission', { kind: 'start', id: 'art-heist', text: d.name });
        this.game.bus.emit('toast', { big: 'GALA', small: `${d.name} ready. Take the replica from the cloakroom (west), then swap it at ${ART[this.target].title}.` });
      });
      this.panelBody.appendChild(b);
    }
    this.panel.style.display = 'block';
  }

  private tripAlarm() {
    if (this.alarmed) return;
    this.alarmed = true;
    this.game.bus.emit('crime', { kind: 'gala-alarm', heat: 200, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'ALARM!', small: 'Security is hunting. Get the original out.' });
    this.game.shake += 0.1;
  }

  private startAuction() {
    this.phase = 'auction'; this.outside = false;
    this.leaveTimer = LEAVE_TIME; this.escapeTimer = ESCAPE_TIME;
    this.game.bus.emit('mission', { kind: 'objective', id: 'art-heist', text: `Sell at the fence (${FENCE.x}, ${FENCE.z})` });
    this.game.bus.emit('toast', { big: 'SWAPPED', small: `Original in hand. Leave the gallery in ${LEAVE_TIME} s, then reach the fence at (${FENCE.x}, ${FENCE.z}).` });
    this.fenceMesh.visible = true;
  }

  private end(success: boolean) {
    if (success) this.game.bus.emit('cash', { amount: this.haul, reason: 'gala painting sale' });
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'art-heist', text: success ? `+$${this.haul}` : 'painting lost' });
    this.game.bus.emit('toast', { big: success ? 'SOLD AT THE FENCE' : 'BUSTED', small: success ? `+$${this.haul} dollars. Next gala in 10 minutes.` : 'The painting is gone. Try again when you are ready.' });
    this.fenceMesh.visible = false;
    this.phase = 'idle'; this.swap = 0; this.alarmed = false; this.catchT = 0; this.haul = 0; this.hasReplica = false; this.outside = false;
    if (success) this.cooldownUntil = Date.now() + 600000;
    this.hint.style.opacity = '0'; this.objective.style.opacity = '0';
  }

  private failCaught() {
    this.game.bus.emit('crime', { kind: 'gala-caught', heat: 100, position: this.game.player.position.clone() });
    if (this.game.player.vehicle) this.game.player.exit();
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, FY, -141.2));
    this.end(false);
  }

  update(dt: number) {
    if (this.disposed) return;
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    if (dist < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (this.phase === 'auction') this.game.frameBlips.push({ x: FENCE.x, z: FENCE.z, color: '#ff5a4a' });
    if (dist > 600 && this.phase !== 'auction') { this.hint.style.opacity = '0'; this.objective.style.opacity = '0'; if (this.panel.style.display === 'block') this.panel.style.display = 'none'; return; }
    const onFoot = !this.game.player.vehicle;
    let obj = '';
    if (this.phase === 'swap') obj = `${this.alarmed ? 'ALARM! ' : ''}SWAP — ${this.hasReplica ? `HOLD E ON ${ART[this.target].title} ${Math.ceil(SWAP_TIME - this.swap)} s` : 'TAKE THE REPLICA IN THE CLOAKROOM'}`;
    else if (this.phase === 'auction') obj = this.outside ? `FENCE — reach (${FENCE.x}, ${FENCE.z}) · ${Math.ceil(this.escapeTimer)} s` : `LEAVE THE GALLERY — ${Math.ceil(this.leaveTimer)} s`;
    this.objective.textContent = obj;
    this.objective.style.opacity = obj ? '1' : '0';
    // plan at the door, gala hours only
    const dDoor = Math.hypot(p.x - CX, p.z - DOOR_Z);
    if (this.phase === 'idle' && onFoot && dDoor < 3.4) {
      if (this.onCooldown()) this.hint.textContent = `GALA ON COOL-DOWN — ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s`;
      else if (!this.inGala()) this.hint.textContent = 'THE MOONLIGHT GALA — 20:00 to 23:00';
      else this.hint.textContent = 'E — Plan the gala heist';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && !this.onCooldown() && this.inGala()) this.openMenu();
      return;
    }
    if (this.phase === 'idle') { this.hint.style.opacity = '0'; return; }
    // guard catch while the alarm is ringing
    if (this.alarmed && onFoot && dist < 28) {
      let near = false;
      for (const g of this.guards) if (Math.hypot(p.x - g.pos.x, p.z - g.pos.z) < 2.2) near = true;
      if (near) { this.catchT += dt; if (this.catchT >= this.disguise.catchT) { this.failCaught(); return; } }
      else this.catchT = Math.max(0, this.catchT - dt * 2);
    }
    if (this.phase === 'swap') {
      const cloakD = Math.hypot(p.x - this.X(-8.6), p.z - this.Z(-1.5));
      const tgt = this.paintings[this.target];
      const nearTarget = tgt ? Math.hypot(p.x - tgt.x, p.z - (this.Z(D / 2 - 1.2))) < 2.6 : false;
      const inBeam = Math.abs(p.x - this.X(this.beamX)) < 0.7 && p.z > this.Z(D / 2 - 1.6) && p.z < this.Z(D / 2 + 0.4);
      if (!this.hasReplica) {
        this.hint.textContent = cloakD < 2.4 ? 'E — Take the replica painting' : 'Get the replica from the cloakroom (west wall)';
        this.hint.style.opacity = '1';
        if (cloakD < 2.4 && onFoot && this.game.input.pressed('KeyE')) {
          this.hasReplica = true;
          this.game.bus.emit('toast', { big: 'REPLICA', small: `Now swap it at ${ART[this.target].title} on the south wall.` });
        }
      } else {
        this.hint.textContent = nearTarget ? (this.swap > 0 ? `HOLD E — SWAPPING ${Math.round((this.swap / SWAP_TIME) * 100)}%` : `HOLD E — Swap ${ART[this.target].title} (4 s)`) : `Find ${ART[this.target].title}. Mind the laser sweep.`;
        this.hint.style.opacity = '1';
        if (inBeam && this.swap > 0) {
          this.swap = 0;
          this.tripAlarm();
          this.game.bus.emit('toast', { big: 'LASER TRIPPED', small: 'The swap resets and security is alerted.' });
          this.game.shake += 0.08;
        } else if (nearTarget && onFoot && this.game.input.down('KeyE')) {
          this.swap += dt;
          if (this.swap >= SWAP_TIME) this.startAuction();
        } else this.swap = Math.max(0, this.swap - dt * 1.5);
      }
      return;
    }
    // auction: leave, then sell
    if (!this.outside) {
      this.leaveTimer -= dt;
      if (dist > 18) { this.outside = true; this.game.bus.emit('toast', { big: 'OUT', small: `Reach the fence at (${FENCE.x}, ${FENCE.z}) in ${ESCAPE_TIME} s.` }); }
      else if (this.leaveTimer <= 0) { this.failCaught(); return; }
      this.hint.textContent = 'Leave the gallery before the auctioneer notices';
      this.hint.style.opacity = '1';
      return;
    }
    this.escapeTimer -= dt;
    this.hint.textContent = `Reach the fence at (${FENCE.x}, ${FENCE.z}) — ${Math.ceil(this.escapeTimer)} s`;
    this.hint.style.opacity = '1';
    if (Math.hypot(p.x - FENCE.x, p.z - FENCE.z) < 4) { this.end(true); return; }
    if (this.escapeTimer <= 0) this.failCaught();
  }

  private walkDispose(o: THREE.Object3D, seenG: Set<THREE.BufferGeometry>, seenM: Set<THREE.Material>) {
    const anyO = o as any;
    if (anyO.geometry && !seenG.has(anyO.geometry)) { seenG.add(anyO.geometry); anyO.geometry.dispose(); }
    const mlist = Array.isArray(anyO.material) ? anyO.material : anyO.material ? [anyO.material] : [];
    for (const m of mlist as THREE.Material[]) {
      if (seenM.has(m) || (m.userData as any)?.sharedMat || m === sharedDressMaterial()) continue;
      seenM.add(m);
      for (const k in m) { const v = (m as any)[k]; if (v?.isTexture && !v.userData?.shared) v.dispose(); }
      m.dispose();
    }
    if (anyO.isInstancedMesh) anyO.dispose();
    for (const child of [...o.children]) this.walkDispose(child, seenG, seenM);
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    this.phase = 'idle';
    this.hint.remove(); this.panel.remove(); this.objective.remove();
    delete (this.game as any).artHeist;
    // Character models use the shared model cache: detach them, never dispose their geometry.
    for (const g of this.guards) this.room.group.remove(g.m.object);
    this.guards.length = 0;
    for (const g of this.guests) this.room.group.remove(g.m.object);
    this.guests.length = 0;
    if (this.curator) { this.room.group.remove(this.curator.object); this.curator = null; }
    this.room.tick = undefined;
    try { dropInteriors((r) => r.group === this.room.group); } catch { /* registry optional */ }
    for (const c of this.room.bodies) { try { this.game.world.removeCollider(c, false); } catch { /* already gone */ } }
    this.room.bodies.length = 0;
    this.game.gfx.scene.remove(this.fenceMesh);
    if (this.root) this.game.gfx.scene.remove(this.root);
    const seenG = new Set<THREE.BufferGeometry>(), seenM = new Set<THREE.Material>();
    this.walkDispose(this.fenceMesh, seenG, seenM);
    if (this.root) this.walkDispose(this.root, seenG, seenM);
  }
}
