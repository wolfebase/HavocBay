/**
 * S165 — The Havoc Bay five-a-side. A 36 x 24 m floodlit pitch at
 * (-6, -646): turf stripes, line markings, 7.3 m
 * goals, scoreboard, two dugouts, a ball rack and four floodlight poles.
 * 10 instanced players (5 home teal, 5 away orange) play rolling matches
 * on 20 s cycles. DO: press E at the north touchline for a 5-minute match
 * — W/S run, A/D steer, hold E within 12 m of the away goal to shoot.
 * 3 goals pays 150-350 dollars scaled by goals conceded; a tackle costs
 * the ball for 3 s. Press E at a dugout for a 5 dollar water break.
 * Open 15:00-23:00. One merged kit + one InstancedMesh + one ball.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { BeltGround } from './BeltGround';

const CX = -6, CZ = -646;
const X0 = CX - 18, X1 = CX + 18, Z0 = CZ - 12, Z1 = CZ + 12;
const GOAL_HALF = 3.65, GOAL_H = 2.2;
const ENTRY = { x: -6, z: -659 };
const DUGO = { x: -15, z: -630.5 };
const MATCH_T = 300;
const FORM_HOME: [number, number][] = [[-22, -646], [-18, -652], [-18, -640], [-11, -646], [-8, -646]];
const FORM_AWAY: [number, number][] = [[10, -646], [6, -652], [6, -640], [1, -646], [-2, -646]];
const KITS = [0x14c8b8, 0x0fa898, 0x1ad6c6, 0x0c9c8c, 0x18d8c4, 0xe84a2e, 0xd63a1e, 0xf25a34, 0xc2331a, 0xf26a44];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}

export class FootballPitch implements System {
  static anchor = { x: CX, z: CZ, r: 60 };
  static spot = [-3, 2.5, -676, -6, 2, -644];

  private belt: BeltGround | null = null;
  private idea: THREE.Mesh | null = null;
  private base = 0.18;
  private group = new THREE.Group();
  private players!: THREE.InstancedMesh;
  private folk: Crowd | null = null; // real people (PeopleKit) in team kit
  private ball!: THREE.Mesh;
  private flood!: THREE.PointLight;
  private scoreTex!: THREE.CanvasTexture;
  private scoreCtx: CanvasRenderingContext2D | null = null;
  private hint: HTMLDivElement;
  private hud: HTMLDivElement;
  private lastHint = ''; private lastHud = ''; private hudT = 0;
  private wasVisible = false; private announced = false;
  private playing = false; private matchT = 0;
  private goals = 0; private conceded = 0; private cycleT = 0;
  private py = 0; private pz = 0; private yaw = Math.PI / 2; private speed = 0;
  private playerHasBall = false; private tackled = 0; private charge = 0; private charging = false;
  private carrier = -1; private ballOwner = 3; private shotBy = -1; private shotCd = 0; private passT = 4;
  private goalPause = 0; private waterCd = 0;
  private bx = CX; private bz = CZ; private bvx = 0; private bvz = 0;
  private px = new Float32Array(10); private pzA = new Float32Array(10);
  private pYaw = new Float32Array(10); private pPhase = new Float32Array(10);
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();

  constructor(private game: Game) {
    (game as any).football = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:20px;font-weight:700;letter-spacing:2px;color:#fff;background:rgba(8,20,16,.72);border:2px solid #2fe8c8;border-radius:10px;padding:8px 16px;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre';
    (document.getElementById('ui') ?? document.body).appendChild(this.hud);
    for (let i = 0; i < 10; i++) { const f = i < 5 ? FORM_HOME[i] : FORM_AWAY[i - 5]; this.px[i] = f[0]; this.pzA[i] = f[1]; this.pPhase[i] = i * 1.31; }
    try { const y = this.game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y + 0.18; } catch { /* flat fallback */ }
    this.buildKit();
    this.buildPlayers();
    this.ball = new THREE.Mesh(new THREE.SphereGeometry(0.22, 14, 10), mats.std({ color: 0xf5f5f5, roughness: 0.45 }));
    this.ball.name = 'five-a-side-ball'; this.group.add(this.ball);
    this.flood = new THREE.PointLight(0xfff2c8, 0, 80, 1.6);
    this.flood.position.set(CX, 7, CZ); this.group.add(this.flood);
    this.group.visible = false;
    game.gfx.scene.add(this.group);
    this.drawScore();
    this.buildFootball();
    this.belt = new BeltGround(game.gfx.scene, { name: 'FOOTBALL', x0: -32, x1: 20, z0: -665, z1: -624, hole: [-25, 13, -659, -633], gate: ['n', -6], path: [[-6, -717]], floor: 'gravel', edge: 'hedge', trees: [[-36, -663], [24, -663], [-36, -626], [24, -626]], tree: 'wide', people: [[-8, -664, 0.1], [-7, -663, -2.4], [-1, -664, -0.3], [-11, -663, 1.7]] });
  }

  /** A football 1.5 m across in worn leather brown on a round stone, at (1, -662). One merged mesh. */
  private buildFootball() {
    const p: THREE.BufferGeometry[] = [];
    let gy = this.base;
    try { const y = this.game.city.heightAt(1, -662); if (Number.isFinite(y)) gy = y; } catch { /* base fallback */ }
    p.push(part(new THREE.CylinderGeometry(0.95, 1.05, 0.35, 18), 1, gy + 0.18, -662, 0, 0, 0, 0x9a9382));
    p.push(part(new THREE.SphereGeometry(0.75, 28, 20), 1, gy + 1.08, -662, 0, 0, 0, 0x9a6236));
    const T = (1 + Math.sqrt(5)) / 2, up = new THREE.Vector3(0, 0, 1), n = new THREE.Vector3();
    for (const a of [-1, 1]) for (const b of [-T, T]) for (const v of [[0, a, b], [a, b, 0], [b, 0, a]]) { // twelve dark pentagons, curved like the ball
      const g = new THREE.SphereGeometry(0.765, 5, 3, 0, Math.PI * 2, 0, 0.36).rotateX(Math.PI / 2);
      g.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(up, n.set(v[0], v[1], v[2]).normalize()));
      p.push(part(g, 1, gy + 1.08, -662, 0, 0, 0, 0x4a2c14));
    }
    const geo = mergeGeometries(p, false); p.forEach((g) => g.dispose()); if (!geo) return;
    this.idea = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.85 }));
    this.idea.name = 'football-giant-ball'; this.idea.castShadow = false;
    this.game.gfx.scene.add(this.idea);
  }

  busy() { return this.playing; }
  dispose() {
    this.belt?.dispose(); this.belt = null;
    this.idea?.removeFromParent(); this.idea?.geometry.dispose(); this.idea = null;
    this.folk?.dispose(); this.folk = null;
    this.hint.remove(); this.hud.remove();
    this.scoreTex.dispose();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).football;
  }

  debug() {
    return { active: this.playing, visible: this.group.visible, players: 10, goals: this.goals,
      conceded: this.conceded, playing: this.playing, open: this.isOpen(), ballOwner: this.ballOwner };
  }

  private isOpen() { const h = this.game.gfx.timeOfDay; return h >= 15 && h < 23; }

  private buildKit() {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.BoxGeometry(38, 0.4, 26), CX, this.base - 0.2, CZ, 0, 0, 0, 0x6b7268));
    for (let i = 0; i < 12; i++) p.push(part(new THREE.BoxGeometry(3, 0.07, 24), X0 + 1.5 + i * 3, this.base + 0.035, CZ, 0, 0, 0, i % 2 ? 0x3fae4a : 0x37a043));
    // line markings
    const line = 0xf5f5f5, y = this.base + 0.08;
    p.push(part(new THREE.BoxGeometry(36, 0.03, 0.16), CX, y, Z0, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(36, 0.03, 0.16), CX, y, Z1, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(0.16, 0.03, 24), X0, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(0.16, 0.03, 24), X1, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(0.16, 0.03, 24), CX, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.TorusGeometry(4, 0.08, 6, 28), CX, y, CZ, Math.PI / 2, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(6, 0.03, 0.16), X0, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(0.16, 0.03, 10), X0 + 6, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(6, 0.03, 0.16), X1, y, CZ, 0, 0, 0, line));
    p.push(part(new THREE.BoxGeometry(0.16, 0.03, 10), X1 - 6, y, CZ, 0, 0, 0, line));
    for (const gx of [X0, X1]) {
      const back = gx + (gx < CX ? -1.2 : 1.2);
      p.push(part(new THREE.CylinderGeometry(0.09, 0.09, GOAL_H, 8), gx, this.base + GOAL_H / 2, CZ - GOAL_HALF));
      p.push(part(new THREE.CylinderGeometry(0.09, 0.09, GOAL_H, 8), gx, this.base + GOAL_H / 2, CZ + GOAL_HALF));
      p.push(part(new THREE.CylinderGeometry(0.09, 0.09, GOAL_HALF * 2, 8), gx, this.base + GOAL_H, CZ, Math.PI / 2, 0, 0, 0xffffff));
      p.push(part(new THREE.CylinderGeometry(0.07, 0.07, GOAL_H, 8), back, this.base + GOAL_H / 2, CZ - GOAL_HALF, 0, 0, 0, 0xd8d8d8));
      p.push(part(new THREE.CylinderGeometry(0.07, 0.07, GOAL_H, 8), back, this.base + GOAL_H / 2, CZ + GOAL_HALF, 0, 0, 0, 0xd8d8d8));
      p.push(part(new THREE.CylinderGeometry(0.07, 0.07, GOAL_HALF * 2, 8), back, this.base + GOAL_H, CZ, Math.PI / 2, 0, 0, 0xd8d8d8));
      p.push(part(new THREE.BoxGeometry(Math.abs(back - gx), 0.03, 0.03), (gx + back) / 2, this.base + GOAL_H, CZ - GOAL_HALF, 0, 0, 0, 0xd8d8d8));
      p.push(part(new THREE.BoxGeometry(Math.abs(back - gx), 0.03, 0.03), (gx + back) / 2, this.base + GOAL_H, CZ + GOAL_HALF, 0, 0, 0, 0xd8d8d8));
    }
    // dugouts (south side)
    for (const dx of [-15, 3]) {
      p.push(part(new THREE.BoxGeometry(6, 0.5, 1.6), dx, this.base + 0.25, DUGO.z, 0, 0, 0, 0x8a5a2b));
      p.push(part(new THREE.BoxGeometry(6.6, 0.12, 2.2), dx, this.base + 2.3, DUGO.z, 0, 0, 0, 0xe23b2e));
      for (const s of [-2.7, 2.7]) p.push(part(new THREE.BoxGeometry(0.12, 2.3, 0.12), dx + s, this.base + 1.15, DUGO.z - 0.8, 0, 0, 0, 0x333845));
      p.push(part(new THREE.BoxGeometry(6, 1.1, 0.12), dx, this.base + 1.6, DUGO.z - 0.9, 0, 0, 0, 0x2f6db0));
    }
    // ball rack + floodlights
    p.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), -4, this.base + 0.55, -658.4, 0, 0, 0, 0x333845));
    p.push(part(new THREE.BoxGeometry(0.12, 1.1, 0.12), 4, this.base + 0.55, -658.4, 0, 0, 0, 0x333845));
    p.push(part(new THREE.BoxGeometry(8.6, 0.1, 0.1), 0, this.base + 1.08, -658.4, 0, 0, 0, 0x333845));
    for (let i = 0; i < 6; i++) p.push(part(new THREE.SphereGeometry(0.2, 10, 8), -3.5 + i * 1.4, this.base + 0.32, -658.4, 0, 0, 0, i % 2 ? 0x111111 : 0xffffff));
    for (const [fx, fz] of [[-25, -659], [13, -659], [-25, -633], [13, -633]]) {
      p.push(part(new THREE.CylinderGeometry(0.1, 0.13, 6.5, 7), fx, this.base + 3.25, fz, 0, 0, 0, 0x3a3f4a));
      p.push(part(new THREE.BoxGeometry(1.5, 0.35, 0.6), fx, this.base + 6.6, fz, 0, Math.atan2(CX - fx, CZ - fz), 0, 0xffe9b0));
    }
    const kit = new THREE.Mesh(mergeGeometries(p, false)!, mats.std({ vertexColors: true, roughness: 0.9, metalness: 0.03 }));
    kit.name = 'five-a-side-kit'; this.group.add(kit);
    // scoreboard
    const c = document.createElement('canvas'); c.width = 512; c.height = 128;
    this.scoreCtx = c.getContext('2d'); this.scoreTex = new THREE.CanvasTexture(c); this.scoreTex.colorSpace = THREE.SRGBColorSpace;
    p.push(part(new THREE.BoxGeometry(0.14, 4.4, 0.14), -8, this.base + 2.2, -659.8, 0, 0, 0, 0x333845));
    p.push(part(new THREE.BoxGeometry(0.14, 4.4, 0.14), -4, this.base + 2.2, -659.8, 0, 0, 0, 0x333845));
    const postMesh = new THREE.Mesh(mergeGeometries([p[p.length - 2], p[p.length - 1]], false)!, mats.std({ vertexColors: true, roughness: 0.8 }));
    this.group.add(postMesh);
    const board = new THREE.Mesh(new THREE.PlaneGeometry(7, 1.75), mats.basic({ map: this.scoreTex, side: THREE.DoubleSide }));
    board.position.set(-6, this.base + 4.1, -659.8); this.group.add(board);
  }

  private personGeometry(): THREE.BufferGeometry {
    const p: THREE.BufferGeometry[] = [];
    p.push(part(new THREE.CapsuleGeometry(0.24, 0.55, 4, 8), 0, 0.95, 0, 0, 0, 0, 0xffffff));
    p.push(part(new THREE.SphereGeometry(0.16, 10, 8), 0, 1.58, 0, 0, 0, 0, 0xc98f6b));
    p.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), -0.34, 1.0, 0, 0.3, 0, 0, 0xffffff));
    p.push(part(new THREE.BoxGeometry(0.09, 0.5, 0.09), 0.34, 1.0, 0, -0.3, 0, 0, 0xffffff));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), -0.13, 0.35, 0, 0, 0, 0, 0x222222));
    p.push(part(new THREE.BoxGeometry(0.11, 0.55, 0.11), 0.13, 0.35, 0, 0, 0, 0, 0x222222));
    return mergeGeometries(p, false)!;
  }

  private buildPlayers() {
    this.players = new THREE.InstancedMesh(this.personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 10);
    this.players.name = 'five-a-side-players'; this.players.frustumCulled = false;
    this.players.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 10; i++) this.players.setColorAt(i, this.tmp.setHex(KITS[i]));
    if (this.players.instanceColor) this.players.instanceColor.needsUpdate = true;
    this.group.add(this.players);
    this.folk = dressPeople(this.players, 'casual', { trial: true, owner: this.players, alert: true, look: (i) => {
      const [top, bottom, socks] = i === 0 ? [0xf2c81e, 0x15151a, 0xf2c81e] : i === 5 ? [0x35b85a, 0x15151a, 0x35b85a] : i < 5 ? [0x14c8b8, 0xf2f2f2, 0x14c8b8] : [0xe84a2e, 0x15151a, 0xe84a2e]; // 0 and 5 keep goal
      return { top, bottom, socks, legs: 'shorts', sleeves: i % 5 ? 'short' : 'long', shoes: 0x15151a, dress: false, skirt: undefined, jacket: null, coat: false, hat: null, shades: false, face: null, tie: null, hood: false, bag: null, street: false };
    } });
  }

  private drawScore() {
    const c = this.scoreCtx; if (!c) return;
    c.fillStyle = '#081c14'; c.fillRect(0, 0, 512, 128);
    c.fillStyle = '#2fe8c8'; c.font = 'bold 30px Rajdhani, sans-serif'; c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillText('HAVOC BAY 5-A-SIDE', 256, 32);
    c.font = 'bold 44px Rajdhani, sans-serif'; c.fillStyle = '#ffffff';
    c.fillText(this.playing ? `HOME ${this.goals}  -  ${this.conceded} AWAY` : 'FLOODLIT  15:00-23:00', 256, 86);
    this.scoreTex.needsUpdate = true;
  }

  private setHint(t: string) {
    if (t === this.lastHint) return; this.lastHint = t;
    this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0';
  }
  private setHud(t: string) {
    if (t === this.lastHud) return; this.lastHud = t;
    this.hud.textContent = t; this.hud.style.opacity = t ? '1' : '0';
  }
  private near(x: number, z: number, r: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z) < r; }

  private resetKickoff(playerKick: boolean) {
    for (let i = 0; i < 10; i++) { const f = i < 5 ? FORM_HOME[i] : FORM_AWAY[i - 5]; this.px[i] = f[0]; this.pzA[i] = f[1]; }
    this.bx = CX; this.bz = CZ; this.bvx = 0; this.bvz = 0;
    this.carrier = playerKick ? -1 : 4; this.ballOwner = playerKick ? 2 : 0; this.playerHasBall = playerKick;
    this.passT = 4 + Math.random() * 3; this.shotCd = 0;
    if (playerKick) { this.py = CX - 2; this.pz = CZ; this.yaw = Math.PI / 2; this.speed = 0; }
  }

  private startMatch() {
    const g = this.game, p = g.player;
    if (!this.isOpen() || p.cash < 0 || p.vehicle) return;
    this.playing = true; this.matchT = 0; this.goals = 0; this.conceded = 0;
    this.tackled = 0; this.charging = false; this.charge = 0;
    p.frozen = true; this.resetKickoff(true);
    p.teleport(new THREE.Vector3(this.py, this.base + 0.3, this.pz)); p.facing = this.yaw;
    this.drawScore();
    g.bus.emit('toast', { big: 'FIVE-A-SIDE MATCH', small: 'W/S run · A/D steer · hold E within 12 m to shoot · 3 goals wins' });
  }

  private endMatch(pay: number, reason: string, keepPos = false) {
    const g = this.game, p = g.player;
    this.playing = false; this.playerHasBall = false; this.carrier = -1; this.ballOwner = 3;
    p.frozen = false; p.velocity.set(0, 0, 0);
    if (!keepPos) { p.teleport(new THREE.Vector3(ENTRY.x, this.base + 0.3, ENTRY.z + 1.5)); p.facing = Math.PI; }
    this.hud.style.opacity = '0';
    if (pay > 0) g.bus.emit('cash', { amount: pay, reason: 'Five-a-side match' });
    g.bus.emit('toast', { big: 'MATCH OVER', small: `${reason} · ${this.goals}-${this.conceded}` + (pay > 0 ? ` +${pay} dollars` : '') });
    this.resetKickoff(false); this.drawScore();
  }

  private checkGoal(): boolean {
    if (this.goalPause > 0) return false;
    const inPosts = Math.abs(this.bz - CZ) < GOAL_HALF;
    if (this.bx > X1 + 0.4 && inPosts) {
      if (this.playing && this.shotBy === 0) { this.goals++; this.goalPause = 2; this.game.bus.emit('toast', { big: 'GOAL!', small: `Home ${this.goals} - ${this.conceded} away` }); this.game.shake += 0.01; this.drawScore(); if (this.goals >= 3) { const pay = Math.max(150, 350 - this.conceded * 40); this.endMatch(pay, 'Three goals — match won'); } return true; }
      this.goalPause = 2; if (this.playing) this.drawScore(); this.resetKickoff(this.playing); return true;
    }
    if (this.bx < X0 - 0.4 && inPosts) {
      if (this.playing && this.shotBy === 1) { this.conceded++; this.goalPause = 2; this.game.bus.emit('toast', { big: 'CONCEDED', small: `Home ${this.goals} - ${this.conceded} away` }); this.drawScore(); return true; }
      this.goalPause = 2; this.resetKickoff(this.playing); return true;
    }
    return false;
  }

  private updatePlayers(dt: number, t: number, open: boolean) {
    const pressHome: number[] = []; const pressAway: number[] = [];
    if (this.ballOwner === 1) { for (let i = 0; i < 5; i++) if (i !== this.carrier) pressHome.push(i); }
    if (this.ballOwner === 0 || this.ballOwner === 2) { for (let i = 5; i < 10; i++) if (i !== this.carrier) pressAway.push(i); }
    const pressTarget = (list: number[], usePlayer: boolean) => {
      list.sort((a, b) => Math.hypot(this.px[a] - (usePlayer ? this.py : this.bx), this.pzA[a] - (usePlayer ? this.pz : this.bz)) - Math.hypot(this.px[b] - (usePlayer ? this.py : this.bx), this.pzA[b] - (usePlayer ? this.py : this.bz)));
      return new Set(list.slice(0, 2));
    };
    const pressing = new Set<number>();
    if (this.ballOwner === 1) pressTarget(pressHome, false).forEach((v) => pressing.add(v));
    if (this.ballOwner === 0 || this.ballOwner === 2) pressTarget(pressAway, this.ballOwner === 2).forEach((v) => pressing.add(v));
    if (this.ballOwner === 3) {
      const order = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].sort((a, b) => Math.hypot(this.px[a] - this.bx, this.pzA[a] - this.bz) - Math.hypot(this.px[b] - this.bx, this.pzA[b] - this.bz));
      pressing.add(order[0]); pressing.add(order[1]);
    }
    for (let i = 0; i < 10; i++) {
      const home = i < 5; const f = home ? FORM_HOME[i] : FORM_AWAY[i - 5];
      let tx = f[0] + (this.bx - CX) * 0.25, tz = f[1] + (this.bz - CZ) * 0.25;
      let spd = 3.4;
      if (i === this.carrier) { tx = home ? X1 - 2 : X0 + 2; tz = CZ; spd = 4.6; }
      else if (pressing.has(i)) { tx = this.ballOwner === 2 ? this.py : this.bx; tz = this.ballOwner === 2 ? this.pz : this.bz; spd = 6.4; }
      tx = THREE.MathUtils.clamp(tx, X0 + 1, X1 - 1); tz = THREE.MathUtils.clamp(tz, Z0 + 1, Z1 - 1);
      const dx = tx - this.px[i], dz = tz - this.pzA[i], d = Math.hypot(dx, dz);
      if (d > 0.1) {
        const step = Math.min(d, spd * dt);
        this.px[i] += dx / d * step; this.pzA[i] += dz / d * step;
        this.pYaw[i] = Math.atan2(dx, dz);
      }
      const bob = Math.abs(Math.sin(t * 9 + this.pPhase[i])) * 0.07 * (d > 0.1 ? 1 : 0.25);
      const s = open ? 1 : 0;
      this.euler.set(Math.sin(t * 7 + this.pPhase[i]) * 0.08, this.pYaw[i], 0, 'YXZ');
      this.quat.setFromEuler(this.euler);
      this.pos.set(this.px[i], this.base + bob, this.pzA[i]); this.scl.set(s, s, s);
      this.mat.compose(this.pos, this.quat, this.scl);
      this.players.setMatrixAt(i, this.mat);
    }
    this.players.instanceMatrix.needsUpdate = true;
    // carrier shooting / passing
    if (this.carrier >= 0 && this.goalPause <= 0) {
      const home = this.carrier < 5;
      const goalX = home ? X1 - 1.5 : X0 + 1.5;
      if (Math.hypot(this.px[this.carrier] - goalX, this.pzA[this.carrier] - CZ) < 8) {
        this.ballOwner = 3; this.shotBy = home ? 0 : 1; this.shotCd = 0.45;
        this.bvx = (home ? 1 : -1) * 17; this.bvz = (CZ - this.pzA[this.carrier]) * 2.2;
        this.carrier = -1;
      } else {
        this.passT -= dt;
        if (this.passT <= 0) {
          this.passT = 4 + Math.random() * 3;
          let best = -1, bd = 1e9;
          for (let j = home ? 0 : 5; j < (home ? 5 : 10); j++) {
            if (j === this.carrier) continue;
            const dd = Math.hypot(this.px[j] - this.px[this.carrier], this.pzA[j] - this.pzA[this.carrier]);
            if (dd < bd) { bd = dd; best = j; }
          }
          if (best >= 0 && bd > 3) {
            this.ballOwner = 3; this.shotBy = -1; this.shotCd = 0.25;
            this.bvx = (this.px[best] - this.px[this.carrier]) / bd * 9;
            this.bvz = (this.pzA[best] - this.pzA[this.carrier]) / bd * 9;
            this.carrier = -1;
          }
        }
      }
    }
    // loose ball pickup
    if (this.ballOwner === 3 && this.shotCd <= 0 && this.goalPause <= 0) {
      let best = -1, bd = 1.1;
      for (let i = 0; i < 10; i++) { const dd = Math.hypot(this.px[i] - this.bx, this.pzA[i] - this.bz); if (dd < bd) { bd = dd; best = i; } }
      if (best >= 0) { this.carrier = best; this.ballOwner = best < 5 ? 0 : 1; this.bvx = 0; this.bvz = 0; }
    }
  }

  private updateBall(dt: number) {
    this.shotCd = Math.max(0, this.shotCd - dt);
    if (this.carrier >= 0) { this.bx = this.px[this.carrier] + Math.sin(this.pYaw[this.carrier]) * 0.9; this.bz = this.pzA[this.carrier] + Math.cos(this.pYaw[this.carrier]) * 0.9; }
    else if (this.playerHasBall) { this.bx = this.py + Math.sin(this.yaw) * 0.95; this.bz = this.pz + Math.cos(this.yaw) * 0.95; }
    else {
      this.bx += this.bvx * dt; this.bz += this.bvz * dt;
      const fr = Math.exp(-1.1 * dt); this.bvx *= fr; this.bvz *= fr;
      if (this.bz < Z0 + 0.3) { this.bz = Z0 + 0.3; this.bvz = Math.abs(this.bvz) * 0.5; }
      if (this.bz > Z1 - 0.3) { this.bz = Z1 - 0.3; this.bvz = -Math.abs(this.bvz) * 0.5; }
      if (this.bx > X1 + 0.3 && Math.abs(this.bz - CZ) >= GOAL_HALF) { this.bx = X1 + 0.3; this.bvx = -Math.abs(this.bvx) * 0.5; }
      if (this.bx < X0 - 0.3 && Math.abs(this.bz - CZ) >= GOAL_HALF) { this.bx = X0 - 0.3; this.bvx = Math.abs(this.bvx) * 0.5; }
      this.bx = THREE.MathUtils.clamp(this.bx, X0 - 1.5, X1 + 1.5);
      this.bz = THREE.MathUtils.clamp(this.bz, Z0 + 0.3, Z1 - 0.3);
    }
    this.checkGoal();
    this.ball.position.set(this.bx, this.base + 0.24, this.bz);
    this.ball.rotation.y += dt * 3;
  }

  private updateMatch(dt: number) {
    const g = this.game, inp = g.input, p = g.player;
    if (p.vehicle || p.health <= 0 || g.dead) { this.endMatch(0, 'Session over'); return; }
    this.matchT += dt; this.goalPause = Math.max(0, this.goalPause - dt);
    if (this.matchT >= MATCH_T) { this.endMatch(this.goals >= 3 ? Math.max(150, 350 - this.conceded * 40) : 0, 'Full time'); return; }
    if (this.goalPause <= 0) {
      this.tackled = Math.max(0, this.tackled - dt);
      const turn = inp.axis('KeyA', 'KeyD');
      this.yaw += turn * 2.6 * dt * (this.speed < 0.5 ? 0.5 : 1) * (this.speed < 0 ? -1 : 1);
      const want = inp.down('KeyW') ? (this.tackled > 0 ? 3.4 : 7.5) : inp.down('KeyS') ? -3 : 0;
      this.speed += (want - this.speed) * Math.min(1, 4 * dt);
      this.py += Math.sin(this.yaw) * this.speed * dt;
      this.pz += Math.cos(this.yaw) * this.speed * dt;
      this.py = THREE.MathUtils.clamp(this.py, X0 + 0.7, X1 - 0.7);
      this.pz = THREE.MathUtils.clamp(this.pz, Z0 + 0.7, Z1 - 0.7);
      const distGoal = Math.hypot(this.py - (X1 - 1), this.pz - CZ);
      if (this.playerHasBall && distGoal < 12 && !this.charging && inp.pressed('KeyE')) this.charging = true;
      if (this.charging) {
        if (inp.down('KeyE')) this.charge = Math.min(1, this.charge + dt / 0.35);
        else {
          this.charging = false; this.playerHasBall = false; this.ballOwner = 3; this.shotBy = 0; this.shotCd = 0.45;
          this.bvx = (X1 - this.bx) * 1.6; this.bvz = (CZ - this.bz) * 2.4 + (Math.random() - 0.5) * 2;
          this.charge = 0; g.shake += 0.004;
        }
      }
      if (!this.charging && distGoal >= 12 && inp.pressed('KeyE') && !this.playerHasBall) { this.endMatch(0, 'Left the match'); return; }
      if (this.playerHasBall) {
        for (let i = 5; i < 10; i++) {
          if (Math.hypot(this.px[i] - this.py, this.pzA[i] - this.pz) < 1.3) {
            this.tackled = 3; this.playerHasBall = false; this.ballOwner = 3; this.shotBy = -1; this.shotCd = 0.4;
            this.bvx = -5 - Math.random() * 3; this.bvz = (Math.random() - 0.5) * 5;
            g.bus.emit('toast', { big: 'TACKLED!', small: 'Ball lost for 3 s' }); break;
          }
        }
      }
      p.teleport(new THREE.Vector3(this.py, this.base + 0.3, this.pz)); p.facing = this.yaw;
      this.updatePlayers(dt, g.time, true);
      this.updateBall(dt);
    } else { this.updatePlayers(dt, g.time, true); this.updateBall(dt); }
    g.frameBlips.push({ x: this.bx, z: this.bz, color: '#ffffff', size: 1.2 });
    this.hudT -= dt;
    if (this.hudT <= 0) {
      this.hudT = 0.1;
      const left = Math.max(0, Math.ceil(MATCH_T - this.matchT));
      this.setHud(`HOME ${this.goals} - ${this.conceded} AWAY  ·  ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left${this.tackled > 0 ? '\nTACKLED — ball lost!' : this.charging ? `\nSHOT ${Math.round(this.charge * 100)}%` : '\nW/S run · A/D steer · hold E to shoot within 12 m'}`);
      this.hud.style.opacity = '1';
    }
  }

  update(dt: number) {
    this.belt?.tick(this.game);
    if (dt <= 0) return;
    const g = this.game, p = g.player;
    const near = Math.hypot(p.position.x - CX, p.position.z - CZ) <= 600;
    if (this.wasVisible !== near) {
      this.wasVisible = near; this.group.visible = near;
      if (!near) { this.setHint(''); if (this.playing) this.endMatch(0, 'You left the pitch', true); }
    }
    if (!near) return;
    if (!this.announced) { this.announced = true; g.bus.emit('toast', { big: 'HAVOC BAY 5-A-SIDE', small: 'Floodlit matches 15:00-23:00 — E at the touchline' }); }
    const open = this.isOpen();
    this.flood.intensity = g.gfx.night * 90;
    this.waterCd = Math.max(0, this.waterCd - dt);
    g.frameBlips.push({ x: ENTRY.x, z: ENTRY.z, color: '#2fe8c8', size: 1.4 });
    if (this.playing) { this.updateMatch(dt); return; }
    this.cycleT += dt;
    this.goalPause = Math.max(0, this.goalPause - dt);
    this.updatePlayers(dt, g.time, open);
    this.updateBall(dt);
    if (!open && this.cycleT > 0) this.cycleT = 0;
    if (open && this.cycleT >= 20) { this.cycleT = 0; this.resetKickoff(false); }
    if (p.vehicle || g.dead) { this.setHint(''); return; }
    let hint = '';
    if (this.near(DUGO.x, DUGO.z, 3.8)) hint = this.waterCd > 0 ? 'WATER — cooling down' : 'E — Water break (5 dollars, +10 HP)';
    else if (this.near(ENTRY.x, ENTRY.z, 3.8)) hint = open ? 'E — Play a 5-minute match' : 'PITCH CLOSED — 15:00 to 23:00';
    this.setHint(hint);
    if (!g.input.pressed('KeyE') || hint === '') return;
    if (hint.startsWith('E — Play')) this.startMatch();
    else if (hint.startsWith('E — Water')) {
      if (p.cash >= 5 && this.waterCd <= 0) {
        g.bus.emit('cash', { amount: -5, reason: 'Water break' });
        p.health = Math.min(100, p.health + 10); this.waterCd = 30;
        g.bus.emit('toast', { big: 'WATER BREAK', small: '+10 HP' });
      }
    }
  }
}
