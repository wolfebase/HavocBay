import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { mats } from '../render/Mats';
import { inst, type InstBatch, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';

const CX = -294, CZ = -70;            // desk strip moved +20 m east and +12 m north (x -294 is 34 m off the x = -328 road, z -70 is 12 m off the z = -82 road)
const DESK = { x: -294, z: -70 };     // 34 m off the x = -328 road centre, 12 m off the z = -82 road
const BARREL = { x: -294, z: -66 };    // master-key point, 4 m from the desk
const NEAR = 300;
const RUN_S = 180;
const CHEAP_PRICE = 20, MASTER_PRICE = 150;
const LOCK_POS: { x: number; z: number }[] = [
  { x: -314, z: -68 }, { x: -340, z: -68 }, { x: -314, z: -96 }, { x: -340, z: -96 }, { x: -260, z: -96 },
];
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

interface Lock { x: number; z: number; strength: number; opened: boolean; }

export class KeyThatIsnt implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private disposed = false;
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private blip: Blip = { x: DESK.x, z: DESK.z, color: '#ffd23f', size: 9 };
  private locks!: InstBatch;
  private ring!: InstHandle;
  private keyMesh: THREE.Mesh | null = null;
  private keyMat = mats.unique({ color: 0xd8b13a, roughness: 0.35, metalness: 0.85, emissive: 0x221a00 });
  private locksState: Lock[] = [];
  private shownColor: number[] = [];
  private running = false;
  private timeLeft = 0;
  private opened = 0;
  private cheapKeys: number[] = [];       // key grades 1..3, front = next key tried
  private hasMaster = false;
  private useMaster = false;              // toggled at the barrel
  private attemptCd = 0;
  private hzAcc = 0;
  private blipLock = 0;
  private keyLock = -1;                   // lock the floating key hovers over
  private keySpin = 0;
  private peds: CharacterModel[] = [];
  private pedHome: { x: number; z: number }[] = [];
  private pedT = 0;
  private best = 0;
  private cityPeds = 0;

  constructor(private game: Game) {
    (game as any).keyThatIsnt = this;
    this.group.name = 'key-that-isnt';
    this.group.userData.hero = true;
    this.game.gfx.scene.add(this.group);
    void (this.game as any).pedestrians?.peds; // city peds checked first; local guards below are the guarantee
    try { this.cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0; } catch { this.cityPeds = 0; }
    this.load();
    this.build();
    this.makePeds();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
  }

  private build(): void {
    props.add(this.group, 'desk', { x: DESK.x, z: DESK.z, rotY: -Math.PI / 2, text: 'KEYS', color: 0xffd23f });
    props.add(this.group, 'lamp', { x: DESK.x + 1.5, z: DESK.z + 1.5 });
    props.add(this.group, 'lamp', { x: -340, z: -68 });
    props.add(this.group, 'neon', { x: DESK.x, y: 4.2, z: DESK.z, rotY: -Math.PI / 2, text: 'KEYS', color: 0xffd23f });
    props.add(this.group, 'barrels', { x: BARREL.x, z: BARREL.z, rotY: 0.4, color: 0xffd23f });
    props.add(this.group, 'crates', { x: DESK.x + 2.5, z: DESK.z - 2, rotY: -0.25, color: 0x8a6a40 });
    props.add(this.group, 'bench', { x: DESK.x + 1, z: DESK.z - 3.5, rotY: 0.15 });
    this.ring = inst.add('ring', { x: DESK.x, y: 0.06, z: DESK.z, scale: 2, color: 0xffd23f, owner: this.group });
    this.locks = inst.batch('box', LOCK_POS.length, { owner: this.group, base: new THREE.Matrix4().makeScale(0.9, 0.6, 0.9) });
    for (let i = 0; i < LOCK_POS.length; i++) {
      _m.makeTranslation(LOCK_POS[i].x, 0.35, LOCK_POS[i].z);
      this.locks.setMatrixAt(i, _m);
      this.locks.setColorAt(i, _c.setHex(0xffd23f));
    }
    // one floating key mesh: shaft + bow + teeth, merged, spun above the next lock
    const parts: THREE.BufferGeometry[] = [];
    const shaft = new THREE.BoxGeometry(0.06, 0.06, 0.55).toNonIndexed(); shaft.translate(0, 0, 0.1); parts.push(shaft);
    const bow = new THREE.TorusGeometry(0.11, 0.03, 6, 12).toNonIndexed(); bow.translate(0, 0, -0.22); parts.push(bow);
    for (const tz of [0.05, 0.16]) { const t = new THREE.BoxGeometry(0.05, 0.14, 0.06).toNonIndexed(); t.translate(0.05, 0.07, tz); parts.push(t); }
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.keyMesh = new THREE.Mesh(geo, this.keyMat);
      this.keyMesh.castShadow = false; this.keyMesh.visible = false;
      this.group.add(this.keyMesh);
    }
  }

  private makePeds(): void {
    const spots = [
      { x: DESK.x - 1.2, z: DESK.z + 1, yaw: -Math.PI / 2, kind: 'worker' as const, female: false },
      { x: -315, z: -68, yaw: Math.PI, kind: 'gang' as const, female: false },
      { x: -315, z: -96, yaw: 0, kind: 'police' as const, female: true },
    ];
    for (let i = 0; i < spots.length; i++) {
      const m = new CharacterModel(MODELS[i % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(spots[i].kind, spots[i].female, () => 0.3 + i * 0.17));
      m.object.position.set(spots[i].x, 0, spots[i].z);
      m.object.rotation.y = spots[i].yaw;
      m.whenReady.then(() => { if (!this.disposed) m.play('idle', 0); }).catch(() => {});
      this.group.add(m.object);
      this.peds.push(m);
      this.pedHome.push({ x: spots[i].x, z: spots[i].z });
    }
  }

  private openNow(): boolean { const h = this.game.gfx.timeOfDay; return h >= 19 || h < 2; }
  busy(): boolean { return this.running; }
  start(): void { if (!this.running) this.startRun(); }
  stop(pass = false): void {
    if (!this.running) return;
    this.running = false;
    this.setHud('');
    if (this.opened > this.best) { this.best = this.opened; this.save(); }
    this.game.bus.emit('mission', { kind: pass ? 'pass' : 'fail', id: 'key-that-isnt' });
    this.refreshLocks(true);
  }
  cancel(): void { this.stop(false); }

  private startRun(): void {
    this.locksState = LOCK_POS.map((p, i) => ({ x: p.x, z: p.z, strength: [1, 2, 3, 2, 1][i], opened: false }));
    // shuffle strengths so the strong lock hides among the easy ones
    for (let i = this.locksState.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); const s = this.locksState[i].strength; this.locksState[i].strength = this.locksState[j].strength; this.locksState[j].strength = s; }
    this.cheapKeys = [1, 1, 2, 3].sort(() => Math.random() - 0.5);
    this.hasMaster = false; this.useMaster = false;
    this.running = true; this.timeLeft = RUN_S; this.opened = 0; this.attemptCd = 0; this.blipLock = 0; this.keyLock = -1;
    this.refreshLocks(true);
    this.game.bus.emit('mission', { kind: 'start', id: 'key-that-isnt', text: 'Cheap keys first - 5 locks' });
    this.game.hud.toast('KEY RUN', '5 locks, 180 seconds. Cheap keys first!');
  }

  private refreshLocks(force: boolean): void {
    for (let i = 0; i < LOCK_POS.length; i++) {
      const st = this.locksState[i];
      const col = !st ? 0xffd23f : st.opened ? 0x3cdc5a : (this.running && i === this.blipLock ? 0xff8c2a : 0xffd23f);
      if (force || this.shownColor[i] !== col) { this.shownColor[i] = col; this.locks.setColorAt(i, _c.setHex(col)); }
    }
  }

  private pay(n: number, reason: string): void { this.game.bus.emit('cash', { amount: n, reason }); }
  private charge(n: number, reason: string): boolean {
    if (this.game.player.cash < n) { this.game.hud.toast('NOT ENOUGH CASH', `${n} dollars needed`); return false; }
    this.pay(-n, reason); return true;
  }

  private buyCheap(): void {
    if (!this.running || !this.charge(CHEAP_PRICE, 'cheap key')) return;
    const grade = 1 + Math.floor(Math.random() * 3);
    this.cheapKeys.push(grade);
    this.game.hud.toast('CHEAP KEY', `Grade ${grade} key - keep it or try it`);
  }

  private buyMaster(): void {
    if (!this.running || this.hasMaster || !this.charge(MASTER_PRICE, 'master key')) return;
    this.hasMaster = true; this.useMaster = false;
    this.game.hud.toast('MASTER KEY', 'Always works. Save it for the hard lock.');
  }

  private tryLock(lock: Lock, idx: number): void {
    if (this.attemptCd > 0) return;
    this.attemptCd = 1.2;
    if (this.useMaster && this.hasMaster) {
      this.openLock(lock, idx, true); return;
    }
    if (!this.cheapKeys.length) { this.game.hud.toast('NO CHEAP KEYS', 'Buy one at the desk, or the master key'); return; }
    const grade = this.cheapKeys.shift()!;
    if (grade >= lock.strength) {
      this.openLock(lock, idx, false);
    } else {
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      this.game.hud.toast('KEY SNAPPED', `Grade ${grade} key broke on a stronger lock - 10 seconds gone`);
    }
  }

  private openLock(lock: Lock, idx: number, master: boolean): void {
    lock.opened = true; this.opened++;
    this.pay(PAY.job, 'lock opened');
    this.game.hud.toast(master ? 'MASTER WORKED' : 'LOCK OPEN', `+${PAY.job} dollars (${this.opened}/5)`);
    if (master) {
      try { this.game.wanted?.addHeat?.(50); } catch { /* wanted optional */ }
      this.game.bus.emit('crime', { kind: 'master-key', heat: 30, position: this.game.player.position.clone() });
    }
    this.blipLock = this.locksState.findIndex((l) => !l.opened);
    this.refreshLocks(false);
    if (this.opened >= 5) {
      this.pay(PAY.gig, 'all locks');
      this.game.hud.toast('GIG BANKED', `All 5 locks - +${PAY.gig} dollars`);
      this.stop(true);
    }
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const d = Math.min(dt, 0.05);
    if (this.attemptCd > 0) this.attemptCd -= d;
    if (this.running) {
      this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.timeLeft = 0; this.game.hud.toast('TIME UP', `${this.opened}/5 locks opened`); this.stop(false); }
    }
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) { this.setHud(''); return; }

    // 1 Hz: pick the next lock to blip / hover the key over
    this.hzAcc += d;
    if (this.hzAcc >= 1) {
      this.hzAcc = 0;
      if (this.running) this.blipLock = this.locksState.findIndex((l) => !l.opened);
      this.refreshLocks(false);
    }

    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const inter = (this.game as any).interact;
    const nearDesk = (p.x - DESK.x) ** 2 + (p.z - DESK.z) ** 2 < 20.25;
    const nearBarrel = (p.x - BARREL.x) ** 2 + (p.z - BARREL.z) ** 2 < 6.25;

    if (this.running) {
      this.blip.x = this.blipLock >= 0 ? this.locksState[this.blipLock].x : DESK.x;
      this.blip.z = this.blipLock >= 0 ? this.locksState[this.blipLock].z : DESK.z;
      this.game.frameBlips.push(this.blip);
      const nextKey = this.cheapKeys.length ? `next cheap key grade ${this.cheapKeys[0]}` : 'no cheap keys left';
      this.setHud(`KEYS ${this.opened}/5 - ${Math.ceil(this.timeLeft)}s - ${nextKey}${this.hasMaster ? (this.useMaster ? ' - MASTER MODE' : ' - master in pocket') : ''}`);
      if (onFoot) {
        for (let i = 0; i < this.locksState.length; i++) {
          const l = this.locksState[i]; if (l.opened) continue;
          if ((p.x - l.x) ** 2 + (p.z - l.z) ** 2 < 12.25) {
            inter?.offer({ id: `key-that-isnt-lock-${i}`, x: l.x, y: 1, z: l.z, r: 3.5, priority: 5,
              label: this.useMaster && this.hasMaster ? 'Use master key' : `Try ${nextKey}`,
              act: () => this.tryLock(l, i) });
          }
        }
        if (nearDesk) inter?.offer({ id: 'key-that-isnt-buy-cheap', x: DESK.x, y: 1, z: DESK.z, r: 4.5, priority: 4,
          label: `Buy cheap key - ${CHEAP_PRICE} dollars`, act: () => this.buyCheap() });
        if (nearBarrel) {
          if (!this.hasMaster) inter?.offer({ id: 'key-that-isnt-buy-master', x: BARREL.x, y: 1, z: BARREL.z, r: 2.5, priority: 5,
            label: `Buy master key - ${MASTER_PRICE} dollars`, act: () => this.buyMaster() });
          else inter?.offer({ id: 'key-that-isnt-master-mode', x: BARREL.x, y: 1, z: BARREL.z, r: 2.5, priority: 5,
            label: this.useMaster ? 'Master mode: ON (tap to use cheap keys)' : 'Master mode: OFF (tap to use master key)',
            act: () => { this.useMaster = !this.useMaster; } });
        }
      }
    } else {
      if (onFoot && nearDesk) {
        if (this.openNow()) inter?.offer({ id: 'key-that-isnt-start', x: DESK.x, y: 1, z: DESK.z, r: 4.5, priority: 4,
          label: `Start key run - 5 locks, ${RUN_S}s`, act: () => this.startRun() });
        else this.setHud('KEYS SHOP - open 19:00-02:00');
      } else this.setHud('');
    }

    // floating key hovers the next lock, one mesh, tinted by mode
    if (this.keyMesh && this.running && this.blipLock >= 0) {
      const l = this.locksState[this.blipLock];
      if (this.keyLock !== this.blipLock) { this.keyLock = this.blipLock; this.keyMesh.position.set(l.x, 1.2, l.z); }
      this.keySpin += d * 2.2;
      this.keyMesh.rotation.y = this.keySpin;
      this.keyMesh.position.y = 1.2 + Math.sin(this.keySpin * 2) * 0.12;
      this.keyMat.color.setHex(this.useMaster && this.hasMaster ? 0xffc21f : 0xb8b8c8);
      this.keyMesh.visible = true;
    } else if (this.keyMesh) this.keyMesh.visible = false;

    // guards: idle at home, two drift a few metres; only animate when close
    const camD2 = (cam.x - CX) ** 2 + (cam.z - CZ) ** 2;
    if (camD2 < 120 * 120) {
      this.pedT += d;
      for (let i = 0; i < this.peds.length; i++) {
        const m = this.peds[i], home = this.pedHome[i];
        if (i > 0) {
          const wob = Math.sin(this.pedT * 0.25 + i * 2.1) * 2.2;
          m.object.position.set(home.x + wob, 0, home.z + Math.cos(this.pedT * 0.2 + i) * 1.6);
          m.object.rotation.y = Math.atan2(Math.cos(this.pedT * 0.25 + i * 2.1), -Math.sin(this.pedT * 0.2 + i));
          m.locomote(0.8);
        }
        m.update(d);
      }
    }
  }

  debug() {
    return { active: this.running, visible: this.group.visible, opened: this.opened, timeLeft: Math.ceil(this.timeLeft),
      cheapKeys: this.cheapKeys.length, hasMaster: this.hasMaster, useMaster: this.useMaster, open: this.openNow(),
      cityPeds: this.cityPeds, localPeds: this.peds.length, best: this.best, x: CX, z: CZ };
  }

  private load(): void { try { this.best = Number(JSON.parse(localStorage.getItem('havocbay-key-that-isnt') ?? '{}').best) || 0; } catch { this.best = 0; } }
  private save(): void { try { localStorage.setItem('havocbay-key-that-isnt', JSON.stringify({ best: this.best })); } catch { /* private mode */ } }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.setHud(''); this.hud?.remove(); this.hud = null;
    this.locks?.dispose();
    this.ring?.remove();
    if (this.keyMesh) { this.keyMesh.geometry.dispose(); this.keyMesh = null; }
    this.keyMat.dispose();
    this.peds = [];
    this.game.gfx.scene.remove(this.group); // prop / character geometries are shared and cached; batch handles above own the rest
    delete (this.game as any).keyThatIsnt;
  }
}
