import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = -464, CZ = 468, NEAR = 260;
const HUNT_S = 240, HOLD_S = 1.5, FAST_S = 40, GLADE_R = 38;
const GUST_EVERY = 25, GUST_DUR = 3.5, OPEN_H = 18, CLOSE_H = 22;
const TARGETS = 4, AMBIENT = 8, N_FLIES = TARGETS + AMBIENT;
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

function hash(n: number): number { const v = Math.sin(n * 127.1 + 311.7) * 43758.5453; return v - Math.floor(v); }

export class FireflyJarHunt implements System {
  static anchor = { x: CX, z: CZ, r: 110 };
  private group = new THREE.Group();
  private flies!: InstBatch;
  private ring: ReturnType<typeof inst.add> | null = null;
  private disc: ReturnType<typeof inst.add> | null = null;
  private trunks: InstBatch | null = null;
  private canopies: InstBatch | null = null;
  private jars: THREE.Mesh[] = [];
  private jarGeo: THREE.CylinderGeometry | null = null;
  private blip: Blip = { x: CX, z: CZ, color: '#ffe94d', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;

  private active = false;
  private idx = 0;
  private timeLeft = 0;
  private targetAge = 0;
  private elapsed = 0;
  private hz = 0;
  private gustCd = GUST_EVERY;
  private gustActive = 0;
  private cooldown = 0;
  private wins = 0;
  private homes: { x: number; z: number }[] = [];
  private phases: number[] = [];
  private rival: CharacterModel | null = null;
  private rivalMoving = false;

  constructor(private game: Game) {
    (game as any).fireflyJarHunt = this;
    this.group.name = 'firefly-jar-hunt';
    this.game.gfx.scene.add(this.group);
    this.load();
    for (let i = 0; i < N_FLIES; i++) {
      const a = hash(i * 3 + 1) * Math.PI * 2, r = 6 + hash(i * 5 + 2) * GLADE_R;
      this.homes.push({ x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r });
      this.phases.push(hash(i * 7 + 3) * Math.PI * 2);
    }
    this.buildScenery();
    this.flies = inst.batch('sphere', N_FLIES, { owner: this.group, base: new THREE.Matrix4().makeScale(0.14, 0.14, 0.14) });
    this.flies.visible = false;
    this.jarGeo = new THREE.CylinderGeometry(0.2, 0.24, 0.5, 10);
    const jarMat = mats.basic({ color: 0xffe94d, transparent: true, opacity: 0.85 });
    for (let i = 0; i < TARGETS; i++) {
      const jar = new THREE.Mesh(this.jarGeo, jarMat);
      jar.castShadow = false; jar.visible = false; jar.userData.noBatch = true;
      this.group.add(jar); this.jars.push(jar);
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private load() {
    try { this.wins = Number(JSON.parse(localStorage.getItem('havocbay-firefly-jar-hunt') ?? '{}').wins) || 0; } catch { this.wins = 0; }
  }
  private save() {
    try { localStorage.setItem('havocbay-firefly-jar-hunt', JSON.stringify({ wins: this.wins })); } catch { /* private mode */ }
  }

  private buildScenery() {
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 22, color: 0xffe94d, owner: this.group });
    this.disc = inst.add('disc', { x: CX, y: 0.04, z: CZ, scale: 22, color: 0x2e5a1e, owner: this.group });
    const n = 12;
    this.trunks = inst.batch('pole', n, { owner: this.group });
    this.canopies = inst.batch('cone', n, { owner: this.group });
    const roadDist = (v: number) => Math.abs(v - Math.round(v / 82) * 82);
    const trunkHex = [0x5d3a1f, 0x6b4226, 0x7a4a26];
    const crownHex = [0x256b2a, 0x2e7d32, 0x37984a, 0x43a047];
    for (let i = 0; i < n; i++) {
      const a = (i / n) * Math.PI * 2 + hash(i + 9) * 0.4;
      let r = 46 + hash(i + 21) * 12;
      let x = CX + Math.cos(a) * r, z = CZ + Math.sin(a) * r;
      // No tree on a road or pavement: pull in until >= 14 m from every road centre line (multiples of 82).
      while (r > 20 && (roadDist(x) < 14 || roadDist(z) < 14)) { r -= 4; x = CX + Math.cos(a) * r; z = CZ + Math.sin(a) * r; }
      const big = i % 2 === 0;
      _m.makeScale(big ? 0.45 : 0.35, big ? 4.2 : 3.0, big ? 0.45 : 0.35); _m.setPosition(x, 0, z);
      this.trunks.setMatrixAt(i, _m);
      this.trunks.setColorAt(i, _c.setHex(trunkHex[Math.floor(hash(i + 31) * trunkHex.length)]));
      _m.makeScale(big ? 2.3 : 1.6, big ? 5.4 : 3.8, big ? 2.3 : 1.6); _m.setPosition(x, big ? 4.0 : 2.8, z);
      this.canopies.setMatrixAt(i, _m);
      this.canopies.setColorAt(i, _c.setHex(crownHex[Math.floor(hash(i + 41) * crownHex.length)]));
    }
  }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN_H && h < CLOSE_H; }

  private start() {
    if (this.active || this.disposed || !this.open()) return;
    this.active = true; this.idx = 0; this.timeLeft = HUNT_S; this.targetAge = 0;
    this.gustCd = GUST_EVERY; this.gustActive = 0;
    for (const j of this.jars) j.visible = false;
    this.spawnRival();
    this.game.bus.emit('mission', { kind: 'start', id: 'firefly-jar-hunt', text: `Jar 4 fireflies in ${Math.floor(HUNT_S / 60)} minutes` });
    this.game.hud.toast('FIREFLY HUNT', `Jar 4 fireflies - finish pays ${PAY.big} dollars`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: new THREE.Vector3(CX, 1, CZ) });
  }

  private spawnRival() {
    if (this.rival) return;
    const m = new CharacterModel(MODELS.woman);
    m.applyLook(randomLook('casual', true, () => 0.3 + this.idx * 0.05));
    m.object.position.set(CX + 12, 0, CZ - 8);
    m.object.visible = true;
    m.whenReady.then(() => { if (!this.disposed && this.rival === m && this.active) { try { m.play('walk', 0); } catch { /* clip optional */ } } }).catch(() => {});
    this.group.add(m.object);
    this.rival = m; this.rivalMoving = true;
  }

  private removeRival() {
    if (!this.rival) return;
    this.group.remove(this.rival.object);
    this.rival = null; this.rivalMoving = false;
  }

  private scatterCurrent() {
    const a = Math.random() * Math.PI * 2, r = 8 + Math.random() * (GLADE_R - 8);
    this.homes[this.idx] = { x: CX + Math.cos(a) * r, z: CZ + Math.sin(a) * r };
    for (let i = TARGETS; i < N_FLIES; i++) this.phases[i] += Math.random() * Math.PI * 2;
  }

  private jarCurrent() {
    if (!this.active) return;
    const fast = this.targetAge < FAST_S;
    const pay = fast ? PAY.petty * 2 : PAY.petty;
    let penalty = false;
    if (this.gustActive > 0) penalty = true;
    if (this.rival) {
      const dx = this.rival.object.position.x - this.game.player.position.x;
      const dz = this.rival.object.position.z - this.game.player.position.z;
      if (dx * dx + dz * dz < 9) penalty = true;
    }
    const h = this.homes[this.idx];
    const jar = this.jars[this.idx];
    if (jar) { jar.position.set(h.x, 0.25, h.z); jar.visible = true; }
    this.game.bus.emit('cash', { amount: pay, reason: 'firefly jarred' });
    this.game.hud.toast(`FIREFLY ${this.idx + 1}/4 JARRED`, `+${pay} dollars${fast ? ' (under 40 s - double!)' : ''}${penalty ? ' - gust / rival: -10 s' : ''}`);
    if (penalty) { this.timeLeft -= 10; this.game.hud.toast('SCATTERED', 'The flock costs you 10 seconds'); }
    this.idx++;
    if (this.idx >= TARGETS) { this.finish(true); return; }
    this.targetAge = 0; this.rivalMoving = true;
  }

  private finish(ok: boolean) {
    this.active = false; this.gustActive = 0; this.cooldown = 6;
    this.removeRival();
    if (ok) {
      this.wins++; this.save();
      this.game.bus.emit('cash', { amount: PAY.big, reason: 'firefly jar hunt complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'firefly-jar-hunt' });
      this.game.hud.toast('ALL JARRED', `+${PAY.big} dollars - you keep the light`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'firefly-jar-hunt' });
      this.game.hud.toast('DUSK SCATTERS THEM', `You jarred ${this.idx}/4 fireflies`);
    }
  }

  busy() { return this.active; }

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
    const open = this.open();
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const fliesOn = open || this.active;
    if (this.flies.visible !== fliesOn) this.flies.visible = fliesOn;

    if (this.cooldown > 0) this.cooldown -= dt;
    if (this.gustActive > 0) this.gustActive -= dt;

    if (this.active) {
      this.timeLeft -= dt; this.targetAge += dt;
      if (!open || this.timeLeft <= 0) { this.finish(false); }
      else {
        this.hz += dt;
        if (this.hz >= 1) {
          this.hz = 0; this.gustCd -= 1;
          if (this.gustCd <= 0) {
            this.gustCd = GUST_EVERY; this.gustActive = GUST_DUR;
            this.scatterCurrent();
            this.game.hud.toast('DAWN GUST', 'The flock scatters - jarring now costs 10 seconds');
          }
        }
        const p = this.game.player.position;
        this.blip.x = this.homes[this.idx].x; this.blip.z = this.homes[this.idx].z;
        this.game.frameBlips.push(this.blip);
        if (onFoot) {
          const h = this.homes[this.idx];
          const ddx = p.x - h.x, ddz = p.z - h.z;
          if (ddx * ddx + ddz * ddz < 12.25) {
            const fast = this.targetAge < FAST_S;
            (this.game as any).interact?.offer({
              id: 'firefly-jar-target', x: h.x, y: 1.2, z: h.z, r: 3.5, priority: 7, hold: HOLD_S,
              label: `Hold to jar firefly ${this.idx + 1}/4 - ${fast ? PAY.petty * 2 : PAY.petty} dollars${fast ? ' (double)' : ''}${this.gustActive > 0 ? ' (gust!)' : ''}`,
              act: () => this.jarCurrent(),
            });
          }
        }
      }
    } else if (open && onFoot && this.cooldown <= 0) {
      const p = this.game.player.position;
      if ((p.x - CX) ** 2 + (p.z - CZ) ** 2 < 36) {
        (this.game as any).interact?.offer({
          id: 'firefly-jar-start', x: CX, y: 1, z: CZ, r: 6, priority: 5, hold: 1,
          label: `Start firefly jar hunt - 4 fireflies, finish pays ${PAY.big} dollars`,
          act: () => this.start(),
        });
      }
    }

    if (this.active && this.rival) {
      const r = this.rival.object;
      const h = this.homes[this.idx];
      const ddx = h.x - r.position.x, ddz = h.z - r.position.z;
      const dist = Math.hypot(ddx, ddz);
      if (dist > 1.4) {
        const step = Math.min(dist - 1.2, 2.6 * dt);
        r.position.x += (ddx / dist) * step; r.position.z += (ddz / dist) * step;
        r.rotation.y = Math.atan2(ddx, ddz);
      }
      this.rival.update(dt);
    }

    if (fliesOn) {
      this.elapsed += dt;
      for (let i = 0; i < N_FLIES; i++) {
        const home = this.homes[i];
        const ph = this.phases[i];
        const isCurrent = this.active && i === this.idx;
        const caught = this.active && i < this.idx;
        const x = home.x + Math.sin(this.elapsed * 0.9 + ph) * 1.6;
        const z = home.z + Math.cos(this.elapsed * 0.7 + ph * 1.3) * 1.6;
        const y = 1.2 + Math.sin(this.elapsed * 2.1 + ph) * 0.5;
        if (caught) { _m.makeScale(0.001, 0.001, 0.001); _m.setPosition(x, -5, z); this.flies.setMatrixAt(i, _m); continue; }
        const pulse = isCurrent ? 1.6 + Math.sin(this.elapsed * 6) * 0.5 : 1;
        _m.makeScale(pulse, pulse, pulse); _m.setPosition(x, y, z);
        this.flies.setMatrixAt(i, _m);
        if (isCurrent) this.flies.setColorAt(i, _c.setHex(0xffe94d));
        else if (i < TARGETS) this.flies.setColorAt(i, _c.setHex(0x9be15a));
        else this.flies.setColorAt(i, _c.setHex(0xc8ff7a));
      }
    }

    const secs = Math.max(0, Math.ceil(this.timeLeft));
    if (this.active) {
      this.setHud(`FIREFLY HUNT - ${this.idx}/4 jarred - ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')} left${this.gustActive > 0 ? ' - GUST!' : ''} - finish pays ${PAY.big} dollars`);
    } else if (open) {
      this.setHud(`FIREFLY GLADE - hunt 18:00-22:00, on foot - finish pays ${PAY.big} dollars${this.wins ? ` - hunts won ${this.wins}` : ''}`);
    } else {
      this.setHud('FIREFLY GLADE - the flock comes out 18:00-22:00');
    }
  }

  debug() {
    return { active: this.active, visible: this.group.visible, idx: this.idx, timeLeft: Math.max(0, Math.round(this.timeLeft)), gust: this.gustActive > 0, rival: !!this.rival, wins: this.wins };
  }

  dispose() {
    this.disposed = true;
    this.removeRival();
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && m.geometry !== this.jarGeo) m.geometry.dispose(); });
    if (this.jarGeo) this.jarGeo.dispose();
    this.ring?.remove(); this.disc?.remove();
    this.trunks?.dispose(); this.canopies?.dispose(); this.flies.dispose();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).fireflyJarHunt;
  }
}
