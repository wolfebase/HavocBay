/**
 * S2127 - Sky Lantern Release: the wind decides where it lands.
 * The fun is a lantern that never comes back: release it and the wind
 * carries it, so you wait for the wind to point at the target and release
 * early, while it is still upwind. A release with the wind blowing away
 * from the target sails off and costs 10 s; a gust that blows a released
 * lantern past the target costs 10 s. Land 4 lanterns in 5 minutes
 * (18:00-22:00, on foot, on the north ridge field at 800, -768) pays
 * PAY.big. Wind is read 1 Hz from (game as any).weather.wind (fallback: a
 * local slow veer), drift is integrated per frame, camera > 300 m returns
 * early when no round is live. One lantern batch, one target batch, one
 * blip. Stall, lamp and LIFT neon dress the release field (R23).
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = 800, CZ = -768;               // release stall, 12 m off the ridge track
const NEAR = 300, OPEN_H = 18, CLOSE_H = 22, TOTAL_S = 300, NEED = 4;
const HIT_R = 5, GUST_LOSS_R = 8, APPEAR = 13;   // hit radius, gust-loss radius, lantern apex height
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const a = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(a, 3));
  return geo;
}

export class SkyLanternRelease implements System {
  static anchor = { x: CX, z: CZ, r: 150 };
  private group = new THREE.Group();
  private lanterns: InstBatch | null = null;   // 1 batch: flying lantern glow
  private targets: InstBatch | null = null;    // 1 batch: target ring
  private stallRing: InstHandle | null = null;
  private basket: InstHandle | null = null;    // idle lantern glow above the stall
  private sockArm = new THREE.Group();         // windsock arm, points downwind
  private blip: Blip = { x: CX, z: CZ, color: '#ff9f2e', size: 9 };
  private gy = 17.7;                           // ground at the stall (heightAt, fallback)
  private myGeos: THREE.BufferGeometry[] = [];
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private left = TOTAL_S;
  private hits = 0;
  private flying = false;
  private lx = CX; private ly = 0; private lz = CZ;   // lantern position
  private lvx = 0; private lvz = 0;                   // lantern drift velocity
  private tx = CX + 30; private tz = CZ;              // target
  private windX = 1.5; private windZ = 0.8; private windSpeed = 2;
  private prevWindSpeed = 2;
  private gust = false; private gustT = 0;
  private releasedInGust = false;
  private gustAcc = 0;
  private shownTx = 1e9; private shownTz = 1e9;

  constructor(private game: Game) {
    (game as any).skyLanternRelease = this;
    this.group.name = 'sky-lantern-release';
    game.gfx.scene.add(this.group);
    try { const y = game.city?.heightAt(CX, CZ); if (Number.isFinite(y)) this.gy = y; } catch { /* fallback */ }
    this.buildDressing();
    this.buildWindsock();
    this.lanterns = inst.batch('orb', 1, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55), color: 0xffb84d });
    this.lanterns.count = 0;
    this.targets = inst.batch('ring', 1, { owner: this.group, base: new THREE.Matrix4().makeScale(4, 4, 4), color: 0xffd23f });
    this.targets.count = 0;
    this.stallRing = inst.add('ring', { x: CX, y: this.gy + 0.06, z: CZ, scale: 3, color: 0xff9f2e, owner: this.group });
    this.basket = inst.add('orb', { x: CX, y: this.gy + 3.4, z: CZ, scale: 0.45, color: 0xffb84d, owner: this.group });
    if (game.hud?.region) {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      game.hud.region('bc').appendChild(this.hud);
    }
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.end(false, 'You went down mid-release'); });
    this.pickTarget();
    this.sampleWind();
  }

  busy(): boolean { return this.active; }
  stop() { this.end(false, 'Release called off'); }

  debug() {
    return { active: this.active, visible: this.group.visible, hits: this.hits, need: NEED, timeLeft: Math.max(0, Math.ceil(this.left)), flying: this.flying, gust: this.gust, wind: Math.round(this.windSpeed * 10) / 10, windX: Math.round(this.windX * 10) / 10, windZ: Math.round(this.windZ * 10) / 10, lanternX: Math.round(this.lx), lanternZ: Math.round(this.lz), targetX: Math.round(this.tx), targetZ: Math.round(this.tz), open: this.open() };
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private heightAt(x: number, z: number): number {
    try { const y = this.game.city?.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return this.gy;
  }

  private buildDressing() {
    const h = (x: number, z: number) => this.heightAt(x, z);
    props.add(this.group, 'stall', { x: CX, y: h(CX, CZ), z: CZ, rotY: Math.PI / 2, text: 'LANTERNS', color: 0xff9f2e });
    props.add(this.group, 'lamp', { x: CX + 7, y: h(CX + 7, CZ + 6), z: CZ + 6 });
    props.add(this.group, 'lamp', { x: CX - 7, y: h(CX - 7, CZ - 6), z: CZ - 6 });
    props.add(this.group, 'neon', { x: CX, y: h(CX, CZ - 6) + 4.2, z: CZ - 6, text: 'LIFT', color: 0xff9f2e });
    props.add(this.group, 'crates', { x: CX + 6, y: h(CX + 6, CZ - 5), z: CZ - 5, rotY: 0.25 });
    props.add(this.group, 'barrels', { x: CX - 6, y: h(CX - 6, CZ + 5), z: CZ + 5, rotY: -0.3, color: 0xff9f2e });
    props.add(this.group, 'bench', { x: CX + 4, y: h(CX + 4, CZ + 7), z: CZ + 7, rotY: 0.2 });
    props.add(this.group, 'cones', { x: CX - 9, y: h(CX - 9, CZ), z: CZ, rotY: Math.PI / 2, color: 0xff9f2e });
  }

  private buildWindsock() {
    // Pole + arm at the field edge; the arm swings downwind so the player
    // can read the wind before committing a lantern.
    const parts: THREE.BufferGeometry[] = [];
    const put = (geo: THREE.BufferGeometry, color: number, x: number, y: number, z: number) => {
      parts.push(coloured(geo.toNonIndexed(), color).translate(x, y, z));
    };
    put(new THREE.CylinderGeometry(0.12, 0.18, 4.6, 6), 0xd8dde2, 0, 2.3, 0);
    put(new THREE.CylinderGeometry(0.55, 0.7, 0.25, 8), 0xff9f2e, 0, 0.12, 0);
    put(new THREE.CylinderGeometry(0.2, 0.2, 0.5, 6), 0x2a6fa8, 0, 4.75, 0);
    put(new THREE.BoxGeometry(1.4, 0.16, 0.16), 0xd8dde2, 0.7, 4.75, 0);
    const merged = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (merged) {
      this.myGeos.push(merged);
      const pole = new THREE.Mesh(merged, mats.std({ vertexColors: true, roughness: 0.5, metalness: 0.6 }));
      pole.castShadow = false;
      const root = new THREE.Group();
      root.position.set(CX + 10, this.heightAt(CX + 10, CZ - 8), CZ - 8);
      root.add(pole);
      // Orange/white sock trailing along +x from the head.
      const seg: THREE.BufferGeometry[] = [];
      const radii: [number, number, number][] = [[0.4, 0.32, 0.65], [0.32, 0.24, 0.55], [0.24, 0.11, 0.5]];
      const cols = [0xff6a1a, 0xf2f2f2, 0xff6a1a];
      for (let i = 0; i < 3; i++) {
        const [r0, r1, len] = radii[i];
        seg.push(coloured(new THREE.CylinderGeometry(r1, r0, len, 8).rotateZ(Math.PI / 2).toNonIndexed(), cols[i]).translate(0.7 + (i + 0.5) * len, 0, 0));
      }
      const sockGeo = mergeGeometries(seg, false);
      seg.forEach((g) => g.dispose());
      if (sockGeo) {
        this.myGeos.push(sockGeo);
        const sock = new THREE.Mesh(sockGeo, mats.std({ vertexColors: true, roughness: 0.85 }));
        sock.castShadow = false;
        this.sockArm.add(sock);
      }
      this.sockArm.position.set(0, 4.75, 0);
      root.add(this.sockArm);
      root.name = 'lantern-windsock';
      root.userData.hero = true;
      this.group.add(root);
    }
  }

  private pickTarget() {
    // 28-48 m from the stall, any bearing: the player waits for the
    // veering wind to point downwind of the target, then releases early.
    const a = Math.random() * Math.PI * 2;
    const d = 28 + Math.random() * 20;
    this.tx = CX + Math.cos(a) * d;
    this.tz = CZ + Math.sin(a) * d;
  }

  private start() {
    if (this.active || this.disposed || this.game.dead || !this.open()) return;
    if (this.game.player?.vehicle) return;
    this.active = true; this.left = TOTAL_S; this.hits = 0; this.flying = false;
    this.gustAcc = 0; this.gust = false; this.gustT = 0;
    this.sampleWind();
    this.pickTarget();
    this.game.bus.emit('mission', { kind: 'start', id: 'sky-lantern-release', text: 'Land 4 lanterns - release upwind, wait for the wind' });
    this.game.hud.toast('LANTERN RELEASE LIVE', `Land ${NEED} lanterns in ${TOTAL_S} s - pays ${PAY.big} dollars`);
  }

  private end(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.flying = false;
    this.lanterns && (this.lanterns.count = 0);
    this.targets && (this.targets.count = 0);
    this.setHud('');
    if (won) {
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'sky lantern release' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'sky-lantern-release', text: 'Four lanterns home, all led by the wind' });
      this.game.hud.toast('FOUR LANTERNS HOME!', `+${PAY.big} dollars - the ridge glows tonight`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'sky-lantern-release', text: why });
      this.game.hud.toast('RELEASE OVER', why);
    }
  }

  private penalty(big: string, small: string) {
    this.left = Math.max(0, this.left - 10);
    this.game.hud.toast(big, `${small} -10 s`);
  }

  private sampleWind() {
    const w: any = (this.game as any).weather;
    if (w?.wind && typeof w.wind.x === 'number' && typeof w.wind.z === 'number') {
      this.windX = w.wind.x; this.windZ = w.wind.z;
    } else {
      // Local fallback: slow veer + gusts, same idea, no weather system needed.
      const t = this.game.time;
      const a = t * 0.05, s = 2.2 + 1.4 * Math.sin(t * 0.37) * Math.sin(t * 1.13 + 1.7);
      this.windX = Math.cos(a) * s; this.windZ = Math.sin(a) * s;
    }
    const sp = Math.hypot(this.windX, this.windZ);
    // A gust is a sudden surge (or a strong wind): drift bites harder.
    this.gust = sp - this.prevWindSpeed > 1.2 || sp > 6.5;
    if (this.gust) this.gustT = 2;
    this.windSpeed = sp;
    this.prevWindSpeed = sp;
    const ang = Math.atan2(this.windZ, this.windX); // arm points +x; yaw turns it downwind
    this.sockArm.rotation.y = -ang;
  }

  private release() {
    if (!this.active || this.flying || this.game.dead || this.game.player?.vehicle) return;
    const dx = this.tx - CX, dz = this.tz - CZ;
    const dl = Math.hypot(dx, dz) || 1;
    const wl = this.windSpeed || 1;
    const align = (dx * this.windX + dz * this.windZ) / (dl * wl);
    // Downwind of the target: the wind blows away from it. Lost before it rises.
    if (align < 0.35) this.penalty('DOWNWIND RELEASE!', 'The wind blows away from the target - wait for it to veer');
    this.releasedInGust = this.gust;
    this.flying = true;
    this.lx = CX; this.ly = this.gy + 2; this.lz = CZ;
    this.lvx = this.windX * 0.3; this.lvz = this.windZ * 0.3;
    this.lanterns && (this.lanterns.count = 1);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(CX, this.gy + 2, CZ) }); } catch { /* no audio */ }
    if (align >= 0.35) this.game.hud.toast('LANTERN UP!', align > 0.85 ? 'Dead downwind - it will sail past, release early next time' : 'Good line - let the wind carry it');
  }

  private landLantern() {
    this.flying = false;
    this.lanterns && (this.lanterns.count = 0);
    const d = Math.hypot(this.lx - this.tx, this.lz - this.tz);
    const fromStall = Math.hypot(this.lx - CX, this.lz - CZ);
    if (d <= HIT_R) {
      this.hits++;
      try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.6, position: new THREE.Vector3(this.lx, this.heightAt(this.lx, this.lz) + 1, this.lz) }); } catch { /* no audio */ }
      if (this.hits >= NEED) { this.end(true, `Four lanterns home with ${Math.ceil(this.left)} s to spare`); return; }
      this.game.hud.toast(`LANTERN HOME ${this.hits}/${NEED}`, 'Light it up - pick the next wind line');
      this.pickTarget();
    } else if (this.releasedInGust && (d > GUST_LOSS_R || fromStall > 60)) {
      this.penalty('GUST LOSS!', 'A gust carried the lantern past the target');
    } else {
      this.game.hud.toast(`MISSED BY ${Math.round(d)} m`, d > HIT_R * 2 ? 'Release earlier, while the wind still points at the ring' : 'Close - nudge the timing');
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (this.disposed) return;
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    if (Math.hypot(cam.x - CX, cam.z - CZ) > NEAR && !this.active) {
      this.group.visible = false; this.setHud(''); return;
    }
    this.group.visible = true;
    const t = this.game.time;
    this.stallRing?.set(CX, this.gy + 0.06, CZ, 3 + Math.sin(t * 3) * 0.3);
    this.stallRing?.setVisible(!this.active && this.open());
    this.basket?.setVisible(!this.flying);
    this.basket?.set(CX, this.gy + 3.4 + Math.sin(t * 1.6) * 0.15, CZ, 0.45);

    if (!this.active) {
      if (this.open() && !this.game.dead && this.game.player && !this.game.player.vehicle) {
        const p = this.game.player.position;
        if (Math.hypot(p.x - CX, p.z - CZ) < 6) {
          (this.game as any).interact?.offer({
            id: 'sky-lantern-release-start', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
            label: `Start the lantern release - ${NEED} lanterns pays ${PAY.big} dollars`,
            act: () => this.start(),
          });
          this.setHud('LANTERNS - wind decides. Start when the sock points at a ring');
          return;
        }
      }
      this.setHud('');
      return;
    }

    this.left -= d;
    if (this.left <= 0) { this.end(false, 'The light faded - out of time'); return; }
    if (this.game.dead) { this.end(false, 'You went down mid-release'); return; }

    // 1 Hz drift check, only in a round: sample the wind, note gusts.
    this.gustAcc += d;
    if (this.gustAcc >= 1) { this.gustAcc = 0; this.sampleWind(); }
    if (this.gustT > 0) this.gustT = Math.max(0, this.gustT - d);

    // Target ring follows the current target.
    if (Math.abs(this.tx - this.shownTx) > 0.5 || Math.abs(this.tz - this.shownTz) > 0.5) {
      this.shownTx = this.tx; this.shownTz = this.tz;
      this.targets && (this.targets.count = 1);
      _m.makeScale(1, 1, 1).setPosition(this.tx, this.heightAt(this.tx, this.tz) + 0.06, this.tz);
      this.targets?.setMatrixAt(0, _m);
      _c.setHex(0xffd23f);
      this.targets?.setColorAt(0, _c);
    }
    this.blip.x = this.tx; this.blip.z = this.tz;
    this.blip.color = this.gust ? '#ff4444' : '#ffd23f';
    this.game.frameBlips.push(this.blip);

    // Flying lantern: rises, then falls; horizontal drift chases the wind.
    if (this.flying) {
      const g = this.gust ? 1.5 : 1;
      this.lvx += (this.windX * g - this.lvx) * Math.min(1, d * 0.8);
      this.lvz += (this.windZ * g - this.lvz) * Math.min(1, d * 0.8);
      this.lx += this.lvx * d + Math.sin(t * 2.1) * 0.25 * d;
      this.lz += this.lvz * d + Math.cos(t * 1.7) * 0.25 * d;
      if (this.ly < this.gy + APPEAR) this.ly += 1.1 * d;
      else this.ly -= 2.6 * d;
      _m.makeScale(1, 1, 1).setPosition(this.lx, this.ly, this.lz);
      this.lanterns?.setMatrixAt(0, _m);
      if (this.ly <= this.heightAt(this.lx, this.lz) + 0.2) this.landLantern();
    }

    // Release offer: on foot, at the stall, between lanterns.
    const p = this.game.player?.position;
    if (p && !this.game.player.vehicle && !this.flying && Math.hypot(p.x - CX, p.z - CZ) < 6) {
      const dirs = ['E', 'SE', 'S', 'SW', 'W', 'NW', 'N', 'NE'];
      const di = Math.round((((Math.atan2(this.windZ, this.windX) * 180 / Math.PI) + 360) % 360) / 45) % 8;
      (this.game as any).interact?.offer({
        id: 'sky-lantern-release-release', x: CX, y: this.gy + 1, z: CZ, r: 6, priority: 4,
        label: this.gust ? 'Release now - GUST!' : `Release lantern - wind ${dirs[di]} ${Math.round(this.windSpeed)} m/s`,
        act: () => this.release(),
      });
    }
    const windTxt = this.gust ? 'GUST!' : `${Math.round(this.windSpeed)} m/s`;
    this.setHud(`LANTERNS ${this.hits}/${NEED} - ${Math.ceil(this.left)}s - WIND ${windTxt} - release upwind, early`);
  }

  dispose() {
    this.disposed = true;
    this.active = false; this.flying = false;
    this.lanterns?.dispose(); this.lanterns = null;
    this.targets?.dispose(); this.targets = null;
    this.stallRing?.remove(); this.stallRing = null;
    this.basket?.remove(); this.basket = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    this.myGeos.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).skyLanternRelease;
  }
}
