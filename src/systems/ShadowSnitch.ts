/**
 * S4007 - Shadow Snitch, shadow rebuild: the shadow IS the snitch.
 * Pavement east of street x=164 at (176, 94), ground y 0, flat. A pink snitch
 * front (merged: front panel, shadow rail, notice board) with a SNITCH neon
 * sign and one parked car at the kerb. The snitch only appears while the
 * long shadow sweeps over him - spot the shadow, not a face list.
 * Shadow Spot: one offer starts a 120 s watch. Tap to spot while the shadow
 * covers the snitch: clean spots pay PAY.petty, 6 clean spots pay PAY.job.
 * A shadowless spot costs 10 s and raises heat. Show spot: 164,2,94,19,176,2,94.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import type { Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props, chamferBox } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 176, CZ = 94;
const NEAR = 300, WATCH_T = 120, NEED = 6;
const PERIOD = 11; // seconds for one full shadow sweep
const AMP = 4.2; // shadow travels CZ +/- AMP

export class ShadowSnitch implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private propsGroup = new THREE.Group(); // watch-only dressing
  private blip: Blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private ring!: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private visible = false;
  private active = false;
  private left = 0;
  private clean = 0;
  private shadowZ = CZ;
  private covers = false;
  private snitch: CharacterModel | null = null;
  private car: Vehicle | null = null;
  private shadow: THREE.Mesh;
  private shadowMat: THREE.MeshBasicMaterial;
  private lampMat: THREE.MeshStandardMaterial;
  private lampMesh: THREE.Mesh;
  private myGeos: THREE.BufferGeometry[] = [];
  private t = 0;
  private _m = new THREE.Matrix4();

  constructor(private game: Game) {
    (game as any).shadowSnitch = this;
    this.group.name = 'shadow-snitch';
    this.propsGroup.name = 'shadow-snitch-watch';
    this.group.add(this.propsGroup);
    game.gfx.scene.add(this.group);

    // ONE moving thing: the shadow bar. One unique emissive material: the board lamp.
    const shadowGeo = new THREE.PlaneGeometry(1.9, 9.2).rotateX(-Math.PI / 2);
    this.myGeos.push(shadowGeo);
    this.shadowMat = mats.uniqueBasic({ color: 0x05030a, transparent: true, opacity: 0.55, depthWrite: false });
    this.shadow = new THREE.Mesh(shadowGeo, this.shadowMat);
    this.shadow.position.set(CX, 0.07, CZ);
    this.shadow.renderOrder = 1;
    this.group.add(this.shadow);

    this.lampMat = mats.unique({ color: 0x1a1a22, emissive: 0xff3b8d, emissiveIntensity: 1.2 });
    const lampGeo = new THREE.BoxGeometry(0.35, 0.35, 0.35);
    this.myGeos.push(lampGeo);
    this.lampMesh = new THREE.Mesh(lampGeo, this.lampMat);
    this.lampMesh.position.set(CX - 0.9, 2.15, CZ + 2.6);
    this.group.add(this.lampMesh);

    this.buildFront();
    props.add(this.group, 'neon', { x: CX - 0.6, y: 2.6, z: CZ, rotY: -Math.PI / 2, text: 'SNITCH', color: 0xff3b8d });
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xff3b8d, owner: this.group });

    // Watch-only PropKit dressing (<= 6 props total incl. the neon above).
    props.add(this.propsGroup, 'lamp', { x: CX + 1, z: CZ - 3.5 });
    props.add(this.propsGroup, 'floodlight', { x: CX + 1, z: CZ + 3.5, rotY: -Math.PI / 2 });
    props.add(this.propsGroup, 'sign', { x: CX + 1, z: CZ + 1, text: 'SHADOW\nSPOT', color: 0x35e0ff });
    props.add(this.propsGroup, 'barrier', { x: CX - 1, z: CZ - 3.2, rotY: Math.PI / 2, color: 0xff3b8d });
    props.add(this.propsGroup, 'cones', { x: CX - 1, z: CZ + 3.2, rotY: Math.PI / 2, color: 0xff3b8d });
    this.propsGroup.visible = false;

    // The snitch: hidden unless the shadow falls on him.
    const model = new CharacterModel(MODELS.man);
    model.applyLook(randomLook('gang', false, () => 0.31));
    model.object.position.set(CX, 0, CZ);
    model.object.rotation.y = -Math.PI / 2;
    model.object.visible = false;
    model.whenReady.then(() => { if (!this.disposed) model.play('idle', 0); }).catch(() => {});
    this.group.add(model.object);
    this.snitch = model;

    try {
      const kinds = (game as any).spawnVehicle ? ['sedan', 'hatchback-sports', 'muscle'] : [];
      const kind = kinds[0] ?? 'sedan';
      this.car = game.spawnVehicle(kind, new THREE.Vector3(170.5, 0.9, 86), Math.PI / 2, 0xff3b8d);
      this.car.input.handbrake = true;
    } catch { this.car = null; }

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb3d6;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false, 'You went down mid-watch'); });
    try {
      const phone = (game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'shadow-snitch', name: 'SNITCH', glyph: 'S', bg: '#7a1f4d',
        rows: () => [
          { t: 'Shadow Snitch', s: this.active ? `${this.clean}/${NEED} clean - ${Math.ceil(this.left)}s left` : `Spot him only in the shadow - 6 clean pays ${PAY.job} dollars`, c: '#ff3b8d' },
          { t: 'Start a watch', s: this.active ? 'Watch live' : `120 s, clean spot pays ${PAY.petty} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
    const g = geo.toNonIndexed();
    const n = g.attributes.position.count;
    const cols = new Float32Array(n * 3);
    const c = new THREE.Color(hex);
    for (let i = 0; i < n; i++) { cols[i * 3] = c.r; cols[i * 3 + 1] = c.g; cols[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(cols, 3));
    return g;
  }

  private buildFront() {
    // One merged mesh: pink snitch front + shadow rail + notice board.
    const parts: THREE.BufferGeometry[] = [];
    const add = (geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rx = 0, ry = 0, rz = 0) => {
      const g = this.tinted(geo, hex);
      if (rx || ry || rz) g.rotateX(rx), g.rotateY(ry), g.rotateZ(rz);
      g.translate(x, y, z);
      parts.push(g);
    };
    add(chamferBox(1.2, 0.35, 4.6), CX, 0.18, CZ, 0x4a1226); // plinth
    add(chamferBox(0.25, 2.5, 4.4), CX - 0.45, 1.45, CZ, 0xff3b8d); // pink front
    add(chamferBox(0.3, 0.22, 4.6), CX - 0.45, 2.78, CZ, 0x35e0ff); // cyan top trim
    add(chamferBox(0.08, 1.9, 0.28), CX - 0.62, 1.55, CZ, 0xfff1d6); // warm-white strip
    add(chamferBox(0.08, 1.9, 0.28), CX - 0.62, 1.55, CZ - 1.2, 0xfff1d6);
    add(chamferBox(0.08, 1.9, 0.28), CX - 0.62, 1.55, CZ + 1.2, 0xfff1d6);
    add(chamferBox(0.3, 0.3, 4.8), CX - 0.9, 3.1, CZ, 0x2b2f36); // shadow rail
    add(chamferBox(0.22, 0.22, 0.22), CX - 0.9, 2.95, CZ - 2.3, 0x35e0ff);
    add(chamferBox(0.22, 0.22, 0.22), CX - 0.9, 2.95, CZ + 2.3, 0x35e0ff);
    add(chamferBox(0.2, 0.2, 3.4), CX - 0.9, 2.6, CZ, 0x2b2f36, 0, 0, 0.5); // diagonal strut
    add(chamferBox(0.2, 1.1, 1.5), CX - 0.85, 1.35, CZ + 2.6, 0x171a1f); // notice board
    add(chamferBox(0.08, 0.8, 1.2), CX - 0.98, 1.35, CZ + 2.6, 0x35e0ff); // board face
    add(chamferBox(0.24, 0.24, 0.24), CX - 0.85, 2.05, CZ + 2.6, 0x8a8f96); // lamp foot
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.myGeos.push(geo);
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  start() {
    if (this.disposed || this.active) return;
    if (this.game.dead || this.game.player.vehicle) { this.game.hud.toast('SHADOW SNITCH', 'Get on foot first'); return; }
    this.active = true; this.left = WATCH_T; this.clean = 0;
    this.propsGroup.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'shadow-snitch', text: 'Spot the snitch only while the shadow covers him' });
    this.game.hud.toast('SHADOW SPOT', `Watch ${WATCH_T} s - ${NEED} clean spots pay ${PAY.job} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/select_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  stop(ok = false, why = 'Watch ended') {
    if (!this.active) return;
    this.active = false;
    this.propsGroup.visible = false;
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'shadow-snitch', text: why });
    this.game.hud.toast(ok ? 'WATCH BANKED' : 'SNITCH OVER', why);
    this.setHud('');
  }

  stopRun() { this.stop(false, 'Watch abandoned'); }
  cancel() { this.stop(false, 'Watch abandoned'); }
  abort() { this.stop(false, 'Watch abandoned'); }

  private spot() {
    if (!this.active) return;
    if (this.covers) {
      this.clean++;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'clean shadow spot' });
      this.game.hud.toast(`SPOTTED ${this.clean}/${NEED}`, `In the shadow - +${PAY.petty} dollars`);
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'six clean shadow spots' });
        this.stop(true, `${NEED} clean spots banked - +${PAY.job} dollars`);
      }
    } else {
      this.left = Math.max(0, this.left - 10);
      try { this.game.wanted.addHeat(20); } catch { (this.game as any).wanted?.addHeat?.(20); }
      this.game.hud.toast('SHADOWLESS SPOT', 'No shadow - -10 s and heat +20');
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.55 }); } catch { /* optional */ }
      if (this.left <= 0) this.stop(false, `Out of time with ${this.clean}/${NEED} clean spots`);
    }
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.visible = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = this.visible;
    if (!this.visible) { if (!this.active) this.setHud(''); return; }

    this.t += d;
    this.shadowZ = CZ + Math.sin((this.t % PERIOD) / PERIOD * Math.PI * 2) * AMP;
    this.covers = Math.abs(this.shadowZ - CZ) < 1.5;
    this.shadow.position.z = this.shadowZ;
    if (this.snitch) this.snitch.object.visible = this.covers;
    this.lampMat.emissiveIntensity = this.covers ? 2.2 + Math.sin(this.t * 9) * 0.6 : 0.7 + Math.sin(this.t * 3) * 0.25;

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const near = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36;

    if (!this.active) {
      this.blip.x = CX; this.blip.z = CZ; this.blip.color = '#ff3b8d'; this.blip.size = 8;
      if (near) this.game.frameBlips.push(this.blip);
      if (onFoot && near) (this.game as any).interact?.offer({
        id: 'shadow-snitch-start', x: CX, y: 1, z: CZ, r: 4.5, priority: 4,
        label: `Shadow Spot - ${NEED} clean spots pay ${PAY.job} dollars`,
        act: () => this.start(),
      });
      this.setHud(near ? 'SHADOW SNITCH - spot him only while the shadow falls' : '');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.stop(false, `Out of time with ${this.clean}/${NEED} clean spots`); return; }
    this.blip.x = CX; this.blip.z = CZ; this.blip.color = this.covers ? '#3cdc5a' : '#ff3b8d'; this.blip.size = 10;
    this.game.frameBlips.push(this.blip);
    if (onFoot && near) (this.game as any).interact?.offer({
      id: 'shadow-snitch-spot', x: CX, y: 1, z: CZ, r: 4.5, priority: 5,
      label: this.covers ? 'SPOT THE SNITCH - in the shadow!' : 'Spot the snitch (no shadow - costs 10 s)',
      act: () => this.spot(),
    });
    const mins = Math.floor(Math.max(0, this.left) / 60), secs = Math.floor(Math.max(0, this.left) % 60);
    this.setHud(`SHADOW SPOT ${this.clean}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left${this.covers ? ' - SHADOW ON HIM' : ''}`);
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.visible, covers: this.covers, clean: this.clean, timeLeft: Math.max(0, Math.round(this.left * 10) / 10), x: CX, z: CZ };
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.setHud('');
    this.hud?.remove(); this.hud = null;
    try { this.ring.remove(); } catch { /* already gone */ }
    if (this.snitch?.object.parent) this.snitch.object.parent.remove(this.snitch.object);
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.game.removeVehicle(this.car); } catch { /* already gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.shadowMat.dispose();
    this.lampMat.dispose();
    delete (this.game as any).shadowSnitch;
  }
}
