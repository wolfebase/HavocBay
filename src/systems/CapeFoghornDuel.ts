/**
 * Cape Foghorn Duel - sound cones, not sight lines.
 * Headland stall at (1300, 780), 12 m off the Cape Track (road x = 1312),
 * 18:00-23:00, on foot. You and a rival foghorn player blow cones of sound:
 * angle your horn so your cone crosses the rival's cone (or covers the rival)
 * and you silence them - 3 silences in 3 minutes pays PAY.gig. A rival
 * blast that reaches you, or a head-on crossing that swamps you, costs 10 s.
 * The fun is hearing, not seeing: cones sweep around the rocks, so face the
 * rock, not the rival. 2 cones, 1 rival ped, 1 blip, cone check 10 Hz.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1290, CZ = 780;
const STALL_X = 1300, STALL_Z = 780; // 12 m west of the Cape Track
const RIVAL_X = 1284, RIVAL_Z = 772;
const NEAR = 300;
const RUN_TIME = 180;
const CONE_LEN = 28, HALF = 0.42; // ~24 degrees either side of the horn axis
const BLAST_TIME = 2.2;

const _v = new THREE.Vector3();
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function angDiff(a: number, b: number): number {
  return Math.atan2(Math.sin(a - b), Math.cos(a - b));
}
function inCone(px: number, pz: number, ox: number, oz: number, yaw: number, len: number): boolean {
  const dx = px - ox, dz = pz - oz;
  if (dx * dx + dz * dz > len * len) return false;
  return Math.abs(angDiff(Math.atan2(dx, dz), yaw)) < HALF;
}
function coneCrosses(ax: number, az: number, ayaw: number, bx: number, bz: number, byaw: number): boolean {
  // Any sample along one cone axis inside the other cone => the cones cross.
  for (let s = 4; s <= CONE_LEN; s += 4) {
    if (inCone(ax + Math.sin(ayaw) * s, az + Math.cos(ayaw) * s, bx, bz, byaw, CONE_LEN)) return true;
    if (inCone(bx + Math.sin(byaw) * s, bz + Math.cos(byaw) * s, ax, az, ayaw, CONE_LEN)) return true;
  }
  return false;
}

export class CapeFoghornDuel implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private base = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private myMats: THREE.Material[] = [];
  private rival: CharacterModel | null = null;
  private rivalReady = false;
  private ring: InstHandle | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';

  private active = false;
  private timeLeft = 0;
  private silences = 0;
  private wins = 0;
  private pBlastT = 0; private pYaw = 0; private pX = STALL_X; private pZ = STALL_Z; private pY = 0;
  private coolT = 0;
  private rBlastT = 0; private rCycleT = 1.5; private rHitFlag = false;
  private rx = RIVAL_X; private rz = RIVAL_Z; private rYaw = Math.PI;
  private checkT = 0;
  private pConeMat = mats.uniqueBasic({ color: 0x35e0ff, transparent: true, opacity: 0.22, depthWrite: false });
  private rConeMat = mats.uniqueBasic({ color: 0xff5a2a, transparent: true, opacity: 0.22, depthWrite: false });
  private pCone: THREE.Mesh;
  private rCone: THREE.Mesh;

  constructor(private game: Game) {
    (game as any).capeFoghornDuel = this;
    void this.game.player?.position; void (this.game as any).pedestrians?.peds; void this.game.hud?.toast;
    try { const y = game.city.heightAt(CX, CZ); if (Number.isFinite(y)) this.base = y; } catch { /* flat fallback */ }
    this.group.name = 'cape-foghorn-duel';
    game.gfx.scene.add(this.group);
    this.myMats.push(this.pConeMat, this.rConeMat);
    const pGeo = new THREE.CircleGeometry(CONE_LEN, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    const rGeo = new THREE.CircleGeometry(CONE_LEN, 16, -Math.PI / 2 - HALF, HALF * 2).rotateX(-Math.PI / 2);
    this.myGeos.push(pGeo, rGeo);
    this.pCone = new THREE.Mesh(pGeo, this.pConeMat); this.pCone.visible = false; this.pCone.renderOrder = 2;
    this.rCone = new THREE.Mesh(rGeo, this.rConeMat); this.rCone.visible = false; this.rCone.renderOrder = 2;
    this.group.add(this.pCone, this.rCone);
    this.buildSet();
    this.buildRival();
    this.ring = inst.add('ring', { x: STALL_X, y: this.base + 0.08, z: STALL_Z, scale: 3, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#9beaff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-foghorn-duel') ?? '{}').wins) || 0; } catch { /* first run */ }
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat */ }
    return this.base;
  }

  private buildSet() {
    const tint = (geo: THREE.BufferGeometry, color: number) => {
      const c = new THREE.Color(color);
      const n = geo.attributes.position.count;
      const arr = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
      return geo;
    };
    const parts: THREE.BufferGeometry[] = [];
    // Headland pad under the stall, kept west of the Cape Track lanes.
    const pad = new THREE.BoxGeometry(22, 1, 20); pad.translate(1292, this.base - 0.5, CZ);
    parts.push(tint(pad, 0x6d7a6a));
    // Rocks between the stall and the rival post: the cones bend around them.
    const rockSpots: [number, number, number][] = [
      [1292, 776, 2.1], [1289, 784, 1.6], [1296, 788, 1.9], [1286, 778, 1.4], [1294, 770, 1.2],
    ];
    for (let i = 0; i < rockSpots.length; i++) {
      const [x, z, r] = rockSpots[i];
      const g = new THREE.DodecahedronGeometry(r, 0);
      g.rotateY(i * 1.3); g.translate(x, this.ground(x, z) + r * 0.45, z);
      parts.push(tint(g, i % 2 ? 0x8a8478 : 0x767065));
    }
    // A low headland wall behind the rival post.
    const wall = new THREE.BoxGeometry(10, 2.2, 1.2); wall.translate(RIVAL_X, this.base + 1.1, RIVAL_Z - 5);
    parts.push(tint(wall, 0x5f6b5c));
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    parts.forEach((p) => p.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const mesh = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 1 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Foghorn speaker: pipe, bell and base on the stall front.
    const hornParts: THREE.BufferGeometry[] = [];
    const pipe = new THREE.CylinderGeometry(0.16, 0.16, 1.4, 10); pipe.rotateZ(Math.PI / 2); pipe.translate(STALL_X - 2.6, this.base + 1.5, STALL_Z + 2.2);
    const bell = new THREE.CylinderGeometry(0.55, 0.2, 0.7, 12); bell.rotateZ(Math.PI / 2); bell.translate(STALL_X - 3.4, this.base + 1.5, STALL_Z + 2.2);
    const post = new THREE.BoxGeometry(0.3, 1.5, 0.3); post.translate(STALL_X - 2.6, this.base + 0.75, STALL_Z + 2.2);
    hornParts.push(pipe, bell, post);
    const hornGeo = mergeGeometries(hornParts.map((p) => p.toNonIndexed()), false);
    hornParts.forEach((p) => p.dispose());
    if (hornGeo) {
      this.myGeos.push(hornGeo);
      const horn = new THREE.Mesh(hornGeo, mats.std({ color: 0xd8b13a, roughness: 0.35, metalness: 0.8 }));
      horn.castShadow = false;
      this.group.add(horn);
    }
    props.add(this.group, 'stall', { x: STALL_X, y: this.base, z: STALL_Z, rotY: -Math.PI / 2, text: 'FOGHORN', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X - 4, y: this.base, z: STALL_Z + 4 });
    props.add(this.group, 'lamp', { x: STALL_X + 4, y: this.base, z: STALL_Z - 4 });
    props.add(this.group, 'neon', { x: STALL_X - 1, y: this.base + 4.2, z: STALL_Z + 2.4, rotY: -Math.PI / 2, text: 'HORN', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X - 5, y: this.base, z: STALL_Z - 3, rotY: 0.25, color: 0x3aa8c8 });
    props.add(this.group, 'barrels', { x: STALL_X + 5, y: this.base, z: STALL_Z + 3, color: 0x2a7a9a });
    props.add(this.group, 'bench', { x: STALL_X - 3, y: this.base, z: STALL_Z - 5, rotY: 0.3 });
  }

  private buildRival() {
    try {
      const m = new CharacterModel(MODELS[Object.keys(MODELS)[1] ? 'woman' : 'man'] ?? MODELS[Object.keys(MODELS)[0]]);
      m.applyLook(randomLook('beach', true, () => 0.42));
      m.object.position.set(this.rx, this.ground(this.rx, this.rz), this.rz);
      m.object.rotation.y = this.rYaw;
      m.whenReady.then(() => { this.rivalReady = true; m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.rival = m;
    } catch { this.rival = null; /* rival post prop stays: duel runs vs the fixed post */ }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 18 && h < 23; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private sound() {
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.7, position: _v.set(this.pX, this.pY + 1, this.pZ) }); } catch { /* optional */ }
  }

  start() { this.startDuel(true); }
  stop() { if (this.active) this.endDuel(false, 'Duel called off'); }

  private startDuel(force = false) {
    if (this.active || (!force && !this.open())) return;
    this.active = true; this.timeLeft = RUN_TIME; this.silences = 0;
    this.pBlastT = 0; this.coolT = 0; this.rBlastT = 0; this.rCycleT = 1.2; this.rHitFlag = false; this.checkT = 0;
    this.rx = RIVAL_X; this.rz = RIVAL_Z;
    this.game.bus.emit('mission', { kind: 'start', id: 'cape-foghorn-duel', text: 'Silence the rival 3 times - cross their cone' });
    this.game.hud.toast('FOGHORN DUEL', `Silence the rival 3 times in 3 minutes - ${PAY.gig} dollars`);
  }

  private endDuel(won: boolean, msg: string) {
    this.active = false; this.pBlastT = 0; this.rBlastT = 0;
    this.pCone.visible = false; this.rCone.visible = false;
    if (won) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'cape-foghorn-duel' });
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'cape foghorn duel' });
      this.game.hud.toast('RIVAL SILENCED', `3 cones crossed - +${PAY.gig} dollars`);
      try { this.wins++; localStorage.setItem('havocbay-foghorn-duel', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'cape-foghorn-duel' });
      this.game.hud.toast('DUEL LOST', msg);
    }
  }

  private playerBlast() {
    if (!this.active || this.pBlastT > 0 || this.coolT > 0) return;
    const p = this.game.player.position;
    this.pBlastT = BLAST_TIME; this.pYaw = this.game.player.facing;
    this.pX = p.x; this.pZ = p.z; this.pY = this.ground(p.x, p.z);
    this.sound();
    try { (this.game as any).pedestrians?.scare?.(_v.set(p.x, p.y + 1, p.z), 20); } catch { /* peds optional */ }
  }

  private silenceRival() {
    this.silences++;
    this.pBlastT = 0; this.rBlastT = 0; this.coolT = 0.8;
    this.rCycleT = 2.2 + Math.random() * 1.5;
    if (this.ring) this.ring.setColor(this.silences >= 3 ? 0x3cdc5a : 0xffd23f);
    this.game.hud.toast(`RIVAL SILENCED ${this.silences}/3`, this.silences >= 3 ? 'The headland goes quiet - you win' : 'Their cone collapsed - blow again');
    this.sound();
    if (this.silences >= 3) this.endDuel(true, '');
  }

  private rivalHitPlayer() {
    this.timeLeft = Math.max(0, this.timeLeft - 10);
    this.rHitFlag = true;
    this.game.hud.toast('OVERRUN', 'A rival blast reached you - -10 s');
  }

  private coneCheck() {
    const p = this.game.player.position;
    // Rival blast alone reaches the player: penalty, once per blast.
    if (this.rBlastT > 0 && this.pBlastT <= 0 && !this.rHitFlag && inCone(p.x, p.z, this.rx, this.rz, this.rYaw, CONE_LEN)) {
      this.rivalHitPlayer(); return;
    }
    if (this.pBlastT <= 0 || this.rBlastT <= 0) return;
    const hitRival = inCone(this.rx, this.rz, this.pX, this.pZ, this.pYaw, CONE_LEN);
    const hitPlayer = inCone(p.x, p.z, this.rx, this.rz, this.rYaw, CONE_LEN);
    if (hitRival || coneCrosses(this.pX, this.pZ, this.pYaw, this.rx, this.rz, this.rYaw)) {
      if (hitPlayer && !hitRival) { // head-on swamp: your cone never lands
        this.timeLeft = Math.max(0, this.timeLeft - 10);
        this.pBlastT = 0; this.coolT = 0.8;
        this.game.hud.toast('SWAMPED', 'Your cone was crossed head-on - -10 s');
      } else this.silenceRival();
    }
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player;
    const onFoot = !this.game.dead && !p.vehicle;
    const nearHeadland = Math.hypot(p.position.x - CX, p.position.z - CZ) < 120;
    const atStall = onFoot && Math.hypot(p.position.x - STALL_X, p.position.z - STALL_Z) < 5.5;

    if (!this.active) {
      if (atStall && this.open()) {
        (this.game as any).interact?.offer({
          id: 'foghorn-start', x: STALL_X, y: this.base + 1, z: STALL_Z, r: 5, priority: 4,
          label: `Challenge the rival - 3 silences, ${PAY.gig} dollars`,
          act: () => this.startDuel(),
        });
        this.blip.x = STALL_X; this.blip.z = STALL_Z; this.blip.color = '#35e0ff';
        this.game.frameBlips.push(this.blip);
        this.setHud(`FOGHORN DUEL - silence 3x, ${PAY.gig} dollars - wins: ${this.wins}`);
      } else if (!this.open()) {
        if (nearHeadland) this.setHud('FOGHORN DUEL runs 18:00-23:00');
        else this.setHud('');
      } else this.setHud('');
      // Idle rival: slow sweep so the cones are visible on camera at the Show hour.
      this.rYaw += d * 0.25;
      this.rCone.visible = true;
      this.rCone.position.set(this.rx, this.ground(this.rx, this.rz) + 0.12, this.rz);
      this.rCone.rotation.y = this.rYaw;
      this.rConeMat.opacity = 0.14 + Math.sin(this.game.time * 1.4) * 0.05;
      return;
    }

    this.timeLeft -= d;
    if (this.timeLeft <= 0) { this.endDuel(false, 'The tide clock ran out'); return; }
    if (this.coolT > 0) this.coolT -= d;
    if (this.pBlastT > 0) this.pBlastT -= d;
    if (this.pBlastT <= 0) this.pCone.visible = false;
    else {
      this.pCone.visible = true;
      this.pCone.position.set(this.pX, this.pY + 0.12, this.pZ);
      this.pCone.rotation.y = this.pYaw;
      this.pConeMat.opacity = 0.3;
    }
    // Rival cycle: sweep, then blast toward the player (offset, so rocks matter).
    if (this.rBlastT > 0) {
      this.rBlastT -= d;
      if (this.rBlastT <= 0) { this.rHitFlag = false; this.rCycleT = 1.5 + Math.random() * 2; this.rCone.visible = false; }
      else {
        const want = Math.atan2(p.position.x - this.rx, p.position.z - this.rz) + Math.sin(this.game.time * 0.7) * 0.45;
        this.rYaw += angDiff(want, this.rYaw) * Math.min(1, d * 1.2);
        this.rCone.visible = true;
        this.rCone.position.set(this.rx, this.ground(this.rx, this.rz) + 0.12, this.rz);
        this.rCone.rotation.y = this.rYaw;
        this.rConeMat.opacity = 0.34;
      }
    } else {
      this.rYaw += d * 0.4;
      this.rCycleT -= d;
      if (this.rCycleT <= 0 && nearHeadland) {
        this.rBlastT = BLAST_TIME;
        this.rYaw = Math.atan2(p.position.x - this.rx, p.position.z - this.rz) + 0.4;
      }
    }
    // Rival paces a short arc by the post.
    this.rx = RIVAL_X + Math.sin(this.game.time * 0.3) * 2.5;
    this.rz = RIVAL_Z + Math.cos(this.game.time * 0.23) * 1.5;
    if (this.rival) {
      this.rival.object.position.set(this.rx, this.ground(this.rx, this.rz), this.rz);
      this.rival.object.rotation.y = this.rYaw;
      if (this.rivalReady && Math.hypot(cam.x - this.rx, cam.z - this.rz) < 120) { this.rival.locomote(0.8); this.rival.update(d); }
    }
    // Cone check 10 Hz, only near the headland.
    if (nearHeadland) {
      this.checkT -= d;
      if (this.checkT <= 0) { this.checkT = 0.1; this.coneCheck(); if (!this.active) return; }
    }
    if (onFoot && nearHeadland && this.pBlastT <= 0 && this.coolT <= 0) {
      (this.game as any).interact?.offer({
        id: 'foghorn-blast', x: p.position.x, y: p.position.y + 1, z: p.position.z, r: 3.5, priority: 7,
        label: 'Blast the foghorn - cross their cone',
        act: () => this.playerBlast(),
      });
    }
    this.blip.x = this.rx; this.blip.z = this.rz; this.blip.color = this.pBlastT > 0 ? '#35e0ff' : '#ff5a2a';
    this.game.frameBlips.push(this.blip);
    const mm = Math.floor(Math.max(0, this.timeLeft) / 60);
    const ss = String(Math.floor(Math.max(0, this.timeLeft) % 60)).padStart(2, '0');
    this.setHud(`FOGHORN ${this.silences}/3 - ${mm}:${ss} - ${this.pBlastT > 0 ? 'CONE OUT' : 'Blast, then angle'}`);
  }

  busy() { return this.active; }

  debug() {
    return {
      active: this.active, visible: this.group.visible, open: this.open(),
      silences: this.silences, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      playerBlasting: this.pBlastT > 0, rivalBlasting: this.rBlastT > 0,
      rival: this.rival !== null, wins: this.wins,
    };
  }

  dispose() {
    this.disposed = true;
    this.ring?.remove(); this.ring = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const m of this.myMats) m.dispose();
    this.myGeos.length = 0; this.myMats.length = 0;
    this.rival = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).capeFoghornDuel;
  }
}
