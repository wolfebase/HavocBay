import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import type { MusicBus } from '../audio/MusicBus';

const CX = -100, CZ = -258; // 18 m off x=-82, 12 m off z=-246 (south sidewalk)
const NEAR = 320;
const SET_LEN = 240;
const NEED = 20;
const OPEN_H = 16, CLOSE_H = 23;

interface MoodDef { id: string; label: string; station: string; name: string; freq: string; color: number; css: string }
const MOODS: MoodDef[] = [
  { id: 'chill', label: 'CHILL', station: 'costa', name: 'COSTA BRISA', freq: '99.5', color: 0x2ee6c5, css: '#2ee6c5' },
  { id: 'groove', label: 'GROOVE', station: 'funktion', name: 'FUNKTION', freq: '94.3', color: 0xffb347, css: '#ffb347' },
  { id: 'energy', label: 'ENERGY', station: 'redline', name: 'REDLINE 97', freq: '97.1', color: 0xff4b3a, css: '#ff4b3a' },
  { id: 'party', label: 'PARTY', station: 'afterglow', name: 'AFTERGLOW', freq: '103.3', color: 0xb26bff, css: '#b26bff' },
  { id: 'dream', label: 'DREAM', station: 'neon', name: 'NEON FM', freq: '101.7', color: 0xff3cac, css: '#ff3cac' },
  { id: 'soul', label: 'SOUL', station: 'smoke', name: 'SMOKE & KEYS', freq: '107.5', color: 0xd9a066, css: '#d9a066' },
];
const STOPS: { x: number; z: number }[] = [ // 11 m off each vertical road, 20 m off z=-246
  { x: -153, z: -266 }, { x: -112, z: -266 }, { x: -71, z: -266 }, { x: -30, z: -266 },
];

export class DjMoodRing implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private runGroup = new THREE.Group();
  private _c = new THREE.Color();
  private floorMat: THREE.MeshStandardMaterial | null = null;
  private bulbMat: THREE.MeshStandardMaterial | null = null;
  private ring!: InstHandle;
  private ring2!: InstHandle;
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: CX, z: CZ, color: '#ff3cac', size: 9 };
  private active = false;
  private stopIdx = 0;
  private moods: MoodDef[] = [];
  private matched = 0;
  private fill = 0;
  private wrongStreak = 0;
  private setT = 0;
  private acc = 0;
  private prevStation: string | null = null;
  private hadMusic = false;
  private peds: CharacterModel[] = [];
  private pedMode = '';
  private lastRingKey = '';
  private pedX: number[] = [];
  private pedZ: number[] = [];
  private near = false;

  constructor(private game: Game) {
    (game as any).djMoodRing = this;
    this.group.name = 'dj-mood-ring';
    this.runGroup.name = 'dj-mood-ring-run';
    this.runGroup.visible = false;
    this.group.add(this.runGroup);
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: -100, y: 0.06, z: -274, scale: 2.2, color: 0xff3cac, owner: this.group });
    this.ring2 = inst.add('ringThin', { x: -100, y: 0.07, z: -274, scale: 1.2, color: 0xffffff, owner: this.group });
    this.buildCrowd();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try { phone.registerApp({ key: 'moodring', name: 'MOOD RING', glyph: '♪', bg: '#ff3cac', rows: () => this.rows() }); } catch { /* phone optional */ }
    }
  }

  private build() {
    const g = this.group;
    // Run-only dressing: invisible until a set starts.
    props.add(this.runGroup, 'neon', { x: -100, y: 6.4, z: -272.2, text: 'MOOD', color: 0xff3cac });
    props.add(this.runGroup, 'floodlight', { x: -93, z: -275, rotY: Math.PI });
    props.add(this.runGroup, 'crates', { x: -113, z: -278, rotY: 0.3 });
    props.add(this.runGroup, 'barrels', { x: -93, z: -279, rotY: -0.2 });
    props.add(this.runGroup, 'sign', { x: -93, z: -273.5, rotY: 0.1, text: 'TUNE\nTHE STREET', color: 0xff3cac });
    props.add(this.runGroup, 'bench', { x: -100, z: -272.6, rotY: Math.PI });
    // Dance floor by the water: round wooden floor, 7 m wide.
    this.floorMat = mats.unique({ color: 0x8a6a42, roughness: 0.7, emissive: 0x221100, emissiveIntensity: 0.3 });
    const floor = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.5, 0.14, 24), this.floorMat);
    floor.position.set(-100, 0.07, -274); floor.castShadow = false; floor.receiveShadow = true;
    g.add(floor);
    // Five poles with a sagging string of bulbs above the floor.
    const poleParts: THREE.BufferGeometry[] = [];
    const tint = (geo: THREE.BufferGeometry, hex: number) => {
      const n = geo.getAttribute('position').count, c = new THREE.Color(hex), a = new Float32Array(n * 3);
      for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
      geo.setAttribute('color', new THREE.BufferAttribute(a, 3)); return geo.toNonIndexed();
    };
    const polePos: [number, number][] = [];
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2 + 0.5;
      const px = -100 + Math.sin(a) * 4.6, pz = -274 + Math.cos(a) * 4.6;
      polePos.push([px, pz]);
      const post = new THREE.CylinderGeometry(0.07, 0.09, 3.2, 6); post.translate(px, 1.6, pz);
      poleParts.push(tint(post, 0x3f5a47));
    }
    for (let i = 0; i < 5; i++) {
      const [x1, z1] = polePos[i], [x2, z2] = polePos[(i + 1) % 5];
      const midX = (x1 + x2) / 2, midZ = (z1 + z2) / 2;
      const seg = new THREE.BoxGeometry(0.04, 0.04, Math.hypot(x2 - x1, z2 - z1));
      seg.rotateY(Math.atan2(x2 - x1, z2 - z1)); seg.translate(midX, 2.95, midZ);
      poleParts.push(tint(seg, 0x2a2430));
    }
    const poleGeo = mergeGeometries(poleParts, false); poleParts.forEach((p) => p.dispose());
    if (poleGeo) {
      const poles = new THREE.Mesh(poleGeo, mats.std({ vertexColors: true, roughness: 0.8 }));
      poles.castShadow = false; g.add(poles);
    }
    this.bulbMat = mats.unique({ color: 0xffe9a0, emissive: 0xffc86a, emissiveIntensity: 1.2, roughness: 0.3 });
    const bulbGeoParts: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 5; i++) {
      const [x1, z1] = polePos[i], [x2, z2] = polePos[(i + 1) % 5];
      for (let k = 1; k <= 4; k++) {
        const t = k / 5, bx = x1 + (x2 - x1) * t, bz = z1 + (z2 - z1) * t;
        const s = new THREE.SphereGeometry(0.09, 8, 6); s.translate(bx, 2.95 - Math.sin(t * Math.PI) * 0.25, bz);
        bulbGeoParts.push(s.toNonIndexed());
      }
    }
    const bulbGeo = mergeGeometries(bulbGeoParts, false); bulbGeoParts.forEach((p) => p.dispose());
    if (bulbGeo) {
      const bulbs = new THREE.Mesh(bulbGeo, this.bulbMat); bulbs.castShadow = false; g.add(bulbs);
    }
    // Record-player cabinet in walnut with a horn, beside the floor.
    const cabParts: THREE.BufferGeometry[] = [];
    const cab = new THREE.BoxGeometry(1.3, 1.1, 0.8); cab.translate(-105.5, 0.55, -271); cabParts.push(cab.toNonIndexed());
    const top = new THREE.BoxGeometry(1.4, 0.08, 0.9); top.translate(-105.5, 1.14, -271); cabParts.push(top.toNonIndexed());
    const disc = new THREE.CylinderGeometry(0.3, 0.3, 0.04, 20); disc.translate(-105.5, 1.2, -271); cabParts.push(disc.toNonIndexed());
    const cabGeo = mergeGeometries(cabParts, false); cabParts.forEach((p) => p.dispose());
    if (cabGeo) {
      const cabMesh = new THREE.Mesh(cabGeo, mats.std({ color: 0x6b4a33, roughness: 0.6 }));
      cabMesh.castShadow = false; g.add(cabMesh);
    }
    const horn = new THREE.Mesh(new THREE.ConeGeometry(0.42, 0.7, 12, 1, true), mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.7, side: THREE.DoubleSide }));
    horn.position.set(-105.2, 1.7, -270.5); horn.rotation.x = -0.9; horn.castShadow = false;
    g.add(horn);
    const orbMat = mats.unique({ color: 0xff3cac, emissive: 0xff3cac, emissiveIntensity: 1.4, roughness: 0.3 });
    const orb = new THREE.Mesh(new THREE.SphereGeometry(0.32, 16, 12), orbMat);
    orb.position.set(-100, 1.25, -274.4); orb.castShadow = false;
    orb.name = 'mood-orb';
    g.add(orb);
    this.orb = orb; this.orbMat = orbMat;
  }
  private orb!: THREE.Mesh;
  private orbMat!: THREE.MeshStandardMaterial;

  private buildCrowd() {
    const keys = Object.keys(MODELS);
    for (let i = 0; i < 8; i++) {
      const m = new CharacterModel(MODELS[keys[i % keys.length]]);
      m.applyLook(randomLook('casual', i % 2 === 1, () => 0.13 + i * 0.11));
      this.peds.push(m);
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
    }
    this.placeCrowd(-100, -273);
  }

  private placeCrowd(cx: number, cz: number) {
    this.pedX.length = 0; this.pedZ.length = 0;
    for (let i = 0; i < this.peds.length; i++) {
      const a = (i / this.peds.length) * Math.PI * 2 + 0.4;
      const r = i < 3 ? 1.6 + (i % 3) * 0.5 : 3.4 + (i % 3) * 1.3; // first three on the floor
      const x = cx + Math.sin(a) * r, z = cz + Math.cos(a) * r;
      this.pedX.push(x); this.pedZ.push(z);
      const m = this.peds[i];
      m.object.position.set(x, 0, z);
      m.object.rotation.y = Math.atan2(cx - x, cz - z);
    }
  }

  private music(): MusicBus | undefined { return (this.game as any).music as MusicBus | undefined; }

  private tune(id: string) {
    const m = this.music();
    if (!m || this.disposed) return;
    const start = () => {
      if (this.disposed) return;
      if (!this.game.player?.vehicle) m.setVoicing('full');
      if (m.play(id)) this.game.hud.toast('MOOD RING', `${m.find(id)?.name ?? id} on`);
    };
    if (m.available) { start(); return; }
    Promise.resolve(m.allowPhone()).then(start).catch(() => {});
  }

  start() {
    if (this.active || this.disposed) return;
    const m = this.music();
    this.hadMusic = !!m?.playing;
    this.prevStation = m?.station ?? null;
    const pool = [...MOODS];
    this.moods = [];
    for (let i = 0; i < 4; i++) this.moods.push(pool.splice(Math.floor(Math.random() * pool.length), 1)[0]);
    this.stopIdx = 0; this.matched = 0; this.fill = 0; this.wrongStreak = 0;
    this.setT = SET_LEN; this.active = true; this.pedMode = ''; this.runGroup.visible = true;
    this.placeCrowd(STOPS[0].x, STOPS[0].z - 8);
    this.game.bus.emit('mission', { kind: 'start', id: 'dj-mood-ring', text: 'Match four street moods' });
    this.game.hud.toast('MOOD RING SET', 'Open the MOOD RING phone app and tune the crowd');
    if (m) { m.setVoicing('full'); }
  }

  stop(ok = false) {
    if (!this.active) return;
    this.active = false;
    this.runGroup.visible = false;
    const m = this.music();
    if (m) {
      if (this.hadMusic && this.prevStation) m.play(this.prevStation);
      else if (!this.hadMusic) m.stop(1.2);
      m.level = 1;
    }
    this.game.bus.emit('mission', { kind: ok ? 'pass' : 'fail', id: 'dj-mood-ring' });
    this.setHud('');
    this.placeCrowd(-100, -273);
    this.pedMode = '';
  }

  busy(): boolean { return this.active; }

  private wanted(): MoodDef | null { return this.active ? this.moods[this.stopIdx] ?? null : null; }

  private matchStop() {
    const w = this.wanted(); if (!w) return;
    this.matched++;
    this.game.bus.emit('cash', { amount: PAY.job, reason: 'mood ring block' });
    this.game.hud.toast(`BLOCK ${this.matched}/4`, `${w.label} matched - +${PAY.job} dollars`);
    this.fill = 0; this.wrongStreak = 0;
    if (this.matched >= 4) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'mood ring gig' });
      this.game.hud.toast('GIG BANKED', `All 4 moods - +${PAY.gig} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
      this.stop(true);
      return;
    }
    this.stopIdx++;
    this.placeCrowd(STOPS[this.stopIdx].x, STOPS[this.stopIdx].z - 8);
  }

  private tickHz() {
    if (!this.active) return;
    this.setT--;
    if (this.setT <= 0) {
      this.game.hud.toast('SET OVER', `Matched ${this.matched} of 4 blocks`);
      this.stop(false);
      return;
    }
    const w = this.wanted(); if (!w) return;
    const s = STOPS[this.stopIdx];
    const p = this.game.player.position;
    const atStop = !this.game.player.vehicle && (p.x - s.x) ** 2 + (p.z - s.z) ** 2 < 49;
    const cur = this.music()?.station ?? null;
    if (atStop && cur === w.station) {
      this.wrongStreak = 0;
      this.fill++;
      if (this.fill >= NEED) this.matchStop();
    } else if (atStop) {
      this.wrongStreak++;
      if (this.wrongStreak >= 3) {
        this.wrongStreak = 0;
        this.setT = Math.max(0, this.setT - 10);
        this.fill = Math.max(0, this.fill - 5);
        this.game.hud.toast('CROWD DRIFTED', `Wrong song - 10 seconds gone`);
      }
    }
    const mm = Math.floor(this.setT / 60), ss = String(Math.floor(this.setT % 60)).padStart(2, '0');
    this.setHud(`MOOD RING ${this.matched + 1}/4 - ${w.label} - ring ${Math.min(NEED, this.fill)}/${NEED} - ${mm}:${ss}`);
  }

  private rows() {
    if (this.disposed) return [{ t: 'Mood Ring closed', dim: true }];
    const w = this.wanted();
    const m = this.music();
    const rows: { t: string; s?: string; c?: string; dim?: boolean; act?: () => void }[] = [];
    if (!this.active) {
      const h = this.game.gfx.timeOfDay;
      rows.push({ t: 'MOOD RING', s: h >= OPEN_H && h < CLOSE_H ? 'Open now - start at the stage' : `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff3cac' });
      rows.push({ t: 'Start a set', s: `${SET_LEN / 60} min - 4 blocks - ${PAY.job} dollars each, ${PAY.gig} dollars for all 4`, act: () => this.start() });
    } else {
      const mm = Math.floor(this.setT / 60), ss = String(Math.floor(this.setT % 60)).padStart(2, '0');
      rows.push({ t: `BLOCK ${this.matched + 1}/4 - ${w?.label ?? '?'}`, s: `Ring ${Math.min(NEED, this.fill)}/${NEED} - ${mm}:${ss} left`, c: w?.css });
      const s = STOPS[this.stopIdx];
      rows.push({ t: `Go to ${s.x}, ${s.z}`, s: 'Stand at the blip, on foot', dim: true });
      rows.push({ t: `Now playing: ${m?.station ?? 'nothing'}`, s: 'Tap a station to tune', dim: !m?.station });
    }
    for (const d of MOODS) {
      const on = m?.station === d.station;
      rows.push({ t: `${on ? '▶ ' : ''}${d.label} - ${d.name}`, s: `${d.freq} · ${on ? 'NOW PLAYING' : 'Tap to play'}`, c: d.css, act: () => this.tune(d.station) });
    }
    if (this.active) rows.push({ t: 'End set', s: 'Give the radio back', act: () => this.stop(false) });
    return rows;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < NEAR * NEAR;
    this.near = near;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const h = this.game.gfx.timeOfDay;
    if (!this.active && !this.game.player.vehicle && !this.game.dead && h >= OPEN_H && h < CLOSE_H
      && (p.x + 100) ** 2 + (p.z + 274) ** 2 < 36) {
      (this.game as any).interact?.offer({
        id: 'dj-mood-ring-start', x: -100, y: 1, z: -274, r: 4, priority: 3,
        label: `Start a mood set - 4 blocks, ${PAY.gig} dollars for all`,
        act: () => this.start(),
      });
    }
    if (this.active) {
      const w = this.wanted();
      const s = STOPS[this.stopIdx];
      this.blip.x = s.x; this.blip.z = s.z;
      this.blip.color = w?.css ?? '#ff3cac';
      this.game.frameBlips.push(this.blip);
      const rk = `${s.x},${s.z},${this.fill},${w?.id ?? ''}`;
      if (rk !== this.lastRingKey) {
        this.lastRingKey = rk;
        this.ring.set(s.x, 0.06, s.z, 2 + this.fill * 0.12);
        this.ring.setColor(w?.color ?? 0xff3cac);
        this.ring2.set(s.x, 0.07, s.z, 1 + this.fill * 0.08);
        this.ring2.setColor(0xffffff);
      }
      const cur = this.music()?.station;
      const mode = cur && w && cur === w.station ? 'dance' : 'idle';
      if (mode !== this.pedMode) { this.pedMode = mode; for (const ped of this.peds) { try { ped.play(mode, 0.2); } catch { /* anim optional */ } } }
    } else {
      if (this.lastRingKey !== 'idle') {
        this.lastRingKey = 'idle';
        this.ring.set(-100, 0.06, -274, 2.2);
        this.ring.setColor(0xff3cac);
        this.ring2.set(-100, 0.07, -274, 1.2);
      }
      const evening = h >= OPEN_H && h < CLOSE_H;
      if (this.pedMode !== (evening ? 'evening' : 'idle')) {
        this.pedMode = evening ? 'evening' : 'idle';
        for (let i = 0; i < this.peds.length; i++) { try { this.peds[i].play(i < 3 && evening ? 'dance' : 'idle', 0.2); } catch { /* anim optional */ } }
      }
      if (this.floorMat) { this._c.setHSL((this.game.time * 0.008) % 1, 0.45, 0.42); this.floorMat.color.copy(this._c); this.floorMat.emissive.copy(this._c).multiplyScalar(0.4); }
      if (this.bulbMat) this.bulbMat.emissiveIntensity = 1.0 + Math.sin(this.game.time * 0.7) * 0.25;
      if ((p.x + 100) ** 2 + (p.z + 274) ** 2 < 900) this.setHud(`MOOD RING - ${h >= OPEN_H && h < CLOSE_H ? 'start a set at the stage' : `opens ${OPEN_H}:00`} - phone app MOOD RING`);
      else this.setHud('');
    }
    this.orb.position.y = 1.25 + Math.sin(this.game.time * 2.2) * 0.12;
    this.orbMat.emissiveIntensity = this.active ? 1.6 + Math.sin(this.game.time * 5) * 0.7 : 1.1;
    if (near && (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 < 120 * 120) {
      for (const ped of this.peds) { try { ped.update(d); } catch { /* anim optional */ } }
    }
    this.acc += d;
    if (this.acc >= 1) { this.acc = 0; this.tickHz(); }
  }

  debug() {
    return {
      active: this.active,
      visible: this.group.visible,
      matched: this.matched,
      fill: this.fill,
      setT: Math.round(this.setT),
      wanted: this.wanted()?.id ?? null,
      station: this.music()?.station ?? null,
      near: this.near,
      peds: this.peds.length,
      pedSource: (this.game as any).pedestrians?.peds ? 'city' : 'local',
    };
  }

  dispose() {
    if (this.disposed) return;
    this.disposed = true;
    if (this.active) {
      const m = this.music();
      if (m) { if (this.hadMusic && this.prevStation) m.play(this.prevStation); else m.stop(1.2); m.level = 1; }
    }
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const mm = o as THREE.Mesh; if (mm.isMesh && mm.geometry) mm.geometry.dispose(); });
    this.floorMat?.dispose(); this.bulbMat?.dispose();
    this.orbMat?.dispose();
    this.ring?.remove(); this.ring2?.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).djMoodRing;
  }
}
