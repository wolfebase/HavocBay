/**
 * S2423 - Lookout Mirror: he watches you watching him.
 * The fun is a lookout who only turns when you look away: facing him and
 * checking the mirror sends him looking the other way for 3 s, so you close
 * the distance on his blind turns, not in a straight sprint.
 * Flat lot at (1220, -200), ground y 10.2, open 18:00-02:00. A rooftop
 * lookout perch with a mirror shield, 4 cover crates, 2 lookouts.
 * Pay PAY.petty to enter for 5 minutes. Hold E to check the mirror, slip
 * between cover crates, reach the perch and hold E 2 s to take the bag:
 * PAY.heist, plus PAY.score if never spotted. Spotted twice adds 30 heat
 * and ends the run.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1220, CZ = -200, BASE = 10.2, NEAR = 300;
const RUN_S = 300, VIEW = 40, HALF = 0.55, BLIND_S = 3;
const GATE_Z = CZ + 22, PERCH_Z = CZ - 24, PERCH_Y = BASE + 4.3;
const _v = new THREE.Vector3();
const _c = new THREE.Color();
const COVERS: ReadonlyArray<readonly [number, number]> = [
  [CX - 11, CZ - 8], [CX + 11, CZ - 14], [CX - 11, CZ - 20], [CX + 11, CZ - 26],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const c = _c.setHex(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => {
  if (g.index) { const n = g.toNonIndexed(); g.dispose(); n.deleteAttribute('uv'); return n; }
  g.deleteAttribute('uv'); return g;
};
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, hex = 0xffffff) {
  g.rotateX(rx); g.rotateY(ry); g.rotateZ(rz); g.translate(x, y, z);
  return tint(flat(g), hex);
}
function wrap(a: number): number { while (a > Math.PI) a -= Math.PI * 2; while (a < -Math.PI) a += Math.PI * 2; return a; }
function angleDiff(a: number, b: number): number { return Math.abs(wrap(a - b)); }

export class LookoutMirror implements System {
  static anchor = { x: CX, z: CZ, r: 90 };
  private group = new THREE.Group();
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private spots = 0;
  private alert = 0;
  private yaw = 0;
  private blindT = 0;
  private glintT = 0;
  private checkCd = 0;
  private lookouts: CharacterModel[] = [];
  private cone: THREE.Mesh | null = null;
  private coneMat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false });
  private coneGeo: THREE.BufferGeometry | null = null;
  private mirror: THREE.Mesh | null = null;
  private mirrorMat = mats.uniqueBasic({ color: 0x9adfff });
  private mirrorGeo: THREE.BufferGeometry | null = null;
  private myGeos: THREE.BufferGeometry[] = [];
  private ring: InstHandle | null = null;
  private blip: Blip = { x: CX, z: GATE_Z, color: '#35e0ff', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private lastBand = -1;
  private lastGlint = false;
  private secondYaw = 0;

  constructor(private game: Game) {
    (game as any).lookoutMirror = this;
    this.group.name = 'lookout-mirror';
    this.game.gfx.scene.add(this.group);
    this.build();
    props.add(this.group, 'stall', { x: CX, y: BASE, z: GATE_Z, rotY: Math.PI, text: 'LOOKOUT\nMIRROR', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: CX - 18, y: BASE, z: CZ + 10 });
    props.add(this.group, 'lamp', { x: CX + 18, y: BASE, z: CZ + 16 });
    props.add(this.group, 'floodlight', { x: CX + 18, y: BASE, z: CZ - 16, rotY: -0.6, color: 0xffd23f });
    props.add(this.group, 'neon', { x: CX + 4.4, y: BASE + 5.4, z: CZ - 21.2, text: 'MIRROR', color: 0x35e0ff });
    this.ring = inst.add('ring', { x: CX, y: BASE + 0.08, z: GATE_Z, scale: 4, color: 0x35e0ff, owner: this.group });
    this.spawnLookouts();
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { this.hud = null; }
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(); });
    const phone = (this.game as any).phone;
    if (phone && typeof phone.registerApp === 'function') phone.registerApp({
      key: 'lookoutmirror', name: 'LOOKOUT MIRROR', glyph: 'M', bg: '#1f6f8a',
      rows: () => [
        { t: 'Lookout Mirror', s: this.active ? `${Math.max(0, Math.ceil(this.timeLeft))}s left - spots ${this.spots}/2` : this.open() ? `Open 18:00-02:00 - ${PAY.petty} entry` : 'Closed - open 18:00-02:00', c: '#35e0ff' },
        { t: 'Enter the lot', s: `${PAY.petty} dollars entry`, act: () => this.start() },
      ],
    });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    // lot slab + painted approach
    parts.push(part(new THREE.BoxGeometry(50, 0.14, 40), CX, BASE + 0.07, CZ, 0, 0, 0, 0x7d7f82));
    parts.push(part(new THREE.BoxGeometry(4.4, 0.03, 6), CX, BASE + 0.15, GATE_Z, 0, 0, 0, 0x35e0ff));
    parts.push(part(new THREE.BoxGeometry(3.2, 0.03, 3.2), CX, BASE + 0.15, PERCH_Z, 0, 0, 0, 0xffd23f));
    // fence posts along the lot edges (keep the middle open)
    for (let x = -23; x <= 23; x += 4.6) {
      parts.push(part(new THREE.BoxGeometry(0.22, 2.2, 0.22), CX + x, BASE + 1.1, CZ - 19, 0, 0, 0, 0x9aa0a6));
      parts.push(part(new THREE.BoxGeometry(0.22, 2.2, 0.22), CX + x, BASE + 1.1, CZ + 19, 0, 0, 0, 0x9aa0a6));
    }
    // perch tower: legs, platform, roof, rails
    for (const [lx, lz] of [[-2.2, -2], [2.2, -2], [-2.2, 2], [2.2, 2]] as const) {
      parts.push(part(new THREE.BoxGeometry(0.5, PERCH_Y - BASE, 0.5), CX + lx, BASE + (PERCH_Y - BASE) / 2, PERCH_Z + lz, 0, 0, 0, 0x4a4f55));
    }
    parts.push(part(new THREE.BoxGeometry(5.6, 0.3, 4.8), CX, PERCH_Y, PERCH_Z, 0, 0, 0, 0x6b7076));
    parts.push(part(new THREE.BoxGeometry(6.2, 0.24, 5.4), CX, PERCH_Y + 2.6, PERCH_Z, 0, 0, 0, 0x39424a));
    for (const s of [-1, 1]) {
      parts.push(part(new THREE.BoxGeometry(0.16, 2.4, 0.16), CX + s * 2.7, PERCH_Y + 1.3, PERCH_Z - 2.3, 0, 0, 0, 0x9aa0a6));
      parts.push(part(new THREE.BoxGeometry(0.16, 2.4, 0.16), CX + s * 2.7, PERCH_Y + 1.3, PERCH_Z + 2.3, 0, 0, 0, 0x9aa0a6));
      parts.push(part(new THREE.BoxGeometry(0.12, 0.12, 4.6), CX + s * 2.7, PERCH_Y + 2.4, PERCH_Z, 0, 0, 0, 0x35e0ff));
    }
    // support ladder hint
    parts.push(part(new THREE.BoxGeometry(0.7, PERCH_Y - BASE, 0.12), CX + 1.6, BASE + (PERCH_Y - BASE) / 2, PERCH_Z + 2.5, 0, 0, 0, 0xd8a03c));
    // bag on the platform (gold trim) + a crate under the perch
    parts.push(part(new THREE.BoxGeometry(0.9, 0.55, 0.55), CX - 1.4, PERCH_Y + 0.43, PERCH_Z + 1.2, 0, 0.3, 0, 0xd98a2e));
    parts.push(part(new THREE.BoxGeometry(1.0, 0.12, 0.65), CX - 1.4, PERCH_Y + 0.76, PERCH_Z + 1.2, 0, 0.3, 0, 0xffd23f));
    parts.push(part(new THREE.BoxGeometry(1.4, 1.4, 1.4), CX - 2.6, BASE + 0.7, PERCH_Z + 2.8, 0, 0.4, 0, 0x8a5a3a));
    // 4 cover crates: stacked, trim + darker foot so they read as cover
    for (const [cx, cz] of COVERS) {
      parts.push(part(new THREE.BoxGeometry(2.2, 1.15, 2.2), cx, BASE + 0.58, cz, 0, 0.15, 0, 0x8a5a3a));
      parts.push(part(new THREE.BoxGeometry(2.3, 0.14, 2.3), cx, BASE + 1.2, cz, 0, 0.15, 0, 0xd98a2e));
      parts.push(part(new THREE.BoxGeometry(1.5, 1.05, 1.5), cx + 0.4, BASE + 1.72, cz - 0.3, 0, 0.15, 0, 0x7a4f2e));
      parts.push(part(new THREE.BoxGeometry(2.3, 0.12, 2.3), cx, BASE + 0.06, cz, 0, 0.15, 0, 0x4a3426));
    }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.9 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // mirror shield: a tilted reflective panel on the perch front
    this.mirrorGeo = new THREE.BoxGeometry(2.6, 1.5, 0.08);
    this.mirror = new THREE.Mesh(this.mirrorGeo, this.mirrorMat);
    this.mirror.position.set(CX, PERCH_Y + 1.1, PERCH_Z + 2.55);
    this.mirror.rotation.x = -0.22;
    this.group.add(this.mirror);
    // sight cone (G4 shape)
    this.coneGeo = new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.cone = new THREE.Mesh(this.coneGeo, this.coneMat);
    this.cone.position.set(CX, BASE + 0.09, PERCH_Z);
    this.cone.frustumCulled = false;
    this.group.add(this.cone);
  }

  private spawnLookouts() {
    const main = new CharacterModel(MODELS.man);
    main.applyLook(randomLook('gang', false, () => 0.37));
    main.object.position.set(CX, PERCH_Y + 0.15, PERCH_Z - 0.4);
    main.object.rotation.y = 0;
    main.whenReady.then(() => main.play('idle', 0)).catch(() => {});
    this.group.add(main.object);
    this.lookouts.push(main);
    const second = new CharacterModel(MODELS.man);
    second.applyLook(randomLook('worker', false, () => 0.71));
    second.object.position.set(CX - 14, BASE, CZ - 12);
    second.object.rotation.y = Math.PI / 2;
    second.whenReady.then(() => second.play('idle', 0)).catch(() => {});
    this.group.add(second.object);
    this.lookouts.push(second);
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 || h < 2; }

  start() {
    if (this.active || this.disposed) return;
    if (!this.open()) { this.game.hud.toast('LOOKOUT LOT CLOSED', 'Mirror runs 18:00 to 02:00'); return; }
    if (!charge(this.game, PAY.petty, 'lookout mirror entry')) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry`); return; }
    this.active = true; this.timeLeft = RUN_S; this.spots = 0; this.alert = 0;
    this.yaw = 0; this.blindT = 0; this.glintT = 0; this.checkCd = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'lookout-mirror', text: 'Face him to blind him, then close in' });
    this.game.hud.toast('LOOKOUT MIRROR', `Face the perch lookout, check the mirror - bag pays ${PAY.heist} dollars`);
    this.sound('confirmation_001.ogg');
  }

  stop() { if (this.active) this.endRun(false, 'Run called off'); }

  private endRun(ok: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.alert = 0;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'lookout-mirror', text: why });
    this.game.hud.toast(ok ? 'BAG TAKEN' : 'MIRROR RUN OVER', why);
  }

  private sound(name: string, vol = 0.5) {
    try { (this.game as any).audio?.play(`/assets/audio/kenney-interface-sounds/${name}`, { volume: vol, position: _v.set(CX, BASE + 1, CZ) }); } catch { /* no audio */ }
  }

  private inCover(): boolean {
    const p = this.game.player.position;
    for (const [cx, cz] of COVERS) { const dx = p.x - cx, dz = p.z - cz; if (dx * dx + dz * dz < 3.4 * 3.4) return true; }
    return false;
  }

  private checkMirror() {
    if (!this.active || this.checkCd > 0) return;
    this.checkCd = 1;
    const p = this.game.player.position;
    const toLook = Math.atan2(CX - p.x, PERCH_Z - p.z);
    if (angleDiff(this.game.player.facing, toLook) < 0.75) {
      this.blindT = BLIND_S; this.glintT = BLIND_S; this.alert = 0;
      this.game.hud.toast('MIRROR CHECK', `He turns away - ${BLIND_S} s blind, move now`);
      this.sound('bong_001.ogg', 0.7);
    } else {
      this.alert = Math.max(this.alert, 0.65); this.blindT = 0;
      this.game.hud.toast('HE SAW YOU', 'Turn to face him first - then check the mirror');
      this.sound('back_001.ogg');
    }
  }

  private spotted() {
    this.spots++; this.alert = 0;
    this.sound('error_001.ogg', 0.7);
    if (this.spots >= 2) {
      try { this.game.wanted.addHeat(30); } catch { /* wanted optional */ }
      this.endRun(false, 'Spotted twice - heat +30');
    } else {
      this.blindT = 2;
      this.game.hud.toast('SPOTTED 1/2', 'He shouts and turns away - recover in cover');
    }
  }

  private takeBag() {
    if (!this.active) return;
    this.active = false;
    this.game.bus.emit('cash', { amount: PAY.heist, reason: 'lookout perch bag' });
    let why = `Bag taken - +${PAY.heist} dollars`;
    if (this.spots === 0) {
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'perch reached unseen' });
      why += ` - unseen bonus +${PAY.score} dollars`;
    }
    this.game.bus.emit('mission', { kind: 'pass', id: 'lookout-mirror', text: why });
    this.game.hud.toast('BAG TAKEN', why);
    this.sound('confirmation_001.ogg', 0.7);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    if (this.checkCd > 0) this.checkCd -= d;
    if (this.glintT > 0) this.glintT -= d;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 160 * 160;

    // lookout turn logic: blind = facing north, else slow sweep toward the lot
    let target = Math.sin(this.game.time * 0.35) * 0.65;
    if (this.blindT > 0) { this.blindT -= d; target = Math.PI; }
    else if (this.alert > 0.3 && this.active) target = Math.atan2(p.x - CX, p.z - PERCH_Z);
    this.yaw += wrap(target - this.yaw) * Math.min(1, d * 3.2);
    if (this.lookouts[0]) { this.lookouts[0].object.rotation.y = this.yaw; }
    if (this.cone) { this.cone.rotation.y = this.yaw; }
    this.secondYaw = Math.sin(this.game.time * 0.22) * 0.8 + Math.PI / 2;
    if (this.lookouts[1]) this.lookouts[1].object.rotation.y = this.secondYaw;
    if (nearPlayer) for (const m of this.lookouts) m.update(d);

    const glint = this.glintT > 0;
    if (glint !== this.lastGlint) {
      this.lastGlint = glint;
      this.mirrorMat.color.setHex(glint ? 0xffffff : 0x9adfff);
    }

    if (this.active) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0 || !this.open() || this.game.dead) { this.endRun(false, this.game.dead ? 'Run ended' : this.timeLeft <= 0 ? 'Time up' : 'The lot closed'); }
      else this.stepSpot(d);
    }
    const band = !this.active ? 0 : this.blindT > 0 ? 1 : this.alert > 0.6 ? 2 : this.alert > 0.05 ? 3 : 0;
    if (band !== this.lastBand) {
      this.lastBand = band;
      this.coneMat.color.setHex(band === 2 ? 0xff4433 : band === 3 ? 0xffc833 : band === 1 ? 0x35e0ff : 0x66ff99);
    }

    if (!this.disposed && !this.game.dead && !this.game.player.vehicle) {
      const inter = (this.game as any).interact;
      const nearGate = (p.x - CX) ** 2 + (p.z - GATE_Z) ** 2 < 25;
      if (!this.active && this.open() && nearGate) {
        inter?.offer({ id: 'lookout-mirror-start', x: CX, y: BASE + 1, z: GATE_Z, r: 5, priority: 3, label: `Enter the lookout lot - ${PAY.petty} entry, bag pays ${PAY.heist}`, act: () => this.start() });
      } else if (this.active) {
        const nearPerch = (p.x - CX) ** 2 + (p.z - PERCH_Z) ** 2 < 12.25;
        if (nearPerch) {
          inter?.offer({ id: 'lookout-mirror-bag', x: CX, y: BASE + 1, z: PERCH_Z, r: 3.5, priority: 7, hold: 2, label: 'Hold to take the bag', act: () => this.takeBag() });
        } else if (Math.abs(p.x - CX) < 30 && p.z > CZ - 30 && p.z < CZ + 30) {
          inter?.offer({ id: 'lookout-mirror-check', x: p.x, y: BASE + 1, z: p.z, r: 3, priority: 6, hold: 0.7, label: 'Hold to check the mirror', act: () => this.checkMirror() });
        }
      }
    }
    if (this.open() && !this.game.dead) this.game.frameBlips.push(this.blip);
    if (this.active) {
      const state = this.blindT > 0 ? 'BLIND - move to the perch' : this.inCover() ? 'In cover - face him, check mirror' : 'He watches - face him, hold mirror';
      this.setHud(`MIRROR ${Math.max(0, Math.ceil(this.timeLeft))}s - spots ${this.spots}/2 - ${state}`);
    } else if (this.open() && (p.x - CX) ** 2 + (p.z - GATE_Z) ** 2 < 25) {
      this.setHud(`LOOKOUT MIRROR - enter for ${PAY.petty} dollars, bag pays ${PAY.heist} dollars`);
    } else this.setHud('');
  }

  private stepSpot(d: number) {
    const p = this.game.player.position;
    const dx = p.x - CX, dz = p.z - PERCH_Z, dist = Math.hypot(dx, dz);
    let seen = false;
    if (this.blindT <= 0 && dist < VIEW && angleDiff(this.yaw, Math.atan2(dx, dz)) < HALF && !this.inCover()) seen = true;
    this.alert = Math.max(0, Math.min(1, this.alert + (seen ? d * (1.5 - dist / VIEW * 0.6) : -0.4 * d)));
    if (this.alert >= 1) this.spotted();
  }

  debug() {
    return { active: this.active, visible: this.group.visible, spots: this.spots, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), open: this.open(), blind: this.blindT > 0, alert: Math.round(this.alert * 100) / 100, lookoutYaw: Math.round(this.yaw * 100) / 100, inCover: this.inCover(), lookouts: this.lookouts.length };
  }

  busy(): boolean { return this.active; }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    if (this.coneGeo) this.coneGeo.dispose();
    if (this.mirrorGeo) this.mirrorGeo.dispose();
    this.coneMat.dispose(); this.mirrorMat.dispose();
    this.lookouts.length = 0;
    delete (this.game as any).lookoutMirror;
  }
}
