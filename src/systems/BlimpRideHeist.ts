/**
 * S1017 Blimp Ride Heist - ride the envelope, loot the gondola.
 * src/world/Blimp.ts is a display-only feed blimp (no boarding API), so this
 * ships its own merged blimp moored at (13, 451), 12:00-20:00. Boarding lifts
 * the player into the gondola for a 4-minute hands-free circuit: 4 gondola
 * crates in order, hold 1.5 s at each for PAY.petty (+25% while wanted),
 * all 4 pays PAY.big. Band Call: the coral band glows only while a crate
 * is ready (7 of 14 s) and a crack then pays double. The envelope sways
 * every 20 s - a crack landed mid-sway costs 10 s off the clock.
 * One merged blimp, 4 crate meshes,
 * one blip, one ring handle, one beacon orb.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { props } from '../render/PropKit';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';

const CX = 13, CZ = 451;
const RADIUS = 55;          // blimp circuit radius around the mooring
const ALT = 38;             // gondola altitude above ground
const SPEED = 9;           // m/s along the circuit
const FAR = 300;           // camera farther than this (and idle): no work
const BAND_PERIOD = 14, BAND_LIT = 7; // Band Call: coral band lit 7 of 14 s, cracks pay double
const DURATION = 240;
const HOLD_S = 1.5;
const BOARD_R = 6;
const OPEN_H = 12, CLOSE_H = 20;
const COOLDOWN = 30;
const SWAY_PERIOD = 20, SWAY_LEN = 6, SWAY_COST = 10;

/** Crate spots in gondola-local space: two pairs either side of the walkway. */
const CRATES: readonly (readonly [number, number, number])[] = [
  [-1.15, -6.55, 2.0], [1.15, -6.55, 2.0], [-1.15, -6.55, 4.6], [1.15, -6.55, 4.6],
];

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = g.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}

export class BlimpRideHeist implements System {
  static anchor = { x: CX, z: CZ, r: 90 };

  private group = new THREE.Group();      // rest: BAYVIEW sign + ring only
  private station = new THREE.Group();    // run only: mast, booth, stall, lamps
  private air = new THREE.Group();        // run only: moving blimp + gondola crates
  private ring: InstHandle;
  private disc: InstHandle;
  private beacon: InstHandle;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 11 };
  private crateMeshes: THREE.Mesh[] = [];
  private geos: THREE.BufferGeometry[] = [];
  private texes: THREE.Texture[] = [];
  private envMat: THREE.MeshStandardMaterial | null = null;
  private bandMat: THREE.MeshStandardMaterial | null = null;
  private bandT = 0;
  private lastBandLit = false;
  private nightT = -1;
  private angle = 0.8;
  private state: 'idle' | 'active' = 'idle';
  private idx = 0;
  private timeLeft = 0;
  private swayT = 0;
  private cooldown = 0;
  private rides = 0;
  private disposed = false;
  private _p = new THREE.Vector3();       // scratch: crate world pos
  private _seat = new THREE.Vector3();    // scratch: player glue position

  constructor(private game: Game) {
    (game as any).blimpRideHeist = this;
    this.group.name = 'blimp-ride-heist';
    this.station.name = 'blimp-ride-heist-station';
    this.station.visible = false;
    this.group.add(this.station);
    this.air.name = 'blimp-ride-heist-air';
    this.air.visible = false;
    this.air.rotation.order = 'YXZ';
    this.air.frustumCulled = false;
    this.buildStation();
    this.buildBlimp();
    game.gfx.scene.add(this.group);
    game.gfx.scene.add(this.air);
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.5, color: 0xffd23f, owner: this.group });
    this.disc = inst.add('disc', { x: CX, y: 0, z: CZ, scale: 1.6, color: 0xffd23f, owner: this.air, visible: false });
    this.beacon = inst.add('orb', { x: CX, y: ALT, z: CZ, scale: 0.7, color: 0xffcc33, owner: this.air });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 17px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.state === 'active') this.finish(false, 'Run over'); });
  }

  busy(): boolean { return this.state === 'active'; }

  debug() {
    return {
      active: this.state === 'active', visible: this.air.visible,
      cracked: this.idx, timeLeft: this.state === 'active' ? Math.ceil(this.timeLeft) : 0,
      sway: this.swaying(), bandLit: this.bandLit(), hoursOpen: this.hoursOpen(), rides: this.rides,
      x: +this.air.position.x.toFixed(1), z: +this.air.position.z.toFixed(1),
    };
  }

  private hoursOpen() { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }
  private swaying() { return this.state === 'active' && this.swayT < SWAY_LEN; }
  private bandLit() { return this.state === 'active' && this.bandT < BAND_LIT; }
  private wanted() { try { return (this.game.wanted?.level ?? 0) > 0; } catch { return false; } }
  private addHeat(h: number) { try { this.game.wanted?.addHeat?.(h); } catch { /* optional */ } }

  private makeText(text: string, w: number, h: number, bg: string, fg: string): THREE.Mesh {
    const cv = document.createElement('canvas'); cv.width = 512; cv.height = Math.max(32, Math.round(512 * h / w));
    const c = cv.getContext('2d')!;
    c.fillStyle = bg; c.fillRect(0, 0, cv.width, cv.height);
    c.fillStyle = fg; c.font = `700 ${Math.round(cv.height * 0.6)}px Rajdhani, Arial, sans-serif`;
    c.textAlign = 'center'; c.textBaseline = 'middle'; c.fillText(text, cv.width / 2, cv.height / 2 + 2);
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace;
    const mat = mats.basic({ map: tex, toneMapped: false, transparent: true });
    this.texes.push(tex);
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), mat);
    m.castShadow = false; m.userData.noBatch = true;
    return m;
  }

  private buildStation() {
    // At rest: only the BAYVIEW sign + 2.5 m ring on the pavement.
    props.add(this.group, 'sign', { x: CX, z: CZ, rotY: -Math.PI / 2, text: 'BAYVIEW', color: 0x24384e });
    const parts: THREE.BufferGeometry[] = [];
    const box = (w: number, h: number, d: number, x: number, y: number, z: number, color: number) => {
      parts.push(tint(new THREE.BoxGeometry(w, h, d).toNonIndexed().translate(x, y, z), color));
    };
    const leg = (x: number, z: number, tiltX: number, tiltZ: number) => {
      const g = new THREE.CylinderGeometry(0.09, 0.11, 12.5, 6); g.rotateX(tiltX); g.rotateZ(tiltZ); g.translate(x, 6.2, z);
      parts.push(tint(g.toNonIndexed(), 0x39434e));
    };
    // ONE slim lattice mast: four raked legs + cross braces, x 10..16, clear of street x=0.
    leg(CX - 2.2, CZ - 2.2, 0.09, -0.09); leg(CX + 2.2, CZ - 2.2, 0.09, 0.09);
    leg(CX - 2.2, CZ + 2.2, -0.09, -0.09); leg(CX + 2.2, CZ + 2.2, -0.09, 0.09);
    for (const y of [3.2, 6.2, 9.2]) {
      box(4.6, 0.12, 0.12, CX, y, CZ - 2.2 + (y * 0.028), 0x39434e);
      box(4.6, 0.12, 0.12, CX, y, CZ + 2.2 - (y * 0.028), 0x39434e);
      box(0.12, 0.12, 4.6, CX - 2.2 + (y * 0.028), y, CZ, 0x39434e);
      box(0.12, 0.12, 4.6, CX + 2.2 - (y * 0.028), y, CZ, 0x39434e);
    }
    box(0.35, 1.1, 0.35, CX, 0.55, CZ, 0x2b3a4a); // winch post at mast foot
    // Round ticket booth: cream cylinder, navy cone roof, glass band, door.
    const booth = new THREE.CylinderGeometry(1.35, 1.45, 2.3, 14); booth.translate(CX + 3.6, 1.15, CZ + 3.4); parts.push(tint(booth.toNonIndexed(), 0xf2ece0));
    const band = new THREE.CylinderGeometry(1.38, 1.38, 0.7, 14, 1, true); band.translate(CX + 3.6, 1.75, CZ + 3.4); parts.push(tint(band.toNonIndexed(), 0x24384e));
    const cone = new THREE.ConeGeometry(1.75, 1.1, 14); cone.translate(CX + 3.6, 2.85, CZ + 3.4); parts.push(tint(cone.toNonIndexed(), 0x24384e));
    box(0.7, 1.7, 0.08, CX + 2.28, 0.9, CZ + 3.4, 0x9a7b58);
    // Rope ladder from mast foot up to the winch platform.
    for (const dx of [-0.3, 0.3]) { const r = new THREE.CylinderGeometry(0.03, 0.03, 3.4, 5); r.translate(CX - 1.7 + dx, 2.0, CZ + 2.6); parts.push(tint(r.toNonIndexed(), 0x9a7b58)); }
    for (let i = 0; i < 5; i++) { const rung = new THREE.CylinderGeometry(0.03, 0.03, 0.62, 5); rung.rotateZ(Math.PI / 2); rung.translate(CX - 1.7, 0.7 + i * 0.65, CZ + 2.6); parts.push(tint(rung.toNonIndexed(), 0x9a7b58)); }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 }));
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.station.add(mesh);
    const sign = this.makeText('TICKETS', 1.9, 0.5, '#24384e', '#f2ece0');
    sign.position.set(CX + 3.6, 2.35, CZ + 4.92); this.station.add(sign);
    // Run only: Sunset Shore dressing, all east of the x=0 street (lanes end at x=9).
    props.add(this.station, 'stall', { x: 11.5, z: 443.5, rotY: -Math.PI / 2, text: 'BLIMP TICKETS', color: 0xff6a4a });
    props.add(this.station, 'lamp', { x: 11.5, z: 459.5 });
    props.add(this.station, 'desk', { x: 18.5, z: 458.5, rotY: -0.5, text: 'WINCH', color: 0x2f8f9f });
    props.add(this.station, 'barrels', { x: 19.5, z: 443.5, color: 0x2f8f9f });
    props.add(this.station, 'cones', { x: 11.2, z: 447.5, rotY: Math.PI / 2, color: 0xff6a4a });
  }

  private buildBlimp() {
    const parts: THREE.BufferGeometry[] = [];
    const profile: [number, number][] = [
      [-24, 0.3], [-22, 1.6], [-18, 3.6], [-13, 5.6], [-8, 6.8],
      [-3, 7.2], [3, 7.2], [8, 6.6], [13, 5.2], [18, 3.4], [22, 1.7], [24, 0.3],
    ];
    const lathe = new THREE.LatheGeometry(profile.map(([z, r]) => new THREE.Vector2(r, z)), 22).rotateX(Math.PI / 2).toNonIndexed();
    lathe.scale(1, 0.82, 1);
    this.envMat = mats.unique({ color: 0xf2ece0, roughness: 0.55, metalness: 0.1, emissive: 0xffc27a, emissiveIntensity: 0 });
    const env = new THREE.Mesh(lathe, this.envMat);
    env.castShadow = false; env.frustumCulled = false; env.userData.noBatch = true;
    this.air.add(env); this.geos.push(lathe);
    const band = new THREE.CylinderGeometry(7.15, 7.15, 1.5, 22).rotateX(Math.PI / 2); band.scale(1, 0.82, 1);
    this.bandMat = mats.unique({ color: 0xff6a4a, roughness: 0.5, emissive: 0xff4a2a, emissiveIntensity: 0 });
    const bandMesh = new THREE.Mesh(band, this.bandMat);
    bandMesh.castShadow = false; bandMesh.frustumCulled = false; bandMesh.userData.noBatch = true;
    this.air.add(bandMesh); this.geos.push(band);
    const word = this.makeText('BAYVIEW', 9, 1.1, '#00000000', '#24384e');
    word.position.set(7.35, 0, 0); word.rotation.y = Math.PI / 2;
    word.castShadow = false; word.frustumCulled = false; word.userData.noBatch = true;
    this.air.add(word);
    parts.push(tint(new THREE.BoxGeometry(3.4, 2.1, 6.4).toNonIndexed().translate(0, -8.1, 4), 0x2b3a4a)); // gondola
    parts.push(tint(new THREE.BoxGeometry(3.0, 1.0, 0.4).toNonIndexed().translate(0, -7.9, 7.3), 0x9fd8ff)); // glass nose
    parts.push(tint(new THREE.BoxGeometry(0.35, 5.2, 7.5).toNonIndexed().translate(0, 2.6, -20.5), 0xd9705a)); // fins
    parts.push(tint(new THREE.BoxGeometry(12.5, 0.35, 4.2).toNonIndexed().translate(0, 0.2, -20.8), 0xd9705a));
    parts.push(tint(new THREE.BoxGeometry(0.35, 4.2, 6.5).toNonIndexed().translate(0, -2.4, -20.5), 0xd9705a));
    parts.push(tint(new THREE.SphereGeometry(1.9, 12, 8).toNonIndexed().scale(1, 0.82, 1).translate(0, 0, 23.2), 0xd9705a));
    for (const sx of [-2.6, 2.6]) {
      parts.push(tint(new THREE.CylinderGeometry(0.18, 0.18, 2.4, 6).toNonIndexed().translate(sx, -6.7, 2.2), 0x39434e));
      parts.push(tint(new THREE.CylinderGeometry(0.18, 0.18, 2.4, 6).toNonIndexed().translate(sx, -6.7, 5.8), 0x39434e));
    }
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (!merged) return;
    this.geos.push(merged);
    const body = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 }));
    body.castShadow = false; body.frustumCulled = false;
    this.air.add(body);
    const crateGeo = tint(new THREE.BoxGeometry(1.5, 1.1, 1.5).toNonIndexed(), 0xd8a020);
    this.geos.push(crateGeo);
    const crateMat = mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.15 });
    for (const [x, y, z] of CRATES) {
      const m = new THREE.Mesh(crateGeo, crateMat);
      m.position.set(x, y, z); m.castShadow = false; m.visible = false;
      this.air.add(m);
      this.crateMeshes.push(m);
    }
  }

  /** Gondola-local offset -> world position on the circling blimp (no allocation). */
  private localToWorld(lx: number, ly: number, lz: number, out: THREE.Vector3): THREE.Vector3 {
    const yaw = -this.angle;
    const c = Math.cos(yaw), s = Math.sin(yaw);
    out.set(
      this.air.position.x + lx * c + lz * s,
      this.air.position.y + ly,
      this.air.position.z - lx * s + lz * c,
    );
    return out;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private board() {
    if (this.state === 'active' || this.cooldown > 0) return;
    if (!this.hoursOpen()) { this.game.hud.toast('BLIMP MOORING CLOSED', `Rides run ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    this.state = 'active'; this.idx = 0; this.timeLeft = DURATION; this.swayT = SWAY_LEN + 4; this.bandT = 0; this.lastBandLit = false;
    this.station.visible = true; this.air.visible = true;
    this.crateMeshes.forEach((m, i) => { m.visible = i === 0; });
    this.disc.setVisible(true);
    this.game.player.frozen = true;
    this.game.bus.emit('crime', { kind: 'blimp-ride-heist', heat: 60, position: this.game.player.position.clone() });
    this.addHeat(40);
    this.game.bus.emit('mission', { kind: 'start', id: 'blimp-ride-heist', text: 'Crack 4 gondola crates on the blimp ride' });
    this.game.hud.toast('ALL ABOARD', `4 crates in the gondola - hold each for ${HOLD_S} s, bank ${PAY.big} dollars`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
  }

  private crack() {
    if (this.state !== 'active' || this.idx >= CRATES.length) return;
    const wanted = this.wanted();
    const lit = this.bandLit();
    const pay = Math.round((wanted ? PAY.petty * 1.25 : PAY.petty) * (lit ? 2 : 1));
    const midSway = this.swaying();
    this.crateMeshes[this.idx].visible = false;
    this.idx++;
    if (midSway) this.timeLeft = Math.max(0, this.timeLeft - SWAY_COST);
    this.game.bus.emit('cash', { amount: pay, reason: 'blimp gondola crate' });
    this.game.bus.emit('crime', { kind: 'blimp-ride-heist', heat: 15, position: this.game.player.position.clone() });
    this.addHeat(10);
    this.game.hud.toast(`CRATE ${this.idx}/4 CRACKED`, (lit ? `Band Call x2! ` : '') + (midSway ? `Sway! -${SWAY_COST} s. ` : '') + (wanted ? `Wanted bonus - +${pay} dollars` : `+${pay} dollars`));
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/success_001.ogg', { volume: 0.5 }); } catch { /* optional */ }
    if (this.idx >= CRATES.length) this.finish(true);
    else this.crateMeshes[this.idx].visible = true;
  }

  private finish(ok: boolean, why = '') {
    if (this.state !== 'active') return;
    this.state = 'idle';
    this.station.visible = false; this.air.visible = false;
    this.game.player.frozen = false;
    this.crateMeshes.forEach((m) => { m.visible = false; });
    this.disc.setVisible(false);
    if (ok) {
      this.rides++;
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'blimp ride heist complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'blimp-ride-heist' });
      this.game.hud.toast('GONDOLA LOOT SECURED', `All 4 crates - bonus +${PAY.big} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'blimp-ride-heist' });
      this.game.hud.toast('BLIMP RIDE FAILED', why || 'Out of time');
    }
    // Winch back down to the mooring apron.
    try {
      const gy = this.game.city.heightAt(CX, CZ) + 0.2;
      this.game.player.teleport(new THREE.Vector3(CX, gy, CZ + 2));
    } catch { this.game.player.teleport(new THREE.Vector3(CX, 0.2, CZ + 2)); }
    this.cooldown = COOLDOWN;
    this.setHud('');
  }

  private updateRide(dt: number) {
    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false, 'Out of time - ride over'); return; }
    this.swayT += dt;
    if (this.swayT >= SWAY_PERIOD) this.swayT -= SWAY_PERIOD;
    this.bandT += dt;
    if (this.bandT >= BAND_PERIOD) this.bandT -= BAND_PERIOD;
    const lit = this.bandLit();
    if (this.bandMat) this.bandMat.emissiveIntensity = lit ? 1.4 + Math.sin(this.game.time * 6) * 0.5 : 0;
    if (lit !== this.lastBandLit) { this.lastBandLit = lit; this.disc.setColor(lit ? 0xff4a2a : 0xffd23f); }
    // Fly the blimp, sway the roll, glue the player to the next crate.
    this.angle += (SPEED * dt) / RADIUS;
    const sway = this.swaying();
    const amp = sway ? 0.16 : 0.035;
    const t = this.game.time;
    this.air.position.set(Math.cos(this.angle) * RADIUS + CX, ALT + Math.sin(t * 0.11) * 2, Math.sin(this.angle) * RADIUS + CZ);
    this.air.rotation.set(Math.sin(t * 0.07) * 0.012, -this.angle, Math.sin(t * 1.1) * amp + 0.04);
    const [lx, ly, lz] = CRATES[this.idx];
    this.localToWorld(lx, ly, lz, this._p);
    this._seat.set(this._p.x, this._p.y + 0.9, this._p.z);
    this.game.player.teleport(this._seat);
    this.game.player.facing = -this.angle + Math.PI / 2;
    this.beacon.set(this.air.position.x, this.air.position.y + 9, this.air.position.z);
    this.disc.set(this._p.x, this._p.y + 0.05, this._p.z, 2.4);
    this.blip.x = this._p.x; this.blip.z = this._p.z;
    this.game.frameBlips.push(this.blip);
    const wanted = this.wanted();
    this.setHud(`BLIMP CRATE ${this.idx + 1}/4 - ${Math.ceil(this.timeLeft)}s${lit ? ' - BAND LIT: double pay' : ' - band dark'}${sway ? ' - SWAY -10s' : ''}`);
    const inter = (this.game as any).interact;
    if (inter) inter.offer({
      id: 'blimp-ride-crate', x: this._p.x, y: this._p.y + 0.9, z: this._p.z, r: 6, priority: 9, hold: HOLD_S,
      label: `Hold to crack crate ${this.idx + 1}/4 - ${Math.round((wanted ? PAY.petty * 1.25 : PAY.petty) * (lit ? 2 : 1))} dollars${lit ? ' (BAND LIT x2)' : ''}${sway ? ' (sway!)' : ''}`,
      act: () => this.crack(),
    });
  }

  private updateIdle(dt: number) {
    // At rest only the BAYVIEW sign + ring show; station and airship are run only.
    this.station.visible = false; this.air.visible = false;
    // No crate is ready, so the band stays dark.
    if (this.bandMat && this.bandMat.emissiveIntensity !== 0) this.bandMat.emissiveIntensity = 0;
    this.angle += (SPEED * dt) / RADIUS;
    const t = this.game.time;
    this.air.position.set(Math.cos(this.angle) * RADIUS + CX, ALT + Math.sin(t * 0.11) * 2, Math.sin(this.angle) * RADIUS + CZ);
    this.air.rotation.set(Math.sin(t * 0.07) * 0.012, -this.angle, Math.sin(t * 0.3) * 0.04 + 0.04);
    this.beacon.set(this.air.position.x, this.air.position.y + 9, this.air.position.z);
    const p = this.game.player.position;
    const open = this.hoursOpen();
    this.setHud(open
      ? (this.cooldown > 0 ? `BLIMP RIDE - winching (${Math.ceil(this.cooldown)}s)` : `BLIMP RIDE - board the gondola, crack 4 crates, bank ${PAY.big} dollars`)
      : `BLIMP RIDES ${OPEN_H}:00-${CLOSE_H}:00`);
    const inter = (this.game as any).interact;
    if (inter && !this.game.player.vehicle && Math.hypot(p.x - CX, p.z - CZ) < BOARD_R) {
      inter.offer({
        id: 'blimp-ride-board', x: CX, y: 1, z: CZ, r: BOARD_R, priority: 6,
        label: open
          ? (this.cooldown > 0 ? `Blimp winching - ${Math.ceil(this.cooldown)}s` : `Board the blimp - 4 crates, ${PAY.big} dollars`)
          : `Blimp rides ${OPEN_H}:00-${CLOSE_H}:00`,
        act: () => this.board(),
      });
    }
  }

  update(dt: number) {
    if (this.disposed || dt <= 0) return;
    if (this.cooldown > 0) this.cooldown -= dt;
    this.nightT -= dt;
    if (this.nightT <= 0) { // at most 1 Hz: envelope glows warm from inside at night
      this.nightT = 1;
      if (this.envMat) { const h = this.game.gfx.timeOfDay; this.envMat.emissiveIntensity = (h < 6 || h >= 20) ? 0.32 : 0; }
    }
    if (this.game.dead) {
      if (this.state === 'active') this.finish(false, 'Run over');
      this.setHud('');
      return;
    }
    const cam = this.game.gfx.camera.position;
    const camFar = Math.hypot(cam.x - CX, cam.z - CZ) > FAR;
    if (this.state === 'active') {
      // busy(): phones / stream keep this loaded for the whole ride.
      this.group.visible = true; this.station.visible = true; this.air.visible = true;
      this.updateRide(dt);
      return;
    }
    if (camFar) { this.group.visible = false; this.station.visible = false; this.air.visible = false; this.setHud(''); return; }
    this.group.visible = true; this.station.visible = false; this.air.visible = false;
    this.updateIdle(dt);
  }

  dispose() {
    this.disposed = true;
    if (this.state === 'active') {
      this.state = 'idle';
      this.game.player.frozen = false;
      try { this.game.player.teleport(new THREE.Vector3(CX, 0.2, CZ + 2)); } catch { /* gone */ }
    }
    this.game.gfx.scene.remove(this.group);
    this.game.gfx.scene.remove(this.air);
    for (const g of this.geos) g.dispose();
    for (const t of this.texes) t.dispose();
    this.envMat?.dispose(); this.envMat = null;
    this.bandMat?.dispose(); this.bandMat = null;
    this.ring.remove(); this.disc.remove(); this.beacon.remove();
    this.hud?.remove();
    delete (this.game as any).blimpRideHeist;
  }
}
