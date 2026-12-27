/**
 * S96 — The Roadworks Crew. ONE relocatable roadworks site: 44 m of one kerb lane in the middle of a block, another
 * street every in-game day (SITES). The inner lane of the same direction stays free, cars of the kerb lane move over.
 * A coned-off strip with a trench, a digger that shuffles on the spot, barriers at both ends, 40
 * instanced cones, a site hut and 8 workers on 07:00-19:00 shift routines.
 * The closed lane is real: roll past it under 10 km/h to unlock the yard, driving into it
 * over 10 km/h raises wanted by 1 star. Press E at the hut for a 5-minute
 * cone shift (A/D picks a spot, hold E 1 s; a wrong spot resets that cone)
 * paying 120-250 dollars; press E at the digger for a 10-dollar hot drink
 * (+20 HP). All procedural — CC0 digger/cone GLB and texture downloads were
 * skipped this pass, every piece uses a procedural fallback build. `?roadworks=0` = off.
 */
import * as THREE from 'three';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { dressPeople, type Crowd } from '../render/PeopleKit';
import { DressKit, sharedDressMaterial } from './DressKit';
import { canvasTex, mergeGeos, tint } from './Materials';

const ON = new URLSearchParams(globalThis.location?.search ?? '').get('roadworks') !== '0';
const HL = 22, V0 = 4.8, V1 = 8.8, VM = 6.8, N_CONES = 40, N_WORKERS = 8; // half length; the closed lane, metres from the street's centre line
/** streets with nothing else on or beside the kerb lane (docs/footprints.json): the point on the centre line and the side (nx, nz) of the closed lane */
const SITES: { cx: number; cz: number; nx: number; nz: number }[] = [
  { cx: 205, cz: 0, nx: 0, nz: -1 }, { cx: -246, cz: -41, nx: -1, nz: 0 }, { cx: -287, cz: 0, nx: 0, nz: -1 }, { cx: -123, cz: 246, nx: 0, nz: -1 },
  { cx: 246, cz: -205, nx: -1, nz: 0 }, { cx: -246, cz: -123, nx: -1, nz: 0 }, { cx: -287, cz: -164, nx: 0, nz: -1 }, { cx: 287, cz: 246, nx: 0, nz: -1 },
];
const SHIFT_TIME = 300, CONES_TO_PAY = 10, DRINK_CD = 30;
const ORANGE = 0xff5a1a, YELLOW = 0xf2b705, STEEL = 0x5a6068, DARK = 0x2a2c30;
const CONCRETE = 0xb8b4aa, WHITE = 0xe8e6de, RED = 0xd8121f, GREEN = 0x3cdc5a;

function mulberry(seed: number) {
  let a = seed >>> 0;
  return () => { a |= 0; a = (a + 0x6d2b79f5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}
interface Worker { x: number; z: number; phase: number; rect: number; speed: number; }
/** u runs along the street the way the closed lane drives, v from the centre line to the kerb */
interface Site { cx: number; cz: number; gy: number; nx: number; nz: number; yaw: number }

export class Roadworks implements System {
  private folk: Crowd | null = null; // real people, see docs/COOKBOOK.md R25
  static anchor = { x: 0, z: 0, r: 330 }; // every site lies inside
  private root = new THREE.Group();
  private hint = document.createElement('div');
  private panel = document.createElement('div');
  private pTitle = document.createElement('div');
  private pBody = document.createElement('div');
  private pBar = document.createElement('div');
  private pFill = document.createElement('div');
  private pMark = document.createElement('div');
  private pZone = document.createElement('div');
  private cones!: THREE.InstancedMesh;
  private workers!: THREE.InstancedMesh;
  private workerData: Worker[] = [];
  private digger = new THREE.Group();
  private boom = new THREE.Group();
  private targetRing!: THREE.Mesh;
  private site!: Site;
  private laneT = 0;
  private day = 0; private prevTod = -1;
  private unlocked = false; private warned = false;
  private shifting = false; private shiftLeft = 0; private placed = 0;
  private pick = 0; private hold = 0; private lastPickChange = -10;
  private seq: number[] = []; private drinkCd = 0;
  private diggerS = 0; private visible = false;
  private dummy = new THREE.Object3D();
  private lastBody = '';

  constructor(private game: Game) {
    (game as any).roadworks = this;
    game.gfx.scene.add(this.root);
    this.site = this.siteAt(0);
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9b0;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.panel.style.cssText = 'position:fixed;left:50%;bottom:132px;transform:translateX(-50%);width:460px;background:rgba(20,14,6,.92);border:1px solid #f2b705;border-radius:10px;padding:12px 16px;color:#ffe9d0;font-family:Rajdhani,sans-serif;z-index:35;display:none;box-shadow:0 0 26px rgba(242,183,5,.3)';
    this.pTitle.style.cssText = 'font-size:22px;font-weight:800;letter-spacing:2px;color:#ffd76a;text-align:center';
    this.pBody.style.cssText = 'font-size:16px;text-align:center;margin-top:4px;min-height:22px';
    this.pBar.style.cssText = 'position:relative;height:16px;margin-top:10px;background:#2a2018;border:1px solid #f2b705;border-radius:8px;overflow:hidden';
    this.pFill.style.cssText = 'height:100%;width:0%;background:linear-gradient(90deg,#ff5a1a,#ffd76a)';
    this.pMark.style.cssText = 'position:absolute;top:-2px;bottom:-2px;width:4px;background:#fff;box-shadow:0 0 8px #fff';
    this.pZone.style.cssText = 'position:absolute;top:0;bottom:0;background:rgba(60,220,90,.35);border-left:1px solid #3cdc5a;border-right:1px solid #3cdc5a';
    this.pBar.append(this.pZone, this.pFill, this.pMark);
    this.panel.append(this.pTitle, this.pBody, this.pBar);
    (document.getElementById('ui') ?? document.body).appendChild(this.panel);
    this.targetRing = new THREE.Mesh(new THREE.RingGeometry(0.7, 1.0, 24),
      mats.basic({ color: 0xffe14d, transparent: true, opacity: 0.9, side: THREE.DoubleSide, depthWrite: false }));
    this.targetRing.rotation.x = -Math.PI / 2; this.targetRing.visible = false; this.root.add(this.targetRing);
    this.buildSite();
    this.buildCones();
    this.buildWorkers();
    this.buildDigger();
  }

  debug() {
    return { active: this.shifting, visible: this.visible, cones: N_CONES, workers: N_WORKERS,
      site: { x: this.site.cx, z: this.site.cz }, day: this.day, unlocked: this.unlocked,
      shifting: this.shifting, placed: this.placed, shiftLeft: +this.shiftLeft.toFixed(0),
      tod: +this.game.gfx.timeOfDay.toFixed(2) };
  }

  private ground(x: number, z: number): number {
    try { const v = this.game.city.heightAt(x, z); if (Number.isFinite(v)) return v; } catch { /* fallback */ }
    return 0;
  }
  private siteAt(i: number): Site { const s = SITES[i]; return { ...s, gy: this.ground(s.cx + s.nx * VM, s.cz + s.nz * VM), yaw: Math.atan2(s.nx, s.nz) }; }
  /** strip to world */
  private at(u: number, v: number) { const s = this.site; return { x: s.cx + s.nz * u + s.nx * v, z: s.cz - s.nx * u + s.nz * v }; }
  private uOf(x: number, z: number) { const s = this.site; return (x - s.cx) * s.nz - (z - s.cz) * s.nx; }
  private vOf(x: number, z: number) { const s = this.site; return (x - s.cx) * s.nx + (z - s.cz) * s.nz; }
  private hutPos() { return this.at(17, 7.5); }
  private inLane(x: number, z: number) { const v = this.vOf(x, z); return Math.abs(this.uOf(x, z)) < HL && v > V0 && v < V1; }
  private onShift() { const h = this.game.gfx.timeOfDay; return h >= 7 && h < 19; }
  private setHint(t: string) { if (this.hint.textContent !== t) this.hint.textContent = t; this.hint.style.opacity = t ? '1' : '0'; }
  private showPanel(title: string, body: string) {
    this.pTitle.textContent = title;
    if (body !== this.lastBody) { this.pBody.textContent = body; this.lastBody = body; }
    this.panel.style.display = 'block';
  }
  private hidePanel() { this.panel.style.display = 'none'; this.lastBody = ''; }

  private coneSpot(i: number): { x: number; z: number } { return this.at(-18 + (i % 10) * 4, V0 + 0.1); } // 10 target spots along the closed lane's edge
  private conePos(i: number): { x: number; z: number } {
    if (i < CONES_TO_PAY) return this.coneSpot(i);
    const j = i - CONES_TO_PAY;
    if (j < 8) return this.at(-28 + j, V1 - 0.2 - j * 0.5);            // taper: moves the traffic over
    if (j < 12) return this.at(HL + 0.8, V0 + 0.4 + (j - 8) * 1.1);    // the far end
    if (j < 21) return this.at(-16 + (j - 12) * 4, V0 + 0.1);          // between the target spots
    return this.at(13 + ((j - 21) % 3) * 0.65, 5.6 + Math.floor((j - 21) / 3) * 0.65); // the stock by the hut
  }

  private buildSite() {
    // perf fix: relocate() rebuilds the site (the showreel rewinds the clock often): free what the old build used
    while (this.root.children.length > 1) { const c = this.root.children[this.root.children.length - 1]; this.root.remove(c); if (c !== this.digger) c.traverse((o) => { (o as THREE.Mesh).geometry?.dispose?.(); }); }
    const { gy, yaw } = this.site;
    const k = new DressKit(256);
    const b = (u: number, y: number, v: number, w: number, h: number, d: number, c: number, glow = 0) => { const p = this.at(u, v); k.box(p.x, gy + y, p.z, w, h, d, c, yaw, glow); };
    const post = (u: number, v: number, r: number, h: number, c: number) => { const p = this.at(u, v); k.prism(p.x, gy, p.z, r, h, c, 8); };
    const lump = (u: number, y: number, v: number, rx: number, ry: number, rz: number, c: number, glow = 0) => { const p = this.at(u, v); k.lump(p.x, gy + y, p.z, rx, ry, rz, c, yaw, glow); };
    // the dug-up strip: broken asphalt, the trench with its boards, a pipe waiting beside it
    b(-1, 0.01, 6.6, 9, 0.05, 2.6, 0x6a5c48); b(-1, 0.05, 6.6, 7.6, 0.03, 1.5, 0x2c241c);
    for (const v of [5.7, 7.5]) b(-1, 0.03, v, 8.4, 0.22, 0.08, 0x9a7a4a);
    for (let i = 0; i < 3; i++) b(7, 0.05 + (i === 2 ? 0.3 : 0), 7.7 + (i === 2 ? 0.17 : i * 0.34), 5, 0.3, 0.3, 0x4f7fa8);
    lump(-13, 0.25, 7.6, 1.9, 0.85, 1.0, 0x7a6a52); lump(-11.4, 0.15, 7.9, 1.1, 0.55, 0.8, 0x6c5d47);
    // barriers: across both ends and a low fence on the kerb
    for (const u of [-HL, HL]) for (const [y, c] of [[0.4, WHITE], [0.75, ORANGE]] as const) b(u, y, VM, 0.12, 0.26, 3.6, c);
    for (const u of [-HL, HL]) for (const v of [V0 + 0.3, V1 - 0.3]) { b(u, 0, v, 0.5, 0.1, 0.3, DARK); b(u, 0, v, 0.1, 1.15, 0.1, STEEL); lump(u, 1.28, v, 0.13, 0.14, 0.13, 0xffa040, 2.2); }
    for (let i = 0; i < 9; i++) {
      const u = -18 + i * 3.6;
      b(u, 0, V1 - 0.12, 0.08, 1.05, 0.08, STEEL);
      if (i < 8) { b(u + 1.8, 0.35, V1 - 0.12, 3.5, 0.22, 0.05, i % 2 ? WHITE : ORANGE); b(u + 1.8, 0.8, V1 - 0.12, 3.5, 0.22, 0.05, i % 2 ? ORANGE : WHITE); }
    }
    // site hut on the closed lane, door to the pavement
    const hu = 17, hv = 7.5;
    b(hu, 0.15, hv, 4.2, 2.5, 2.2, 0xd8cfb8); b(hu, 2.65, hv, 4.5, 0.14, 2.5, ORANGE);
    for (const u of [-1.7, 1.7]) b(hu + u, 0, hv, 0.3, 0.15, 2, DARK);
    b(hu - 1.1, 0.15, hv + 1.1, 0.95, 2.05, 0.08, DARK); b(hu + 0.8, 1.2, hv + 1.1, 1.6, 0.85, 0.06, 0xa8d8e8, 1.2);
    b(hu + 0.4, 1.2, hv - 1.1, 2.2, 0.85, 0.06, 0xa8d8e8, 1.2);
    // work lamps, facing the trench
    for (const u of [-9, 10]) { post(u, 8.2, 0.07, 4.2, STEEL); b(u, 4.2, 8.05, 0.9, 0.35, 0.18, DARK); b(u, 4.24, 7.94, 0.8, 0.27, 0.05, 0xfff0c8, 2.2); }
    for (const v of [V0 + 0.6, V1 - 0.6]) post(-HL - 0.4, v, 0.06, 3.3, STEEL); // the sign's legs
    k.flush(this.root, 'roadworks-kit', sharedDressMaterial(), 520, true);
    const tex = canvasTex(512, 64, (g) => {
      g.fillStyle = '#1a1206'; g.fillRect(0, 0, 512, 64);
      g.font = 'bold 34px Rajdhani, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle';
      g.shadowColor = '#ff5a1a'; g.shadowBlur = 12; g.fillStyle = '#ffe9b0'; g.fillText('ROADWORKS - LANE CLOSED', 256, 34);
    });
    const sign = new THREE.Mesh(new THREE.PlaneGeometry(3.6, 0.8),
      new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 1.1, roughness: 0.4 }));
    const sp = this.at(-HL - 0.5, VM);
    sign.position.set(sp.x, gy + 2.9, sp.z); sign.rotation.y = yaw - Math.PI / 2; sign.name = 'roadworks-sign'; this.root.add(sign);
    this.refreshCones();
  }

  private buildCones() {
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(0.55, 0.08, 0.55).translate(0, 0.04, 0), ORANGE),
      tint(new THREE.ConeGeometry(0.26, 0.75, 10).translate(0, 0.45, 0), ORANGE),
      tint(new THREE.ConeGeometry(0.17, 0.2, 10).translate(0, 0.55, 0), WHITE),
    ];
    this.cones = new THREE.InstancedMesh(mergeGeos(parts, true),
      mats.std({ vertexColors: true, roughness: 0.7 }), N_CONES);
    this.cones.name = 'roadworks-cones'; this.cones.frustumCulled = false;
    this.root.add(this.cones);
    this.refreshCones();
  }
  private refreshCones() {
    if (!this.cones) return;
    for (let i = 0; i < N_CONES; i++) {
      const p = this.conePos(i);
      this.dummy.position.set(p.x, this.site.gy, p.z); this.dummy.rotation.set(0, (i % 7) * 0.4, 0); this.dummy.scale.set(1, 1, 1);
      this.dummy.updateMatrix(); this.cones.setMatrixAt(i, this.dummy.matrix);
    }
    this.cones.instanceMatrix.needsUpdate = true;
  }

  private buildWorkers() {
    const parts: THREE.BufferGeometry[] = [
      tint(new THREE.BoxGeometry(0.34, 0.75, 0.34).translate(-0.12, 0.38, 0), DARK),
      tint(new THREE.BoxGeometry(0.34, 0.75, 0.34).translate(0.12, 0.38, 0), DARK),
      tint(new THREE.BoxGeometry(0.62, 0.7, 0.36).translate(0, 1.1, 0), 0xdddddd),
      tint(new THREE.BoxGeometry(0.18, 0.6, 0.18).translate(-0.42, 1.1, 0), 0xcccccc),
      tint(new THREE.BoxGeometry(0.18, 0.6, 0.18).translate(0.42, 1.1, 0), 0xcccccc),
      tint(new THREE.SphereGeometry(0.19, 8, 6).translate(0, 1.62, 0), 0xd8b08a),
      tint(new THREE.SphereGeometry(0.22, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, 1.68, 0), YELLOW),
    ];
    this.workers = new THREE.InstancedMesh(mergeGeos(parts, true),
      mats.std({ vertexColors: true, roughness: 0.7 }), N_WORKERS);
    this.workers.name = 'roadworks-workers'; this.workers.frustumCulled = false;
    const rng = mulberry(96);
    const vest = [0xf2b705, 0xff7a1a, 0x3cdc5a, 0xffd23f, 0xe86a2a, 0xc8c8c8, 0xf2b705, 0xff7a1a];
    const col = new THREE.Color();
    for (let i = 0; i < N_WORKERS; i++) {
      const w0 = this.loopPoint(i, i * 4.4);
      this.workerData.push({ x: w0.x, z: w0.z, phase: i * 1.7, rect: i * 4.4, speed: 1.1 + rng() * 0.4 });
      this.workers.setColorAt(i, col.setHex(vest[i]));
    }
    if (this.workers.instanceColor) this.workers.instanceColor.needsUpdate = true;
    this.root.add(this.workers);
    this.folk?.dispose(); this.folk = dressPeople(this.workers, 'worker', { trial: true, owner: this.workers, act: (i) => (i % 2 ? 'talk' : 'stand'), look: (i) => ({ hat: 'hardhat', hatColor: [0xffd23f, 0xf2f2f2, 0xff7a1a][i % 3] }) });
  }

  private buildDigger() {
    // perf fix: relocate() calls this again - empty the old digger first (it used to pile up a new digger per relocate)
    for (const grp of [this.boom, this.digger]) for (const c of [...grp.children]) { grp.remove(c); if (c !== this.boom) (c as THREE.Mesh).geometry?.dispose?.(); }
    const yellow = mats.std({ color: YELLOW, roughness: 0.5, metalness: 0.35 });
    const dark = mats.std({ color: DARK, roughness: 0.6, metalness: 0.4 });
    const glass = mats.std({ color: 0x9ad8e8, emissive: 0x9ad8e8, emissiveIntensity: 0.5, roughness: 0.2 });
    const bodyParts: THREE.BufferGeometry[] = [
      new THREE.BoxGeometry(3.4, 0.7, 1.6).translate(0, 0.75, 0),
      new THREE.BoxGeometry(1.7, 0.6, 1.5).translate(-0.6, 1.45, 0),
      new THREE.BoxGeometry(1.6, 0.9, 1.6).translate(0.8, 1.5, 0),
    ];
    const body = new THREE.Mesh(mergeGeos(bodyParts), yellow); body.castShadow = true; body.name = 'roadworks-digger'; this.digger.add(body);
    const cabGlass = new THREE.Mesh(new THREE.BoxGeometry(1.4, 0.6, 1.62), glass); cabGlass.position.set(0.8, 1.7, 0); this.digger.add(cabGlass);
    for (const s of [-1, 1]) {
      const track = new THREE.Mesh(new THREE.BoxGeometry(3.6, 0.7, 0.5), dark); track.position.set(0, 0.35, s * 1.05); this.digger.add(track);
      const beacon = new THREE.Mesh(new THREE.SphereGeometry(0.12, 8, 6),
        mats.std({ color: 0xffa040, emissive: 0xff8010, emissiveIntensity: 2.2 }));
      beacon.position.set(-0.6, 2.1, s * 0.5); this.digger.add(beacon);
    }
    this.boom.position.set(1.7, 1.6, 0); this.digger.add(this.boom);
    const boomParts: THREE.BufferGeometry[] = [
      new THREE.BoxGeometry(3.2, 0.35, 0.35).translate(1.6, 0, 0),
      new THREE.BoxGeometry(0.3, 1.4, 0.3).translate(3.0, -0.7, 0),
      new THREE.BoxGeometry(1.1, 0.9, 1.1).translate(3.1, -1.5, 0),
    ];
    const boomMesh = new THREE.Mesh(mergeGeos(boomParts), yellow); boomMesh.castShadow = true; this.boom.add(boomMesh);
    this.digger.rotation.y = Math.PI / 2; this.root.add(this.digger);
  }

  /** where worker i walks: half of the crew at the spoil heap, half between the trench and the hut */
  private loopPoint(i: number, s: number): { x: number; z: number } {
    const u0 = i < 4 ? -20.5 : 4.6, L = i < 4 ? 5 : 7.6, W = 1.5, v0 = 5.4, t = s % (2 * (L + W));
    return t < L ? this.at(u0 + t, v0) : t < L + W ? this.at(u0 + L, v0 + t - L) : t < 2 * L + W ? this.at(u0 + 2 * L + W - t, v0 + W) : this.at(u0, v0 + 2 * (L + W) - t);
  }

  private updateWorkers(dt: number, t: number, shift: boolean) {
    for (let i = 0; i < this.workerData.length; i++) {
      const w = this.workerData[i];
      let tx: number, tz: number;
      if (shift) { w.rect += w.speed * dt * 0.6; const p = this.loopPoint(i, w.rect); tx = p.x; tz = p.z; }
      else { const p = this.at(15.4 + (i % 4) * 1.1, 9.9 + Math.floor(i / 4) * 1.1); tx = p.x; tz = p.z; } // break on the pavement in front of the hut
      const dx = tx - w.x, dz = tz - w.z, d = Math.hypot(dx, dz);
      if (d > 0.05) { const step = Math.min(d, 1.5 * dt); w.x += dx / d * step; w.z += dz / d * step; this.dummy.rotation.y = Math.atan2(dx, dz); }
      else this.dummy.rotation.y = Math.sin(t * 0.5 + w.phase) * 0.4;
      this.dummy.position.set(w.x, this.site.gy + Math.abs(Math.sin(t * 6 + w.phase)) * 0.04, w.z);
      this.dummy.scale.set(1, 1, 1); this.dummy.updateMatrix();
      this.workers.setMatrixAt(i, this.dummy.matrix);
    }
    this.workers.instanceMatrix.needsUpdate = true;
  }

  private updateDigger(dt: number, t: number) {
    this.diggerS += dt * 0.12;
    const p = this.at(-6.6 + Math.sin(this.diggerS) * 0.9, 6.6); // to and fro at the end of the trench, the bucket over it
    this.digger.position.set(p.x, this.site.gy + 0.04, p.z);
    this.digger.rotation.y = this.site.yaw;
    this.boom.rotation.z = -0.25 + Math.sin(t * 0.8) * 0.12;
  }

  private startShift() {
    this.shifting = true; this.shiftLeft = SHIFT_TIME; this.placed = 0; this.pick = 0; this.hold = 0;
    const rng = mulberry(this.day * 7919 + 13);
    this.seq = Array.from({ length: CONES_TO_PAY }, (_, i) => i);
    for (let i = this.seq.length - 1; i > 0; i--) { const j = Math.floor(rng() * (i + 1)); [this.seq[i], this.seq[j]] = [this.seq[j], this.seq[i]]; }
    this.targetRing.visible = true;
    this.showPanel('CONE SHIFT - ROADWORKS', 'A/D pick a cone spot - HOLD E for 1 s on the right spot');
    this.game.bus.emit('toast', { big: 'CONE SHIFT STARTED', small: '10 cones in order - 300 s on the clock' });
  }
  private endShift(pay: number) {
    this.shifting = false; this.targetRing.visible = false; this.hidePanel();
    if (pay > 0) {
      this.game.bus.emit('cash', { amount: pay, reason: 'roadworks cone shift' });
      this.game.bus.emit('toast', { big: 'SHIFT DONE!', small: `All 10 cones placed - +${pay} dollars` });
    } else this.game.bus.emit('toast', { big: 'SHIFT OVER', small: `${this.placed} of ${CONES_TO_PAY} cones placed` });
  }
  private updateShift(dt: number, t: number) {
    this.shiftLeft -= dt;
    if (this.game.input.pressed('KeyA') && this.game.time - this.lastPickChange > 0.2) { this.lastPickChange = this.game.time; this.pick = (this.pick + CONES_TO_PAY - 1) % CONES_TO_PAY; }
    if (this.game.input.pressed('KeyD') && this.game.time - this.lastPickChange > 0.2) { this.lastPickChange = this.game.time; this.pick = (this.pick + 1) % CONES_TO_PAY; }
    const want = this.seq[this.placed];
    const spot = this.coneSpot(want);
    this.targetRing.position.set(spot.x, this.site.gy + 0.08, spot.z);
    const pulse = 1 + Math.sin(t * 6) * 0.12; this.targetRing.scale.set(pulse, pulse, 1);
    if (this.game.input.down('KeyE')) {
      this.hold += dt;
      if (this.hold >= 1) {
        this.hold = 0;
        if (this.pick === want) {
          this.placed++;
          this.game.shake = Math.max(this.game.shake, 0.01);
          if (this.placed >= CONES_TO_PAY) { const pay = 120 + Math.round(Math.max(0, this.shiftLeft) / SHIFT_TIME * 130); this.endShift(pay); return; }
          this.game.bus.emit('toast', { big: 'CONE PLACED!', small: `${this.placed} of ${CONES_TO_PAY} - next ring up` });
        } else {
          this.game.bus.emit('toast', { big: 'WRONG SPOT!', small: 'That cone resets - find the pulsing ring' });
        }
      }
    } else this.hold = Math.max(0, this.hold - dt * 2);
    this.showPanel('CONE SHIFT - ROADWORKS', `CONE ${this.placed + 1}/${CONES_TO_PAY} - PICK ${this.pick + 1} - HOLD ${this.hold.toFixed(1)}/1.0 s - ${Math.ceil(this.shiftLeft)} s`);
    this.pFill.style.width = `${(this.hold * 100).toFixed(0)}%`;
    this.pMark.style.left = `${((this.hold / 1.0) * 100).toFixed(1)}%`;
    this.pZone.style.left = '0%'; this.pZone.style.width = '100%';
    if (this.shiftLeft <= 0) this.endShift(0);
  }

  private relocate() {
    const rng = mulberry(this.day * 104729 + 7);
    let next = Math.floor(rng() * (SITES.length - 1));
    if (SITES[next].cx === this.site.cx && SITES[next].cz === this.site.cz) next = SITES.length - 1;
    this.day++; this.unlocked = false; this.warned = false;
    this.site = this.siteAt(next);
    this.buildSite();
    this.workerData = []; this.buildWorkers();
    this.buildCones();
    this.buildDigger();
    this.game.bus.emit('toast', { big: 'NEW ROADWORKS SITE', small: 'One lane closed - roll past under 10 km/h' });
    const bl = this.game.blips, bi = bl.findIndex((b) => b.color === '#ff5a1a' && (b as any).__roadworks);
    if (bi >= 0) bl.splice(bi, 1);
    bl.push({ x: this.site.cx, z: this.site.cz, color: '#ff5a1a', __roadworks: true } as any);
  }

  /** cars of the closed lane move over to the inner one in good time */
  private clearLane() {
    for (const [v, d] of this.game.traffic.drivers) {
      if (d.rural || d.lane < 4) continue;
      const p = v.position, u = this.uOf(p.x, p.z), w = this.vOf(p.x, p.z);
      if (u > -60 && u < HL && w > 3 && w < V1 + 0.5) d.useInnerLane();
    }
  }

  dispose() {
    this.folk?.dispose();
    this.game.gfx.scene.remove(this.root);
    this.root.traverse((o) => (o as THREE.Mesh).geometry?.dispose());
    this.hint.remove(); this.panel.remove();
    if ((this.game as any).roadworks === this) delete (this.game as any).roadworks;
  }

  update(dt: number) {
    if (!ON) { this.root.visible = false; return; }
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, tod = g.gfx.timeOfDay, t = g.time;
    this.drinkCd = Math.max(0, this.drinkCd - dt);
    if (this.prevTod >= 0 && tod < this.prevTod) this.relocate();
    this.prevTod = tod;
    const dist = Math.hypot(p.x - this.site.cx, p.z - this.site.cz);
    this.visible = dist < 520;
    this.root.visible = this.visible;
    if (this.visible && (this.laneT -= dt) <= 0) { this.laneT = 0.4; this.clearLane(); }
    if (dist < 150) g.frameBlips.push({ x: this.site.cx, z: this.site.cz, color: '#ff5a1a' });
    if (this.shifting) {
      if (dist > 600) { this.endShift(0); return; }
      this.updateShift(dt, t);
      this.updateWorkers(dt, t, this.onShift());
      this.updateDigger(dt, t);
      return;
    }
    if (dist > 600) { this.setHint(''); return; }
    this.updateWorkers(dt, t, this.onShift());
    this.updateDigger(dt, t);
    // closed lane enforcement
    const pv = g.player.vehicle;
    if (pv && Math.abs(this.uOf(pv.position.x, pv.position.z)) < HL + 3 && Math.abs(this.vOf(pv.position.x, pv.position.z) - V0) < 5) {
      const kmh = Math.abs(pv.speed) * 3.6;
      if (kmh <= 10 && !this.unlocked) {
        this.unlocked = true;
        g.bus.emit('toast', { big: 'YARD UNLOCKED', small: 'Slow rolling - the hut cone shift is open' });
      } else if (kmh > 10 && !this.warned && this.inLane(pv.position.x, pv.position.z)) {
        this.warned = true;
        g.bus.emit('crime', { kind: 'roadworks-speeding', heat: 100, position: g.player.position.clone() });
        g.bus.emit('toast', { big: 'CLOSED LANE!', small: 'Over 10 km/h through roadworks: +1 star' });
        g.shake = Math.max(g.shake, 0.03);
        setTimeout(() => { this.warned = false; }, 6000);
      }
    }
    const h = this.hutPos();
    const nearHut = !pv && !g.dead && Math.hypot(p.x - h.x, p.z - h.z) < 3.8;
    const nearDigger = !pv && !g.dead && Math.hypot(p.x - this.digger.position.x, p.z - this.digger.position.z) < 4.5;
    let hint = '';
    if (nearHut) hint = this.unlocked ? 'E - Start 5-minute cone shift' : 'E - Cone shift (roll past the cones under 10 km/h to unlock)';
    else if (nearDigger) hint = this.drinkCd <= 0 ? 'E - Hot drink - 10 dollars, +20 HP' : `Drink ready in ${Math.ceil(this.drinkCd)}s`;
    this.setHint(hint);
    if (g.input.pressed('KeyE') && !pv && !g.dead) {
      if (nearHut && this.unlocked) this.startShift();
      else if (nearDigger && this.drinkCd <= 0) {
        if (g.player.cash >= 10) {
          this.drinkCd = DRINK_CD;
          g.player.health = Math.min((g.player as any).maxHealth ?? 100, g.player.health + 20);
          g.bus.emit('cash', { amount: -10, reason: 'roadworks hot drink' });
          g.bus.emit('toast', { big: 'HOT DRINK', small: '+20 HP - the crew shares the flask' });
        } else g.bus.emit('toast', { big: 'NO CASH', small: 'A hot drink costs 10 dollars' });
      }
    }
  }
}
