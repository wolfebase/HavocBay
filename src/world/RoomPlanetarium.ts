/**
 * S292 — The Dome of Tides planetarium: a 20 x 14 m walk-in planetarium at block centre (-123, 205),
 * north door at (-123, 197) facing -z. Built on the Room pattern, so InteriorLife opens the door and
 * portal-culls it. Inside: a 12 m domed ceiling with a wheeling shader starfield (three original
 * constellations: the Tide Hand, the Kraken's Eye, the Bayline Cross), 24 instanced recliners in 4 arcs,
 * a projector gantry, a tide-and-star chart wall, a ticket desk and a star-map kiosk.
 * DO: E at the desk for a 5 dollar seat and a 3-minute show - a marker sweeps a timing bar and you press
 * E in the green zone to name the right star; 3 correct answers pay 100-200 dollars, a wrong press dims
 * the dome for 10 s. E at the kiosk for a 10 dollar star chart (+10 HP). Open 11:00-23:00; house
 * lights dim during a show and the dome stays lit at night. debug() for the on-air test.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { Room, doorMaterial, glowPanel } from './Interiors';
import { DressKit, sharedDressMaterial } from './DressKit';
import { roomShell } from './RoomShell';
import { canvasTex } from './Materials';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -123, CZ = 205;
const W = 20, D = 14, FY = 0.18, H = 4.4, HW = W / 2, HD = D / 2;
const NAVY = 0x14203a, DEEP = 0x0d1526, TEAL = 0x1f6a6e, GOLD = 0xd9a83a, CREAM = 0xf2ead8, WOOD = 0x7a5230, RED = 0x8a2436;
const TICKET = 5, CHART = 10, SHOW_LEN = 180;
const CONST = ['THE TIDE HAND', 'THE KRAKEN\'S EYE', 'THE BAYLINE CROSS'];

interface Seat { x: number; z: number; y: number }
interface Audience { m: CharacterModel; seat: Seat; phase: number }

export class RoomPlanetarium implements System {
  private room!: Room;
  private hint: HTMLDivElement;
  private panel: HTMLDivElement;
  private pTitle: HTMLDivElement;
  private pBody: HTMLDivElement;
  private pFill: HTMLDivElement;
  private signMat!: THREE.MeshStandardMaterial;
  private kitMat: THREE.MeshStandardMaterial | null = null;
  private domeMat!: THREE.ShaderMaterial;
  private gantry!: THREE.Group;
  private beamMat!: THREE.MeshBasicMaterial;
  private audience: Audience[] = [];
  private proj!: CharacterModel;
  private seats: Seat[] = [];
  private desk = { x: CX - 7.4, z: CZ - 5.9 };
  private kiosk = { x: CX + 7.4, z: CZ - 5.9 };
  private showing = false;
  private showT = 0;
  private round = 0;          // constellation index being asked
  private hits = 0;
  private sweep = 0;          // 0..1 marker position on the timing bar
  private sweepDir = 1;
  private dimT = 0;           // dome dimmed after a wrong press
  private asked = false;      // current round already judged
  private hasSeat = false;
  private lastChart = -999;
  private dim = 1;
  private visible = false;

  constructor(private game: Game) {
    (game as any).planetarium = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9a8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;text-align:center';
    game.hud.region('bc').appendChild(this.hint);
    this.panel = document.createElement('div');
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(10,16,34,.92);border:1px solid #7ac8ff;border-radius:10px;padding:12px 16px;color:#d6ecff;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(122,200,255,.35)';
    this.pTitle = document.createElement('div');
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#9be8ff;text-align:center';
    this.pBody = document.createElement('div');
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pFill = document.createElement('div');
    this.pFill.style.cssText = 'height:100%;width:100%;background:linear-gradient(90deg,#1f6a6e,#7ac8ff,#d9a83a)';
    const bar = document.createElement('div');
    bar.style.cssText = 'position:relative;height:12px;margin-top:10px;background:#101c30;border:1px solid #7ac8ff;border-radius:6px;overflow:hidden';
    bar.append(this.pFill);
    this.panel.append(this.pTitle, this.pBody, bar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.build();
    this.buildPeople();
  }

  debug() {
    return { active: this.open() || this.showing, visible: this.visible, audience: this.audience.length,
      seats: this.seats.length, showing: this.showing, round: this.round, hits: this.hits, hasSeat: this.hasSeat, tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private X(u: number) { return CX + u; }
  private Z(v: number) { return CZ + v; }
  private open() { const h = this.game.gfx.timeOfDay; return h >= 11 && h < 23; }
  private dist(x: number, z: number) { const p = this.game.player.position; return Math.hypot(p.x - x, p.z - z); }

  private build() {
    const root = new THREE.Group(); root.name = 'planetarium-root'; this.game.gfx.scene.add(root);
    const r = new Room('Dome of Tides', this.game.world, root, 0x9be8ff);
    this.room = r;
    const k = r.kit;
    // floor: starfield tile lobby (north) + deep-navy auditorium carpet
    for (let i = 0; i < 20; i++) for (let j = 0; j < 14; j++) {
      const v = -HD + 0.3 + j * 1.0;
      k.box(this.X(-HW + 0.3 + i * 1.0), FY, this.Z(v), 1.0, 0.02, 1.0, v < -1.5 ? ((i + j) % 2 ? 0x22334f : 0x1c2c47) : (i % 2 ? DEEP : 0x111c30), 0, 0, 4);
    }
    // walls: north with door gap at centre, south chart wall, sides
    for (const s of [-1, 1]) {
      k.box(this.X(s * 5.55), FY, this.Z(-HD), 8.9, H, 0.15, 0x24365a);
      r.solid(this.X(s * 5.55), FY, this.Z(-HD), 4.45, H / 2, 0.08);
    }
    k.box(CX, FY + 2.6, this.Z(-HD), 2.2, H - 2.6, 0.15, 0x24365a);
    r.solid(CX, FY + 2.6, this.Z(-HD), 1.1, (H - 2.6) / 2, 0.08);
    k.box(CX, FY, this.Z(HD), W, H, 0.15, 0x1d2c4d);
    r.solid(CX, FY, this.Z(HD), HW, H / 2, 0.08);
    for (const s of [-1, 1]) {
      k.box(this.X(s * HW), FY, CZ, 0.15, H, D, 0x222f52);
      r.solid(this.X(s * HW), FY, CZ, 0.08, H / 2, HD);
    }
    // flat ceiling ring only - the dome covers the auditorium; low ceiling over the lobby
    k.box(CX, FY + H, this.Z(-5.6), W, 0.12, 4.8, 0x1a2745);
    for (const u of [-7, -3, 1, 5]) r.panel(this.X(u), FY + H, this.Z(-5.6), 1.2, 0.7, 3.6);
    r.pendant(this.desk.x, FY + H, this.desk.z, 1.2, 0x1a1a2c, 4);
    r.pendant(this.kiosk.x, FY + H, this.kiosk.z, 1.2, 0x1a1a2c, 4);
    // dome: 12 m hemisphere, shader starfield (wheels overhead, BackSide so it reads from inside)
    this.domeMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { uTime: { value: 0 }, uDim: { value: 1 }, uNight: { value: 1 } },
      vertexShader: 'varying vec3 vDir; void main(){ vDir = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: `
        varying vec3 vDir; uniform float uTime, uDim, uNight;
        float hash(vec3 p){ p = fract(p*0.3183099 + vec3(0.1,0.2,0.3)); p *= 17.0; return fract(p.x*p.y*p.z*(p.x+p.y+p.z)); }
        void main(){
          vec3 d = normalize(vDir);
          vec3 sky = mix(vec3(0.05,0.09,0.22), vec3(0.02,0.03,0.10), d.y*0.5+0.5);
          float star = 0.0;
          vec3 cell = floor(d * 90.0);
          float h = hash(cell);
          if (h > 0.93) { vec3 f = fract(d * 90.0) - 0.5; float tw = 0.55 + 0.45 * sin(uTime * 2.2 + h * 40.0);
            star = tw * smoothstep(0.35, 0.0, length(f)); }
          // three original constellations wheeling overhead (rotate around Y with uTime)
          float a = atan(d.x, d.z) - uTime * 0.06;
          vec3 stars = vec3(0.0);
          vec2 p1 = vec2(sin(a), d.y) * 3.0;              // Tide Hand: five points along an arc
          stars += smoothstep(0.10, 0.0, length(p1 - vec2(-1.2, 0.6))) + smoothstep(0.10, 0.0, length(p1 - vec2(-0.5, 0.9)))
                 + smoothstep(0.10, 0.0, length(p1 - vec2(0.2, 0.7))) + smoothstep(0.10, 0.0, length(p1 - vec2(0.9, 0.4)))
                 + smoothstep(0.10, 0.0, length(p1 - vec2(1.4, 0.1)));
          vec2 p2 = vec2(cos(a), d.y) * 3.0;              // Kraken's Eye: ring of seven
          for (int i = 0; i < 7; i++) { float ang = float(i) * 0.8976; stars += smoothstep(0.10, 0.0, length(p2 - vec2(cos(ang), sin(ang)) * 1.1)); }
          vec2 p3 = vec2(sin(a) * 0.8, d.y) * 3.0;        // Bayline Cross
          stars += smoothstep(0.09, 0.0, length(p3 - vec2(0.0, 0.0))) + smoothstep(0.09, 0.0, length(p3 - vec2(0.0, 0.9)))
                 + smoothstep(0.09, 0.0, length(p3 - vec2(0.0, -0.9))) + smoothstep(0.09, 0.0, length(p3 - vec2(0.9, 0.0)))
                 + smoothstep(0.09, 0.0, length(p3 - vec2(-0.9, 0.0)));
          vec3 col = sky + vec3(star) * (0.7 + 0.3 * uNight) * uDim + vec3(1.0, 0.85, 0.55) * clamp(stars, 0.0, 1.2) * uDim;
          col += vec3(0.3, 0.5, 0.7) * pow(max(d.y, 0.0), 3.0) * 0.18 * uDim; // horizon glow
          gl_FragColor = vec4(col, 1.0);
        }`,
    });
    const dome = new THREE.Mesh(new THREE.SphereGeometry(6, 28, 16, 0, Math.PI * 2, 0, Math.PI / 2), this.domeMat);
    dome.position.set(CX, FY, CZ + 2.2); dome.name = 'planetarium-dome'; r.group.add(dome);
    // dome base ring + gantry + projector beam
    k.box(CX, FY, CZ + 2.2, 12.3, 0.5, 12.3, 0x2a3a5e, 0, 0, 4);
    this.gantry = new THREE.Group(); this.gantry.name = 'planetarium-gantry'; r.group.add(this.gantry);
    k.box(CX, FY + H - 0.35, CZ + 2.2, 9.5, 0.15, 0.15, 0x111827);
    for (const u of [-4, 0, 4]) { k.lump(this.X(u), FY + H - 0.6, CZ + 2.2, 0.16, 0.16, 0.16, 0x9be8ff, 0, 2.0); k.box(this.X(u), FY + H - 0.85, CZ + 2.2, 0.24, 0.4, 0.24, 0x111827); }
    this.beamMat = mats.uniqueBasic({ color: 0x9be8ff, transparent: true, opacity: 0.13, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
    for (let i = 0; i < 3; i++) {
      const cone = new THREE.Mesh(new THREE.ConeGeometry(1.5, 5.6, 12, 1, true), this.beamMat);
      cone.geometry.translate(0, -2.8, 0);
      cone.position.set(this.X(-3 + i * 3), FY + H - 1.05, CZ + 2.2); cone.name = 'planetarium-beam';
      this.gantry.add(cone);
    }
    // 24 recliners: 4 arcs of 6, facing the dome centre
    const seatGeo = mergeGeometries([
      new THREE.BoxGeometry(0.66, 0.14, 0.6).translate(0, 0.42, 0.15),
      new THREE.BoxGeometry(0.66, 0.9, 0.14).translate(0, 0.85, -0.28).rotateX(-0.35),
      new THREE.BoxGeometry(0.66, 0.12, 0.4).translate(0, 0.30, -0.45).rotateX(0.5),
    ])!;
    const recliners = new THREE.InstancedMesh(seatGeo, mats.std({ color: 0x245a6a, roughness: 0.7 }), 24);
    const dummy = new THREE.Object3D();
    for (let row = 0; row < 4; row++) for (let c = 0; c < 6; c++) {
      const rad = 3.4 + row * 1.5, ang = -Math.PI * 0.78 + c * 0.31;
      const x = CX + 2.2 + Math.cos(ang) * rad * 0.82, z = CZ + 2.2 - Math.sin(ang) * rad * 0.85 + 1.0;
      const seat: Seat = { x, z, y: FY };
      this.seats.push(seat);
      dummy.position.set(x, FY, z); dummy.rotation.set(0, Math.atan2(CX + 2.2 - x, CZ + 2.2 - z), 0); dummy.scale.set(1, 1, 1); dummy.updateMatrix();
      recliners.setMatrixAt(this.seats.length - 1, dummy.matrix);
      r.seat(x, FY, z, dummy.rotation.y);
    }
    recliners.name = 'planetarium-recliners'; recliners.instanceMatrix.needsUpdate = true;
    r.group.add(recliners);
    // chart wall (south): tide-and-star canvas + frame
    const chartTex = canvasTex(768, 256, (g) => {
      g.fillStyle = '#10203c'; g.fillRect(0, 0, 768, 256);
      g.strokeStyle = '#7ac8ff'; g.lineWidth = 2;
      for (let i = 0; i < 12; i++) { const x = 40 + i * 60, y = 70 + Math.sin(i * 1.2) * 26; g.beginPath(); g.moveTo(x, 30); g.lineTo(x, 130); g.stroke(); g.fillStyle = '#ffd23f'; g.beginPath(); g.arc(x, y, 5, 0, 7); g.fill(); }
      g.strokeStyle = 'rgba(155,232,255,.5)'; g.beginPath(); g.moveTo(30, 210); for (let x = 30; x < 740; x += 8) g.lineTo(x, 210 + Math.sin(x * 0.06) * 12); g.stroke();
      g.fillStyle = '#ffe9a8'; g.font = 'bold 30px Rajdhani, sans-serif'; g.fillText('TIDES & STARS OF HAVOC BAY', 32, 52);
      g.font = '20px Rajdhani, sans-serif'; g.fillText('TIDE HAND  -  KRAKEN\'S EYE  -  BAYLINE CROSS', 32, 246);
    });
    k.box(CX, FY + 1.7, this.Z(HD) - 0.12, 13.4, 3.2, 0.1, GOLD, 0, 1.0);
    const chart = new THREE.Mesh(new THREE.PlaneGeometry(13, 2.9), mats.basic({ map: chartTex }));
    chart.position.set(CX, FY + 1.7, this.Z(HD) - 0.18); chart.rotation.y = Math.PI; chart.name = 'planetarium-chart'; r.group.add(chart);
    // ticket desk (west lobby) + star-map kiosk (east lobby)
    k.box(this.desk.x, FY, this.desk.z, 3.2, 1.1, 0.9, TEAL);
    k.box(this.desk.x, FY + 1.1, this.desk.z, 3.4, 0.08, 1.1, GOLD, 0, 1.0);
    k.lump(this.desk.x - 0.7, FY + 1.25, this.desk.z, 0.2, 0.1, 0.12, 0x9be8ff, 0, 1.6);
    k.lump(this.desk.x + 0.7, FY + 1.25, this.desk.z, 0.2, 0.1, 0.12, 0xffd23f, 0, 1.6);
    r.solid(this.desk.x, FY, this.desk.z, 1.6, 0.55, 0.45); r.look(this.desk.x, FY, this.desk.z + 1.2, 0);
    k.box(this.kiosk.x, FY, this.kiosk.z, 1.2, 1.5, 0.8, NAVY);
    k.box(this.kiosk.x, FY + 1.55, this.kiosk.z, 1.4, 0.06, 0.9, GOLD, 0, 1.2);
    k.lump(this.kiosk.x, FY + 1.75, this.kiosk.z, 0.4, 0.2, 0.3, 0x9be8ff, 0, 1.4);
    r.solid(this.kiosk.x, FY, this.kiosk.z, 0.6, 0.75, 0.4); r.look(this.kiosk.x, FY, this.kiosk.z + 1.2, 0);
    r.door('swing', CX, FY, this.Z(-HD), 0, -1, 2.2, 2.5, doorMaterial(), 0x2a5a8a);
    r.tick = (t, dt) => this.tickRoom(t, dt);
    r.finish(new THREE.Vector3(CX - HW, FY, CZ - HD), new THREE.Vector3(CX + HW, FY + H, CZ + HD),
      { x: this.desk.x, y: FY, z: this.desk.z + 1.2, yaw: 0 }, { x: CX, z: this.Z(-HD), nx: 0, nz: -1, dist: 32 });
    this.room.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && !this.kitMat && m.name.startsWith('interior-Dome')) this.kitMat = m.material as THREE.MeshStandardMaterial;
    });
    const ex = new DressKit(256);
    ex.box(CX, FY + H, CZ, W + 0.3, 0.12, D + 0.3, 0x1a2745);
    for (const s of [-1, 1]) { ex.box(this.X(s * (HW + 0.05)), FY + H + 0.12, CZ, 0.2, 0.5, D + 0.3, GOLD); ex.box(CX, FY + H + 0.12, this.Z(s * (HD + 0.05)), W + 0.3, 0.5, 0.2, GOLD); }
    roomShell(r, ex, 0x8a7a92, false, 1);
    ex.flush(r.ext, 'planetarium-shell', sharedDressMaterial(), 420, true);
    const signTex = canvasTex(768, 96, (g) => {
      g.fillStyle = '#0a1428'; g.fillRect(0, 0, 768, 96);
      g.font = 'bold 50px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#7ac8ff'; g.shadowBlur = 20; g.fillStyle = '#d6ecff'; g.fillText('DOME OF TIDES', 384, 50);
    });
    this.signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.3, roughness: 0.4 });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(9.5, 1.19), this.signMat);
    sign.position.set(CX, FY + H + 0.7, this.Z(-HD) - 0.14); sign.rotation.y = Math.PI; sign.name = 'planetarium-sign';
    r.ext.add(sign);
    r.impostor(glowPanel(CX, FY + 1.4, this.Z(-HD) - 0.1, 6, 2.6, 0.1, 0x9be8ff, 'planetarium-impostor'));
  }

  private person(def: typeof MODELS.man, female: boolean, x: number, y: number, z: number, yaw: number, clip: 'idle' | 'sit'): CharacterModel {
    const m = new CharacterModel(def);
    m.applyLook(randomLook('casual', female, () => 0.31 + this.audience.length * 0.13));
    m.object.position.set(x, y, z);
    m.object.rotation.y = yaw;
    m.object.visible = false;
    this.room.group.add(m.object);
    m.whenReady.then(() => m.play(clip, 0)).catch(() => {});
    return m;
  }

  private buildPeople() {
    const picks = [1, 4, 7, 10, 13, 16, 19, 22];
    for (let i = 0; i < picks.length; i++) {
      const s = this.seats[picks[i]];
      this.audience.push({ m: this.person(i % 2 ? MODELS.woman : MODELS.man, i % 2 === 1, s.x, s.y + 0.1, s.z, Math.atan2(CX + 2.2 - s.x, CZ + 2.2 - s.z), 'sit'), seat: s, phase: i * 1.3 });
    }
    this.proj = this.person(MODELS.man, false, this.X(-6.5), FY, CZ + 2.2, Math.PI / 2, 'idle');
  }

  private tickRoom(t: number, dt: number) {
    const open = this.open();
    const night = this.game.gfx.night > 0.4;
    for (const a of this.audience) {
      a.m.object.visible = open || night;
      if (!a.m.object.visible) continue;
      a.m.update(dt);
      a.m.object.position.y = a.seat.y + 0.1 + (this.showing ? Math.abs(Math.sin(t * 2.4 + a.phase)) * 0.03 : 0);
      a.m.object.rotation.y = Math.atan2(CX + 2.2 - a.seat.x, CZ + 2.2 - a.seat.z) + Math.sin(t * 0.5 + a.phase) * 0.06;
    }
    this.proj.object.visible = open;
    if (open) { this.proj.update(dt); this.proj.object.rotation.y = Math.PI / 2 + Math.sin(t * 0.6) * 0.3; }
    this.domeMat.uniforms.uTime.value = t;
    this.domeMat.uniforms.uNight.value = night ? 1 : 0.55;
    const want = this.dimT > 0 ? 0.25 : this.showing ? 1 : night ? 0.85 : open ? 0.45 : 0.15;
    this.domeMat.uniforms.uDim.value += (want - (this.domeMat.uniforms.uDim.value as number)) * Math.min(1, dt * 4);
    this.gantry.visible = this.showing || night;
    if (this.gantry.visible) for (let i = 0; i < this.gantry.children.length; i++) {
      const c = this.gantry.children[i];
      c.rotation.x = 0.35 + Math.sin(t * 0.6 + i * 1.9) * 0.2;
      c.rotation.z = Math.sin(t * 0.45 + i * 2.4) * 0.3;
    }
    this.beamMat.opacity = this.showing ? 0.2 : 0.1;
  }

  private startShow() {
    this.showing = true; this.showT = 0; this.round = 0; this.hits = 0; this.asked = false; this.sweep = 0.2; this.sweepDir = 1;
    this.hasSeat = false;
    this.game.player.frozen = true;
    const s = this.seats[12];
    this.game.player.teleport(new THREE.Vector3(s.x, s.y, s.z));
    this.game.player.facing = Math.atan2(CX + 2.2 - s.x, CZ + 2.2 - s.z);
    this.pTitle.textContent = 'DOME OF TIDES - STAR SHOW';
    this.panel.style.display = 'block';
    this.game.bus.emit('toast', { big: 'SHOW STARTED', small: 'Press E in the green zone to name the right star' });
  }

  private endShow(pay: boolean) {
    const hits = this.hits;
    this.showing = false;
    this.game.player.frozen = false; this.game.player.velocity.set(0, 0, 0);
    this.game.player.teleport(new THREE.Vector3(CX, FY, this.Z(-5.2)));
    this.game.player.facing = 0;
    this.panel.style.display = 'none';
    if (pay && hits >= 3) {
      const payAmt = 100 + Math.round(Math.random() * 100);
      this.game.bus.emit('cash', { amount: payAmt, reason: 'planetarium show' });
      this.game.bus.emit('toast', { big: 'SHOW COMPLETE', small: `3 stars named - +${payAmt} dollars` });
    } else if (pay) this.game.bus.emit('toast', { big: 'SHOW OVER', small: `${hits}/3 stars - the dome dims` });
    else this.game.bus.emit('toast', { big: 'SHOW OVER', small: 'The projectionist thanks you' });
  }

  private buyChart() {
    if (this.game.time - this.lastChart < 30) { this.game.bus.emit('toast', { big: 'KIOSK', small: 'One star chart per 30 seconds' }); return; }
    if (this.game.player.cash < CHART) { this.game.bus.emit('toast', { big: 'KIOSK', small: `${CHART} dollars a star chart` }); return; }
    this.game.bus.emit('cash', { amount: -CHART, reason: 'planetarium star chart' });
    this.lastChart = this.game.time;
    this.game.player.health = Math.min(100, this.game.player.health + 10);
    this.game.bus.emit('toast', { big: 'STAR CHART!', small: '+10 HP - tide hand, kraken eye, bayline cross' });
  }

  update(dt: number) {
    const p = this.game.player.position;
    this.visible = this.room.group.visible;
    if (Math.hypot(p.x - CX, p.z - CZ) < 150) this.game.frameBlips.push({ x: CX, z: CZ, color: '#9be8ff' });
    this.signMat.emissiveIntensity = 1.1 + this.game.gfx.night * 0.4;
    const wantDim = this.showing ? 0.3 : this.open() ? 1 : 0.45;
    if (wantDim !== this.dim) { this.dim = wantDim; if (this.kitMat) this.kitMat.color.setScalar(wantDim); }
    if (this.dimT > 0) this.dimT -= dt;
    if (this.showing) {
      this.showT += dt;
      // three questions, one every 60 s; a marker sweeps a bar, E in the green zone answers correctly
      const roundT = Math.min(2, Math.floor(this.showT / 60));
      if (roundT !== this.round) { this.round = roundT; this.asked = false; this.sweep = 0.2; this.sweepDir = 1; }
      if (!this.asked) {
        this.sweep += this.sweepDir * dt * 0.9;
        if (this.sweep > 0.9) { this.sweepDir = -1; this.sweep = 0.9; }
        if (this.sweep < 0.1) { this.sweepDir = 1; this.sweep = 0.1; }
        this.pBody.textContent = `Find ${CONST[this.round]} - E when the marker is in the green - ${Math.ceil(SHOW_LEN - this.showT)} s left`;
        this.pFill.style.width = `${(this.showT / SHOW_LEN) * 100}%`;
        if (this.game.input.pressed('KeyE')) {
          this.asked = true;
          const inGreen = this.sweep > 0.4 && this.sweep < 0.62;
          if (inGreen) { this.hits++; this.game.bus.emit('toast', { big: CONST[this.round], small: `Correct - ${this.hits}/3 stars` }); }
          else { this.dimT = 10; this.game.bus.emit('toast', { big: 'WRONG STAR', small: 'The dome dims for 10 seconds' }); }
        }
      } else {
        this.pBody.textContent = `Star ${this.round + 1}/3 named - ${Math.ceil(SHOW_LEN - this.showT)} s left`;
        this.pFill.style.width = `${(this.showT / SHOW_LEN) * 100}%`;
      }
      if (this.showT >= SHOW_LEN) this.endShow(true);
      return;
    }
    if (Math.hypot(p.x - CX, p.z - CZ) > 600 || this.game.player.vehicle) { this.hint.style.opacity = '0'; return; }
    if (!this.open()) {
      this.hint.textContent = 'DOME OF TIDES - CLOSED (11:00-23:00)';
      this.hint.style.opacity = Math.hypot(p.x - CX, p.z - CZ) < 60 ? '1' : '0';
      return;
    }
    const nearDesk = this.dist(this.desk.x, this.desk.z + 1.2) < 2.5;
    const nearKiosk = this.dist(this.kiosk.x, this.kiosk.z + 1.2) < 2.5;
    let nearSeat = false;
    for (const s of this.seats) if (this.dist(s.x, s.z - 0.9) < 2.2) { nearSeat = true; break; }
    this.hint.textContent = nearDesk ? (this.hasSeat ? 'SEAT HELD - take a recliner' : `E - Seat & show · ${TICKET} dollars`) :
      nearKiosk ? `E - Star chart · ${CHART} dollars · +10 HP` :
      nearSeat ? (this.hasSeat ? 'E - Watch the star show' : 'E - No seat: buy one at the desk') : '';
    this.hint.style.opacity = this.hint.textContent ? '1' : '0';
    if (!this.game.input.pressed('KeyE')) return;
    if (nearDesk && !this.hasSeat) {
      if (this.game.player.cash < TICKET) this.game.bus.emit('toast', { big: 'TICKET DESK', small: `${TICKET} dollars a seat` });
      else { this.game.bus.emit('cash', { amount: -TICKET, reason: 'planetarium seat' }); this.hasSeat = true; this.game.bus.emit('toast', { big: 'SEAT HELD!', small: 'Pick a recliner under the dome' }); }
    } else if (nearKiosk) this.buyChart();
    else if (nearSeat && this.hasSeat) this.startShow();
    else if (nearSeat) this.game.bus.emit('toast', { big: 'NO SEAT', small: 'Buy a seat at the ticket desk first' });
  }
}
