/**
 * S1927 - Bribe Gauntlet: pay, race, or talk your way through.
 * The fun is a checkpoint that reads your mind - the officer waits, waves,
 * or waves you through depending on whether you pay 40 dollars, race past
 * at speed, or stop and talk, and each choice changes the next checkpoint's
 * mood, so you negotiate with your wallet and your speedometer instead of
 * one fixed answer. Pass 4 checkpoints in 3 minutes pays PAY.gig. A bribe
 * refused costs 40 dollars and 10 s; a race past over 12 m/s adds 10 heat.
 * Road x=82 (runs north-south); start dressed on the sidewalk 11 m east at
 * x=93, z=-18. Hours 10:00-20:00. Show spot: 82,2,-18,11,93,2,-18.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { VEHICLE_SPECS, type Vehicle } from '../entities/Vehicle';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';
import { inst, type InstHandle } from '../render/SharedInst';
import { prop } from '../render/PropInst';
import { props, type PropKind } from '../render/PropKit';
import type { TextPanel } from '../render/PropKitModels';
import { mats } from '../render/Mats';
import { PAY } from './Bank';

const ROAD_X = 82;
const SIDE_X = 93; // 11 m off the road centre
const START_Z = -18;
const LANE_X = ROAD_X - 7.75; // kerb bay of the waiting car, clear of the lanes
const RUN_S = 180;
const BRIBE = 40;
const RACE_MPS = 12;
const REFUSE_S = 10;
const NEAR = 160; // start (93, -18) to the far checkpoint (82, -166)
const CPS = [-40, -82, -124, -166];
const MOODS = ['FRIENDLY', 'NEUTRAL', 'GRUMPY'];
const _m = new THREE.Matrix4();

export class BribeGauntlet implements System {
  static anchor = { x: SIDE_X, z: START_Z, r: 160 };
  private group = new THREE.Group();
  private rings: InstHandle[] = [];
  private cones: ReturnType<typeof inst.batch> | null = null;
  private officer: CharacterModel | null = null;
  private blip: Blip = { x: SIDE_X, z: START_Z, color: '#ffd23f', size: 9 };
  private cpBlip: Blip = { x: ROAD_X, z: CPS[0], color: '#ffd23f', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private car: Vehicle | null = null;
  private idx = 0;
  private mood = 1; // 0 friendly, 1 neutral, 2 grumpy
  private timeLeft = RUN_S;
  private lockT = 0;
  private talking = false;
  private moodAcc = 0;
  private missedWarned = false;
  private ownedGeos: THREE.BufferGeometry[] = [];
  private signMat: THREE.MeshStandardMaterial | null = null;
  private signTex: THREE.CanvasTexture | null = null;

  constructor(private game: Game) {
    (game as any).bribeGauntlet = this;
    this.group.name = 'bribe-gauntlet';
    this.game.gfx.scene.add(this.group);
    this.build();
    for (const z of CPS) this.rings.push(inst.add('ring', { x: ROAD_X, y: 0.06, z, scale: 3.2, color: 0xffd23f, owner: this.group, visible: false }));
    this.cones = inst.batch(prop('coneUnit'), 10, { owner: this.group, base: new THREE.Matrix4().makeScale(0.35, 0.7, 0.35), color: 0xf0621c });
    for (let i = 0; i < 5; i++) {
      _m.makeTranslation(SIDE_X + 0.6, 0, START_Z - 8 + i * 4); this.cones.setMatrixAt(i, _m);
      _m.makeTranslation(ROAD_X - 11.5, 0, START_Z - 8 + i * 4); this.cones.setMatrixAt(5 + i, _m);
    }
    this.cones.instanceMatrix.needsUpdate = true;
    this.spawnOfficer();
    this.spawnCar();
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffe9a8;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.endRun(false, 'You went down'); });
    try {
      const phone = (this.game as any).phone;
      if (phone && typeof phone.registerApp === 'function') phone.registerApp({
        key: 'bribe-gauntlet', name: 'BRIBE', glyph: 'B', bg: '#8a6d1a',
        rows: () => [
          { t: 'Bribe Gauntlet', s: this.active ? `Checkpoint ${this.idx + 1}/4 - ${MOODS[this.mood]} - ${Math.ceil(this.timeLeft)}s` : this.isOpen() ? `4 checkpoints - ${PAY.gig} dollars` : 'Closed - opens 10:00', c: '#ffd23f' },
          { t: 'Start a run', s: this.active ? 'Run live' : `Pay, race or talk - ${PAY.gig} dollars`, act: () => this.start() },
        ],
      });
    } catch { /* phone optional */ }
  }

  private build() {
    // Standing dressing: ONE merged mesh (lit+metal, vertex colours) + ONE glow
    // mesh + ONE sign mesh sharing a single atlas material. 3 meshes, 3 materials.
    const specs: { kind: PropKind; x: number; y?: number; z: number; rotY?: number; color?: number; text?: string }[] = [
      { kind: 'gantrywide', x: ROAD_X, z: START_Z, text: 'BRIBE GAUNTLET', color: 0xffd23f },
      { kind: 'neon', x: SIDE_X, y: 4.2, z: START_Z, rotY: -Math.PI / 2, text: 'PAY', color: 0xffd23f },
      { kind: 'stall', x: SIDE_X, z: START_Z + 6, rotY: Math.PI / 2, text: 'CHECKPOINT', color: 0xffd23f },
      { kind: 'crates', x: SIDE_X + 1, z: START_Z - 4, rotY: 0.3 },
      { kind: 'tyres', x: SIDE_X + 1.5, z: START_Z - 8, rotY: -0.2, color: 0xffd23f },
      { kind: 'lamp', x: SIDE_X, z: START_Z - 13 },
    ];
    const staticParts: THREE.BufferGeometry[] = [];
    const glowParts: THREE.BufferGeometry[] = [];
    const signs: { text: string; color: number; panel: TextPanel; place: THREE.Matrix4 }[] = [];
    for (const s of specs) {
      const b = props.geometry(s.kind, s.color);
      const place = new THREE.Matrix4().compose(
        new THREE.Vector3(s.x, s.y ?? 0, s.z),
        new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), s.rotY ?? 0),
        new THREE.Vector3(1, 1, 1));
      for (const k of ['lit', 'metal'] as const) {
        const src = b[k]; if (!src) continue;
        const g = src.clone(); g.applyMatrix4(place); staticParts.push(g);
      }
      if (b.glow) { const g = b.glow.clone(); g.applyMatrix4(place); glowParts.push(g); }
      if (s.text) for (const p of b.panels) signs.push({ text: s.text, color: s.color ?? 0xffd23f, panel: p, place });
    }
    const addMesh = (parts: THREE.BufferGeometry[], mat: THREE.Material, cast: boolean) => {
      if (!parts.length) return;
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (!geo) return;
      const mesh = new THREE.Mesh(geo, mat);
      mesh.castShadow = cast; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.ownedGeos.push(geo); this.group.add(mesh);
    };
    addMesh(staticParts, mats.std({ color: 0xffffff, vertexColors: true }), true);
    addMesh(glowParts, mats.basic({ color: 0xffffff, vertexColors: true }), false);
    if (signs.length) {
      const SCALE = 140;
      const cells = signs.map((s) => ({ ...s, w: Math.max(8, Math.round(s.panel.w * SCALE)), h: Math.max(8, Math.round(s.panel.h * SCALE)), y: 0 }));
      let totalH = 0; for (const c of cells) { c.y = totalH; totalH += c.h; }
      const W = Math.max(...cells.map((c) => c.w)), H = totalH;
      const cv = document.createElement('canvas'); cv.width = W; cv.height = H;
      const ctx = cv.getContext('2d')!;
      const css = (c: number, k = 1) => { const f = (sh: number) => Math.min(255, Math.round(((c >> sh) & 255) * k)); return `rgb(${f(16)},${f(8)},${f(0)})`; };
      for (const c of cells) {
        const neon = c.panel.look === 'neon';
        if (neon) { ctx.fillStyle = '#0a0b10'; ctx.fillRect(0, c.y, c.w, c.h); }
        else {
          const g = ctx.createLinearGradient(0, c.y, 0, c.y + c.h);
          g.addColorStop(0, '#fbf3df'); g.addColorStop(1, '#eddcb8'); ctx.fillStyle = g; ctx.fillRect(0, c.y, c.w, c.h);
          ctx.strokeStyle = css(c.color, 0.8); ctx.lineWidth = 5; ctx.strokeRect(4, c.y + 4, c.w - 8, c.h - 8);
        }
        let size = Math.min(c.h * 0.74, 220);
        ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`;
        while (size > 14 && ctx.measureText(c.text.toUpperCase()).width > c.w - 52) { size -= 3; ctx.font = `700 ${size}px "Bebas Neue", Rajdhani, "Arial Narrow", sans-serif`; }
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
        const y = c.y + c.h / 2;
        if (neon) {
          ctx.lineJoin = 'round'; ctx.shadowColor = css(c.color); ctx.shadowBlur = 16; ctx.strokeStyle = css(c.color, 0.9); ctx.lineWidth = Math.max(3, size * 0.055); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
          ctx.shadowBlur = 0; ctx.strokeStyle = '#ffeef6'; ctx.lineWidth = Math.max(1.2, size * 0.016); ctx.strokeText(c.text.toUpperCase(), c.w / 2, y);
        } else { ctx.fillStyle = css(c.color, 0.55); ctx.fillText(c.text.toUpperCase(), c.w / 2, y); }
      }
      const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4;
      this.signTex = tex;
      this.signMat = mats.unique({ map: tex, emissive: 0xffffff, emissiveIntensity: 0.6, roughness: 0.6 });
      this.signMat.emissiveMap = tex; this.signMat.needsUpdate = true;
      const parts: THREE.BufferGeometry[] = [];
      for (const c of cells) {
        const p = c.panel;
        const g = new THREE.PlaneGeometry(p.w, p.h);
        const uv = g.attributes.uv, vTop = 1 - c.y / H, vBot = 1 - (c.y + c.h) / H;
        uv.setXY(0, 0, vTop); uv.setXY(1, 1, vTop); uv.setXY(2, 0, vBot); uv.setXY(3, 1, vBot);
        g.applyMatrix4(new THREE.Matrix4().makeRotationY(p.ry).setPosition(p.x, p.y, p.z));
        g.applyMatrix4(c.place);
        parts.push(g);
      }
      const geo = mergeGeometries(parts, false);
      parts.forEach((g) => g.dispose());
      if (geo) {
        const mesh = new THREE.Mesh(geo, this.signMat);
        mesh.matrixAutoUpdate = false; mesh.updateMatrix();
        this.ownedGeos.push(geo); this.group.add(mesh);
      }
    }
  }

  private isOpen(): boolean { const h = this.game.gfx.timeOfDay; return h >= 10 && h < 20; }

  private spawnCar() {
    if (this.car && !this.car.destroyed) return;
    try {
      const kind = 'sedan' in VEHICLE_SPECS ? 'sedan' : 'van' in VEHICLE_SPECS ? 'van' : 'sports';
      this.car = this.game.spawnVehicle(kind, new THREE.Vector3(LANE_X, 0.9, START_Z - 18), 0, 0x2a6fd8);
      this.car.input.handbrake = true; this.car.input.throttle = 0; this.car.input.steer = 0;
    } catch { this.car = null; }
  }

  private spawnOfficer() {
    try {
      this.officer = new CharacterModel(MODELS.man);
      this.officer.applyLook(randomLook('police', false, () => 0.5));
      this.placeOfficer();
      this.officer.whenReady.then(() => this.officer?.play('idle', 0)).catch(() => {});
      this.group.add(this.officer.object);
    } catch { this.officer = null; }
  }

  private placeOfficer() {
    if (!this.officer) return;
    const z = CPS[Math.min(this.idx, CPS.length - 1)];
    this.officer.object.position.set(SIDE_X - 2, 0, z);
    this.officer.object.rotation.y = -Math.PI / 2; // face west, onto the road
  }

  start() {
    if (this.active || this.disposed) return;
    this.spawnCar();
    this.active = true;
    this.idx = 0; this.mood = 1; this.timeLeft = RUN_S;
    this.lockT = 0; this.talking = false; this.moodAcc = 0; this.missedWarned = false;
    this.placeOfficer();
    this.refreshRings();
    this.game.bus.emit('mission', { kind: 'start', id: 'bribe-gauntlet', text: 'Pay 40, race past, or talk - 4 checkpoints in 3 minutes' });
    this.game.hud.toast('BRIBE GAUNTLET', 'Pay 40, race past over 12 m/s, or stop and talk. Mood carries on.');
  }

  stop() { if (this.active) this.endRun(false, 'Run stopped'); }

  busy(): boolean { return this.active; }

  private refreshRings() {
    for (let i = 0; i < this.rings.length; i++) {
      const r = this.rings[i]; if (!r) continue;
      if (!this.active) { r.setVisible(false); continue; }
      if (i < this.idx) { r.setColor(0x3cdc5a); r.setVisible(true); }
      else if (i === this.idx) { r.setColor(this.mood === 0 ? 0x66ff99 : this.mood === 2 ? 0xff4444 : 0xffd23f); r.setVisible(true); }
      else { r.setColor(0x888888); r.setVisible(true); }
    }
  }

  private pass(method: 'pay' | 'race' | 'talk') {
    if (!this.active) return;
    const label = method === 'pay' ? 'PAID OFF' : method === 'race' ? 'RACED PAST' : 'TALKED THROUGH';
    this.game.hud.toast(label, `Checkpoint ${this.idx + 1}/4 - officer now ${MOODS[this.mood]}`);
    try { (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.45, position: this.game.player.position }); } catch { /* audio optional */ }
    this.idx++;
    if (this.idx >= CPS.length) { this.endRun(true, ''); return; }
    this.placeOfficer();
    this.refreshRings();
  }

  private refuse(why: string) {
    this.lockT = REFUSE_S;
    this.mood = Math.min(2, this.mood + 1);
    this.refreshRings();
    this.game.hud.toast('REFUSED', `${why} - 10 s wait, officer is ${MOODS[this.mood]}`);
  }

  private doPay() {
    if (!this.active || this.lockT > 0 || this.talking) return;
    if (this.game.player.cash < BRIBE) { this.refuse(`No 40 dollars on you`); return; }
    try { this.game.bus.emit('cash', { amount: -BRIBE, reason: 'bribe gauntlet' }); } catch { /* cash optional */ }
    this.mood = Math.max(0, this.mood - 1);
    this.pass('pay');
  }

  private async doTalk() {
    if (!this.active || this.lockT > 0 || this.talking) return;
    this.talking = true;
    const d = (this.game as any).dialogue;
    let pick: string | undefined;
    try {
      if (d && typeof d.play === 'function') {
        pick = await d.play([
          { who: 'Officer', text: `Checkpoint ${this.idx + 1}. Papers, or a reason to wave you through?` },
          { who: 'player', text: 'Good morning, officer.', choice: [{ label: 'Sweet-talk him', value: 'sweet' }, { label: 'Tell him to move aside', value: 'demand' }, { label: 'Walk away', value: 'leave' }] },
        ]);
      }
    } catch { /* dialogue optional */ }
    this.talking = false;
    if (this.disposed || !this.active || this.lockT > 0) return;
    if (pick === 'leave') return; // walked away: no pass, try again when ready
    if (pick === undefined && !d) { this.mood = Math.max(0, this.mood - 1); this.pass('talk'); return; }
    if (pick === 'sweet') { this.mood = Math.max(0, this.mood - 1); this.pass('talk'); return; }
    if (pick === 'demand') {
      if (this.mood >= 2) { this.refuse('He will not budge while grumpy'); return; }
      this.mood = Math.min(2, this.mood + 1);
      this.pass('talk');
      return;
    }
    // dialogue unavailable / no choice made: a chat still softens him a little
    this.mood = Math.max(0, this.mood - 1);
    this.pass('talk');
  }

  private endRun(won: boolean, why: string) {
    if (!this.active) return;
    this.active = false; this.talking = false; this.setHud('');
    if (won) {
      try { this.game.bus.emit('cash', { amount: PAY.gig, reason: 'bribe gauntlet' }); } catch { /* cash optional */ }
      this.game.bus.emit('mission', { kind: 'pass', id: 'bribe-gauntlet', text: `4 checkpoints cleared - +${PAY.gig} dollars` });
      this.game.hud.toast('GAUNTLET BANKED!', `All 4 checkpoints - +${PAY.gig} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'bribe-gauntlet', text: `${why} - ${this.idx}/4 checkpoints` });
      this.game.hud.toast('GAUNTLET FAILED', why);
    }
    this.refreshRings();
  }

  update(dt: number) {
    const d = Math.min(dt, 0.05);
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - SIDE_X, dz = cam.z - START_Z;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    if (this.officer && this.officer.ready) this.officer.update(d);
    const p = this.game.player.position;

    if (this.active) {
      this.timeLeft -= d;
      if (this.lockT > 0) this.lockT -= d;
      if (this.timeLeft <= 0) { this.endRun(false, 'Time ran out'); return; }
      const cz = CPS[this.idx];
      const distCp = Math.hypot(p.x - ROAD_X, p.z - cz);
      const v = this.game.player.vehicle;
      const speed = v && !v.destroyed ? Math.abs(v.speed) : 0;
      // racing: blowing past the checkpoint line over 12 m/s
      if (distCp < 8 && speed > RACE_MPS) {
        this.mood = Math.min(2, this.mood + 1);
        try { (this.game as any).wanted?.addHeat?.(10); } catch { /* wanted optional */ }
        this.pass('race');
        return;
      }
      if (p.z < cz - 14 && !this.missedWarned) {
        this.missedWarned = true;
        this.game.hud.toast('CHECKPOINT BEHIND YOU', 'Turn around and take it - pay, race, or talk');
      }
      // mood check 1 Hz, only near a checkpoint
      this.moodAcc += d;
      if (this.moodAcc >= 1) {
        this.moodAcc = 0;
        if (distCp < 20) {
          this.refreshRings();
          if (this.officer) this.officer.locomote(0);
        }
      }
      if (distCp < 20) { this.cpBlip.z = cz; this.game.frameBlips.push(this.cpBlip); }
      if (distCp < 8 && this.lockT <= 0 && !this.talking && !this.game.dead) {
        (this.game as any).interact?.offer({
          id: 'bribe-gauntlet-pay', x: SIDE_X - 2, y: 1, z: cz, r: 4.5, priority: 4, vehicleOk: true,
          label: `Pay the officer - ${BRIBE} dollars`,
          act: () => this.doPay(),
        });
        (this.game as any).interact?.offer({
          id: 'bribe-gauntlet-talk', x: ROAD_X, y: 1, z: cz, r: 4.5, priority: 4, vehicleOk: true,
          label: 'Stop and talk to the officer',
          act: () => void this.doTalk(),
        });
      }
      const lock = this.lockT > 0 ? ` - refused, ${Math.ceil(this.lockT)}s` : '';
      this.setHud(`CHECKPOINT ${this.idx + 1}/4 - ${MOODS[this.mood]}${lock} - ${Math.ceil(this.timeLeft)}s`);
      return;
    }

    const nearStart = (p.x - SIDE_X) ** 2 + (p.z - START_Z) ** 2 < 100;
    this.setHud(nearStart && this.isOpen() ? `BRIBE GAUNTLET - ${PAY.gig} dollars for 4 checkpoints` : nearStart ? 'BRIBE GAUNTLET - opens 10:00' : '');
    if (nearStart && !this.game.dead) {
      (this.game as any).interact?.offer({
        id: 'bribe-gauntlet-start', x: SIDE_X, y: 1, z: START_Z, r: 7, priority: 3, vehicleOk: true,
        label: this.isOpen() ? `Bribe Gauntlet - 4 checkpoints, ${PAY.gig} dollars` : 'Bribe Gauntlet - opens 10:00',
        act: () => { if (this.isOpen()) this.start(); else this.game.hud.toast('BRIBE GAUNTLET CLOSED', 'Opens 10:00-20:00'); },
      });
    }
    if (this.isOpen() || this.car) this.game.frameBlips.push(this.blip);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, checkpoint: this.idx, mood: MOODS[this.mood], timeLeft: Math.max(0, Math.round(this.timeLeft)), open: this.isOpen(), hasCar: !!this.car && !this.car.destroyed, hasOfficer: !!this.officer, x: SIDE_X, z: START_Z };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    if (this.car && !this.car.destroyed && this.game.player.vehicle !== this.car) {
      try { this.car.input.throttle = 0; this.car.input.steer = 0; this.car.input.handbrake = true; this.game.removeVehicle(this.car); } catch { /* gone */ }
    }
    this.car = null;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.ownedGeos) g.dispose();
    this.ownedGeos.length = 0;
    this.signMat?.dispose(); this.signMat = null;
    this.signTex?.dispose(); this.signTex = null;
    for (const r of this.rings) r.remove();
    this.rings.length = 0;
    this.cones?.dispose(); this.cones = null;
    this.officer = null;
    this.hud?.remove();
    delete (this.game as any).bribeGauntlet;
  }
}
