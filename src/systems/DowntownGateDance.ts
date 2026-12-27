/**
 * S3364 / S3876 - Dance crew on the west pavement of street z = 0 (x -260, z -12).
 * The beat is the gate: the crew only hits a move on a downbeat, and a
 * player hold only pays when it lands on one too. A set runs 60-90 s,
 * auto-starts every 5 real minutes, and pays PAY.petty per landed beat;
 * 6 beats also pay PAY.job. A missed beat locks the player out for 10 s.
 * At rest only a GATE sign and one ring of at most 3 m show; dancers,
 * crowd, gate frames, stacks and lamp appear only while a set is live.
 * All props sit on the pavement (z <= -14), never in the road lanes.
 * Standing parts are one vertex-colour mesh; glow is one mesh. Chalk
 * rings are one SharedInst batch.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { crowd, type Crowd } from '../render/PeopleKit';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

const CX = -260, CZ = -12;
const BEAT = 2;
const HIT_WINDOW = 0.9;
const HOLD_S = 1;
const NEAR = 300;
const ACCENT = 0xff3b8d;
const GREY = 0xcfd4dc;
const _m = new THREE.Matrix4();
const _p = new THREE.Vector3();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3();
const _c = new THREE.Color();

function tint(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const c = new THREE.Color(hex);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class DowntownGateDance implements System {
  static anchor = { x: CX, z: CZ, r: 40 };
  private group = new THREE.Group();
  private liveGroup = new THREE.Group();
  private rings: InstBatch;
  private dancers: CharacterModel[] = [];
  private folk: Crowd;
  private geos: THREE.BufferGeometry[] = [];
  private staticMat = mats.std({ vertexColors: true, roughness: 0.55, metalness: 0.35 });
  private glowMat = mats.uniqueBasic({ color: ACCENT });
  private groupShown = true;
  private liveShown = false;
  private dancersShown = false;
  private ringLive = false;
  private sideRingsShown = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip = { x: CX, z: CZ, color: '#ff3b8d', size: 9 };
  private live = false;
  private setStart = 0;
  private setDur = 75;
  private nextSetAt = 0;
  private beats = 0;
  private lastBeat = -1;
  private attemptReadyAt = 0;
  private hzAcc = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).downtownGateDance = this;
    this.group.name = 'downtown-gate-dance';
    this.liveGroup.name = 'downtown-gate-dance-live';
    this.liveGroup.visible = false;
    this.group.add(this.liveGroup);
    this.buildStatic();
    this.buildGlowAndSign();
    // At rest: only the GATE neon (below) and one ring of at most 3 m.
    props.add(this.group, 'neon', { x: CX, y: 4.6, z: CZ - 4.6, text: 'GATE', color: ACCENT, rotY: Math.PI / 2 });
    this.rings = inst.batch('ring', 3, { owner: this.group, color: GREY });
    this.placeRing(0, CX, CZ, 3.0, GREY);
    this.placeRing(1, CX - 2.4, CZ - 1.4, 1.15, GREY);
    this.placeRing(2, CX + 2.4, CZ - 1.4, 1.15, GREY);
    this.setSideRings(false);
    this.buildDancers();
    this.folk = crowd('casual', 6, { owner: this.liveGroup, act: 'cheer', still: () => true });
    for (let i = 0; i < 6; i++) this.folk.setVisible(i, false);
    game.gfx.scene.add(this.group);
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffb8d9;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD-less: dancing still works */ }
    this.nextSetAt = game.time + 300; // first set after 5 min: at rest only sign + ring
  }

  private setGroup(v: boolean) { if (this.groupShown === v) return; this.groupShown = v; this.group.visible = v; }
  private setLive(v: boolean) { if (this.liveShown === v) return; this.liveShown = v; this.liveGroup.visible = v; }
  private setDancers(v: boolean) {
    if (this.dancersShown === v) return;
    this.dancersShown = v;
    for (const d of this.dancers) d.object.visible = v;
  }
  private setRingColor(hex: number) {
    const live = hex === ACCENT;
    if (this.ringLive === live) return;
    this.ringLive = live;
    for (let i = 0; i < 3; i++) this.rings.setColorAt(i, _c.set(hex));
  }
  private setSideRings(v: boolean) {
    if (this.sideRingsShown === v) return;
    this.sideRingsShown = v;
    this.rings.handles[1]?.setVisible(v);
    this.rings.handles[2]?.setVisible(v);
  }

  private addPart(parts: THREE.BufferGeometry[], geo: THREE.BufferGeometry, x: number, y: number, z: number, hex: number, rz = 0) {
    const t = geo.toNonIndexed();
    if (rz) t.rotateZ(rz);
    t.translate(x, y, z);
    parts.push(tint(t, hex));
  }

  private merged(parts: THREE.BufferGeometry[], mat: THREE.Material): THREE.Mesh | null {
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (!geo) return null;
    this.geos.push(geo);
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = false; mesh.receiveShadow = true;
    mesh.matrixAutoUpdate = false; mesh.updateMatrix();
    this.liveGroup.add(mesh);
    return mesh;
  }

  private buildStatic() {
    const p: THREE.BufferGeometry[] = [];
    const gz = CZ - 4.6; // gate / speaker line, well behind the kerb
    // Gate frames: two posts, crossbars, diagonal braces, feet.
    for (const px of [CX - 6.5, CX + 6.5]) {
      this.addPart(p, new THREE.BoxGeometry(0.28, 4.4, 0.28), px, 2.2, gz, 0x39404d);
      this.addPart(p, new THREE.BoxGeometry(1.1, 0.16, 0.9), px, 0.08, gz, 0x17191f);
      this.addPart(p, new THREE.BoxGeometry(0.5, 0.5, 0.5), px, 4.5, gz, ACCENT);
    }
    this.addPart(p, new THREE.BoxGeometry(13.3, 0.28, 0.28), CX, 4.2, gz, 0x4a545f);
    this.addPart(p, new THREE.BoxGeometry(13.3, 0.18, 0.18), CX, 2.9, gz, 0x39404d);
    this.addPart(p, new THREE.BoxGeometry(6.4, 0.16, 0.16), CX - 3.3, 3.55, gz, 0x4a545f, 0.62);
    this.addPart(p, new THREE.BoxGeometry(6.4, 0.16, 0.16), CX + 3.3, 3.55, gz, 0x4a545f, -0.62);
    // Lamp post.
    this.addPart(p, new THREE.CylinderGeometry(0.09, 0.12, 3.8, 10), CX - 4.5, 1.9, CZ - 2, 0x2e333d);
    this.addPart(p, new THREE.BoxGeometry(1.4, 0.1, 0.1), CX - 3.9, 3.75, CZ - 2, 0x2e333d);
    // Counter in place of a stall: top, front and legs.
    this.addPart(p, new THREE.BoxGeometry(2.6, 0.12, 1.1), CX - 5, 1.05, CZ - 3.5, 0x8a5a3a);
    this.addPart(p, new THREE.BoxGeometry(2.4, 0.95, 0.9), CX - 5, 0.5, CZ - 3.5, 0x6b4a2e);
    this.addPart(p, new THREE.BoxGeometry(2.4, 0.1, 0.1), CX - 5, 1.22, CZ - 3.5, ACCENT);
    // Speaker stacks.
    this.addPart(p, new THREE.BoxGeometry(1.15, 1.5, 0.85), CX + 4, 0.75, gz, 0x23262e);
    this.addPart(p, new THREE.BoxGeometry(1.15, 1.5, 0.85), CX + 4, 2.25, gz, 0x2e333d);
    this.addPart(p, new THREE.BoxGeometry(1.35, 0.14, 1.05), CX + 4, 0.07, gz, 0x17191f);
    this.addPart(p, new THREE.BoxGeometry(1.3, 0.1, 0.95), CX + 4, 1.52, gz, 0x17191f);
    this.addPart(p, new THREE.BoxGeometry(0.9, 1.1, 0.06), CX + 3.9, 0.75, gz, 0x3a4150);
    this.addPart(p, new THREE.BoxGeometry(0.9, 1.1, 0.06), CX + 3.9, 2.25, gz, 0x3a4150);
    const disc = (y: number, r: number, hex: number) => {
      const c = new THREE.CylinderGeometry(r, r, 0.08, 18);
      c.rotateZ(Math.PI / 2);
      this.addPart(p, c, CX + 3.84, y, gz, hex);
    };
    disc(0.9, 0.34, 0x0d0f14); disc(2.35, 0.22, 0x0d0f14); disc(2.85, 0.14, ACCENT);
    this.merged(p, this.staticMat);
  }

  private buildGlowAndSign() {
    const g: THREE.BufferGeometry[] = [];
    const bulb = new THREE.SphereGeometry(0.22, 12, 10).toNonIndexed(); bulb.translate(CX - 3.2, 3.85, CZ - 2);
    g.push(bulb);
    const beacon = new THREE.BoxGeometry(0.22, 0.22, 0.22).toNonIndexed(); beacon.translate(CX + 4, 4.15, CZ - 4.6);
    g.push(beacon);
    const geo = mergeGeometries(g, false);
    g.forEach((x) => x.dispose());
    if (geo) {
      this.geos.push(geo);
      const mesh = new THREE.Mesh(geo, this.glowMat);
      mesh.castShadow = false; mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.liveGroup.add(mesh);
    }
  }

  private placeRing(i: number, x: number, z: number, scale: number, hex: number) {
    _m.compose(_p.set(x, 0.05, z), _q.identity(), _s.set(scale, scale, scale));
    this.rings.setMatrixAt(i, _m);
    this.rings.setColorAt(i, _c.set(hex));
  }

  private buildDancers() {
    for (let i = 0; i < 4; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      try { m.applyLook(randomLook('casual', i % 2 === 1, () => 0.47 + i * 0.17)); } catch { /* queued until ready */ }
      const a = Math.PI / 4 + i * (Math.PI / 2);
      m.object.position.set(CX + Math.sin(a) * 2.1, 0, CZ + Math.cos(a) * 2.1);
      m.object.rotation.y = Math.atan2(-Math.sin(a), -Math.cos(a));
      m.object.visible = false;
      this.group.add(m.object);
      this.dancers.push(m);
    }
  }

  start() { if (!this.live && !this.disposed) this.beginSet(); }
  stop() { if (this.live) this.endSet(); }
  cancel() { this.stop(); }
  abort() { this.stop(); }
  busy() { return this.live; }

  private beginSet() {
    this.live = true;
    this.setStart = this.game.time;
    this.setDur = 60 + Math.random() * 30;
    this.beats = 0;
    this.lastBeat = -1;
    this.attemptReadyAt = 0;
    this.setLive(true);
    this.setSideRings(true);
    this.setDancers(true);
    const spots: [number, number][] = [[-4.4, -1.2], [-3.2, 1.6], [-1.2, -3.2], [1.2, -3.2], [3.2, 1.6], [4.4, -1.2]];
    for (let i = 0; i < 6; i++) {
      const dx = spots[i][0], dz = spots[i][1];
      this.folk.setAt(i, CX + dx, 0, CZ + dz, Math.atan2(-dx, -dz));
      this.folk.setVisible(i, true);
      this.folk.act(i, 'cheer');
    }
    this.setRingColor(ACCENT);
    this.game.hud.toast('DANCE SET', 'The gate crew is on the pavement - join on a downbeat');
  }

  private endSet() {
    this.live = false;
    this.nextSetAt = this.game.time + 300;
    this.setLive(false);
    this.setSideRings(false);
    this.placeRing(0, CX, CZ, 3.0, GREY);
    this.setDancers(false);
    for (const d of this.dancers) { try { d.dance(0); } catch { /* recycled */ } }
    for (let i = 0; i < 6; i++) this.folk.setVisible(i, false);
    this.setRingColor(GREY);
    this.glowMat.color.setHex(ACCENT);
    this.setHud('');
  }

  private onBeat(elapsed: number): boolean {
    const phase = ((elapsed % BEAT) + BEAT) % BEAT;
    return phase < HIT_WINDOW;
  }

  private attempt() {
    if (!this.live || this.disposed) return;
    if (this.game.time < this.attemptReadyAt) return;
    const elapsed = this.game.time - this.setStart;
    if (this.onBeat(elapsed)) {
      this.beats++;
      this.attemptReadyAt = this.game.time + BEAT;
      this.game.bus.emit('cash', { amount: PAY.petty, reason: 'downtown gate dance beat' });
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5 });
      if (this.beats >= 6) {
        this.beats = 0;
        this.game.bus.emit('cash', { amount: PAY.job, reason: 'downtown gate dance six beats' });
        this.game.hud.toast('SIX BEATS', `+${PAY.job} dollars bonus`);
      } else {
        this.game.hud.toast('ON THE BEAT', `${this.beats}/6 beats - +${PAY.petty} dollars`);
      }
    } else {
      this.attemptReadyAt = this.game.time + 10;
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_004.ogg', { volume: 0.5 });
      this.game.hud.toast('OFF BEAT', 'Missed it - 10 seconds off the floor');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    if ((cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR) {
      const p = this.game.player.position;
      const ride = this.game.player.vehicle?.position ?? (this.game as any).flying?.position ?? p;
      const nearRide = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 3600 || (ride.x - CX) ** 2 + (ride.z - CZ) ** 2 < 3600;
      this.setGroup(nearRide);
      if (this.live && this.game.time - this.setStart >= this.setDur) this.endSet();
      return;
    }
    this.setGroup(true);
    if (!this.live && this.game.time >= this.nextSetAt) this.beginSet();
    if (this.live && this.game.time - this.setStart >= this.setDur) { this.endSet(); return; }
    if (!this.live) { this.setHud(''); return; }
    const elapsed = this.game.time - this.setStart;
    const beatIdx = Math.floor(elapsed / BEAT);
    if (beatIdx !== this.lastBeat) {
      this.lastBeat = beatIdx;
      for (let i = 0; i < this.dancers.length; i++) {
        try { this.dancers[i].dance(((beatIdx + i) % 4) + 1, 120); } catch { /* loading */ }
      }
      this.placeRing(0, CX, CZ, 3.0, ACCENT);
      this.glowMat.color.setHex(beatIdx % 2 === 0 ? ACCENT : 0x35e0ff);
    }
    for (const d of this.dancers) d.update(dt);
    const phase = (elapsed % BEAT) / BEAT;
    for (let i = 0; i < 6; i++) this.folk.beat(i, phase);
    this.game.frameBlips.push(this.blip);
    this.hzAcc += dt;
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 625;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      const wait = Math.max(0, BEAT - (elapsed % BEAT));
      if (nearPlayer && !this.game.player.vehicle && !this.game.dead) {
        if (this.game.time < this.attemptReadyAt) {
          this.setHud(`OFF THE FLOOR - ${Math.ceil(this.attemptReadyAt - this.game.time)}s left`);
        } else {
          this.setHud(`DANCE CREW - downbeat in ${wait.toFixed(0)}s - ${this.beats}/6 beats`);
        }
      } else this.setHud('');
    }
    if (!nearPlayer || this.game.player.vehicle || this.game.dead || this.game.time < this.attemptReadyAt) return;
    const inter = (this.game as any).interact;
    if (!inter || typeof inter.offer !== 'function') return;
    inter.offer({
      id: 'downtown-gate-dance', x: CX, y: 1, z: CZ, r: 6, priority: 4, hold: HOLD_S,
      label: `Hold on the beat - ${this.beats}/6, +${PAY.petty} dollars`,
      act: () => this.attempt(),
    });
  }

  debug() {
    return {
      active: this.live,
      visible: this.groupShown,
      beats: this.beats,
      setLeft: this.live ? Math.max(0, Math.round(this.setDur - (this.game.time - this.setStart))) : 0,
      nextIn: this.live ? 0 : Math.max(0, Math.round(this.nextSetAt - this.game.time)),
      dancers: this.dancers.length,
    };
  }

  dispose() {
    this.disposed = true;
    if (this.live) { this.live = false; for (const d of this.dancers) { try { d.dance(0); } catch { /* gone */ } } }
    this.folk.dispose();
    this.rings.dispose();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.glowMat.dispose();
    this.hud?.remove();
    delete (this.game as any).downtownGateDance;
  }
}
