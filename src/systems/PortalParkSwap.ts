/**
 * S1193 - Portal Park Swap: swap places, swap the heat.
 * 11:00-20:00 at the (70,177) pavement gate, on foot: a 4-minute run through 4
 * blipped portal pairs in order. Step through each entry to arrive at its
 * exit, where the rival ped waits; hold 1 s to swap places with him for
 * PAY.petty (x1.25 while wanted). Every swap moves 30% of your wanted heat
 * onto the rival. A portal that phases for 5 s every 25 s sends a mid-phase
 * stepper back to the gate and costs 10 s. Dump all the heat and finish
 * pays PAY.big.
 * PortalPark's rings (game.portals, src/world/PortalPark.ts) are checked
 * at boot; their ring list exposes no partner coordinates, so the run uses
 * its own merged portal kit around the (70,177) pavement anchor.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { props } from '../render/PropKit';

const CX = 70, CZ = 177;   // SW pavement corner: 12 m off x = 82, 13 m off z = 164
const OPEN = 11, CLOSE = 20;
const TIME_LIMIT = 240, HOLD_S = 1, STEP_R = 2.4, EXIT_R = 4.2;
const PHASE_CYCLE = 25, PHASE_LEN = 5, PHASE_COST = 10;
const NEAR = 300;

interface Pair { ex: number; ez: number; xx: number; xz: number; color: number; css: string; name: string }

const PAIRS: Pair[] = [
  { ex: 58, ez: 148, xx: 106, xz: 180, color: 0x36d8ff, css: '#36d8ff', name: 'TIDE' },
  { ex: 118, ez: 150, xx: 68, xz: 198, color: 0xff3aa8, css: '#ff3aa8', name: 'NEON' },
  { ex: 52, ez: 188, xx: 116, xz: 192, color: 0xffd34d, css: '#ffd34d', name: 'GOLD' },
  { ex: 104, ez: 132, xx: 54, xz: 150, color: 0x7ee87a, css: '#7ee87a', name: 'MOSS' },
];

function flat(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.index ? g.toNonIndexed() : g;
  n.deleteAttribute('uv');
  return n;
}
function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return n === g.getAttribute('position').count ? g : g;
}
function push(parts: THREE.BufferGeometry[], g: THREE.BufferGeometry, hex: number) {
  parts.push(tint(flat(g), hex));
}

export class PortalParkSwap implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private gateRing: InstHandle;
  private entryHoop: InstHandle;
  private exitHoop: InstHandle;
  private rivalRing: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#36d8ff', size: 12 };
  private portalParkPresent = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private active = false;
  private state: 'toEntry' | 'toExit' = 'toEntry';
  private stage = 0;
  private left = 0;
  private swaps = 0;
  private rivalHeat = 0;
  private cooldown = 0;
  private stepCd = 0;
  private phasing = false;
  private phaseAcc = 0;
  private celebrateT = 0;
  private lastTargetKey = '';
  private disposed = false;
  private rival: CharacterModel | null = null;
  private rivalX = CX; private rivalZ = CZ; private rivalYaw = 0;
  private rivalMoved = true;

  constructor(private game: Game) {
    (game as any).portalParkSwap = this;
    try { this.portalParkPresent = typeof (game as any).portals?.debug === 'function'; } catch { this.portalParkPresent = false; }
    this.group.name = 'portal-park-swap';
    this.buildKit();
    this.gateRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 4, color: 0xffd34d, owner: this.group });
    this.entryHoop = inst.add('hoop', { x: CX, y: 2.2, z: CZ, scale: 2.1, color: 0x36d8ff, owner: this.group, visible: false });
    this.exitHoop = inst.add('hoop', { x: CX, y: 2.2, z: CZ, scale: 2.1, color: 0x36d8ff, owner: this.group, visible: false });
    this.rivalRing = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2, color: 0xff3b30, owner: this.group, visible: false });
    this.game.gfx.scene.add(this.group);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      phone.registerApp({
        key: 'portal-swap', name: 'PORTAL SWAP', glyph: 'P', bg: '#143d5e',
        rows: () => [
          { t: 'Portal Park Swap', s: this.active ? `Swap ${this.stage + 1}/4 - ${Math.ceil(this.left)}s left` : this.hoursOpen() ? 'Gate open 11:00-20:00 - 4 portals, finish pays 2500 dollars' : 'Closed 11:00-20:00', c: '#ffd34d' },
          { t: 'Start a swap run', s: `${PAY.petty} dollars each, finish ${PAY.big} dollars`, act: () => { if (!this.active && this.hoursOpen()) this.start(); } },
        ],
      });
    }
  }

  private groundY(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }

  private hoursOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    for (const p of PAIRS) {
      const eyaw = Math.atan2(p.xx - p.ex, p.xz - p.ez);
      const xyaw = Math.atan2(p.ex - p.xx, p.ez - p.xz);
      this.addPortal(parts, p.ex, p.ez, eyaw, p.color);
      this.addPortal(parts, p.xx, p.xz, xyaw, p.color);
    }
    // gate pad at the start point; the sign is a PropKit neon on the
    // pavement north of the pad (70, 179.6), 12 m off x = 82 and 15.6 m
    // off z = 164 - never in a lane
    const gy = this.groundY(CX, CZ);
    push(parts, new THREE.CylinderGeometry(3.4, 3.6, 0.16, 24).translate(CX, gy + 0.08, CZ), 0x39434e);
    push(parts, new THREE.BoxGeometry(0.2, 2.6, 0.2).translate(CX, gy + 1.3, CZ + 2.6), 0x2b3340);
    props.add(this.group, 'neon', { x: CX, y: 2.6, z: CZ + 2.6, text: 'SWAP', color: 0xffd34d });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!geo) return;
    const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.35 }));
    mesh.name = 'portal-swap-kit';
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.group.add(mesh);
  }

  private addPortal(parts: THREE.BufferGeometry[], x: number, z: number, yaw: number, color: number) {
    const gy = this.groundY(x, z);
    const fx = Math.sin(yaw), fz = Math.cos(yaw);
    const sx = fz, sz = -fx;
    push(parts, new THREE.CylinderGeometry(3.1, 3.3, 0.18, 24).translate(x, gy + 0.09, z), 0x39434e);
    const torus = new THREE.TorusGeometry(2, 0.16, 10, 36); torus.rotateY(yaw); torus.translate(x, gy + 2.2, z);
    push(parts, torus, color);
    const disc = new THREE.CircleGeometry(1.85, 28); disc.rotateY(yaw); disc.translate(x, gy + 2.2, z);
    push(parts, disc, color);
    push(parts, new THREE.BoxGeometry(0.22, 4.6, 0.22).translate(x + sx * 2.45, gy + 2.3, z + sz * 2.45), 0x2b3340);
    push(parts, new THREE.BoxGeometry(0.22, 4.6, 0.22).translate(x - sx * 2.45, gy + 2.3, z - sz * 2.45), 0x2b3340);
    push(parts, new THREE.SphereGeometry(0.26, 10, 8).translate(x + sx * 2.45, gy + 4.7, z + sz * 2.45), color);
    push(parts, new THREE.SphereGeometry(0.26, 10, 8).translate(x - sx * 2.45, gy + 4.7, z - sz * 2.45), color);
    const px = x + fx * 3.4, pz = z + fz * 3.4;
    push(parts, new THREE.BoxGeometry(0.18, 2.2, 0.18).translate(px, gy + 1.1, pz), 0x2b3340);
    const board = new THREE.BoxGeometry(1.9, 0.9, 0.12); board.rotateY(yaw); board.translate(px, gy + 1.85, pz);
    push(parts, board, color);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private ensureRival() {
    if (this.rival || this.disposed) return;
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('gang', false, () => 0.35));
    m.whenReady.then(() => { if (!this.disposed && this.rival === m) m.play('idle', 0); }).catch(() => {});
    this.rival = m;
    this.group.add(m.object);
  }

  private clearRival() {
    if (this.rival) { this.group.remove(this.rival.object); this.rival = null; }
    this.rivalRing.setVisible(false);
  }

  private placeRival(x: number, z: number, yaw: number) {
    this.ensureRival();
    if (!this.rival) return;
    this.rivalX = x; this.rivalZ = z; this.rivalYaw = yaw; this.rivalMoved = true;
  }

  private start() {
    if (this.active || this.cooldown > 0 || !this.hoursOpen() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.stage = 0; this.state = 'toEntry';
    this.left = TIME_LIMIT; this.swaps = 0; this.rivalHeat = 0; this.stepCd = 0;
    this.lastTargetKey = '';
    this.game.wanted.addHeat(60);
    this.game.bus.emit('mission', { kind: 'start', id: 'portal-park-swap', text: 'Swap places through 4 portals - dump the heat on the rival' });
    this.game.hud.toast('PORTAL SWAP', `4 portals in ${TIME_LIMIT / 60} minutes - heat is on you`);
    this.placeRival(PAIRS[0].xx, PAIRS[0].xz, Math.atan2(PAIRS[0].ex - PAIRS[0].xx, PAIRS[0].ez - PAIRS[0].xz));
  }

  private stepThrough(pair: Pair) {
    const p = this.game.player.position;
    if (this.phasing) {
      this.left -= PHASE_COST; this.stepCd = 2;
      this.game.player.teleport(new THREE.Vector3(CX, this.groundY(CX, CZ), CZ));
      this.game.player.facing = Math.atan2(pair.xx - pair.ex, pair.xz - pair.ez);
      this.game.shake += 0.4;
      this.game.hud.toast('PHASED OUT', `Mid-phase portal - back to the gate, -${PHASE_COST}s`);
      (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.5 });
      return;
    }
    const yaw = Math.atan2(pair.xx - pair.ex, pair.xz - pair.ez);
    this.game.player.teleport(new THREE.Vector3(pair.xx + Math.sin(yaw) * 2.6, this.groundY(pair.xx, pair.xz), pair.xz + Math.cos(yaw) * 2.6));
    this.game.player.facing = yaw;
    this.game.shake += 0.35;
    this.state = 'toExit'; this.stepCd = 2;
    this.placeRival(pair.xx, pair.xz, Math.atan2(pair.ex - pair.xx, pair.ez - pair.xz));
    this.game.hud.toast(`PORTAL ${this.stage + 1}/4`, `${pair.name} exit - hold to swap with the rival`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private swap() {
    if (!this.active || this.state !== 'toExit') return;
    const pair = PAIRS[this.stage];
    const wanted = this.game.wanted.level > 0 || this.game.wanted.heat > 0;
    const before = Math.max(0, Math.round(this.game.wanted.heat));
    const moved = before > 0 ? Math.round(before * 0.3) : 0;
    if (moved > 0) {
      this.game.wanted.addHeat(-moved);
      if (this.game.wanted.heat < 0) this.game.wanted.heat = 0;
      this.rivalHeat += moved;
    }
    const pay = Math.round(PAY.petty * (wanted ? 1.25 : 1));
    this.game.bus.emit('cash', { amount: pay, reason: 'portal place swap' });
    // swap places: the player takes the rival's spot, the rival takes yours
    const px = this.game.player.position.x, pz = this.game.player.position.z;
    const rx = this.rivalX, rz = this.rivalZ;
    this.game.player.teleport(new THREE.Vector3(rx, this.groundY(rx, rz), rz));
    this.game.player.facing = this.rivalYaw;
    this.placeRival(px, pz, Math.atan2(rx - px, rz - pz));
    this.game.shake += 0.35;
    this.game.hud.toast(`SWAPPED ${this.swaps + 1}/4`, `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - ${moved} heat moved onto the rival`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    this.swaps++;
    if (this.swaps >= PAIRS.length) { this.finishDump(); return; }
    this.stage++; this.state = 'toEntry'; this.lastTargetKey = '';
    const next = PAIRS[this.stage];
    this.placeRival(next.xx, next.xz, Math.atan2(next.ex - next.xx, next.ez - next.xz));
  }

  private finishDump() {
    const rest = Math.max(0, Math.round(this.game.wanted.heat));
    if (rest > 0) {
      this.game.wanted.addHeat(-rest);
      if (this.game.wanted.heat < 0) this.game.wanted.heat = 0;
      this.rivalHeat += rest;
    }
    this.game.bus.emit('cash', { amount: PAY.big, reason: 'portal park swap complete' });
    this.game.bus.emit('mission', { kind: 'pass', id: 'portal-park-swap' });
    this.game.hud.toast('HEAT DUMPED', `All ${this.rivalHeat} heat on the rival - +${PAY.big} dollars`);
    this.active = false; this.cooldown = 20; this.celebrateT = 3;
    this.placeRival(CX, CZ + 6, 0);
    if (this.rival) this.rival.whenReady.then(() => { if (!this.disposed && this.rival) this.rival?.play('dance', 0); }).catch(() => {});
    this.lastTargetKey = '';
  }

  private finishFail() {
    if (!this.active) return;
    this.active = false; this.cooldown = 20;
    this.game.bus.emit('mission', { kind: 'fail', id: 'portal-park-swap' });
    this.game.hud.toast('SWAP RUN FAILED', 'Out of time - the rival kept his heat');
    this.clearRival();
    this.lastTargetKey = '';
  }

  private refreshTargets(pair: Pair) {
    const key = `${this.stage}:${this.state}`;
    if (key === this.lastTargetKey) return;
    this.lastTargetKey = key;
    const eyaw = Math.atan2(pair.xx - pair.ex, pair.xz - pair.ez);
    const xyaw = Math.atan2(pair.ex - pair.xx, pair.ez - pair.xz);
    this.entryHoop.set(pair.ex, this.groundY(pair.ex, pair.ez) + 2.2, pair.ez, 2.1, eyaw);
    this.entryHoop.setColor(this.phasing ? 0xff2222 : pair.color);
    this.entryHoop.setVisible(this.state === 'toEntry');
    this.exitHoop.set(pair.xx, this.groundY(pair.xx, pair.xz) + 2.2, pair.xz, 2.1, xyaw);
    this.exitHoop.setColor(pair.color);
    this.exitHoop.setVisible(this.state === 'toExit');
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > NEAR;
    if (camFar && !this.active) { this.group.visible = false; this.setHud(''); return; }
    this.group.visible = true;
    this.cooldown = Math.max(0, this.cooldown - dt);
    this.stepCd = Math.max(0, this.stepCd - dt);
    // 1 Hz phase check: the portal phases for 5 s of every 25 s cycle
    this.phaseAcc += dt;
    if (this.phaseAcc >= 1) {
      this.phaseAcc = 0;
      const nowPhase = (this.game.time % PHASE_CYCLE) < PHASE_LEN;
      if (nowPhase !== this.phasing) {
        this.phasing = nowPhase;
        this.lastTargetKey = '';
        if (this.phasing && this.active) this.game.hud.toast('PORTAL PHASING', 'Do not step through a phased ring');
      }
    }
    if (this.celebrateT > 0) {
      this.celebrateT -= dt;
      if (this.rival && Math.hypot(cam.x - this.rivalX, cam.z - this.rivalZ) < 140) this.rival.update(dt);
      if (this.celebrateT <= 0) this.clearRival();
    }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (!this.active) {
      if (this.hoursOpen() && this.cooldown <= 0 && onFoot && Math.hypot(p.x - CX, p.z - CZ) < 4) {
        this.setHud(`PORTAL PARK SWAP - 4 portals, ${PAY.petty} dollars each, finish ${PAY.big} dollars`);
        (this.game as any).interact?.offer({
          id: 'portal-park-swap-start', x: CX, y: 1, z: CZ, r: 4, priority: 6,
          label: `Start portal swap run - ${PAY.big} dollars to finish`,
          act: () => this.start(),
        });
      } else {
        this.setHud(camFar || Math.hypot(cam.x - CX, cam.z - CZ) > 160 ? '' : this.hoursOpen() ? '' : `PORTAL PARK SWAP - ${OPEN}:00-${CLOSE}:00 - finish pays ${PAY.big} dollars`);
      }
      return;
    }

    this.left -= dt;
    if (this.left <= 0) { this.finishFail(); return; }
    const pair = PAIRS[this.stage];
    const target = this.state === 'toEntry' ? { x: pair.ex, z: pair.ez } : { x: pair.xx, z: pair.xz };
    this.blip.x = target.x; this.blip.z = target.z; this.blip.color = pair.css;
    this.game.frameBlips.push(this.blip);
    this.refreshTargets(pair);
    if (this.state === 'toEntry') this.entryHoop.set(pair.ex, this.groundY(pair.ex, pair.ez) + 2.2, pair.ez, 2.1 + Math.sin(this.game.time * 3) * 0.08, Math.atan2(pair.xx - pair.ex, pair.xz - pair.ez));
    else this.exitHoop.set(pair.xx, this.groundY(pair.xx, pair.xz) + 2.2, pair.xz, 2.1 + Math.sin(this.game.time * 3) * 0.08, Math.atan2(pair.ex - pair.xx, pair.ez - pair.xz));
    this.setHud(`SWAP ${this.stage + 1}/4 - ${this.state === 'toEntry' ? 'STEP THROUGH ' + pair.name + ' ENTRY' : 'HOLD TO SWAP AT ' + pair.name + ' EXIT'} - ${Math.ceil(this.left)}s - heat ${Math.round(this.game.wanted.heat)} -> rival ${this.rivalHeat}${this.phasing ? ' - PHASED' : ''}`);

    if (onFoot) {
      if (this.state === 'toEntry' && this.stepCd <= 0 && Math.hypot(p.x - pair.ex, p.z - pair.ez) < STEP_R) {
        this.stepThrough(pair);
      } else if (this.state === 'toExit' && Math.hypot(p.x - pair.xx, p.z - pair.xz) < EXIT_R) {
        const wanted = this.game.wanted.level > 0 || this.game.wanted.heat > 0;
        (this.game as any).interact?.offer({
          id: 'portal-park-swap-do', x: pair.xx, y: 1, z: pair.xz, r: EXIT_R, priority: 8, hold: HOLD_S,
          label: `Hold to swap places with the rival ${this.stage + 1}/4 - ${Math.round(PAY.petty * (wanted ? 1.25 : 1))} dollars`,
          act: () => this.swap(),
        });
      }
    }
    // rival: one ped, faces the player at the exit, waits at the next exit after each swap
    if (this.rival && Math.hypot(cam.x - this.rivalX, cam.z - this.rivalZ) < 140) {
      if (this.state === 'toExit') this.rivalYaw = Math.atan2(p.x - this.rivalX, p.z - this.rivalZ);
      if (this.rivalMoved) {
        this.rival.object.position.set(this.rivalX, this.groundY(this.rivalX, this.rivalZ), this.rivalZ);
        this.rival.object.rotation.y = this.rivalYaw;
        this.rivalMoved = false;
      } else if (this.state === 'toExit') {
        this.rival.object.rotation.y = this.rivalYaw;
      }
      this.rivalRing.set(this.rivalX, 0.06, this.rivalZ, 2);
      this.rivalRing.setVisible(true);
      this.rival.update(dt);
    } else if (this.rival) {
      this.rivalRing.setVisible(false);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    const cam = this.game.gfx.camera.position;
    return {
      active: this.active, visible: this.group.visible && Math.hypot(cam.x - CX, cam.z - CZ) < NEAR,
      stage: this.stage, state: this.state, left: Math.max(0, Math.ceil(this.left)),
      swaps: this.swaps, rivalHeat: this.rivalHeat, heat: Math.round(this.game.wanted?.heat ?? 0),
      phasing: this.phasing, portalPark: this.portalParkPresent, pairs: PAIRS.length,
      rival: !!this.rival,
    };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.clearRival();
    this.gateRing.remove(); this.entryHoop.remove(); this.exitHoop.remove(); this.rivalRing.remove();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    this.hud?.remove();
    delete (this.game as any).portalParkSwap;
  }
}
