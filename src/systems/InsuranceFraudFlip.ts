/**
 * S881 - Insurance Fraud Flip: stage the crash, keep the claim.
 *
 * At a marked barrier lot (316, -140) on the pavement of street x=328,
 * 09:00-19:00, an interact offer starts a 3-minute claim. Steal any car,
 * drive it to the blipped barrier in street x=328 at (328, -140)
 * and hold 2 s to stage a crash: each staged crash pays PAY.petty, three staged
 * crashes bank PAY.gig. A different car is needed for each crash. If
 * game.wanted.level >= 2 at staging time the insurer investigates: heat rises
 * 0.5 star (addHeat(50)) and that crash pays half, and the gig bonus is halved
 * if any crash in the claim was investigated. Payouts go through
 * game.feature('VehicleInsurance') when it exposes a fraud claim API, else
 * game.bus 'cash'. One blip, no extra cars, skip outside hours.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle, type InstBatch } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';
import type { Vehicle } from '../entities/Vehicle';

const LOT_X = 316, LOT_Z = -140; // pavement of street x=328 (old 287,-123 alley / centre 287,-102 inside a building)
const BAR_X = 328, BAR_Z = -140; // barrier across street x=328, shown only while a claim runs
const CX = LOT_X, CZ = LOT_Z;
const NEAR = 260;
const OPEN_H = 9, CLOSE_H = 19;
const CLAIM_SECONDS = 180;
const NEED = 3;
const STAGE_HOLD = 2;
const STAGE_R = 6;
const START_R = 6;
const CRASH_SOUND = '/assets/audio/kenney-impact-sounds/impactGlass_heavy_001.ogg';
const STORE_KEY = 'havocbay-insurance-fraud-flip';

export class InsuranceFraudFlip implements System {
  static anchor = { x: CX, z: CZ, r: 80 };

  private group = new THREE.Group();
  private geos: THREE.BufferGeometry[] = [];
  private startRing!: InstHandle;
  private barRing!: InstHandle;
  private cones: InstBatch | null = null;
  private barMesh: THREE.Mesh | null = null;
  private barPad: THREE.Mesh | null = null;
  private barShown = false;
  private blip: Blip = { x: BAR_X, z: BAR_Z, color: '#ff8830', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private running = false;
  private timeLeft = 0;
  private staged = 0;
  private investigated = false;
  private lastCar: Vehicle | null = null;
  private claimsDone = 0;
  private bestStaged = 0;

  constructor(private game: Game) {
    (game as any).insuranceFraudFlip = this;
    this.group.name = 'insurance-fraud-flip';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.startRing = inst.add('ring', { x: LOT_X, y: 0.06, z: LOT_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.barRing = inst.add('ring', { x: BAR_X, y: 0.06, z: BAR_Z, scale: 2.6, color: 0xff8830, owner: this.group });
    this.cones = inst.batch(prop('coneUnit'), 8, { owner: this.group, base: new THREE.Matrix4().makeScale(0.55, 0.55, 0.55) });
    const m = new THREE.Matrix4();
    const spots: Array<[number, number]> = [
      [BAR_X - 2, BAR_Z - 5], [BAR_X + 2, BAR_Z - 5], [BAR_X - 2, BAR_Z + 5], [BAR_X + 2, BAR_Z + 5],
      [BAR_X - 2, BAR_Z - 3], [BAR_X + 2, BAR_Z + 3], [LOT_X - 4, LOT_Z - 3], [LOT_X + 4, LOT_Z - 3],
    ];
    const coneCol = new THREE.Color();
    for (let i = 0; i < spots.length; i++) {
      m.makeTranslation(spots[i][0], 0.35, spots[i][1]);
      this.cones.setMatrixAt(i, m);
      this.cones.setColorAt(i, coneCol.set(i % 2 ? 0xff7722 : 0xffffff));
    }
    this.setBarVisible(false);
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
  }

  private load(): void {
    try {
      const s = JSON.parse(localStorage.getItem(STORE_KEY) ?? '{}') as { claims?: number; best?: number };
      this.claimsDone = Math.max(0, Math.floor(Number(s.claims) || 0));
      this.bestStaged = Math.max(0, Math.floor(Number(s.best) || 0));
    } catch { /* first run */ }
  }

  private save(): void {
    try { localStorage.setItem(STORE_KEY, JSON.stringify({ claims: this.claimsDone, best: this.bestStaged })); } catch { /* private mode */ }
  }

  private build(): void {
    // Lot dressing: PropKit stall / neon / sign / lamp (no plain-colour boxes).
    // The road barrier is a separate mesh, shown only while a claim runs.
    props.add(this.group, 'stall', { x: LOT_X - 6, z: LOT_Z + 3, rotY: Math.PI / 2, text: 'CLAIMS', color: 0xd96a1e });
    props.add(this.group, 'neon', { x: LOT_X, y: 4.2, z: LOT_Z - 2, rotY: Math.PI / 2, text: 'FRAUD?', color: 0xff8830 });
    props.add(this.group, 'sign', { x: LOT_X + 3, z: LOT_Z - 2, rotY: Math.PI / 2, text: 'STAGE\nIT', color: 0xff8830 });
    props.add(this.group, 'lamp', { x: LOT_X - 2, z: LOT_Z + 4, color: 0xffd98a });
    props.add(this.group, 'crates', { x: LOT_X - 3, z: LOT_Z + 5, rotY: 0.3, color: 0xd96a1e });
    // Road barrier: its own mesh, hidden until a claim runs. Spans street x=328 (along z).
    const bparts: THREE.BufferGeometry[] = [];
    const badd = (w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d).toNonIndexed();
      g.translate(x, y, z);
      bparts.push(g);
    };
    badd(0.6, 1.1, 10, BAR_X, 0.55, BAR_Z - 1.2);
    badd(0.6, 1.1, 10, BAR_X, 0.55, BAR_Z + 1.2);
    badd(0.6, 2.2, 0.6, BAR_X, 1.1, BAR_Z - 5.4);
    badd(0.6, 2.2, 0.6, BAR_X, 1.1, BAR_Z + 5.4);
    const bgeo = mergeGeometries(bparts, false);
    bparts.forEach((g) => g.dispose());
    if (bgeo) {
      this.geos.push(bgeo);
      const bm = new THREE.Mesh(bgeo, mats.std({ color: 0xd96a1e, roughness: 0.7 }));
      bm.castShadow = false; bm.receiveShadow = true;
      bm.matrixAutoUpdate = false; bm.updateMatrix();
      bm.visible = false;
      this.barMesh = bm;
      this.group.add(bm);
    }
    // Pads under both markers.
    const padGeo = new THREE.PlaneGeometry(8, 6).toNonIndexed();
    padGeo.rotateX(-Math.PI / 2);
    this.geos.push(padGeo);
    const pad = new THREE.Mesh(padGeo, mats.std({ color: 0x4a4f55, roughness: 0.95 }));
    pad.position.set(LOT_X, 0.02, LOT_Z); pad.receiveShadow = true;
    this.group.add(pad);
    const pad2Geo = new THREE.PlaneGeometry(6, 12).toNonIndexed();
    pad2Geo.rotateX(-Math.PI / 2);
    this.geos.push(pad2Geo);
    const pad2 = new THREE.Mesh(pad2Geo, mats.std({ color: 0x55524a, roughness: 0.95 }));
    pad2.position.set(BAR_X, 0.02, BAR_Z); pad2.receiveShadow = true;
    pad2.visible = false;
    this.barPad = pad2;
    this.group.add(pad2);
  }

  private setBarVisible(v: boolean): void {
    this.barShown = v;
    if (this.barMesh) this.barMesh.visible = v;
    if (this.barPad) this.barPad.visible = v;
    if (this.cones) for (let i = 0; i < this.cones.handles.length; i++) this.cones.handles[i]?.setVisible(v || i >= 6);
  }

  private open(): boolean {
    const h = this.game.gfx.timeOfDay;
    return h >= OPEN_H && h < CLOSE_H;
  }

  private pay(amount: number, reason: string): void {
    const vi = this.game.feature<Record<string, unknown>>('VehicleInsurance');
    const names = ['fraudPayout', 'fileFraudClaim', 'payFraudClaim', 'payoutFraudClaim', 'claimFraud'];
    for (const n of names) {
      const fn = vi?.[n];
      if (typeof fn === 'function') {
        try {
          (fn as (a: number, r: string) => void).call(vi, amount, reason);
          return;
        } catch { /* fall through to cash bus */ }
      }
    }
    this.game.bus.emit('cash', { amount, reason });
  }

  private startClaim(): void {
    if (this.running || this.game.dead || !this.open()) return;
    this.running = true;
    this.setBarVisible(true);
    this.timeLeft = CLAIM_SECONDS;
    this.staged = 0;
    this.investigated = false;
    this.lastCar = null;
    this.game.bus.emit('mission', { kind: 'start', id: 'insurance-fraud-flip', text: 'Stage 3 crashes at the barrier' });
    this.game.hud.toast('CLAIM OPEN', `3 crashes in ${CLAIM_SECONDS / 60} minutes - steal a car, hit the blipped barrier`);
    (this.game as any).audio?.play?.(CRASH_SOUND, { volume: 0.4, position: new THREE.Vector3(LOT_X, 1, LOT_Z) });
  }

  private stageCrash(): void {
    if (!this.running) return;
    const car = this.game.player.vehicle;
    if (!car || car === this.lastCar || this.game.dead) return;
    const wantedLevel = this.game.wanted?.level ?? 0;
    const investigated = wantedLevel >= 2;
    if (investigated) {
      this.investigated = true;
      try { this.game.wanted.addHeat(50); } catch { /* wanted optional */ }
    }
    const due = investigated ? Math.floor(PAY.petty / 2) : PAY.petty;
    this.pay(due, `insurance-fraud-crash:${this.staged + 1}`);
    this.staged++;
    this.lastCar = car;
    (this.game as any).audio?.play?.(CRASH_SOUND, { volume: 0.7, position: new THREE.Vector3(BAR_X, 1, BAR_Z) });
    if (this.staged >= NEED) { this.finish(true); return; }
    this.game.hud.toast(investigated ? 'INVESTIGATED' : 'CRASH STAGED',
      investigated ? `+${due} dollars (half pay) - heat +0.5 star - ${this.staged}/${NEED}` : `+${due} dollars - ${this.staged}/${NEED} - steal another car`);
    this.setHud('');
  }

  private finish(ok: boolean): void {
    const staged = this.staged;
    this.running = false;
    this.setBarVisible(false);
    this.bestStaged = Math.max(this.bestStaged, staged);
    if (ok) {
      this.claimsDone++;
      const gig = this.investigated ? Math.floor(PAY.gig / 2) : PAY.gig;
      this.pay(gig, 'insurance-fraud-gig');
      this.game.bus.emit('mission', { kind: 'pass', id: 'insurance-fraud-flip' });
      this.game.hud.toast('GIG CLAIM BANKED', `+${gig} dollars${this.investigated ? ' (halved - investigated)' : ' - clean claim, full pay'}`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'insurance-fraud-flip' });
      this.game.hud.toast('CLAIM LAPSED', `Time ran out - ${staged}/${NEED} crashes staged, petty pay kept`);
    }
    this.lastCar = null;
    this.setHud('');
    this.save();
  }

  private setHud(s: string): void {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  update(dt: number): void {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    const near = dx * dx + dz * dz < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    if (this.barShown !== this.running) this.setBarVisible(this.running);
    const pulse = 1 + Math.sin(this.game.time * 3.5) * 0.12;
    this.startRing.set(LOT_X, 0.06, LOT_Z, 2.2 * pulse);
    this.barRing.set(BAR_X, 0.06, BAR_Z, 2.6 * (this.running ? 1 + Math.sin(this.game.time * 6) * 0.15 : pulse));
    this.barRing.setVisible(this.running);
    this.startRing.setVisible(!this.running);
    const p = this.game.player;
    if (!p || this.game.dead) return;

    if (!this.running) {
      if (!this.open()) {
        if ((p.position.x - LOT_X) ** 2 + (p.position.z - LOT_Z) ** 2 < START_R * START_R) {
          this.setHud(`BARRIER LOT CLOSED - claims run ${OPEN_H}:00-${CLOSE_H}:00`);
        } else this.setHud('');
        return;
      }
      if ((p.position.x - LOT_X) ** 2 + (p.position.z - LOT_Z) ** 2 < START_R * START_R) {
        (this.game as any).interact?.offer({
          id: 'insurance-fraud-start', x: LOT_X, y: 1, z: LOT_Z, r: START_R, priority: 4, vehicleOk: true,
          label: `File a crash claim - 3 crashes, ${CLAIM_SECONDS / 60} min, finish pays ${PAY.gig} dollars`,
          act: () => this.startClaim(),
        });
      }
      this.setHud('');
      return;
    }

    this.timeLeft -= dt;
    if (this.timeLeft <= 0) { this.finish(false); return; }
    this.game.frameBlips.push(this.blip);
    const mins = Math.floor(this.timeLeft / 60), secs = Math.floor(this.timeLeft % 60);
    const dist = Math.round(Math.hypot(p.position.x - BAR_X, p.position.z - BAR_Z));
    const atBar = (p.position.x - BAR_X) ** 2 + (p.position.z - BAR_Z) ** 2 < STAGE_R * STAGE_R;
    const car = p.vehicle;
    if (atBar && car && car !== this.lastCar) {
      (this.game as any).interact?.offer({
        id: 'insurance-fraud-stage', x: BAR_X, y: 1, z: BAR_Z, r: STAGE_R, priority: 5, hold: STAGE_HOLD, vehicleOk: true,
        label: `Stage crash ${this.staged + 1}/${NEED} - hold to work, +${PAY.petty} dollars`,
        act: () => this.stageCrash(),
      });
      this.setHud(`STAGE THE CRASH ${this.staged + 1}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - hold the prompt at the barrier`);
    } else if (atBar && !car) {
      this.setHud(`GET IN A CAR ${this.staged}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - steal any car, then stage`);
    } else if (atBar && car === this.lastCar) {
      this.setHud(`STEAL ANOTHER CAR ${this.staged}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - one crash per car`);
    } else {
      this.setHud(`CLAIM ${this.staged}/${NEED} - ${mins}:${String(secs).padStart(2, '0')} left - ${dist}m to the blipped barrier${this.game.wanted?.level ? ` - WANTED ${this.game.wanted.level} STAR(S): staging now pays half` : ''}`);
    }
  }

  busy(): boolean { return this.running; }

  debug() {
    return {
      active: this.running, visible: this.group.visible,
      staged: this.staged, timeLeft: Math.max(0, Math.round(this.timeLeft)),
      open: this.open(), investigated: this.investigated,
      claims: this.claimsDone, bestStaged: this.bestStaged,
    };
  }

  dispose(): void {
    this.disposed = true;
    this.running = false;
    this.setHud('');
    this.hud?.remove();
    this.game.gfx.scene.remove(this.group);
    for (const g of this.geos) g.dispose();
    this.startRing?.remove();
    this.barRing?.remove();
    this.cones?.dispose(); this.cones = null;
    delete (this.game as any).insuranceFraudFlip;
  }
}
