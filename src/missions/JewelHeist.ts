/**
 * S33 — The Vault of the Tide: a 14 x 10 m walk-in jewelry store at (205, 123),
 * glass front facing north (door at z=118). 4 display cases under a laser grid,
 * a safe in the back wall and 2 patrolling guards. Full heist in phases:
 * plan (pick a tool in a DOM menu: laser cutter / lockpick / disguise, each
 * with a cash cost and alarm delay) -> breach (hold E on a case for 5 s while
 * the laser beam sweeps; stepping in a beam resets the hold and adds heat) ->
 * haul (grab up to 6 jewel piles against a 90 s timer) -> getaway (a car waits
 * at (205, 82); press E inside to hand the wheel to an AI driver, or drive it
 * yourself to (205, -82) — on foot past that point pays half). Caught = busted
 * at the police station, haul lost. Cooldown 10 real minutes.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, pane, glowPanel } from '../world/Interiors';
import { DressKit, sharedDressMaterial } from '../world/DressKit';
import { roomShell } from '../world/RoomShell';
import { canvasTex } from '../world/Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import type { Vehicle } from '../entities/Vehicle';

const CX = 205, CZ = 123;
const W = 14, D = 10, FY = 0.18, H = 3.6;
const DOOR_Z = CZ - D / 2;
const CAR_POS = new THREE.Vector3(205, 0.9, 82);
const EXIT = new THREE.Vector3(205, 0, -82);
const HAUL_TIME = 90, BREACH_TIME = 5, CATCH_TIME = 1.2;
const GOLD = 0xc9a227, TEAL = 0x1f6b6b, DARK = 0x1c2026, WOOD = 0x5a3a24, RED = 0xa02028, CREAM = 0xe8e2d2;

type Phase = 'idle' | 'breach' | 'haul' | 'getaway';
interface Tool { id: string; name: string; cost: number; delay: number; desc: string; }
const TOOLS: Tool[] = [
  { id: 'cutter', name: 'LASER CUTTER', cost: 300, delay: 0, desc: 'Fast. Alarm trips the moment you start.' },
  { id: 'lockpick', name: 'LOCKPICK SET', cost: 150, delay: 10, desc: 'Cheap. The alarm takes 10 s to trip.' },
  { id: 'disguise', name: 'DISGUISE', cost: 250, delay: 18, desc: 'Guards stay slow and give you 18 s of quiet.' },
];

export class JewelHeist implements System {
  private room!: Room;
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private panelTitle = document.createElement('div');
  private panelBody = document.createElement('div');
  private objective = document.createElement('div');
  private beam!: THREE.Mesh;
  private beamX = 0; private beamDir = 1;
  private guards: { m: CharacterModel; pos: THREE.Vector3; from: THREE.Vector3; to: THREE.Vector3; speed: number }[] = [];
  private piles: { mesh: THREE.Mesh; x: number; z: number; value: number; taken: boolean }[] = [];
  private cases: { x: number; z: number }[] = [];
  private phase: Phase = 'idle';
  private tool: Tool = TOOLS[0];
  private breach = 0;
  private alarmIn = -1; private alarmed = false;
  private haul = 0; private haulTimer = 0;
  private catchT = 0;
  private cooldownUntil = 0;
  private getaway: Vehicle | null = null;
  private driverTook = false;
  private visible = false;

  constructor(private game: Game) {
    (game as any).jewelHeist = this;
    const ui = document.getElementById('ui') ?? document.body;
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c4;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    this.panel.style.cssText = 'position:fixed;left:50%;top:50%;transform:translate(-50%,-50%);width:430px;background:rgba(10,14,18,.96);border:1px solid #c9a227;border-radius:10px;padding:16px 18px;color:#ffe9c4;font-family:Rajdhani,sans-serif;z-index:40;display:none;box-shadow:0 0 34px rgba(201,162,39,.35)';
    this.panelTitle.style.cssText = 'font-size:24px;font-weight:800;letter-spacing:2px;text-align:center;margin-bottom:8px;color:#ffd76a';
    this.panelTitle.textContent = 'THE VAULT OF THE TIDE — PLAN';
    this.panelBody.style.cssText = 'font-size:16px;line-height:1.5;text-align:center';
    const close = document.createElement('button');
    close.textContent = 'CANCEL';
    close.style.cssText = 'display:block;margin:12px auto 0;padding:7px 22px;background:#5a1016;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
    close.addEventListener('click', () => { this.panel.style.display = 'none'; });
    this.panel.append(this.panelTitle, this.panelBody, close); ui.appendChild(this.panel);
    this.objective.style.cssText = 'position:fixed;left:50%;top:110px;transform:translateX(-50%);font-family:"Bebas Neue",sans-serif;font-size:22px;letter-spacing:3px;color:#ffd76a;text-shadow:0 0 12px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    ui.append(this.hint, this.objective);
    this.build();
    this.buildGuards();
  }

  debug() {
    return {
      active: this.phase !== 'idle', visible: this.visible, phase: this.phase, haul: this.haul,
      tool: this.tool.id, breach: +this.breach.toFixed(2), timer: Math.max(0, Math.round(this.haulTimer)),
      pilesLeft: this.piles.filter((p) => !p.taken).length, guards: this.guards.length,
      alarmed: this.alarmed, cooldown: Math.max(0, Math.round((this.cooldownUntil - Date.now()) / 1000)),
      getaway: !!this.getaway, tod: +this.game.gfx.timeOfDay.toFixed(2),
    };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private onCooldown() { return Date.now() < this.cooldownUntil; }
  private setCooldown() { this.cooldownUntil = Date.now() + 600000; }

  private build() {
    const root = new THREE.Group(); root.name = 'jewelheist-root'; this.game.gfx.scene.add(root);
    const r = new Room('Vault of the Tide', this.game.world, root, 0xffe2b8);
    this.room = r;
    const k = r.kit;
    const HW = W / 2, HD = D / 2;
    for (let i = 0; i < 20; i++) for (let j = 0; j < 15; j++) {
      const edge = i < 1 || j < 1 || i >= 19 || j >= 14;
      k.box(this.X(-HW + 0.35 + i * 0.7), FY, this.Z(-HD + 0.35 + j * 0.7), 0.7, 0.02, 0.7, edge ? GOLD : (i + j) % 2 ? CREAM : 0xcfc4a8, 0, 0, 4);
    }
    // north wall (glass front, door gap at u=0), south + side walls
    for (const s of [-1, 1]) {
      k.box(this.X(s * 3.75), FY, this.Z(-HD), 5.5, 1.0, 0.15, TEAL);
      k.box(this.X(s * 3.75), FY + 2.5, this.Z(-HD), 5.5, H - 2.5, 0.15, TEAL);
      k.box(this.X(s * 3.75), FY + 1.0, this.Z(-HD - 0.05), 5.5, 0.05, 0.05, GOLD, 0, 1.2);
      r.window(this.X(s * 3.75), FY + 1.7, this.Z(-HD), 0, -1, 2.7);
      pane(r.ext, this.X(s * 3.75), FY + 1.0, this.Z(-HD), 5.5, 1.5, 0.03, 'tide-glass');
      r.impostor(glowPanel(this.X(s * 3.75), FY + 1.0, this.Z(-HD - 0.25), 5.5, 1.5, 0.02, 0xffd9a0, 'tide-impostor'));
      r.solid(this.X(s * 3.75), FY, this.Z(-HD), 2.75, H / 2, 0.08);
    }
    k.box(CX, FY + 2.5, this.Z(-HD), 2.2, H - 2.5, 0.15, TEAL);
    r.solid(CX, FY + 2.5, this.Z(-HD), 1.1, (H - 2.5) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x2a3a3a);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) { k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x2a3a3a); r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD); }
    // ceiling, panels, pendants (<= 16 lamps)
    r.ceiling(CX - HW, CZ - HD, CX + HW, CZ + HD, FY + H, 0x1c2424, false);
    for (const u of [-4.5, 0, 4.5]) for (const v of [-3.5, 3]) r.panel(this.X(u), FY + H, this.Z(v), 1.4, 0.7, 4.4);
    for (const [u, v] of [[-5.5, 0], [5.5, 0]] as [number, number][]) r.pendant(this.X(u), FY + H, this.Z(v), 0.55, GOLD, 3.2);
    // 4 display cases with glass tops and glowing jewels
    for (let i = 0; i < 4; i++) {
      const u = -4.5 + i * 3, v = -1.8, x = this.X(u), z = this.Z(v);
      this.cases.push({ x, z });
      k.box(x, FY, z, 2.4, 0.85, 0.9, WOOD); k.box(x, FY + 0.85, z, 2.5, 0.06, 1.0, GOLD);
      r.glass(x, FY + 0.91, z, 2.3, 0.55, 0.85);
      for (let j = 0; j < 3; j++) k.lump(x - 0.8 + j * 0.8, FY + 0.91, z, 0.09, 0.09, 0.09, [0xff5a8a, 0x36d8ff, 0xffd76a][j], 0, 1.6);
      r.solid(x, FY, z, 1.2, 0.43, 0.45);
    }
    // laser grid over the cases: verticals + top rail (live sweep beam added below)
    for (const u of [-5.4, -2.7, 0, 2.7, 5.4]) k.box(this.X(u), FY + 0.9, this.Z(-1.8), 0.05, 1.2, 0.05, 0xff2233, 0, 2.2);
    k.box(CX, FY + 2.1, this.Z(-1.8), 11, 0.05, 0.05, 0xff2233, 0, 2.2);
    k.box(CX, FY + 0.9, this.Z(-1.8), 11, 0.05, 0.05, 0xff2233, 0, 1.4);
    // safe in the back (south) wall + dial
    k.box(this.X(-5), FY, this.Z(4.2), 1.8, 1.7, 0.8, DARK); k.box(this.X(-5), FY + 1.7, this.Z(4.2), 1.9, 0.06, 0.9, GOLD);
    k.prism(this.X(-5) + 0.4, FY + 1.0, this.Z(4.2) - 0.42, 0.13, 0.05, GOLD, 14);
    r.solid(this.X(-5), FY, this.Z(4.2), 0.9, 0.85, 0.4);
    // south counter, pedestals, rug, mirror
    k.box(this.X(4.5), FY, this.Z(4.2), 4.6, 1.05, 0.8, TEAL); k.box(this.X(4.5), FY + 1.05, this.Z(4.2), 4.7, 0.05, 0.9, GOLD);
    r.solid(this.X(4.5), FY, this.Z(4.2), 2.3, 0.53, 0.4);
    for (const [u, v] of [[-5.5, 2.8], [5.5, 2.8]] as [number, number][]) {
      k.prism(this.X(u), FY, this.Z(v), 0.32, 1.05, GOLD, 10); k.lump(this.X(u), FY + 1.05, this.Z(v), 0.14, 0.12, 0.14, 0x9ab8ff, 0, 1.4);
      r.solid(this.X(u), FY, this.Z(v), 0.32, 0.53, 0.32);
    }
    k.box(CX, FY + 0.005, CZ, 7, 0.02, 4.6, RED, 0, 0, 4);
    k.box(CX, FY + 1.6, this.Z(-HD + 0.06), 6, 1.2, 0.02, 0xbfe8ff, 0, 0.5);
    r.door('swing', CX, FY, DOOR_Z, 0, -1, 2.0, 2.5, doorMaterial(), GOLD);
    // live laser sweep beam
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(0.07, 1.2, 0.07), new THREE.MeshStandardMaterial({ color: 0xff2233, emissive: 0xff2233, emissiveIntensity: 3, roughness: 0.3 }));
    this.beam.position.set(CX, FY + 1.5, this.Z(-1.8)); this.beam.name = 'tide-beam'; r.group.add(this.beam);
    // 6 jewel piles (hidden until the haul)
    const pileMat = new THREE.MeshStandardMaterial({ color: 0xffd76a, emissive: 0xffc433, emissiveIntensity: 1.6, roughness: 0.25, metalness: 0.4 });
    const pileSpots: [number, number][] = [[-4.5, -1.2], [-1.5, -1.2], [1.5, -1.2], [4.5, -1.2], [-4.5, 0.6], [4.5, 0.6]];
    for (const [u, v] of pileSpots) {
      const m = new THREE.Mesh(new THREE.OctahedronGeometry(0.22), pileMat);
      m.position.set(this.X(u), FY + 0.35, this.Z(v)); m.name = 'tide-pile'; m.visible = false; r.group.add(m);
      this.piles.push({ mesh: m, x: this.X(u), z: this.Z(v), value: 400 + Math.floor(Math.random() * 801), taken: true });
    }
    r.tick = (t, dt) => {
      // laser beam ping-pong over the cases
      this.beamX += this.beamDir * dt * 1.35;
      if (this.beamX > 5.4) { this.beamX = 5.4; this.beamDir = -1; } else if (this.beamX < -5.4) { this.beamX = -5.4; this.beamDir = 1; }
      this.beam.position.x = this.X(this.beamX);
      (this.beam.material as THREE.MeshStandardMaterial).emissiveIntensity = 2.4 + Math.sin(t * 9) * 0.9;
      for (const p of this.piles) if (!p.taken && p.mesh.visible) { p.mesh.rotation.y += dt * 2.4; p.mesh.position.y = FY + 0.35 + Math.sin(t * 3 + p.x) * 0.04; }
      // guards patrol, or chase the player once the alarm trips
      const p = this.game.player.position;
      const hunting = this.alarmed && this.phase !== 'idle';
      for (const g of this.guards) {
        let tx = g.to.x, tz = g.to.z;
        if (hunting && Math.hypot(p.x - CX, p.z - CZ) < 25) { tx = p.x; tz = p.z; }
        const dx = tx - g.pos.x, dz = tz - g.pos.z, d = Math.hypot(dx, dz);
        const sp = hunting ? (this.tool.id === 'disguise' ? 1.5 : 2.3) : g.speed;
        if (d > 0.25) { const s = Math.min(sp * dt, d); g.pos.x += dx / d * s; g.pos.z += dz / d * s; g.m.object.rotation.y = Math.atan2(dx, dz); }
        else if (!hunting) { const tmp = g.from; g.from = g.to; g.to = tmp; }
        g.m.object.position.set(g.pos.x, FY, g.pos.z);
        g.m.object.visible = true; g.m.update(dt);
      }
    };
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.X(4.5), y: FY, z: this.Z(3.4), yaw: Math.PI },
      { x: CX, z: DOOR_Z, nx: 0, nz: -1, dist: 35 });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x2a3434);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.45, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.45, 0.2, GOLD); }
    ex.box(CX, FY + 2.9, DOOR_Z - 0.7, W - 1, 0.06, 1.4, 0x1f4a4a, 0, 1.2);
    roomShell(r, ex, 0x1f6b6b);
    ex.flush(r.ext, 'tide-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(640, 80, (g) => {
      g.fillStyle = '#0a1c1c'; g.fillRect(0, 0, 640, 80);
      g.font = 'bold 44px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#36d8ff'; g.shadowBlur = 16; g.fillStyle = '#ffe9c4'; g.fillText('THE VAULT OF THE TIDE', 320, 42);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9, 1.12), new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    sign.position.set(CX, FY + H + 0.62, DOOR_Z - 0.12); sign.rotation.y = Math.PI; sign.name = 'tide-sign'; r.ext.add(sign);
  }

  private buildGuards() {
    const defs: [number, number, number, number, number][] = [[-5, 2.6, 5, 2.6, 1.1], [-4.5, -3.4, 4.5, -3.4, 0.9]];
    for (let i = 0; i < defs.length; i++) {
      const [fx, fz, tx, tz, sp] = defs[i];
      const look = randomLook('police', false, () => 0.31 + i * 0.23);
      const m = new CharacterModel(MODELS.man);
      m.applyLook(look);
      m.object.position.set(this.X(fx), FY, this.Z(fz));
      this.room.group.add(m.object);
      m.whenReady.then(() => m.play('walk', 0)).catch(() => {});
      this.guards.push({ m, pos: new THREE.Vector3(this.X(fx), FY, this.Z(fz)), from: new THREE.Vector3(this.X(fx), FY, this.Z(fz)), to: new THREE.Vector3(this.X(tx), FY, this.Z(tz)), speed: sp });
    }
  }

  private openToolMenu() {
    this.panelBody.innerHTML = '';
    this.panelBody.appendChild(document.createTextNode('Pick a tool. Cash comes out of your pocket now.'));
    this.panelBody.appendChild(document.createElement('br'));
    for (const t of TOOLS) {
      const b = document.createElement('button');
      b.textContent = `${t.name} — ${t.cost} dollars · alarm in ${t.delay} s`;
      b.title = t.desc;
      b.style.cssText = 'display:block;margin:8px auto 0;padding:8px 16px;background:#1f3a3a;color:#ffe9c4;border:1px solid #c9a227;border-radius:6px;font-family:Rajdhani,sans-serif;font-weight:700;cursor:pointer';
      b.addEventListener('click', () => {
        if (this.game.player.cash < t.cost) { this.game.bus.emit('toast', { big: 'TOO POOR', small: `You need ${t.cost} dollars for the ${t.name.toLowerCase()}` }); return; }
        this.game.bus.emit('cash', { amount: -t.cost, reason: `heist tool: ${t.id}` });
        this.tool = t; this.panel.style.display = 'none';
        this.phase = 'breach'; this.breach = 0; this.alarmIn = t.delay; this.alarmed = false; this.catchT = 0;
        this.game.bus.emit('mission', { kind: 'start', id: 'jewel-heist', text: t.name });
        this.game.bus.emit('toast', { big: 'HEIST ON', small: `${t.name} ready. HOLD E on a display case for 5 s. Watch the laser.` });
      });
      this.panelBody.appendChild(b);
    }
    this.panel.style.display = 'block';
  }

  private tripAlarm() {
    this.alarmed = true; this.alarmIn = -1;
    this.game.bus.emit('crime', { kind: 'jewel-heist', heat: 200, position: this.game.player.position.clone() });
    this.game.bus.emit('toast', { big: 'ALARM!', small: 'The guards are coming. Grab jewels and get out.' });
    this.game.shake += 0.1;
  }

  private startHaul() {
    this.phase = 'haul'; this.haulTimer = HAUL_TIME; this.haul = 0;
    for (const p of this.piles) { p.taken = false; p.mesh.visible = true; p.value = 400 + Math.floor(Math.random() * 801); }
    this.game.bus.emit('mission', { kind: 'objective', id: 'jewel-heist', text: 'Grab the jewel piles' });
    this.game.bus.emit('toast', { big: 'CASE OPEN', small: 'Six jewel piles. 90 seconds. Get them all.' });
  }

  private startGetaway() {
    this.phase = 'getaway'; this.driverTook = false;
    if (!this.getaway || !this.game.vehicles.includes(this.getaway)) {
      this.getaway = this.game.spawnVehicle('sports', CAR_POS.clone(), Math.PI / 2, 0xc2262c);
      this.getaway.input.handbrake = true;
    }
    this.game.bus.emit('mission', { kind: 'objective', id: 'jewel-heist', text: 'Get to the getaway car north of the shop' });
    this.game.bus.emit('toast', { big: 'GETAWAY', small: 'The car waits on the street north of the shop. Press E inside to hand the wheel over — or drive it yourself.' });
    this.game.frameBlips.push({ x: CAR_POS.x, z: CAR_POS.z, color: '#ff5a4a' });
  }

  private end(success: boolean, full: boolean) {
    const amount = success ? Math.round(this.haul * (full ? 1 : 0.5)) : 0;
    if (amount > 0) this.game.bus.emit('cash', { amount, reason: 'jewel heist haul' });
    this.game.bus.emit('mission', { kind: success ? 'pass' : 'fail', id: 'jewel-heist', text: success ? `+$${amount}` : 'haul lost' });
    this.game.bus.emit('toast', { big: success ? (full ? 'HAUL BANKED' : 'ESCAPED ON FOOT') : 'CAUGHT', small: success ? `+$${amount} dollars. Next heist in 10 minutes.` : 'The haul is gone. Try again when you are ready.' });
    if (this.getaway && this.game.vehicles.includes(this.getaway) && this.getaway.driver !== 'ai') this.game.removeVehicle(this.getaway);
    else if (this.getaway && this.getaway.driver === 'ai') { this.game.traffic.release(this.getaway); this.game.removeVehicle(this.getaway); }
    this.getaway = null; this.phase = 'idle'; this.breach = 0; this.haul = 0; this.alarmed = false; this.alarmIn = -1; this.catchT = 0;
    for (const p of this.piles) { p.taken = true; p.mesh.visible = false; }
    if (success) this.setCooldown();
    this.hint.style.opacity = '0'; this.objective.style.opacity = '0';
  }

  private failCaught() {
    this.game.bus.emit('crime', { kind: 'jewel-heist-caught', heat: 100, position: this.game.player.position.clone() });
    if (this.game.player.vehicle) this.game.player.exit();
    const spot = (this.game as any).civic?.respawnPoint?.('busted') as THREE.Vector3 | undefined;
    this.game.player.teleport(spot ?? new THREE.Vector3(101, FY, -145 + 3.8));
    this.end(false, false);
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    const dist = Math.hypot(p.x - CX, p.z - CZ);
    if (dist < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#ffd76a' });
    if (dist > 600) { this.hint.style.opacity = '0'; this.objective.style.opacity = '0'; if (this.panel.style.display === 'block') this.panel.style.display = 'none'; return; }
    const onFoot = !this.game.player.vehicle;
    // objective banner
    let obj = '';
    if (this.phase === 'breach') obj = `BREACH — HOLD E ON A CASE ${Math.ceil(BREACH_TIME - this.breach)} s${this.alarmIn >= 0 ? ` · alarm in ${Math.ceil(this.alarmIn)} s` : ' · ALARM!'}`;
    else if (this.phase === 'haul') obj = `HAUL ${this.haul} dollars · ${this.piles.filter((x) => !x.taken).length} piles · ${Math.ceil(this.haulTimer)} s`;
    else if (this.phase === 'getaway') obj = `GETAWAY — haul ${this.haul} dollars · reach the getaway point`;
    this.objective.textContent = obj;
    this.objective.style.opacity = obj ? '1' : '0';
    // plan
    const dDoor = Math.hypot(p.x - CX, p.z - DOOR_Z);
    if (this.phase === 'idle' && onFoot && dDoor < 3.4) {
      this.hint.textContent = this.onCooldown() ? `HEIST ON COOL-DOWN — ${Math.ceil((this.cooldownUntil - Date.now()) / 1000)} s` : 'E — Plan the heist at the Vault of the Tide';
      this.hint.style.opacity = '1';
      if (this.game.input.pressed('KeyE') && !this.onCooldown()) this.openToolMenu();
      return;
    }
    if (this.phase === 'idle') { this.hint.style.opacity = '0'; return; }
    // alarm countdown (breach only)
    if (this.phase === 'breach' && this.alarmIn >= 0) { this.alarmIn -= dt; if (this.alarmIn < 0) this.tripAlarm(); }
    // guard catch
    if ((this.phase === 'breach' || this.phase === 'haul') && onFoot) {
      let near = false;
      for (const g of this.guards) if (Math.hypot(p.x - g.pos.x, p.z - g.pos.z) < 2.2) near = true;
      if (near) { this.catchT += dt; if (this.catchT >= (this.tool.id === 'disguise' ? 2.0 : CATCH_TIME)) { this.failCaught(); return; } }
      else this.catchT = Math.max(0, this.catchT - dt * 2);
    }
    // breach: hold E on a case, laser beam resets the hold
    if (this.phase === 'breach') {
      let nearCase = false;
      for (const c of this.cases) if (Math.hypot(p.x - c.x, p.z - c.z) < 2.4) nearCase = true;
      const inBeam = Math.abs(p.x - this.X(this.beamX)) < 0.7 && p.z > this.Z(-2.5) && p.z < this.Z(-1.0);
      this.hint.textContent = nearCase ? (this.breach > 0 ? `HOLD E — BREACHING ${Math.round((this.breach / BREACH_TIME) * 100)}%` : 'HOLD E — Breach a display case (5 s)') : 'Find a display case. Mind the laser sweep.';
      this.hint.style.opacity = '1';
      if (inBeam && this.breach > 0) {
        this.breach = 0;
        this.game.bus.emit('crime', { kind: 'laser-trip', heat: 100, position: p.clone() });
        this.game.bus.emit('toast', { big: 'LASER TRIPPED', small: 'The breach resets. One more star.' });
        this.game.shake += 0.08;
      } else if (nearCase && onFoot && this.game.input.down('KeyE')) {
        this.breach += dt;
        if (this.breach >= BREACH_TIME) this.startHaul();
      } else this.breach = Math.max(0, this.breach - dt * 1.5);
      return;
    }
    // haul: grab piles, timer, leaving the shop starts the getaway
    if (this.phase === 'haul') {
      this.haulTimer -= dt;
      let nearPile: typeof this.piles[0] | null = null;
      if (onFoot) for (const pl of this.piles) if (!pl.taken && Math.hypot(p.x - pl.x, p.z - pl.z) < 1.9) nearPile = pl;
      this.hint.textContent = nearPile ? `E — Grab jewel pile (${nearPile.value} dollars)` : `Grab jewel piles — ${Math.ceil(this.haulTimer)} s left`;
      this.hint.style.opacity = '1';
      if (nearPile && this.game.input.pressed('KeyE')) {
        nearPile.taken = true; nearPile.mesh.visible = false; this.haul += nearPile.value;
        (this.game as any).floaters?.spawn?.(`+$${nearPile.value}`, p, '#ffd76a', 1.3);
        if (this.piles.every((x) => x.taken)) this.startGetaway();
      }
      if (this.haulTimer <= 0) { if (this.haul > 0) this.startGetaway(); else this.end(false, false); return; }
      if (dist > 18 && this.haul > 0) this.startGetaway();
      return;
    }
    // getaway: hand the wheel over, bank by car, half by foot
    if (this.phase === 'getaway') {
      if (this.getaway && !this.game.vehicles.includes(this.getaway)) { this.end(false, false); return; }
      const inCar = this.game.player.vehicle === this.getaway;
      this.hint.textContent = inCar ? 'E — Hand the wheel to the driver' : this.game.player.vehicle ? 'Drive to the getaway point to bank the haul' : 'Reach the getaway point on foot for half the haul';
      this.hint.style.opacity = '1';
      if (inCar && this.game.input.pressed('KeyE') && !this.driverTook) {
        this.driverTook = true;
        this.game.player.exit();
        const d = this.game.traffic.adopt(this.getaway!, 0.7);
        d.cruise = 24; d.civilian = false; d.obeySignals = false; d.goal = EXIT.clone();
        this.game.bus.emit('toast', { big: 'DRIVER TAKES THE WHEEL', small: 'Watch the getaway. Catch up if you want to drive.' });
      }
      const bankDist = Math.hypot(p.x - EXIT.x, p.z - EXIT.z);
      const carDist = this.getaway ? Math.hypot(this.getaway.position.x - EXIT.x, this.getaway.position.z - EXIT.z) : 999;
      if (bankDist < 14 || (this.driverTook && carDist < 14)) {
        const full = !!this.game.player.vehicle || this.driverTook;
        this.end(true, full);
      }
      return;
    }
  }
}
