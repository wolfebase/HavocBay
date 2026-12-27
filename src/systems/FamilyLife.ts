/**
 * S400 — The Harbour Families. 12 named, persistent households across the
 * two resident neighbourhoods: 6 around the Suburbia cul-de-sac ring at
 * (660, 308) and 6 cottages around the Larkin Village green at (1150, -520).
 * House positions are recomputed with the exact layouts in Suburbia.ts /
 * LarkinVillage.ts, so the existing houses are reused, never rebuilt.
 * Each family has 2-4 members (one InstancedMesh), one pet (one
 * InstancedMesh) and a routine: school-run 07:00-08:30, picnic 11:30-13:00
 * on pseudo-Sundays, dinner 17:30-20:00, wandering otherwise.
 * DO: press E at a picnic blanket for 10 dollars (+10 HP, favour persisted
 * in localStorage 'havocbay-families'); press E at a moving van for a
 * 5-minute box-carry shift (6 house doors, hold E 2 s each, 100-200
 * dollars); press E near a member to hear that family's gossip. A favoured
 * family blips a hint to the other neighbourhood for 10 game minutes.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mats } from '../render/Mats';
import type { Game, System } from '../core/Game';
import { dress, type Herd } from '../render/AnimalKit';
import { dressPeople, type Crowd } from '../render/PeopleKit';

const MAX_DIST = 600;
const PICNIC_COST = 10;
const HOLD_SECS = 2;
const SHIFT_SECS = 300;
const HINT_SECS = 600; // 10 game minutes = 600 real seconds (1 game hour = 1 real minute)

const SUB = { x: 660, z: 308 };
const LARK = { x: 1150, z: -520 };
const SUB_ANG = [-90, -30, 30, 90, 150, 210];
const SHIRTS = [0xc0392b, 0x2980b9, 0x27ae60, 0x8e44ad, 0xe67e22, 0x2a9d8f, 0xd63384, 0x6a8a4a, 0x3a6a8a, 0xb85a30, 0x4a5a6a, 0x9a6a3a];
const PET_COLS = [0xc8a060, 0x4a4a52, 0xd8b46a, 0x8a6a4a, 0xe8e0cc, 0x6a7a6a, 0x9a9aa0, 0xb85a4a, 0x5a4a3a, 0xd8a848, 0x3a4a55, 0xe8b13a];

interface Family {
  name: string; gossip: string; hood: number; x: number; z: number; y: number;
  doorX: number; doorZ: number; blanketX: number; blanketZ: number; first: number; count: number;
}
interface Member {
  fam: number; kid: boolean; x: number; z: number; yaw: number; phase: number;
  tx: number; tz: number; wait: number; speed: number;
}

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = g.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return g;
}
const flat = (g: THREE.BufferGeometry) => { const n = g.index ? g.toNonIndexed() : g; n.deleteAttribute('uv'); return n; };
function part(g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff): THREE.BufferGeometry {
  g.rotateY(ry); g.translate(x, y, z); return tint(flat(g), hex);
}
function personGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  parts.push(tint(flat(new THREE.CapsuleGeometry(0.3, 0.8, 4, 8).translate(0, 0.85, 0)), 0xf2f2f2));
  parts.push(tint(flat(new THREE.SphereGeometry(0.21, 10, 8).translate(0, 1.62, 0)), 0xe8c8a0));
  parts.push(tint(flat(new THREE.BoxGeometry(0.42, 0.14, 0.3).translate(0, 0.52, 0.1)), 0x8a8a90));
  return mergeGeometries(parts, false)!;
}
function petGeometry(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const body = new THREE.SphereGeometry(0.22, 10, 8); body.scale(1, 0.85, 1.6); body.translate(0, 0.22, 0);
  parts.push(tint(flat(body), 0xf2f2f2));
  parts.push(tint(flat(new THREE.SphereGeometry(0.14, 10, 8).translate(0, 0.34, 0.36)), 0xe8e8e8));
  for (const s of [-1, 1]) {
    parts.push(tint(flat(new THREE.ConeGeometry(0.05, 0.12, 6).translate(s * 0.07, 0.48, 0.34)), 0xe8e8e8));
    parts.push(tint(flat(new THREE.CylinderGeometry(0.04, 0.035, 0.2, 6).translate(s * 0.12, 0.1, 0.16)), 0xf0f0f0));
    parts.push(tint(flat(new THREE.CylinderGeometry(0.04, 0.035, 0.2, 6).translate(s * 0.12, 0.1, -0.16)), 0xf0f0f0));
  }
  const tail = new THREE.CylinderGeometry(0.025, 0.035, 0.22, 6); tail.rotateX(0.9); tail.translate(0, 0.3, -0.38);
  parts.push(tint(flat(tail), 0xf0f0f0));
  return mergeGeometries(parts, false)!;
}

export class FamilyLife implements System {
  private realHerd: Herd | null = null; // real animals, see docs/COOKBOOK.md R24
  private folk: Crowd | null = null; // real people (PeopleKit) in place of the boxes
  private people!: THREE.InstancedMesh;
  private pets!: THREE.InstancedMesh;
  private marker!: THREE.InstancedMesh;
  private group = new THREE.Group();
  private hint: HTMLDivElement;
  private families: Family[] = [];
  private members: Member[] = [];
  private petX = new Float32Array(12);
  private petZ = new Float32Array(12);
  private favours: boolean[] = new Array(12).fill(false);
  private routine = -1;
  private lastHintDay = -1;
  private hintUntil = 0;
  private hintX = 0; private hintZ = 0;
  private shift = false; private shiftHood = 0; private shiftIdx = 0; private shiftLeft = 0; private holdT = 0;
  private picnicCd = 0;
  private mat = new THREE.Matrix4(); private quat = new THREE.Quaternion();
  private euler = new THREE.Euler(); private pos = new THREE.Vector3(); private scl = new THREE.Vector3();
  private tmp = new THREE.Color();
  private peopleHidden = new Uint8Array(0);
  private petHidden = new Uint8Array(12);

  constructor(private game: Game) {
    (game as any).families = this;
    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:96px;transform:translateX(-50%);font-family:Rajdhani,sans-serif;font-size:19px;font-weight:700;letter-spacing:2px;color:#ffe9c8;text-shadow:0 0 10px rgba(0,0,0,.9),0 2px 4px #000;pointer-events:none;opacity:0;z-index:30;text-align:center;white-space:pre-line';
    (document.getElementById('ui') ?? document.body).appendChild(this.hint);
    this.loadFavours();
    this.buildFamilies();
    this.buildKit();
    this.buildPeople();
    this.buildMarker();
    this.group.visible = false;
    game.gfx.scene.add(this.group);
  }

  private ground(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* flat fallback */ }
    return 0.18;
  }
  private loadFavours() {
    try {
      const raw = localStorage.getItem('havocbay-families');
      if (raw) { const d = JSON.parse(raw); if (Array.isArray(d.favours)) this.favours = d.favours.slice(0, 12).map(Boolean); }
    } catch { /* fresh start */ }
  }
  private saveFavours() {
    try { localStorage.setItem('havocbay-families', JSON.stringify({ favours: this.favours })); } catch { /* private mode */ }
  }

  private buildFamilies() {
    const counts = [4, 3, 4, 2, 3, 4, 3, 4, 2, 3, 4, 3];
    const names = ['Marshall', 'Okafor', 'Delgado', 'Kim', 'Novak', 'Costa', 'Ibe', 'Larkin', 'Marsh', 'Bellamy', 'Costa', 'Reyes'];
    const gossips = [
      'The Marshalls say the pool water is warmest before nine.',
      'Mrs Okafor heard the Larkins are repainting before Sunday.',
      'The Delgados swear the ring road is haunted by a cat.',
      'The Kims left a spare key under the mat. Do not ask why.',
      'The Novaks are fixing the fence before the kids get back.',
      'The Costas caught a fish off the pier that talked back.',
      'The Ibe family say the green well rings on market days.',
      'Old Larkin says the chapel bell counts the boats home.',
      'The Marshes saw the post van parked twice this week.',
      'Miss Bellamy knows whose flowers need watering.',
      'The Costa kids built a raft. It floats. Barely.',
      'The Reyes family trade honey for boat stories.',
    ];
    let idx = 0;
    for (let i = 0; i < 6; i++) {
      const a = (SUB_ANG[i] * Math.PI) / 180;
      const x = SUB.x + Math.sin(a) * 21, z = SUB.z + Math.cos(a) * 21;
      const yaw = Math.atan2(-Math.sin(a), -Math.cos(a));
      const s = Math.sin(yaw), c = Math.cos(yaw);
      const doorX = x + 5.6 * s, doorZ = z + 5.6 * c;
      const dx = SUB.x - doorX, dz = SUB.z - doorZ, len = Math.hypot(dx, dz) || 1;
      const f: Family = { name: names[idx], gossip: gossips[idx], hood: 0, x, z, y: this.ground(x, z),
        doorX, doorZ, blanketX: doorX + (dx / len) * 7, blanketZ: doorZ + (dz / len) * 7, first: this.members.length, count: counts[idx] };
      this.families.push(f);
      for (let m = 0; m < counts[idx]; m++) {
        this.members.push({ fam: idx, kid: m >= 2, x: doorX + (m - 1) * 1.2, z: doorZ + 1, yaw: 0, phase: idx * 1.3 + m, tx: doorX, tz: doorZ, wait: m, speed: m >= 2 ? 1.6 : 1.3 });
      }
      this.petX[idx] = doorX + 1; this.petZ[idx] = doorZ + 2;
      idx++;
    }
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2 + 0.35;
      const x = LARK.x + Math.cos(a) * 30, z = LARK.z + Math.sin(a) * 30;
      const yaw = Math.atan2((LARK.x - x) / 30, (LARK.z - z) / 30);
      const doorX = x + Math.sin(yaw) * 5, doorZ = z + Math.cos(yaw) * 5;
      const dx = LARK.x - doorX, dz = LARK.z - doorZ, len = Math.hypot(dx, dz) || 1;
      const f: Family = { name: names[idx], gossip: gossips[idx], hood: 1, x, z, y: this.ground(x, z),
        doorX, doorZ, blanketX: doorX + (dx / len) * 6, blanketZ: doorZ + (dz / len) * 6, first: this.members.length, count: counts[idx] };
      this.families.push(f);
      for (let m = 0; m < counts[idx]; m++) {
        this.members.push({ fam: idx, kid: m >= 2, x: doorX + (m - 1) * 1.2, z: doorZ + 1, yaw: 0, phase: idx * 1.3 + m, tx: doorX, tz: doorZ, wait: m, speed: m >= 2 ? 1.6 : 1.3 });
      }
      this.petX[idx] = doorX + 1; this.petZ[idx] = doorZ + 2;
      idx++;
    }
  }

  private buildKit() {
    const parts: THREE.BufferGeometry[] = [];
    const add = (g: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, hex = 0xffffff) => parts.push(part(g, x, y, z, ry, hex));
    for (const f of this.families) {
      add(new THREE.BoxGeometry(2.4, 0.06, 1.8), f.blanketX, f.y + 0.08, f.blanketZ, f.name.length, 0xd84a4a);
      add(new THREE.BoxGeometry(0.5, 0.3, 0.35), f.blanketX + 0.6, f.y + 0.2, f.blanketZ + 0.4, 0, 0x8a683c);
      add(new THREE.CylinderGeometry(0.04, 0.04, 2.2, 6), f.blanketX - 0.9, f.y + 1.1, f.blanketZ - 0.7, 0, 0x6a4a2a);
      add(new THREE.ConeGeometry(1.2, 0.3, 8), f.blanketX - 0.9, f.y + 2.3, f.blanketZ - 0.7, 0, 0xf2b705);
      for (const s of [-1, 1]) add(new THREE.BoxGeometry(0.5, 0.4, 0.5), f.blanketX + s * 1.5, f.y + 0.2, f.blanketZ + 0.9, 0, 0xb8a888);
    }
    const van = (vx: number, vz: number, ry: number) => {
      add(new THREE.BoxGeometry(5.6, 2.4, 2.2), vx, this.ground(vx, vz) + 1.5, vz, ry, 0xe8e8e8);
      add(new THREE.BoxGeometry(1.6, 1.6, 2.1), vx + Math.sin(ry) * 3.2, this.ground(vx, vz) + 1.2, vz + Math.cos(ry) * 3.2, ry, 0x3a7ab8);
      add(new THREE.BoxGeometry(5.7, 0.5, 2.3), vx, this.ground(vx, vz) + 0.55, vz, ry, 0xd84a4a);
      add(new THREE.BoxGeometry(1.1, 0.9, 1.9), vx, this.ground(vx, vz) + 1.5, vz, ry, 0x9ad6f2);
    };
    van(SUB.x + 15, SUB.z + 15, 0.6);
    van(LARK.x - 15, LARK.z + 15, -0.6);
    const mesh = new THREE.Mesh(mergeGeometries(parts, false)!, mats.std({ vertexColors: true, roughness: 0.9 }));
    mesh.name = 'family-kit'; mesh.frustumCulled = false;
    this.group.add(mesh);
  }

  private buildPeople() {
    this.peopleHidden = new Uint8Array(this.members.length);
    this.people = new THREE.InstancedMesh(personGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), this.members.length);
    this.people.name = 'harbour-families'; this.people.frustumCulled = false;
    this.people.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < this.members.length; i++) { this.tmp.setHex(SHIRTS[this.members[i].fam % SHIRTS.length]); this.people.setColorAt(i, this.tmp); }
    if (this.people.instanceColor) this.people.instanceColor.needsUpdate = true;
    // Place everyone before the group is ever shown: buildFamilies() has set
    // every member's x/z and petX/petZ, so no instance is left at the
    // uninitialized (0,0) matrix while only one neighbourhood is updated.
    for (let i = 0; i < this.members.length; i++) this.place(i, 0, false);
    this.people.instanceMatrix.needsUpdate = true;
    this.group.add(this.people);
    this.folk = dressPeople(this.people, 'casual', { owner: this.group, act: (i) => (i % 3 === 0 ? 'talk' : 'stand') });
    this.pets = new THREE.InstancedMesh(petGeometry(), mats.std({ vertexColors: true, roughness: 0.85 }), 12);
    this.pets.name = 'family-pets'; this.pets.frustumCulled = false;
    this.pets.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    for (let i = 0; i < 12; i++) { this.tmp.setHex(PET_COLS[i]); this.pets.setColorAt(i, this.tmp); }
    if (this.pets.instanceColor) this.pets.instanceColor.needsUpdate = true;
    for (let i = 0; i < 12; i++) {
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(this.petX[i], this.families[i].y + 0.05, this.petZ[i]);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.pets.setMatrixAt(i, this.mat);
    }
    this.pets.instanceMatrix.needsUpdate = true;
    this.group.add(this.pets);
    this.realHerd = dress(this.pets, 'dog', { trial: true, owner: this.group, scale: 0.75 });
  }

  private buildMarker() {
    this.marker = new THREE.InstancedMesh(new THREE.BoxGeometry(0.8, 0.6, 0.8),
      mats.std({ color: 0xffd98a, emissive: 0xffa83d, emissiveIntensity: 1.8, roughness: 0.6 }), 1);
    this.marker.name = 'family-box-marker'; this.marker.frustumCulled = false; this.marker.visible = false;
    this.marker.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    // No place yet (only set during a shift): park it scaled to 0 far below
    // the ground instead of leaving the uninitialized (0,0) matrix.
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(-9999, -100, -9999); this.scl.set(0, 0, 0);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.marker.setMatrixAt(0, this.mat); this.marker.instanceMatrix.needsUpdate = true;
    this.group.add(this.marker);
  }

  private hidePerson(i: number) {
    const m = this.members[i];
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(m.x, -100, m.z); this.scl.set(0, 0, 0);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.people.setMatrixAt(i, this.mat); this.peopleHidden[i] = 1;
  }
  private hidePet(fam: number) {
    this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
    this.pos.set(this.petX[fam], -100, this.petZ[fam]); this.scl.set(0, 0, 0);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.pets.setMatrixAt(fam, this.mat); this.petHidden[fam] = 1;
  }

  debug() {
    const p = this.game.player.position;
    const near = Math.hypot(p.x - SUB.x, p.z - SUB.z) <= MAX_DIST || Math.hypot(p.x - LARK.x, p.z - LARK.z) <= MAX_DIST;
    return { active: this.shift || near, visible: this.group.visible, families: 12, members: this.members.length,
      favours: this.favours.filter(Boolean).length, shift: this.shift, shiftIdx: this.shiftIdx, picnic: this.picnicActive(), hint: this.game.time < this.hintUntil };
  }

  private isSunday(): boolean { return Math.floor(this.game.time / 3600) % 7 === 6; }
  private picnicActive(): boolean { const h = this.game.gfx.timeOfDay; return this.isSunday() && h >= 11.5 && h < 13; }

  private routineOf(h: number): number {
    if (h >= 7 && h < 8.5) return 0; // school-run
    if (this.picnicActive()) return 1; // picnic
    if (h >= 17.5 && h < 20) return 2; // dinner
    return 3; // wander
  }

  private assignTargets(r: number) {
    const centre = (hood: number) => (hood === 0 ? SUB : LARK);
    for (const m of this.members) {
      const f = this.families[m.fam]; const c = centre(f.hood);
      if (r === 0) { // school-run: converge on the centre, adults + kids
        m.tx = c.x + ((m.phase * 7) % 9 - 4); m.tz = c.z + ((m.phase * 5) % 7 - 3);
      } else if (r === 1) { // picnic blanket
        m.tx = f.blanketX + ((m.phase * 3) % 3 - 1) * 0.8; m.tz = f.blanketZ + ((m.phase * 2) % 3 - 1) * 0.6;
      } else if (r === 2) { // dinner at the door
        m.tx = f.doorX + (m.phase % 3 - 1) * 1.1; m.tz = f.doorZ + 1.2;
      } else { // wander the lawn near the door
        m.tx = f.doorX + ((m.phase * 11) % 9 - 4); m.tz = f.doorZ + ((m.phase * 9) % 7 - 2);
      }
      m.wait = m.phase % 3;
    }
  }

  private place(i: number, t: number, moving: boolean) {
    const m = this.members[i]; const f = this.families[m.fam];
    const bob = moving ? Math.abs(Math.sin(t * 7 + m.phase)) * 0.06 : Math.sin(t * 1.8 + m.phase) * 0.02;
    this.euler.set(0, m.yaw, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
    this.pos.set(m.x, f.y + 0.06 + bob, m.z);
    const s = m.kid ? 0.82 : 1; this.scl.set(s, s, s);
    this.mat.compose(this.pos, this.quat, this.scl);
    this.people.setMatrixAt(i, this.mat);
  }

  private vanPos(hood: number) {
    return hood === 0 ? { x: SUB.x + 15, z: SUB.z + 15 } : { x: LARK.x - 15, z: LARK.z + 15 };
  }

  update(dt: number) {
    if (dt <= 0) return;
    const g = this.game, p = g.player.position, t = g.time;
    const nearSub = Math.hypot(p.x - SUB.x, p.z - SUB.z) <= MAX_DIST;
    const nearLark = Math.hypot(p.x - LARK.x, p.z - LARK.z) <= MAX_DIST;
    const near = nearSub || nearLark || this.shift;
    this.group.visible = near;
    this.picnicCd = Math.max(0, this.picnicCd - dt);
    if (t < this.hintUntil) g.frameBlips.push({ x: this.hintX, z: this.hintZ, color: '#f2b705', size: 1.6 });
    if (!near) { this.hint.style.opacity = '0'; return; }

    const r = this.routineOf(g.gfx.timeOfDay);
    if (r !== this.routine) { this.routine = r; this.assignTargets(r); }

    // Members of the neighbourhood(s) the player is near; far ones are left parked.
    let dirty = false;
    for (let i = 0; i < this.members.length; i++) {
      const m = this.members[i]; const f = this.families[m.fam];
      // Far hood: not drawn at all (scale 0, far below ground) instead of
      // keeping a stale or never-written matrix at (0,0).
      if (!nearSub && f.hood === 0) {
        if (!this.peopleHidden[i]) { this.hidePerson(i); dirty = true; }
        if (i === f.first && !this.petHidden[m.fam]) { this.hidePet(m.fam); dirty = true; }
        continue;
      }
      if (!nearLark && f.hood === 1) {
        if (!this.peopleHidden[i]) { this.hidePerson(i); dirty = true; }
        if (i === f.first && !this.petHidden[m.fam]) { this.hidePet(m.fam); dirty = true; }
        continue;
      }
      this.peopleHidden[i] = 0;
      let moving = false;
      if (m.wait > 0) m.wait -= dt;
      else {
        const dx = m.tx - m.x, dz = m.tz - m.z, d = Math.hypot(dx, dz);
        if (d < 0.5) m.wait = 2 + ((m.phase * 37) % 4);
        else {
          const step = Math.min(d, m.speed * dt);
          m.x += (dx / d) * step; m.z += (dz / d) * step;
          m.yaw = Math.atan2(dx, dz); moving = true;
        }
      }
      this.place(i, t, moving);
      // Pet trots beside its family's first member.
      if (i === f.first) {
        const px = this.petX[m.fam], pz = this.petZ[m.fam];
        const tx = m.x + Math.sin(m.yaw + 2.4) * 1.2, tz = m.z + Math.cos(m.yaw + 2.4) * 1.2;
        const dx = tx - px, dz = tz - pz, d = Math.hypot(dx, dz);
        if (d > 0.4) {
          const step = Math.min(d, 2.6 * dt);
          this.petX[m.fam] = px + (dx / d) * step; this.petZ[m.fam] = pz + (dz / d) * step;
        }
        const py = this.famY(f);
        this.euler.set(0, d > 0.4 ? Math.atan2(dx, dz) : 0, 0, 'YXZ'); this.quat.setFromEuler(this.euler);
        this.pos.set(this.petX[m.fam], py + 0.05 + Math.abs(Math.sin(t * 9 + m.phase)) * 0.04, this.petZ[m.fam]);
        this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
        this.pets.setMatrixAt(m.fam, this.mat); this.petHidden[m.fam] = 0;
      }
      dirty = true;
    }
    if (dirty) { this.people.instanceMatrix.needsUpdate = true; this.pets.instanceMatrix.needsUpdate = true; }

    if (g.player.vehicle || g.dead) { this.hint.style.opacity = '0'; return; }
    this.updateShift(dt, p);
  }

  private famY(f: Family): number { return f.y; }

  private updateShift(dt: number, p: THREE.Vector3) {
    const g = this.game;
    if (this.shift) {
      this.shiftLeft -= dt;
      const f = this.families[this.shiftHood * 6 + this.shiftIdx];
      const d = Math.hypot(p.x - f.doorX, p.z - f.doorZ);
      this.marker.visible = true;
      this.euler.set(0, 0, 0); this.quat.setFromEuler(this.euler);
      this.pos.set(f.doorX, f.y + 0.6 + Math.sin(g.time * 3) * 0.12, f.doorZ);
      this.scl.set(1, 1, 1); this.mat.compose(this.pos, this.quat, this.scl);
      this.marker.setMatrixAt(0, this.mat); this.marker.instanceMatrix.needsUpdate = true;
      if (this.shiftLeft <= 0) this.endShift(false, 'Out of time - boxes stay put');
      else if (d > 3.5) this.holdT = Math.max(0, this.holdT - dt * 2);
      else if (g.input.down('KeyE')) {
        this.holdT += dt;
        this.hint.textContent = `BOX ${this.shiftIdx + 1}/6 - ${f.name} door\nHold E ${this.holdT.toFixed(1)}/${HOLD_SECS}s - ${Math.ceil(this.shiftLeft)}s left`;
        this.hint.style.opacity = '1';
        if (this.holdT >= HOLD_SECS) { this.holdT = 0; this.shiftIdx++; if (this.shiftIdx >= 6) this.endShift(true, 'All 6 boxes carried'); }
        return;
      } else {
        this.holdT = 0;
        this.hint.textContent = `BOX ${this.shiftIdx + 1}/6 - ${f.name} door - hold E ${HOLD_SECS}s (${Math.ceil(this.shiftLeft)}s left)`;
        this.hint.style.opacity = '1';
      }
      return;
    }
    // Idle interactions: picnic blanket, moving van, gossip.
    let action = '';
    if (this.picnicActive()) {
      for (const f of this.families) {
        if (Math.hypot(p.x - f.blanketX, p.z - f.blanketZ) < 3) {
          action = this.favours[this.families.indexOf(f)] ? `E - Join the ${f.name} picnic (already favoured)` : `E - Join the ${f.name} picnic - ${PICNIC_COST} dollars`;
          if (g.input.pressed('KeyE')) this.joinPicnic(f);
          break;
        }
      }
    }
    if (!action) for (let hood = 0; hood < 2; hood++) {
      const v = this.vanPos(hood);
      if (Math.hypot(p.x - v.x, p.z - v.z) < 3.5) {
        action = 'E - Moving-van shift - 6 boxes, 5 min';
        if (g.input.pressed('KeyE')) {
          this.shift = true; this.shiftHood = hood; this.shiftIdx = 0; this.shiftLeft = SHIFT_SECS; this.holdT = 0;
          g.bus.emit('toast', { big: 'MOVING SHIFT!', small: 'Carry 6 boxes to the house doors in order - hold E 2 s at each' });
        }
        break;
      }
    }
    if (!action) {
      let near = -1, nd = 3.5;
      for (let i = 0; i < this.members.length; i++) {
        const d = Math.hypot(p.x - this.members[i].x, p.z - this.members[i].z);
        if (d < nd) { nd = d; near = i; }
      }
      if (near >= 0) {
        const f = this.families[this.members[near].fam];
        action = `E - Chat with the ${f.name} family`;
        if (g.input.pressed('KeyE')) g.bus.emit('toast', { big: `THE ${f.name.toUpperCase()} FAMILY`, small: f.gossip });
      }
    }
    this.hint.textContent = action; this.hint.style.opacity = action ? '1' : '0';
  }

  private joinPicnic(f: Family) {
    const g = this.game, fi = this.families.indexOf(f);
    if (this.picnicCd > 0) return;
    if (g.player.cash < PICNIC_COST) { g.bus.emit('toast', { big: 'NO CASH', small: `The picnic costs ${PICNIC_COST} dollars` }); return; }
    g.bus.emit('cash', { amount: -PICNIC_COST, reason: `${f.name} picnic` });
    g.player.health = Math.min(100, g.player.health + 10);
    this.picnicCd = 60;
    if (!this.favours[fi]) {
      this.favours[fi] = true; this.saveFavours();
      const day = Math.floor(g.time / 3600);
      const other = this.families[f.hood === 0 ? 6 : 0];
      this.hintX = other.doorX; this.hintZ = other.doorZ; this.hintUntil = g.time + HINT_SECS; this.lastHintDay = day;
      g.bus.emit('toast', { big: `FAVOUR EARNED - ${f.name.toUpperCase()}`, small: '+10 HP - a hint blip points to a job in the other neighbourhood' });
    } else {
      g.bus.emit('toast', { big: `PICNIC WITH THE ${f.name.toUpperCase()}`, small: '+10 HP - good food, good neighbours' });
    }
  }

  private endShift(pay: boolean, reason: string) {
    this.shift = false; this.marker.visible = false; this.hint.style.opacity = '0';
    if (pay) {
      const amt = 100 + Math.floor((this.shiftLeft / SHIFT_SECS) * 100);
      this.game.bus.emit('cash', { amount: amt, reason: 'moving-van shift' });
      this.game.bus.emit('toast', { big: 'MOVING DONE!', small: `${reason} - +${amt} dollars` });
    } else {
      this.game.bus.emit('toast', { big: 'SHIFT OVER', small: reason });
    }
  }
}
