import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { PAY } from './Bank';

/** Key Hunt - follow the jingle, not the map. Locksmith front at (93, -112), 11 m east of the x=82 road.
 *  The fun is an audio radius: a jingle loop at the hidden keys is loud within 20 m and silent
 *  beyond 30 m, and the keys move every 60 s, so you hunt by ear and keep moving. Find 3 sets
 *  in 4 minutes for PAY.gig. Losing the jingle for 20 s costs 10 s; a ped within 3 m costs 10 s. */

const CX = 82, CZ = -123;          // road centre (x = 82 is a road line)
const SX = 93, SZ = -112;         // sidewalk locksmith front, 11 m off the road centre
const NEAR = 120;                 // camera beyond this: group invisible, update returns at once
const OPEN_H = 11, CLOSE_H = 19;
const DURATION = 240;             // 4 minutes
const NEED = 3;
const MOVE_EVERY = 60;            // keys relocate every 60 s
const HEAR_NEAR = 20, HEAR_FAR = 30;
const SILENT_LIMIT = 20;           // lose the jingle this long -> -10 s
const JINGLE = '/assets/audio/kenney-music-jingles/steel_jingles/jingles_STEEL00.ogg';

const _pos = new THREE.Vector3();

interface Wanderer { model: CharacterModel; x: number; z: number; yaw: number; tx: number; tz: number; speed: number; idle: number }

export class KeyHunt implements System {
  static anchor = { x: SX, z: SZ, r: 140 };
  private group = new THREE.Group();
  private stallRing!: InstHandle;
  private keyRing!: InstHandle;
  private keyMesh!: THREE.Mesh;
  private hangKeys: THREE.InstancedMesh | null = null;
  private readonly _km4 = new THREE.Matrix4();
  private readonly _kq = new THREE.Quaternion();
  private readonly _ke = new THREE.Euler();
  private readonly _kv = new THREE.Vector3();
  private readonly _ks = new THREE.Vector3(1, 1, 1);
  private ownedGeos: THREE.BufferGeometry[] = [];
  private ownedMats: THREE.Material[] = [];
  private ownedTex: THREE.Texture[] = [];
  private blip: Blip = { x: SX, z: SZ, color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private found = 0;
  private timeLeft = DURATION;
  private kx = SX + 6; private kz = SZ + 6;
  private moveT = MOVE_EVERY;
  private silentT = 0;
  private pedPenT = 0;
  private jingleAcc = 0; private jingleRetry = 0;
  private jingle: any = null;
  private keyShown = false;
  private best = 0;
  private peds: Wanderer[] = [];

  constructor(private game: Game) {
    (game as any).keyHunt = this;
    this.group.name = 'key-hunt';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.stallRing = inst.add('ring', { x: SX, y: 0.05, z: SZ, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.keyRing = inst.add('ring', { x: this.kx, y: 0.05, z: this.kz, color: 0x35e0ff, owner: this.group, visible: false });
    this.spawnPeds();
    try {
      const d = document.createElement('div');
      d.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center;display:none';
      this.hud = d;
      game.hud.region('bc').appendChild(d);
    } catch { this.hud = null; }
    try {
      const s = JSON.parse(localStorage.getItem('havocbay-key-hunt') ?? '{}');
      this.best = Number(s.best) || 0;
    } catch { /* first run */ }
    const phone = (game as any).phone;
    if (phone && typeof phone.registerApp === 'function') {
      try {
        phone.registerApp({
          key: 'key-hunt', name: 'KEY HUNT', glyph: 'K', bg: '#b8860b',
          rows: () => this.rows(),
        });
      } catch { /* phone app optional */ }
    }
  }

  private build() {
    // Locksmith front facing west (street x=82): board 2.6 m wide, 60 hanging
    // keys in ONE InstancedMesh, giant wooden key over it as the shop sign.
    // All standing wood/brass merged into two meshes on shared materials.
    const wood: THREE.BufferGeometry[] = [];
    const brass: THREE.BufferGeometry[] = [];
    const add = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); list.push(g);
    };
    // Board + posts (width runs along z, face to the west).
    add(wood, 0.08, 1.6, 2.6, SX, 1.7, SZ);
    add(wood, 0.12, 2.9, 0.12, SX + 0.05, 1.45, SZ - 1.2);
    add(wood, 0.12, 2.9, 0.12, SX + 0.05, 1.45, SZ + 1.2);
    add(wood, 0.1, 0.1, 2.8, SX + 0.05, 2.95, SZ);
    // Giant wooden key, 2 m long along z, over the board.
    add(wood, 0.12, 0.5, 0.5, SX - 0.12, 3.45, SZ - 0.75); // bow
    add(wood, 0.12, 0.14, 1.5, SX - 0.12, 3.45, SZ + 0.1); // shaft
    add(brass, 0.14, 0.22, 0.12, SX - 0.12, 3.28, SZ + 0.55); // teeth
    add(brass, 0.14, 0.18, 0.12, SX - 0.12, 3.3, SZ + 0.9);
    // Hooks row (brass) above the hanging keys.
    for (let i = 0; i < 10; i++) add(brass, 0.04, 0.12, 0.04, SX - 0.1, 2.32, SZ - 1.05 + i * 0.24);
    const mergeInto = (parts: THREE.BufferGeometry[], mat: THREE.Material) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      this.ownedGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    };
    mergeInto(wood, mats.std({ color: 0x6b4a33, roughness: 0.8 }));
    mergeInto(brass, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.85 }));
    // Hanging keys: bow + vertical shaft + tooth, merged once, instanced 60x.
    const kp: THREE.BufferGeometry[] = [];
    const kadd = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); kp.push(g);
    };
    kadd(0.16, 0.16, 0.03, 0, 0.1, 0); kadd(0.16, 0.03, 0.03, 0, 0.1, 0);
    kadd(0.03, 0.3, 0.03, 0, -0.05, 0); kadd(0.09, 0.03, 0.03, 0.04, -0.18, 0);
    const keyGeo = mergeGeometries(kp, false) ?? new THREE.BoxGeometry(0.16, 0.4, 0.03);
    kp.forEach((g) => g.dispose());
    this.ownedGeos.push(keyGeo);
    this.hangKeys = new THREE.InstancedMesh(keyGeo, mats.std({ color: 0xffffff, roughness: 0.3, metalness: 0.85 }), 60);
    this.hangKeys.castShadow = false;
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3();
    const brassC = new THREE.Color(0xb8924e), steelC = new THREE.Color(0x8a949c);
    let idx = 0;
    for (let row = 0; row < 6; row++) for (let col = 0; col < 10; col++) {
      v.set(SX - 0.1, 2.2 - row * 0.22, SZ - 1.05 + col * 0.24);
      q.setFromEuler(e.set(0, -Math.PI / 2, 0));
      m4.compose(v, q, new THREE.Vector3(1, 1, 1));
      this.hangKeys.setMatrixAt(idx, m4);
      this.hangKeys.setColorAt(idx, idx % 2 ? brassC : steelC);
      idx++;
    }
    this.hangKeys.instanceMatrix.needsUpdate = true;
    if (this.hangKeys.instanceColor) this.hangKeys.instanceColor.needsUpdate = true;
    this.group.add(this.hangKeys);
    // One hidden key mesh for the hunt itself (run only), as before.
    const parts: THREE.BufferGeometry[] = [];
    const addk = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z); parts.push(g);
    };
    addk(0.34, 0.06, 0.06, -0.22, 0, 0); addk(0.06, 0.34, 0.06, -0.39, 0, 0); addk(0.34, 0.06, 0.06, -0.22, 0, 0);
    addk(0.06, 0.06, 0.06, -0.39, 0.17, 0);
    addk(0.55, 0.07, 0.07, 0.1, 0, 0);
    addk(0.07, 0.18, 0.07, 0.32, -0.08, 0); addk(0.07, 0.13, 0.07, 0.48, -0.06, 0);
    const geo = mergeGeometries(parts, false) ?? new THREE.BoxGeometry(0.8, 0.08, 0.08);
    parts.forEach((g) => g.dispose());
    const gc = new THREE.Color(0xffc93f), n = geo.attributes.position.count, arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { arr[i * 3] = gc.r; arr[i * 3 + 1] = gc.g; arr[i * 3 + 2] = gc.b; }
    geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
    this.ownedGeos.push(geo);
    this.keyMesh = new THREE.Mesh(geo, mats.basic({ vertexColors: true }));
    this.keyMesh.position.set(this.kx, 0.9, this.kz);
    this.keyMesh.castShadow = false;
    this.keyMesh.visible = false;
    this.group.add(this.keyMesh);
  }

  private spawnPeds() {
    for (let i = 0; i < 6; i++) {
      const female = i % 2 === 1;
      const m = new CharacterModel(MODELS[female ? 'woman' : 'man']);
      m.applyLook(randomLook('casual', female, () => 0.13 + i * 0.11));
      const x = 90 + (i % 3) * 7 + (i * 1.7) % 3;
      const z = SZ - 24 + i * 8.5;
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.peds.push({ model: m, x, z, yaw: i % 2 ? Math.PI : 0, tx: x, tz: z, speed: 1.1 + (i % 3) * 0.25, idle: Math.random() * 2 });
    }
  }

  private openHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private onFoot(): boolean {
    return !this.game.player.vehicle && !this.game.dead;
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  private rows() {
    if (this.disposed) return [{ t: 'Key Hunt closed', dim: true }];
    if (this.active) return [
      { t: `Keys found ${this.found}/${NEED}`, s: `${Math.ceil(this.timeLeft)} s left - follow the jingle`, c: '#ffd23f' },
      { t: 'Stop the hunt', s: 'Give up this round', c: '#ff8a6b', act: () => this.stop() },
    ];
    if (!this.openHours()) return [{ t: 'Key Hunt closed', s: `Open ${OPEN_H}:00-${CLOSE_H}:00`, c: '#ff8a6b', dim: true }];
    return [
      { t: 'Key Hunt', s: `Find ${NEED} sets in ${DURATION / 60} min - ${PAY.gig} dollars`, c: '#ffd23f' },
      { t: 'Start a hunt', s: 'On foot, at the locksmith front', c: '#3cdc5a', act: () => this.tryStart() },
      ...(this.best > 0 ? [{ t: `Best: ${this.best} finds`, dim: true }] : []),
    ];
  }

  private hideKey() {
    if (this.keyShown) {
      this.keyShown = false;
      this.keyMesh.visible = false;
      this.keyRing.setVisible(false);
    }
  }

  private relocate() {
    // East of the road (x >= 90 keeps every lane free), on sidewalks / plaza ground.
    this.kx = 90 + Math.random() * 24;
    this.kz = SZ - 30 + Math.random() * 60;
    this.moveT = MOVE_EVERY;
    this.silentT = 0;
    this.keyMesh.position.set(this.kx, 0.9, this.kz);
    this.keyRing.set(this.kx, 0.05, this.kz, 1);
    this.keyRing.setVisible(true);
    this.keyShown = true;
    this.keyMesh.visible = true;
  }

  /** Start from the stall offer: hours + on-foot gate. */
  tryStart() {
    if (this.disposed || this.active) return;
    if (!this.openHours()) { this.game.hud.toast('KEY HUNT CLOSED', `Open ${OPEN_H}:00-${CLOSE_H}:00`); return; }
    if (!this.onFoot()) { this.game.hud.toast('ON FOOT ONLY', 'Park first, then hunt by ear'); return; }
    this.start();
  }

  /** On-air test hook: begin a hunt with no arguments (bypasses the hours gate). */
  start() {
    if (this.disposed || this.active) return;
    this.active = true;
    this.found = 0;
    this.timeLeft = DURATION;
    this.silentT = 0;
    this.pedPenT = 0;
    this.jingleAcc = 0;
    this.game.bus.emit('mission', { kind: 'start', id: 'key-hunt', text: 'Follow the jingle - find 3 sets of keys' });
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_001.ogg', { volume: 0.5, position: _pos.set(SX, 1, SZ) });
    this.game.hud.toast('KEY HUNT', `Find ${NEED} sets in ${DURATION / 60} min - follow the jingle`);
    this.relocate();
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.jingle?.stop?.(); this.jingle = null;
    this.keyMesh.visible = false;
    this.keyShown = false;
    this.keyRing.setVisible(false);
    this.setHud('');
  }

  private finish(win: boolean) {
    const was = this.active;
    this.active = false;
    this.jingle?.stop?.(); this.jingle = null;
    this.keyMesh.visible = false;
    this.keyShown = false;
    this.keyRing.setVisible(false);
    this.setHud('');
    if (!was) return;
    if (win) {
      if (this.found > this.best) {
        this.best = this.found;
        try { localStorage.setItem('havocbay-key-hunt', JSON.stringify({ best: this.best })); } catch { /* private mode */ }
      }
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'key hunt' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'key-hunt' });
      (this.game as any).audio?.play('/assets/audio/kenney-music-jingles/8-bit_jingles/jingles_NES00.ogg', { volume: 0.6, position: _pos.set(this.kx, 1, this.kz) });
      this.game.hud.toast('ALL KEYS FOUND', `+${PAY.gig} dollars - sharp ears`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'key-hunt' });
      this.game.hud.toast('TIME UP', `You found ${this.found} of ${NEED} sets`);
    }
  }

  busy(): boolean { return this.active; }

  debug() {
    return { active: this.active, visible: this.group.visible, found: this.found, timeLeft: Math.round(this.timeLeft), kx: Math.round(this.kx), kz: Math.round(this.kz), open: this.openHours(), peds: this.peds.length };
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SX, dz = cam.z - SZ;
    if (dx * dx + dz * dz > NEAR * NEAR) {
      if (this.group.visible) { this.group.visible = false; this.setHud(''); }
      return;
    }
    this.group.visible = true;
    // Hanging keys shimmer in the wind: small sway, preallocated matrices.
    if (this.hangKeys) {
      let idx = 0;
      for (let row = 0; row < 6; row++) for (let col = 0; col < 10; col++) {
        const sway = Math.sin(this.game.time * 1.3 + idx * 0.7) * 0.06;
        this._kv.set(SX - 0.1, 2.2 - row * 0.22, SZ - 1.05 + col * 0.24);
        this._kq.setFromEuler(this._ke.set(sway, -Math.PI / 2, 0));
        this._km4.compose(this._kv, this._kq, this._ks);
        this.hangKeys.setMatrixAt(idx, this._km4);
        idx++;
      }
      this.hangKeys.instanceMatrix.needsUpdate = true;
    }
    const open = this.openHours();

    if (!this.active && open && this.onFoot()) {
      const p = this.game.player.position;
      if ((p.x - SX) ** 2 + (p.z - SZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'key-hunt-start', x: SX, y: 1, z: SZ, r: 4, priority: 3,
          label: `Start Key Hunt - ${NEED} sets, ${PAY.gig} dollars`,
          act: () => this.tryStart(),
        });
      }
    }
    if (open) this.game.frameBlips.push(this.blip);

    // Peds wander the east side; update() already returned beyond 120 m.
    {
      for (const w of this.peds) {
        w.idle -= dt;
        if (w.idle <= 0) {
          w.tx = 90 + Math.random() * 24;
          w.tz = SZ - 30 + Math.random() * 60;
          w.idle = 2 + Math.random() * 3;
        }
        const px = w.tx - w.x, pz = w.tz - w.z, d = Math.hypot(px, pz);
        if (d > 0.4) {
          w.yaw = Math.atan2(px, pz);
          w.x += Math.sin(w.yaw) * w.speed * dt;
          w.z += Math.cos(w.yaw) * w.speed * dt;
          w.model.locomote(w.speed);
        } else w.model.locomote(0);
        w.model.object.position.set(w.x, 0, w.z);
        w.model.object.rotation.y = w.yaw;
        w.model.update(dt);
      }
    }

    if (!this.active) { this.setHud(''); return; }

    const p = this.game.player.position;
    this.timeLeft -= dt;
    this.moveT -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    if (this.moveT <= 0) {
      this.game.hud.toast('KEYS MOVED', 'The jingle is coming from somewhere else');
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/click_002.ogg', { volume: 0.4, position: _pos.set(this.kx, 1, this.kz) });
      this.relocate();
    }

    // Key bob / spin (visual only).
    this.keyMesh.position.y = 0.9 + Math.sin(this.game.time * 2.2) * 0.12;
    this.keyMesh.rotation.y += dt * 1.6;

    // Jingle + silent/ped checks at 10 Hz, only near the keys.
    this.jingleAcc += dt;
    if (this.jingleAcc >= 0.1) {
      this.jingleAcc = 0;
      const kd = Math.hypot(p.x - this.kx, p.z - this.kz);
      if (kd < 45) {
        // Jingle loop: loud inside 20 m, fading to silent beyond 30 m (panner adds direction).
        const eng = (this.game as any).audio?.eng;
        if (eng?.loop) {
          if (!this.jingle?.alive) {
            this.jingleRetry -= 0.1;
            if (this.jingleRetry <= 0) {
              this.jingleRetry = 1;
              this.jingle = eng.loop(JINGLE, { volume: 0, rate: 1, position: _pos.set(this.kx, 1, this.kz) });
            }
          }
          if (this.jingle?.alive) {
            this.jingle.setPositionXYZ(this.kx, 1, this.kz);
            this.jingle.setVolume(kd <= HEAR_NEAR ? 0.85 : kd >= HEAR_FAR ? 0 : 0.85 * (HEAR_FAR - kd) / (HEAR_FAR - HEAR_NEAR), 0.08);
          }
        }
        if (kd >= HEAR_FAR) {
          this.silentT += 0.1;
          if (this.silentT >= SILENT_LIMIT) {
            this.silentT = 0;
            this.timeLeft -= 10;
            this.game.hud.toast('JINGLE LOST', '20 s silent - 10 s off the clock');
          }
        } else this.silentT = 0;

        this.pedPenT -= 0.1;
        if (this.pedPenT <= 0) {
          for (const w of this.peds) {
            if ((p.x - w.x) ** 2 + (p.z - w.z) ** 2 < 9) {
              this.pedPenT = 4;
              this.timeLeft -= 10;
              this.game.hud.toast('TOO CLOSE', 'A ped saw you - 10 s off the clock');
              break;
            }
          }
        }

        if (kd < 1.6 && this.onFoot()) {
          this.found++;
          this.game.bus.emit('mission', { kind: 'checkpoint', id: 'key-hunt' });
          (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/confirmation_002.ogg', { volume: 0.6, position: _pos.set(this.kx, 1, this.kz) });
          if (this.found >= NEED) { this.finish(true); return; }
          this.game.hud.toast(`KEYS FOUND ${this.found}/${NEED}`, 'Follow the jingle to the next set');
          this.moveT = MOVE_EVERY;
          this.silentT = 0;
          // Next set hides elsewhere; the mesh pops to the new spot immediately.
          this.relocate();
        }
      } else if (this.jingle?.alive) {
        this.jingle.setVolume(0, 0.08);
      }
    }

    this.setHud(`KEY HUNT ${this.found}/${NEED} - ${Math.max(0, Math.ceil(this.timeLeft))}s - follow the jingle`);
  }

  dispose() {
    this.disposed = true;
    this.stop();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownedGeos) g.dispose();
    this.ownedGeos.length = 0;
    for (const m of this.ownedMats) m.dispose();
    this.ownedMats.length = 0;
    for (const t of this.ownedTex) t.dispose();
    this.ownedTex.length = 0;
    this.hangKeys?.dispose();
    this.hangKeys = null;
    this.stallRing.remove();
    this.keyRing.remove();
    this.hud?.remove();
    this.peds.length = 0;
    delete (this.game as any).keyHunt;
  }
}
