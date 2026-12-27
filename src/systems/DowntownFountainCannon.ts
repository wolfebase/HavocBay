import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge } from '../core/Wallet';

// The fun is: the arc is the shot - a cannon shot only lands while the water
// arc is still rising, so you fire on the rise and never at the fall.
// Front at (-94, 12), pavement west of street x = -82, ground y 0.
const CX = -94, CZ = 12;
const NEAR = 300;
const RUN_S = 150;
const NEED = 6;
const CYCLE_S = 5.0;        // one rise + one fall
const RISE_S = 2.6;          // rising for this long, then falling
const FALL_COST_S = 10;
const COOL_S = 0.8;          // seconds between shots
const MUZZLE = { x: CX + 0.63, y: 3.1, z: CZ };

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownFountainCannon implements System {
  static anchor = { x: CX, z: CZ, r: 50 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private ring: ReturnType<typeof inst.add> | null = null;
  private mergedGeo: THREE.BufferGeometry | null = null;
  private arcGeo: THREE.BufferGeometry | null = null;
  private bulbGeo: THREE.BufferGeometry | null = null;
  private arc: THREE.Mesh | null = null;
  private lampMat = mats.unique({ color: 0x332200, emissive: 0xfff2cc, emissiveIntensity: 0.3, roughness: 0.4 });
  private arcMat = mats.uniqueBasic({ color: 0xbfe8ff, transparent: true, opacity: 0.85, depthWrite: false });
  private blip: Blip = { x: CX, z: CZ, color: '#ffe9b0', size: 9, job: true };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private remain = 0;
  private clean = 0;
  private coolT = 0;
  private flashT = 0;
  private arcT = 0;          // position in the rise/fall cycle
  private rising = true;
  private arcH = 0;          // 0 low .. 1 peak

  constructor(private game: Game) {
    (game as any).downtownFountainCannon = this;
    this.group.name = 'downtown-fountain-cannon';
    this.runGroup.name = 'downtown-fountain-cannon-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    game.gfx.scene.add(this.group);

    this.buildFront();
    // At rest: only the JET sign and one ring (props live in runGroup).
    props.add(this.group, 'neon', { x: CX + 2.35, y: 3.7, z: CZ, rotY: Math.PI / 2, text: 'JET', color: 0xffe9b0 });
    props.add(this.runGroup, 'lamp', { x: CX - 3.4, z: CZ + 3.4, color: 0xffe9b0 });
    props.add(this.runGroup, 'floodlight', { x: CX - 3.4, z: CZ - 3.4, color: 0xffb02e });
    props.add(this.runGroup, 'stall', { x: CX - 4.2, z: CZ + 5.4, rotY: Math.PI / 2, text: 'ARC SHOTS', color: 0xffb02e });
    props.add(this.runGroup, 'crates', { x: CX - 3.2, z: CZ - 1.2, rotY: 0.3, color: 0x9fc4d8 });
    props.add(this.runGroup, 'sign', { x: CX - 3.2, z: CZ + 5.4, rotY: Math.PI / 2, text: 'RISING\nARC', color: 0xffe9b0 });

    this.ring = inst.add('ring', { x: CX, y: 0.05, z: CZ, scale: 2.5, color: 0xffe9b0, owner: this.group });

    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#fff2cc;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
  }

  private buildFront() {
    const parts: THREE.BufferGeometry[] = [];
    const push = (g: THREE.BufferGeometry, hex: number) => { parts.push(tint(g.toNonIndexed(), hex)); };
    // plinth + glass front facing east (toward street / show camera)
    push(new THREE.BoxGeometry(4.8, 0.35, 4.8).translate(CX, 0.18, CZ), 0x4a545c);
    push(new THREE.BoxGeometry(0.5, 2.9, 4.4).translate(CX + 2.15, 1.6, CZ), 0xb07f2e);
    push(new THREE.BoxGeometry(0.3, 1.6, 3.6).translate(CX + 2.35, 1.55, CZ), 0x9fc4d8);
    push(new THREE.BoxGeometry(0.35, 0.28, 4.6).translate(CX + 2.2, 3.15, CZ), 0x39424a);
    push(new THREE.BoxGeometry(0.35, 0.28, 4.6).translate(CX + 2.2, 0.45, CZ), 0x39424a);
    // stone basin: body, rim, water disc
    push(new THREE.CylinderGeometry(1.55, 1.2, 0.95, 18).translate(CX - 1.2, 1.0, CZ), 0x8fa4ae);
    push(new THREE.TorusGeometry(1.55, 0.13, 8, 22).rotateX(Math.PI / 2).translate(CX - 1.2, 1.48, CZ), 0xd8a02a);
    push(new THREE.CylinderGeometry(1.38, 1.38, 0.1, 18).translate(CX - 1.2, 0.98, CZ), 0x35b6ff);
    // brass cannon: carriage, wheels, angled barrel, muzzle ring
    push(new THREE.BoxGeometry(1.7, 0.5, 1.5).translate(CX, 0.75, CZ), 0xb07f2e);
    push(new THREE.BoxGeometry(0.3, 0.5, 1.9).translate(CX, 1.15, CZ), 0x8a5f22);
    push(new THREE.CylinderGeometry(0.55, 0.55, 0.22, 14).rotateX(Math.PI / 2).translate(CX - 0.3, 0.55, CZ - 0.95), 0x39424a);
    push(new THREE.CylinderGeometry(0.55, 0.55, 0.22, 14).rotateX(Math.PI / 2).translate(CX - 0.3, 0.55, CZ + 0.95), 0x39424a);
    push(new THREE.CylinderGeometry(0.24, 0.32, 2.4, 12).rotateZ(-0.55).translate(CX + 0.32, 2.1, CZ), 0xd8a02a);
    push(new THREE.CylinderGeometry(0.3, 0.3, 0.25, 12).rotateZ(-0.55).translate(CX + 0.63, 3.1, CZ), 0x8a5f22);
    // arc rail: thin steel guide along the water parabola (merged, static)
    const rail = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(MUZZLE.x, MUZZLE.y, MUZZLE.z),
      new THREE.Vector3(MUZZLE.x + 2.4, MUZZLE.y + 2.6, MUZZLE.z),
      new THREE.Vector3(MUZZLE.x + 4.2, MUZZLE.y - 1.1, MUZZLE.z),
    );
    push(new THREE.TubeGeometry(rail, 20, 0.045, 6, false), 0x54626c);
    // lamp housing above the muzzle; the bulb itself is the unique emissive mesh
    push(new THREE.CylinderGeometry(0.16, 0.2, 0.3, 10).translate(CX + 0.35, 3.75, CZ + 0.9), 0x39424a);
    // side pillars with amber caps
    push(new THREE.BoxGeometry(0.55, 2.6, 0.55).translate(CX - 2.1, 1.45, CZ - 2.0), 0x6d7f8a);
    push(new THREE.BoxGeometry(0.55, 2.6, 0.55).translate(CX - 2.1, 1.45, CZ + 2.0), 0x6d7f8a);
    push(new THREE.BoxGeometry(0.2, 0.2, 0.2).translate(CX - 2.1, 2.85, CZ - 2.0), 0xd8a02a);
    push(new THREE.BoxGeometry(0.2, 0.2, 0.2).translate(CX - 2.1, 2.85, CZ + 2.0), 0xd8a02a);

    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    this.mergedGeo = geo;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.45, metalness: 0.55 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);

    this.bulbGeo = new THREE.SphereGeometry(0.18, 12, 10);
    const bulb = new THREE.Mesh(this.bulbGeo, this.lampMat);
    bulb.position.set(CX + 0.35, 3.62, CZ + 0.9);
    bulb.castShadow = false;
    this.group.add(bulb);

    // the moving arc: parabola from the muzzle, scaled from the muzzle so it
    // grows up on the rise and shrinks back on the fall
    const curve = new THREE.QuadraticBezierCurve3(
      new THREE.Vector3(0, 0, 0),
      new THREE.Vector3(2.4, 2.6, 0),
      new THREE.Vector3(4.2, -1.1, 0),
    );
    this.arcGeo = new THREE.TubeGeometry(curve, 20, 0.13, 8, false);
    this.arc = new THREE.Mesh(this.arcGeo, this.arcMat);
    this.arc.position.set(MUZZLE.x, MUZZLE.y, MUZZLE.z);
    this.arc.castShadow = false;
    this.group.add(this.arc);
  }

  busy() { return this.active; }
  start() { this.begin(); }
  stop() { this.end(false); }

  private startPaid() {
    if (!charge(this.game, PAY.petty, 'fountain cannon rising arc')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars to start the rising arc`);
      return;
    }
    this.begin();
  }

  private begin() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.runGroup.visible = true;
    this.remain = RUN_S;
    this.clean = 0;
    this.coolT = 0;
    this.flashT = 0;
    this.arcT = 0;
    this.game.hud.toast('RISING ARC!', `Fire only while the arc rises - ${NEED} clean shots pays ${PAY.job} dollars`);
    this.game.bus.emit('mission', { kind: 'start', id: 'downtown-fountain-cannon', text: 'Fire the fountain only on the rise' });
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private end(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    if (paid) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'downtown-fountain-cannon' });
      this.game.hud.toast('ARC BANKED!', `${PAY.job} dollars for ${NEED} clean shots`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'downtown-fountain-cannon' });
      this.game.hud.toast('TIME UP', `${this.clean}/${NEED} clean shots - no bonus`);
    }
    this.setHud('');
  }

  private fire() {
    if (!this.active || this.coolT > 0 || this.disposed) return;
    this.coolT = COOL_S;
    this.flashT = 0.35;
    if (this.rising) {
      this.clean++;
      this.game.hud.toast(`CLEAN SHOT ${this.clean}/${NEED}`, 'On the rise - clean');
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/drop_002.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.clean >= NEED) {
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'fountain cannon six clean rising shots' });
        this.end(true);
      }
    } else {
      this.remain = Math.max(0, this.remain - FALL_COST_S);
      this.game.hud.toast('ON THE FALL!', `Falling-arc shot - costs ${FALL_COST_S}s`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5, position: new THREE.Vector3(CX, 2, CZ) });
      if (this.remain <= 0) this.end(false);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private raining(): boolean {
    const w = (this.game as any).weather as { raining?: boolean; name?: string; cur?: { rain?: number } } | undefined;
    return w?.raining === true || w?.name === 'rain' || w?.name === 'storm' || (w?.cur?.rain ?? 0) > 0.3;
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    if (dx * dx + dz * dz >= NEAR * NEAR) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;

    // The arc cycles forever (rain hurries it); a shot only lands on the rise.
    this.arcT += d * (this.raining() ? 1.35 : 1);
    if (this.arcT >= CYCLE_S) this.arcT -= CYCLE_S;
    this.rising = this.arcT < RISE_S;
    this.arcH = this.rising ? this.arcT / RISE_S : 1 - (this.arcT - RISE_S) / (CYCLE_S - RISE_S);
    if (this.coolT > 0) this.coolT -= d;
    if (this.flashT > 0) this.flashT -= d;
    if (this.arc) {
      const s = 0.22 + 0.78 * this.arcH + (this.flashT > 0 ? 0.12 : 0);
      this.arc.scale.set(s, s, 1);
    }
    // One lamp: warm-white and bright on the rise, dim amber on the fall.
    this.lampMat.emissive.setHex(this.rising ? 0xfff2cc : 0xffb02e);
    this.lampMat.emissiveIntensity = this.rising ? 1.4 + Math.sin(this.game.time * 6) * 0.5 : 0.25;

    const p = this.game.player.position;
    const pDist2 = (p.x - CX) ** 2 + (p.z - CZ) ** 2;
    if (!this.active) {
      if (pDist2 < 36 && !this.game.dead && !this.game.player.vehicle) {
        this.setHud(`RISING ARC - ${PAY.petty} dollars, ${NEED} clean shots, ${RUN_S}s`);
        (this.game as any).interact?.offer({
          id: 'downtown-fountain-cannon-start', x: CX, y: 1, z: CZ, r: 6, priority: 4,
          label: `Start rising arc - ${PAY.petty} dollars, ${RUN_S} seconds`,
          act: () => this.startPaid(),
        });
      } else this.setHud('');
      return;
    }

    this.remain -= d;
    if (this.remain <= 0) { this.end(false); return; }
    this.game.frameBlips.push(this.blip);
    if (pDist2 < 3600) {
      this.setHud(`RISING ARC ${this.clean}/${NEED} - ${Math.ceil(this.remain)}s - ${this.rising ? 'RISING - FIRE' : 'FALLING - WAIT'}${this.raining() ? ' - RAIN' : ''}`);
    } else this.setHud('');

    if (!this.game.dead && !this.game.player.vehicle && this.coolT <= 0 && pDist2 < 36) {
      (this.game as any).interact?.offer({
        id: 'downtown-fountain-cannon-fire', x: CX, y: 1, z: CZ, r: 6, priority: 5,
        label: this.rising ? 'Fire - on the rise, clean' : `Fire - on the fall, costs ${FALL_COST_S}s`,
        act: () => this.fire(),
      });
    }
  }

  debug() {
    return {
      active: this.active, visible: this.group.visible, clean: this.clean,
      rising: this.rising, arcH: Number(this.arcH.toFixed(2)),
      remain: Math.max(0, Math.ceil(this.remain)), busy: this.active,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    this.mergedGeo?.dispose();
    this.arcGeo?.dispose();
    this.bulbGeo?.dispose();
    this.lampMat.dispose();
    this.arcMat.dispose();
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).downtownFountainCannon;
  }
}
