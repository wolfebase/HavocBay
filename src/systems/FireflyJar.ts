import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { charge, takeUpTo } from '../core/Wallet';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 1320, CZ = -2188, NEAR = 300, GLADE_R = 26;
const OPEN_H = 19, CLOSE_H = 23, RUN_S = 240, NEED = 6, N_FLIES = 10;
const SLOW = 2.2, FAST = 4.2, FLEE_R = 3.5, HIDE_S = 15;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _prev = new THREE.Vector3();
const _part = new THREE.Vector3();

function hash(n: number): number { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }

interface Fly { x: number; z: number; hx: number; hz: number; phase: number; glow: number; hide: number; jarred: boolean; shownGlow: number }

export class FireflyJar implements System {
  static anchor = { x: CX, z: CZ, r: 80 };
  private group = new THREE.Group();
  private flies!: InstBatch;
  private posts: InstBatch | null = null;
  private lampOrbs: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private jarStand: THREE.Group | null = null;
  private caughtJars: THREE.Mesh[] = [];
  private jarGeo: THREE.CylinderGeometry | null = null;
  private jarMat: THREE.MeshBasicMaterial | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe94d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private jarred = 0;
  private scatters = 0;
  private scatterCd = 0;
  private elapsed = 0;
  private speed = 0;
  private wins = 0;
  private fliesArr: Fly[] = [];
  private watchers: CharacterModel[] = [];
  private lidGeo: THREE.CylinderGeometry | null = null;

  constructor(private game: Game) {
    (game as any).fireflyJar = this;
    this.group.name = 'firefly-jar';
    this.game.gfx.scene.add(this.group);
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-firefly-jar') ?? '{}').wins) || 0; } catch { this.wins = 0; }
    for (let i = 0; i < N_FLIES; i++) {
      const a = hash(i * 3 + 1) * Math.PI * 2, r = 5 + hash(i * 5 + 2) * (GLADE_R - 5);
      const hx = CX + Math.cos(a) * r, hz = CZ + Math.sin(a) * r;
      this.fliesArr.push({ x: hx, z: hz, hx, hz, phase: hash(i * 7 + 3) * Math.PI * 2, glow: 0.4, hide: 0, jarred: false, shownGlow: -1 });
    }
    this.build();
    this.flies = inst.batch('orb', N_FLIES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.12, 0.12, 0.12) });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    _prev.copy(this.game.player.position);
  }

  private gy(x: number, z: number): number {
    try { const y = this.game.city.heightAt(x, z); if (Number.isFinite(y)) return y; } catch { /* fallback */ }
    return 71.2;
  }

  private build() {
    const base = this.gy(CX, CZ);
    this.ring = inst.add('ring', { x: CX, y: base + 0.08, z: CZ, scale: GLADE_R, color: 0xffe94d, owner: this.group });
    props.add(this.group, 'stall', { x: CX - 4, y: this.gy(CX - 4, CZ + 6), z: CZ + 6, rotY: 0.15, text: 'FIREFLY\nJARS', color: 0xffd23f });
    props.add(this.group, 'floodlight', { x: CX + 9, y: this.gy(CX + 9, CZ - 5), z: CZ - 5, rotY: -0.6, color: 0xffe94d });
    for (let i = 0; i < 3; i++) {
      const x = CX - 12 + i * 12, z = CZ - 10 + (i % 2) * 4;
      props.add(this.group, 'lamp', { x, y: this.gy(x, z), z, color: 0xffd98a });
    }
    // Lantern path: posts + warm orbs, set once.
    const posts = inst.batch('pole', 6, { owner: this.group });
    const lamps = inst.batch('orb', 6, { owner: this.group, base: new THREE.Matrix4().makeScale(0.18, 0.18, 0.18) });
    this.posts = posts; this.lampOrbs = lamps;
    for (let i = 0; i < 6; i++) {
      const a = (i / 6) * Math.PI * 2;
      const x = CX + Math.cos(a) * (GLADE_R - 2), z = CZ + Math.sin(a) * (GLADE_R - 2);
      _m.makeScale(0.09, 2.2, 0.09); _m.setPosition(x, this.gy(x, z), z);
      posts.setMatrixAt(i, _m);
      _m.makeScale(1, 1, 1); _m.setPosition(x, this.gy(x, z) + 2.35, z);
      lamps.setMatrixAt(i, _m);
    }
    this.buildJarStand(base);
    // Four watchers on the slope, idle.
    for (let i = 0; i < 4; i++) {
      const a = hash(i + 40) * Math.PI * 2, r = 12 + hash(i + 41) * 10;
      const x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(i % 2 ? 'casual' : 'worker', i % 2 === 1, () => 0.2 + i * 0.13));
      m.object.position.set(x, this.gy(x, z), z);
      m.object.rotation.y = Math.atan2(CX - x, CZ - z);
      m.whenReady.then(() => { if (!this.disposed) { try { m.play('idle', 0); } catch { /* clip optional */ } } }).catch(() => {});
      this.group.add(m.object);
      this.watchers.push(m);
    }
  }

  private buildJarStand(base: number) {
    const g = new THREE.Group();
    g.name = 'firefly-jar-stand';
    g.position.set(CX, base, CZ);
    const parts: THREE.BufferGeometry[] = [];
    const part = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const geo = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      geo.translate(x, y, z);
      parts.push(geo);
    };
    part(1.8, 0.12, 0.9, 0, 0.85, 0);
    part(0.12, 0.85, 0.12, -0.8, 0.43, -0.35); part(0.12, 0.85, 0.12, 0.8, 0.43, -0.35);
    part(0.12, 0.85, 0.12, -0.8, 0.43, 0.35); part(0.12, 0.85, 0.12, 0.8, 0.43, 0.35);
    part(1.5, 0.08, 0.7, 0, 0.55, 0);
    const geo = mergeGeometries(parts, false);
    parts.forEach((p) => p.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ color: 0x8a5a3a, roughness: 0.85 }));
      mesh.castShadow = false; mesh.receiveShadow = true; mesh.userData.noBatch = true;
      g.add(mesh);
    }
    this.jarGeo = new THREE.CylinderGeometry(0.14, 0.17, 0.38, 10);
    this.jarMat = mats.uniqueBasic({ color: 0xffe94d, transparent: true, opacity: 0.75 });
    this.lidGeo = new THREE.CylinderGeometry(0.16, 0.16, 0.05, 10);
    for (let i = 0; i < NEED; i++) {
      const jar = new THREE.Mesh(this.jarGeo, this.jarMat!);
      jar.position.set(-0.6 + i * 0.27, 1.15, 0);
      jar.visible = false; jar.castShadow = false; jar.userData.noBatch = true;
      g.add(jar);
      this.caughtJars.push(jar);
    }
    const hero = new THREE.Mesh(this.jarGeo, this.jarMat!);
    hero.position.set(0, 1.15, 0.55); hero.scale.setScalar(1.5); hero.castShadow = false; hero.userData.hero = true;
    g.add(hero);
    this.group.add(g);
    this.jarStand = g;
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  start() {
    if (this.active || this.disposed) return;
    if (!charge(this.game, PAY.petty, 'firefly jar entry')) {
      this.game.hud.toast('NOT ENOUGH CASH', `${PAY.petty} dollars entry needed`);
      return;
    }
    this.active = true; this.timeLeft = RUN_S; this.jarred = 0; this.scatters = 0; this.scatterCd = 0;
    for (const f of this.fliesArr) { f.jarred = false; f.hide = 0; f.glow = 0.4; f.hx = f.x; f.hz = f.z; }
    for (const j of this.caughtJars) j.visible = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'firefly-jar', text: `Jar ${NEED} fireflies in 4 minutes - stay slow` });
    this.game.hud.toast('FIREFLY JAR', `Jar ${NEED} in 4 minutes - move slow, hold near a glow`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: _part.set(CX, 1, CZ) });
  }

  stop() { if (this.active) this.finish(false, 'stopped'); }

  busy() { return this.active; }

  private scatter(f: Fly) {
    f.hide = HIDE_S;
    const a = Math.random() * Math.PI * 2, r = 6 + Math.random() * (GLADE_R - 6);
    f.hx = CX + Math.cos(a) * r; f.hz = CZ + Math.sin(a) * r;
    f.phase += Math.PI * 2;
    this.game.hud.toast('SCATTERED', 'Too fast - the light hides for 15 s');
  }

  private onScatter() {
    this.scatters++;
    const taken = takeUpTo(this.game, PAY.petty, 'firefly scatter');
    if (taken > 0) this.game.hud.toast('SCATTERED', `-${taken} dollars - slow down`);
    this.scatterCd = 3;
  }

  private jar(f: Fly) {
    if (!this.active || f.jarred || f.hide > 0) return;
    f.jarred = true;
    const jar = this.caughtJars[this.jarred];
    if (jar) jar.visible = true;
    this.jarred++;
    this.game.bus.emit('cash', { amount: PAY.petty, reason: 'firefly jarred' });
    this.game.hud.toast(`FIREFLY ${this.jarred}/${NEED}`, `+${PAY.petty} dollars - jarred`);
    if (this.jarred >= NEED) this.finish(true, 'complete');
  }

  private finish(ok: boolean, _why: string) {
    if (!this.active) return;
    this.active = false;
    if (ok) {
      this.wins++;
      try { localStorage.setItem('havocbay-firefly-jar', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
      const bonus = this.scatters === 0 ? PAY.score : PAY.job;
      this.game.bus.emit('cash', { amount: bonus, reason: 'firefly jar complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'firefly-jar' });
      this.game.hud.toast('ALL JARRED', `+${bonus} dollars${this.scatters === 0 ? ' - no scatter!' : ''}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'firefly-jar' });
      this.game.hud.toast('THE LIGHTS WENT OUT', `You jarred ${this.jarred}/${NEED} fireflies`);
    }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0) return;
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.elapsed += dt;
    const p = this.game.player.position;
    const raw = _prev.distanceTo(p) / Math.max(dt, 0.001);
    this.speed += (Math.min(raw, 12) - this.speed) * Math.min(1, dt * 6);
    _prev.copy(p);
    if (this.scatterCd > 0) this.scatterCd -= dt;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const calm = this.speed <= SLOW;

    if (this.active) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.finish(false, 'time'); }
      else if (onFoot) {
        // Fast lunge near a free fly scatters it.
        if (this.speed > FAST && this.scatterCd <= 0) {
          let hit = false;
          for (const f of this.fliesArr) {
            if (f.jarred || f.hide > 0) continue;
            if ((f.x - p.x) ** 2 + (f.z - p.z) ** 2 < 144) { this.scatter(f); hit = true; }
          }
          if (hit) this.onScatter();
        }
        // Jar offer for the nearest free, visible fly within 1.5 m.
        let best: Fly | null = null, bd = 2.25;
        for (const f of this.fliesArr) {
          if (f.jarred || f.hide > 0) continue;
          const d = (f.x - p.x) ** 2 + (f.z - p.z) ** 2;
          if (d < bd) { bd = d; best = f; }
        }
        if (best) {
          const b = best;
          (this.game as any).interact?.offer({
            id: 'firefly-jar-one', x: b.x, y: 1, z: b.z, r: 1.5, priority: 8, hold: 2,
            label: `Hold to jar firefly ${this.jarred + 1}/${NEED} - +${PAY.petty} dollars`,
            act: () => this.jar(b),
          });
        }
        let nf: Fly | null = null, nd = Infinity;
        for (const f of this.fliesArr) if (!f.jarred && f.hide <= 0 && (f.x - p.x) ** 2 + (f.z - p.z) ** 2 < nd) { nd = (f.x - p.x) ** 2 + (f.z - p.z) ** 2; nf = f; }
        if (nf) { this.blip.x = nf.x; this.blip.z = nf.z; this.game.frameBlips.push(this.blip); }
      }
    } else if (this.open() && onFoot) {
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'firefly-jar-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
          label: `Start firefly jarring - entry ${PAY.petty} dollars, ${NEED} jars`,
          act: () => this.start(),
        });
      }
    }

    // Firefly motion: wander, flee from the player, dim while hidden.
    for (let i = 0; i < N_FLIES; i++) {
      const f = this.fliesArr[i];
      if (f.hide > 0) f.hide -= dt;
      if (!f.jarred && f.hide <= 0) {
        const dxp = f.x - p.x, dzp = f.z - p.z;
        const d2 = dxp * dxp + dzp * dzp;
        if (d2 < FLEE_R * FLEE_R && d2 > 0.001) {
          const flee = (1 - Math.sqrt(d2) / FLEE_R) * 2.4;
          f.x += (dxp / Math.sqrt(d2)) * flee * dt;
          f.z += (dzp / Math.sqrt(d2)) * flee * dt;
        }
        f.x += Math.sin(this.elapsed * 0.8 + f.phase) * 0.7 * dt;
        f.z += Math.cos(this.elapsed * 0.6 + f.phase * 1.3) * 0.7 * dt;
        // Slow + close = brighter.
        const close = Math.max(0, 1 - Math.sqrt(d2) / 12);
        f.glow += ((calm ? 0.35 + close * 0.65 : 0.15) - f.glow) * Math.min(1, dt * 2);
      }
      const hidden = f.jarred || f.hide > 0;
      const y = hidden ? -5 : this.gy(f.x, f.z) + 1.1 + Math.sin(this.elapsed * 2.1 + f.phase) * 0.45;
      const s = hidden ? 0.001 : 0.5 + f.glow * 1.5;
      _m.makeScale(s, s, s); _m.setPosition(f.x, y, f.z);
      this.flies.setMatrixAt(i, _m);
      const q = Math.round(f.glow * 4);
      if (q !== f.shownGlow) {
        f.shownGlow = q;
        this.flies.setColorAt(i, _c.setHex(this.active && f.glow > 0.7 ? 0xfff27a : 0xffe94d));
      }
    }
    if (dx * dx + dz * dz < 120 * 120) for (const w of this.watchers) w.update(dt);

    const secs = Math.max(0, Math.ceil(this.timeLeft));
    if (this.active) {
      this.setHud(`FIREFLIES ${this.jarred}/${NEED} - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${calm ? ' - calm, they glow' : ' - too fast!'}`);
    } else if (onFoot && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 144) {
      this.setHud(this.open() ? `FIREFLY JAR - ${NEED} jars, entry ${PAY.petty} dollars` : 'FIREFLY JAR - the lights come out 19:00-23:00');
    } else this.setHud('');
  }

  debug() {
    return { active: this.active, visible: this.group.visible, jarred: this.jarred, scatters: this.scatters, timeLeft: Math.max(0, Math.round(this.timeLeft)), wins: this.wins, flies: N_FLIES };
  }

  dispose() {
    this.disposed = true;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.jarGeo && m.geometry !== this.lidGeo) m.geometry.dispose(); });
    if (this.jarGeo) this.jarGeo.dispose();
    if (this.lidGeo) this.lidGeo.dispose();
    if (this.jarMat) this.jarMat.dispose();
    this.ring?.remove();
    this.flies?.dispose();
    this.posts?.dispose(); this.lampOrbs?.dispose();
    this.hud?.remove();
    delete (this.game as any).fireflyJar;
  }
}
