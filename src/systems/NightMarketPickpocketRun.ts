import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { mats } from '../render/Mats';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

const CX = 164, CZ = 123;
const START = { x: 152, z: 128 }; // idle start marker on the west pavement, clear of the stalls
// Four stalls on the pavements 12 m off the x=164 road, open side to the street:
// west stalls face +x, east stalls face -x. Pocket paths stay on the street / pavements.
const STALLS: { x: number; z: number; rotY: number; text: string; a: number; b: number }[] = [
  { x: 152, z: 132, rotY: Math.PI / 2, text: 'SPICES', a: 0x8d2b33, b: 0xefe4cc },
  { x: 152, z: 137, rotY: Math.PI / 2, text: 'TEA', a: 0x3f5a47, b: 0xefe4cc },
  { x: 176, z: 131, rotY: -Math.PI / 2, text: 'FRUIT', a: 0xd9705a, b: 0xefe4cc },
  { x: 176, z: 137, rotY: -Math.PI / 2, text: 'CANDY', a: 0x5a3550, b: 0xefe4cc },
];
const RUN_S = 240;
const POCKETS = 4;
const HOLD_S = 1;
const BUMP_PENALTY = 10;
const BUMP_R = 3;
const NEAR = 300;
const POCKET_MIN_D = 12;

interface Pocket { x: number; z: number }

export class NightMarketPickpocketRun implements System {
  static anchor = { x: CX, z: 134, r: 70 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private blip: Blip = { x: CX, z: CZ, color: '#ff4d8a', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private running = false;
  private idx = 0;
  private timeLeft = 0;
  private pockets: Pocket[] = [];
  private bumper: CharacterModel | null = null;
  private bumped = false;
  private bumpAngle = 0;
  private visible = false;
  private disposed = false;
  private best = 0;
  private myGeos: THREE.BufferGeometry[] = [];
  private steam: THREE.Mesh[] = [];

  constructor(private game: Game) {
    (game as any).nightMarketPickpocketRun = this;
    this.group.name = 'night-market-pickpocket-run';
    this.game.gfx.scene.add(this.group);
    this.buildStalls();
    for (let i = 0; i < POCKETS; i++) {
      this.rings.push(inst.add('ring', { x: CX, y: 0.07, z: CZ, scale: 2, color: 0xff4d8a, owner: this.group, visible: false }));
    }
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-pickpocket-best') ?? '{}').best) || 0; } catch { /* first run */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.running) this.end(false, 'Busted - you went down'); });
  }

  private inHours(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= 19 || h < 2;
  }

  private marketOpen(): boolean {
    const m = this.game.feature<{ debug(): unknown }>('NightMarket');
    if (m) { try { const d = m.debug() as { active?: boolean } | undefined; if (typeof d?.active === 'boolean') return d.active; } catch { /* fall through */ } }
    return this.inHours();
  }

  private mergeMesh(parts: THREE.BufferGeometry[], mat: THREE.Material) {
    const geo = parts.length ? mergeGeometries(parts.map((g) => (g.index ? g.toNonIndexed() : g)), false) : null; parts.forEach((g) => g.dispose());
    if (!geo) return null;
    this.myGeos.push(geo);
    const m = new THREE.Mesh(geo, mat); m.castShadow = false; m.receiveShadow = true; m.matrixAutoUpdate = false; m.updateMatrix();
    this.group.add(m); return m;
  }
  private buildStalls() {
    for (const s of STALLS) {
      const dir = s.rotY > 0 ? 1 : -1; // west stalls face +x, east face -x
      const fx = s.x + dir * 1.15; // front (street) side
      const bx = s.x - dir * 1.15; // back
      const wood: THREE.BufferGeometry[] = [], brass: THREE.BufferGeometry[] = [], glow: THREE.BufferGeometry[] = [];
      const box = (list: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
        const g = new THREE.BoxGeometry(w, h, d).toNonIndexed(); g.translate(x, y, z); list.push(g);
      };
      // counter + posts + back board
      box(wood, 1.1, 0.9, 2.6, s.x, 0.45, s.z);
      box(wood, 0.08, 2.2, 0.08, bx, 1.1, s.z - 1.2); box(wood, 0.08, 2.2, 0.08, bx, 1.1, s.z + 1.2);
      box(wood, 0.06, 0.5, 2.6, bx - dir * 0.05, 2.0, s.z);
      // striped awning with scalloped front edge, sloping toward the street
      const aParts: THREE.BufferGeometry[] = [], bParts: THREE.BufferGeometry[] = [], scall: THREE.BufferGeometry[] = [];
      for (let i = 0; i < 8; i++) {
        const z = s.z - 1.2 + i * 0.3;
        const g = new THREE.BoxGeometry(1.7, 0.05, 0.3).toNonIndexed();
        g.rotateZ(dir * -0.18); g.translate(s.x + dir * 0.35, 2.35, z);
        (i % 2 ? aParts : bParts).push(g);
        const sc = new THREE.SphereGeometry(0.15, 8, 5, 0, Math.PI * 2, 0, Math.PI / 2);
        sc.rotateZ(Math.PI); sc.translate(fx + dir * 0.18, 2.12, z); scall.push(sc);
      }
      this.mergeMesh(aParts, mats.std({ color: s.a, roughness: 0.8 }));
      this.mergeMesh(bParts, mats.std({ color: s.b, roughness: 0.8 }));
      this.mergeMesh(scall, mats.std({ color: s.a, roughness: 0.8 }));
      // oil lamp: brass base + amber glow globe
      box(brass, 0.22, 0.08, 0.22, fx - dir * 0.2, 0.98, s.z - 1.0);
      const lampG = new THREE.SphereGeometry(0.12, 10, 8); lampG.translate(fx - dir * 0.2, 1.14, s.z - 1.0); glow.push(lampG);
      this.mergeMesh(brass, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.7 }));
      this.mergeMesh(glow, mats.basic({ color: 0xffb45a }));
      if (s.text === 'SPICES') {
        const cols = [0xd9a441, 0xb04a38, 0x7a4a8d, 0x4f7a3a, 0xc2262c, 0x8d6b3a];
        for (let i = 0; i < 6; i++) {
          const z = s.z - 1.0 + i * 0.4, bowl = new THREE.CylinderGeometry(0.18, 0.12, 0.1, 10);
          bowl.translate(fx - dir * 0.15, 0.95, z); brass.push(bowl);
          const cone = new THREE.ConeGeometry(0.14, 0.22, 10); cone.translate(fx - dir * 0.15, 1.11, z);
          this.myGeos.push(cone);
          const cm = new THREE.Mesh(cone, mats.std({ color: cols[i], roughness: 0.9 })); cm.castShadow = false; this.group.add(cm);
        }
        this.mergeMesh(brass, mats.std({ color: 0xb8924e, roughness: 0.35, metalness: 0.7 }));
      } else if (s.text === 'TEA') {
        const copper: THREE.BufferGeometry[] = [], dark: THREE.BufferGeometry[] = [];
        for (let i = 0; i < 3; i++) {
          const z = s.z - 0.9 + i * 0.9;
          const body = new THREE.SphereGeometry(0.26, 12, 8); body.scale(1, 0.8, 1); body.translate(fx - dir * 0.2, 1.06, z); copper.push(body);
          const sp = new THREE.CylinderGeometry(0.035, 0.05, 0.4, 8); sp.rotateZ(dir * -0.9); sp.translate(fx - dir * 0.05, 1.18, z); copper.push(sp);
        }
        // samovar: tall body + pipe
        const body = new THREE.CylinderGeometry(0.2, 0.24, 0.7, 12); body.translate(fx - dir * 0.2, 1.25, s.z + 1.05); copper.push(body);
        const pipe = new THREE.CylinderGeometry(0.035, 0.035, 0.55, 8); pipe.translate(fx - dir * 0.2, 1.85, s.z + 1.05); copper.push(pipe);
        const knob = new THREE.SphereGeometry(0.07, 8, 6); knob.translate(fx - dir * 0.2, 1.62, s.z + 1.05); dark.push(knob);
        this.mergeMesh(copper, mats.std({ color: 0xa8623a, roughness: 0.35, metalness: 0.7 }));
        this.mergeMesh(dark, mats.std({ color: 0x2e3136, roughness: 0.5, metalness: 0.6 }));
        const steamMat = mats.uniqueBasic({ color: 0xf2ead8, transparent: true, opacity: 0.55 });
        const sg = new THREE.SphereGeometry(0.16, 8, 6);
        for (let i = 0; i < 4; i++) {
          const puff = new THREE.Mesh(sg, steamMat); puff.position.set(fx - dir * 0.2, 1.6, s.z + 1.05);
          puff.castShadow = false; this.group.add(puff); this.steam.push(puff);
        }
      } else if (s.text === 'FRUIT') {
        const crates: THREE.BufferGeometry[] = [], fruit: THREE.BufferGeometry[] = [], fig: THREE.BufferGeometry[] = [];
        for (let step = 0; step < 3; step++) {
          box(crates, 0.7, 0.32, 0.9, fx - dir * 0.15, 0.18 + step * 0.34, s.z - 0.6 + step * 0.55);
          for (let k = 0; k < 5; k++) {
            const o = new THREE.SphereGeometry(0.09, 8, 6);
            o.translate(fx - dir * 0.15 + (k % 2 ? 0.18 : -0.18), 0.4 + step * 0.34, s.z - 0.75 + step * 0.55 + Math.floor(k / 2) * 0.35);
            (step === 2 ? fig : fruit).push(o);
          }
        }
        this.mergeMesh(crates, mats.look('wood'));
        this.mergeMesh(fruit, mats.std({ color: 0xe8871e, roughness: 0.55 }));
        this.mergeMesh(fig, mats.std({ color: 0x3d2b3a, roughness: 0.6 }));
      } else { // CANDY: tall glass jars with striped sticks
        const sticks: THREE.BufferGeometry[] = [];
        for (let i = 0; i < 4; i++) {
          const z = s.z - 0.95 + i * 0.65;
          const jar = new THREE.CylinderGeometry(0.2, 0.2, 0.65, 12);
          jar.translate(fx - dir * 0.15, 1.25, z);
          const jm = new THREE.Mesh(jar, mats.std({ color: 0xcfe4e8, roughness: 0.1, transparent: true, opacity: 0.45 }));
          jm.castShadow = false; this.group.add(jm); this.myGeos.push(jar);
          for (let k = 0; k < 3; k++) {
            const st = new THREE.CylinderGeometry(0.025, 0.025, 0.55, 6);
            st.rotateZ(0.15 * (k - 1)); st.translate(fx - dir * 0.15 + (k - 1) * 0.06, 1.35, z + (k - 1) * 0.05); sticks.push(st);
          }
        }
        this.mergeMesh(sticks, mats.std({ color: 0xd9705a, roughness: 0.5 }));
      }
      this.mergeMesh(wood, mats.look('wood'));
    }
  }

  private pickPockets(): Pocket[] {
    const out: Pocket[] = [];
    const peds = ((this.game as any).pedestrians?.peds ?? []) as { position?: THREE.Vector3; alive?: boolean }[];
    const cand: Pocket[] = [];
    for (const p of peds) {
      if (!p.position || p.alive === false) continue;
      const d2 = (p.position.x - CX) ** 2 + (p.position.z - CZ) ** 2;
      if (d2 < 55 * 55) cand.push({ x: p.position.x, z: p.position.z });
    }
    cand.sort((a, b) => ((a.x - CX) ** 2 + (a.z - CZ) ** 2) - ((b.x - CX) ** 2 + (b.z - CZ) ** 2));
    for (const c of cand) {
      if (out.length >= POCKETS) break;
      if (out.some((o) => (o.x - c.x) ** 2 + (o.z - c.z) ** 2 < POCKET_MIN_D * POCKET_MIN_D)) continue;
      out.push(c);
    }
    const fallback: Pocket[] = [
      { x: CX - 18, z: CZ - 4 }, { x: CX - 6, z: CZ + 5 }, { x: CX + 8, z: CZ - 6 }, { x: CX + 20, z: CZ + 4 },
    ];
    for (const f of fallback) {
      if (out.length >= POCKETS) break;
      if (!out.some((o) => Math.abs(o.x - f.x) < 0.5 && Math.abs(o.z - f.z) < 0.5)) out.push(f);
    }
    return out.slice(0, POCKETS);
  }

  private spawnBumper(x: number, z: number) {
    this.removeBumper();
    const m = new CharacterModel(MODELS.man ?? MODELS[Object.keys(MODELS)[0]]);
    m.applyLook(randomLook('casual', false, () => 0.42));
    m.object.position.set(x, 0, z);
    m.whenReady.then(() => { if (!this.disposed && this.bumper === m) m.play('walk', 0); }).catch(() => {});
    this.group.add(m.object);
    this.bumper = m;
  }

  private removeBumper() {
    if (this.bumper) {
      this.group.remove(this.bumper.object);
      this.bumper = null;
    }
  }

  private start() {
    if (this.running || !this.inHours()) return;
    const pockets = this.pickPockets();
    if (pockets.length < POCKETS) { this.game.hud.toast('NO CROWD', 'The market lanes are empty - try again shortly'); return; }
    this.pockets = pockets; this.idx = 0; this.timeLeft = RUN_S; this.running = true; this.bumped = false;
    this.bumpAngle = Math.random() * Math.PI * 2;
    const p = this.game.player.position;
    this.spawnBumper(p.x + Math.cos(this.bumpAngle) * 8, p.z + Math.sin(this.bumpAngle) * 8);
    this.game.bus.emit('mission', { kind: 'start', id: 'night-market-pickpocket', text: 'Pickpocket run - 4 pockets' });
    this.game.hud.toast('PICKPOCKET RUN', `4 wallets in ${RUN_S / 60} minutes - dodge the bumper`);
  }

  private lift() {
    if (!this.running) return;
    const wanted = this.game.wanted.level > 0;
    const pay = wanted ? Math.round(PAY.petty * 1.25) : PAY.petty;
    this.game.bus.emit('cash', { amount: pay, reason: 'pickpocket wallet' });
    this.game.bus.emit('crime', { kind: 'pickpocket', heat: 30, position: this.game.player.position.clone() });
    this.game.hud.toast('WALLET LIFTED', `+${pay} dollars${wanted ? ' (wanted +25%)' : ''} - ${this.idx + 1} of 4`);
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.4, position: this.game.player.position });
    this.idx++;
    this.bumped = false;
    if (this.idx >= POCKETS) this.end(true, 'CLEAN RUN');
    else this.repositionBumper();
  }

  private repositionBumper() {
    if (!this.bumper) return;
    const p = this.game.player.position;
    this.bumper.object.position.set(p.x + Math.cos(this.bumpAngle) * 9, 0, p.z + Math.sin(this.bumpAngle) * 9);
  }

  private end(ok: boolean, why: string) {
    if (!this.running) return;
    this.running = false;
    this.removeBumper();
    for (const r of this.rings) r.setVisible(false);
    if (ok) {
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'pickpocket gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'night-market-pickpocket' });
      this.game.hud.toast('RUN COMPLETE', `${why} - gig payout +${PAY.gig} dollars`);
      if (this.idx > this.best) { this.best = this.idx; try { localStorage.setItem('havocbay-pickpocket-best', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'night-market-pickpocket' });
      this.game.hud.toast('RUN FAILED', why);
    }
    this.setHud('');
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number) {
    if (dt <= 0 || this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const far = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2 > NEAR * NEAR;
    const open = this.inHours();
    this.visible = open && !far;
    this.group.visible = this.visible || this.running;
    if (far && !this.running) { this.setHud(''); return; }
    for (let i = 0; i < this.steam.length; i++) {
      const ph = (this.game.time * 0.35 + i * 0.27) % 1;
      const m = this.steam[i]; m.position.y = 1.9 + ph * 1.1; m.position.x += 0; const s = 1.4 - ph * 0.7; m.scale.set(s, s, s);
    }
    if (!open && !this.running) { this.setHud(''); for (const r of this.rings) r.setVisible(false); return; }
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;

    if (this.running) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.end(false, 'Out of time'); return; }
      // bumper chases, bumps once per pocket
      if (this.bumper) {
        const b = this.bumper.object.position;
        const dx = p.x - b.x, dz = p.z - b.z, d = Math.hypot(dx, dz);
        if (d > 0.1) {
          b.x += (dx / d) * 3.4 * dt; b.z += (dz / d) * 3.4 * dt;
          this.bumper.object.rotation.y = Math.atan2(dx, dz);
        }
        this.bumper.update(dt);
        if (!this.bumped && d < BUMP_R) {
          this.bumped = true; this.timeLeft -= BUMP_PENALTY;
          this.game.wanted.addHeat(15);
          this.game.hud.toast('BUMPPED!', `Caught in the crowd - minus ${BUMP_PENALTY} seconds`);
          this.bumpAngle += Math.PI * 0.7;
          this.repositionBumper();
        }
      }
      const cur = this.pockets[this.idx];
      if (cur) {
        this.blip.x = cur.x; this.blip.z = cur.z;
        this.game.frameBlips.push(this.blip);
        const pulse = 2 + Math.sin(this.game.time * 5) * 0.35;
        this.rings[this.idx].set(cur.x, 0.07, cur.z, pulse);
        this.rings[this.idx].setColor(0xff4d8a);
        this.rings[this.idx].setVisible(true);
        for (let i = 0; i < POCKETS; i++) if (i !== this.idx) this.rings[i].setVisible(false);
        if (onFoot) {
          (this.game as any).interact?.offer({
            id: 'nm-pickpocket-lift', x: cur.x, y: 1, z: cur.z, r: 3.5, priority: 8, hold: HOLD_S,
            label: `Hold to lift wallet ${this.idx + 1} of 4 - +${PAY.petty} dollars${this.game.wanted.level > 0 ? ' (+25% wanted)' : ''}`,
            act: () => this.lift(),
          });
        }
        const mins = Math.floor(Math.max(0, this.timeLeft) / 60);
        const secs = Math.floor(Math.max(0, this.timeLeft) % 60);
        this.setHud(`POCKET ${this.idx + 1}/4 - ${mins}:${String(secs).padStart(2, '0')} left - bumper ${this.bumped ? 'reset' : 'hunting'}${this.game.wanted.level > 0 ? ' - wanted +25%' : ''}`);
      }
      return;
    }

    // idle: start marker + offer on the west pavement, clear of the stalls
    if (onFoot && open) {
      this.rings[0].set(START.x, 0.07, START.z, 2.2 + Math.sin(this.game.time * 3) * 0.3);
      this.rings[0].setColor(0xffd23f);
      this.rings[0].setVisible(!far);
      for (let i = 1; i < POCKETS; i++) this.rings[i].setVisible(false);
      this.blip.x = START.x; this.blip.z = START.z;
      this.game.frameBlips.push(this.blip);
      (this.game as any).interact?.offer({
        id: 'nm-pickpocket-start', x: START.x, y: 1, z: START.z, r: 5, priority: 5, hold: 1,
        label: `Start pickpocket run - 4 wallets, ${PAY.gig} dollars gig pay`,
        act: () => this.start(),
      });
      this.setHud(this.marketOpen() ? 'Night market pocket run - 19:00-02:00' : 'Night market pocket run');
    } else {
      for (const r of this.rings) r.setVisible(false);
      this.setHud('');
    }
  }

  debug() {
    return { active: this.running, visible: this.visible, idx: this.idx, pockets: this.pockets.length, timeLeft: Math.max(0, Math.ceil(this.timeLeft)), bumper: !!this.bumper, best: this.best, open: this.inHours() };
  }

  busy() { return this.running; }

  dispose() {
    this.disposed = true;
    this.running = false;
    this.removeBumper();
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose(); this.myGeos.length = 0; this.steam.length = 0;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).nightMarketPickpocketRun;
  }
}
