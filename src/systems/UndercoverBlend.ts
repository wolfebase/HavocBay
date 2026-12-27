import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstBatch } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook, type LookKind } from '../entities/CharacterModel';
import { los } from '../ai/Cover';

const CX = 260, CZ = 364;
const STALL_X = 260, STALL_Z = 364; // park (beach), Show spot 256,2,378
const NEAR = 300;
const VIEW = 14;
const BASE_HALF = 0.75;           // ~43 deg half-angle
const SHRINK = 20 * Math.PI / 180; // 20 degrees per matching outfit
const MIN_HALF = 0.2;
const RUN_T = 150;
const KINDS: LookKind[] = ['worker', 'casual', 'business', 'gang', 'beach', 'police'];
const KIND_COL: Record<string, number> = { worker: 0xd9a441, casual: 0x4aa3b8, business: 0x2a2f3a, gang: 0x8a3ab8, beach: 0xff7a59, police: 0x3a6fd8 };

interface Guard {
  x: number; z: number; kind: LookKind; half: number; yaw: number; baseYaw: number;
  alert: number; sees: boolean; turnT: number; model: CharacterModel | null;
  cone: THREE.Mesh; coneMat: THREE.MeshBasicMaterial; coneGeo: THREE.BufferGeometry;
}

const _eye = new THREE.Vector3(), _you = new THREE.Vector3();
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _up = new THREE.Vector3(0, 1, 0);

export class UndercoverBlend implements System {
  static anchor = { x: CX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private guards: Guard[] = [];
  private crowd: CharacterModel[] = [];
  private racks: InstBatch | null = null;
  private ring: ReturnType<typeof inst.add> | null = null;
  private blip: Blip = { x: STALL_X, z: STALL_Z, color: '#35e0ff', size: 8 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private idx = 0;
  private timeLeft = RUN_T;
  private penaltyT = 0;
  private outfit: LookKind | '' = '';
  private outfitFor = -1; // guard index this outfit was picked for (shrink counted once)
  private seeT = 0;
  private blends = 0;
  private wrongPicks = 0;

  constructor(private game: Game) {
    (game as any).undercoverBlend = this;
    this.group.name = 'undercover-blend';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: STALL_X, y: 0.05, z: STALL_Z, scale: 2.2, color: 0x35e0ff, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#8ef1ff;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stop(false); });
    // Verified first: city peds / wanted exist, but guards and cones are local so the blend
    // works even when the streamed pedestrian system is not loaded.
    void (game as any).pedestrians?.peds;
    void game.wanted?.level;
  }

  private build() {
    props.add(this.group, 'stall', { x: STALL_X, z: STALL_Z, rotY: -Math.PI / 2, text: 'BLEND', color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X + 3.2, z: STALL_Z - 3, rotY: 0.4, color: 0x35e0ff });
    props.add(this.group, 'crates', { x: STALL_X - 3.2, z: STALL_Z + 3, rotY: -0.3, color: 0x35e0ff });
    props.add(this.group, 'neon', { x: STALL_X, y: 4.2, z: STALL_Z - 3.4, rotY: Math.PI, text: 'BLEND', color: 0x35e0ff });
    props.add(this.group, 'lamp', { x: STALL_X + 2, z: STALL_Z + 4.5, color: 0x35e0ff });
    props.add(this.group, 'bench', { x: STALL_X + 4.5, z: STALL_Z + 1, rotY: -Math.PI / 2, color: 0x35e0ff });

    const kinds: LookKind[] = ['worker', 'casual', 'business'];
    const racks: { x: number; z: number; kind: LookKind; guard: number }[] = [];
    this.guards = [];
    for (let i = 0; i < 3; i++) {
      const gz = 344 + i * 16;
      const kind = kinds[i];
      const baseYaw = -Math.PI / 2;
      const mat = mats.uniqueBasic({ color: 0x66ff99, transparent: true, opacity: 0.22, depthWrite: false, side: THREE.DoubleSide });
      const geo = this.coneGeo(BASE_HALF);
      const cone = new THREE.Mesh(geo, mat);
      cone.position.set(300, 0.08, gz);
      cone.rotation.y = baseYaw;
      cone.renderOrder = 2;
      this.group.add(cone);
      const g: Guard = { x: 300, z: gz, kind, half: BASE_HALF, yaw: baseYaw, baseYaw, alert: 0, sees: false, turnT: 0, model: null, cone, coneMat: mat, coneGeo: geo };
      this.guards.push(g);
      this.spawnGuard(g, i);
      // three outfit racks 3 m east of the guard, 7 m north: the right crowd kind plus two decoys
      const opts: LookKind[] = i === 0 ? ['casual', 'worker', 'business'] : i === 1 ? ['business', 'casual', 'gang'] : ['gang', 'business', 'worker'];
      for (let r = 0; r < 3; r++) racks.push({ x: 303 + r * 2.2, z: gz - 7, kind: opts[r], guard: i });
    }
    this.racks = inst.batch('box', racks.length, { owner: this.group });
    racks.forEach((rk, i) => {
      _m.compose(_p.set(rk.x, 0.55, rk.z), _q.setFromAxisAngle(_up, 0), _s.set(1.2, 1.1, 0.6));
      this.racks!.setMatrixAt(i, _m);
      this.racks!.setColorAt(i, new THREE.Color(KIND_COL[rk.kind] ?? 0xffffff));
      (this.racks!.handles[i] as any).userData = rk;
    });
    this.racks.visible = false;
    // crowd peds wearing each guard's crowd look (<= 5 crowd + 3 guards = 8 peds)
    const crowdSpots: [number, number, number][] = [[305, 340, 0], [305, 352, 0], [305, 364, 1], [305, 372, 1], [305, 380, 2]];
    for (const [x, z, gi] of crowdSpots) this.spawnCrowd(x, z, this.guards[gi].kind);
  }

  private coneGeo(half: number): THREE.BufferGeometry {
    return new THREE.CircleGeometry(VIEW, 16, -Math.PI / 2 - half, half * 2).rotateX(-Math.PI / 2);
  }

  private spawnGuard(g: Guard, i: number) {
    try {
      const m = new CharacterModel(i % 2 ? MODELS.woman : MODELS.man);
      m.applyLook(randomLook('police', i % 2 === 1, () => 0.15 + i * 0.11));
      m.object.position.set(g.x, 0, g.z);
      m.object.rotation.y = g.yaw;
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      g.model = m;
    } catch { /* cone still shows the guard line */ }
  }

  private spawnCrowd(x: number, z: number, kind: LookKind) {
    try {
      const m = new CharacterModel(Math.random() < 0.5 ? MODELS.man : MODELS.woman);
      m.applyLook(randomLook(kind, Math.random() < 0.5, Math.random));
      m.object.position.set(x, 0, z);
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      this.group.add(m.object);
      this.crowd.push(m);
    } catch { /* crowd is dressing only */ }
  }

  busy(): boolean { return this.active; }

  private open(): boolean { const h = this.game.gfx.timeOfDay; return h >= 17 && h < 23; }

  private start() {
    if (this.active || !this.open() || this.game.player.vehicle || this.game.dead) return;
    this.active = true; this.idx = 0; this.timeLeft = RUN_T; this.penaltyT = 0;
    this.outfit = ''; this.outfitFor = -1; this.seeT = 0;
    for (const g of this.guards) { g.half = BASE_HALF; g.alert = 0; g.turnT = 0; g.yaw = g.baseYaw; this.rebuildCone(g); }
    if (this.racks) this.racks.visible = true;
    this.game.bus.emit('mission', { kind: 'start', id: 'undercover-blend', text: 'Blend in - pass 3 guard lines' });
    this.game.hud.toast('UNDERCOVER BLEND', 'Match the crowd at each rack - wrong look turns a guard');
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
  }

  private stop(paid: boolean) {
    if (!this.active) return;
    this.active = false;
    if (this.racks) this.racks.visible = false;
    for (const g of this.guards) { g.alert = 0; g.turnT = 0; }
    if (!paid) this.game.bus.emit('mission', { kind: 'abandon', id: 'undercover-blend' });
    this.setHud('');
  }

  private pickOutfit(kind: LookKind, guardIdx: number) {
    if (!this.active) return;
    this.outfit = kind; this.outfitFor = guardIdx;
    const g = this.guards[guardIdx];
    if (!g) return;
    if (kind === g.kind) {
      if (this.outfitFor !== guardIdx || g.half > MIN_HALF + 0.01) {
        // shrink counted once per guard: re-picking the same right look still shows the cone move
        g.half = Math.max(MIN_HALF, g.half - SHRINK);
        this.rebuildCone(g);
        this.game.hud.toast('RIGHT LOOK', `${kind} - cone -20 degrees`);
      }
    } else {
      this.wrongPicks++;
      g.turnT = 3.5;
      this.penaltyT = 10;
      try { this.game.wanted?.addHeat(15); } catch { /* wanted optional */ }
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'undercover-blend', text: 'Wrong outfit - guard turned' });
      this.game.hud.toast('WRONG LOOK', 'Guard turned - 10s penalty, +15 heat');
    }
  }

  private rebuildCone(g: Guard) {
    const ng = this.coneGeo(g.half);
    g.cone.geometry = ng;
    g.coneGeo.dispose();
    g.coneGeo = ng;
  }

  private passLine(g: Guard) {
    this.idx++;
    this.game.hud.toast(`LINE ${this.idx}/3 PASSED`, `${g.kind} blend - cone ${Math.round(g.half * 180 / Math.PI)} degrees`);
    (this.game as any).audio?.play?.('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5 });
    if (this.idx >= 3) {
      this.blends++;
      this.stop(true);
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'undercover blend' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'undercover-blend' });
      this.game.hud.toast('BLEND BANKED', `+${PAY.heist} dollars`);
    } else {
      this.game.bus.emit('mission', { kind: 'checkpoint', id: 'undercover-blend', text: `Line ${this.idx}/3 passed` });
    }
  }

  private failRun() {
    this.game.bus.emit('mission', { kind: 'fail', id: 'undercover-blend' });
    this.game.hud.toast('BLEND BLOWN', 'A guard locked on - start again at the stall');
    this.stop(false);
  }

  private stepGuard(g: Guard, d: number) {
    if (g.turnT > 0) {
      g.turnT -= d;
      const p = this.game.player.position;
      const want = Math.atan2(p.x - g.x, p.z - g.z);
      g.yaw += Math.atan2(Math.sin(want - g.yaw), Math.cos(want - g.yaw)) * Math.min(1, d * 4);
    } else {
      g.yaw = g.baseYaw + Math.sin(this.game.time * 0.45 + g.z) * 0.5;
    }
    g.cone.position.set(g.x, 0.08, g.z);
    g.cone.rotation.y = g.yaw;
    if (g.model) {
      g.model.object.position.set(g.x, 0, g.z);
      g.model.object.rotation.y = g.yaw;
      g.model.update(d);
    }
    const p = this.game.player.position;
    const dx = p.x - g.x, dz = p.z - g.z, dist = Math.hypot(dx, dz);
    if (dist > 20) { g.sees = false; return; }
    this.seeT -= d;
    if (this.seeT > 0) return;
    this.seeT = 0.1; // 10 Hz cone check, only near a guard
    const off = Math.atan2(dx, dz) - g.yaw;
    const inCone = dist < VIEW && Math.abs(Math.atan2(Math.sin(off), Math.cos(off))) < g.half;
    g.sees = inCone && los(this.game, _eye.set(g.x, 1.6, g.z), _you.set(p.x, p.y + 0.6, p.z));
    if (!this.active) return;
    const right = this.outfit === g.kind;
    if (g.sees && !right) g.alert = Math.min(1, g.alert + d * 6); else g.alert = Math.max(0, g.alert - d * 2);
    g.coneMat.color.setHex(g.alert > 0.6 ? 0xff4433 : g.alert > 0.05 ? 0xffc833 : 0x66ff99);
    if (g.alert >= 1) this.failRun();
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const nearPlayer = (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 160 * 160;
    if (nearPlayer && !this.active && !this.game.player.vehicle && !this.game.dead) {
      const interact = (this.game as any).interact;
      if (interact && (p.x - STALL_X) ** 2 + (p.z - STALL_Z) ** 2 < 16) {
        interact.offer({ id: 'undercover-blend-start', x: STALL_X, y: 1, z: STALL_Z, r: 4, priority: 3,
          label: this.open() ? `Start blend - 3 guard lines - bank ${PAY.heist} dollars` : 'Blends run 17:00-23:00',
          act: () => this.start() });
      }
    }
    if (this.active) {
      if (this.penaltyT > 0) this.penaltyT = Math.max(0, this.penaltyT - d);
      else this.timeLeft -= d;
      if (this.timeLeft <= 0) { this.failRun(); return; }
      if (this.racks) {
        const interact = (this.game as any).interact;
        if (interact && !this.game.player.vehicle && !this.game.dead) {
          for (const h of this.racks.handles) {
            const rk = (h as any).userData as { x: number; z: number; kind: LookKind; guard: number } | undefined;
            if (!rk || rk.guard !== this.idx) continue;
            if ((p.x - rk.x) ** 2 + (p.z - rk.z) ** 2 < 6.25) {
              interact.offer({ id: `undercover-rack-${rk.guard}-${rk.kind}`, x: rk.x, y: 1, z: rk.z, r: 2.5, priority: 5,
                label: `Wear ${rk.kind} for line ${rk.guard + 1}`, act: () => this.pickOutfit(rk.kind, rk.guard) });
            }
          }
        }
      }
      const target = this.guards[this.idx];
      if (target && (p.x - target.x) ** 2 + (p.z - target.z) ** 2 < 20.25) {
        if (this.outfit === target.kind) this.passLine(target);
        else if (this.outfit !== '' && this.outfit !== target.kind) { this.penaltyT = 10; try { this.game.wanted?.addHeat(15); } catch {} this.game.hud.toast('WRONG LOOK', 'Guard turned - 10s penalty, +15 heat'); this.outfit = ''; }
      }
      this.blip.x = target?.x ?? STALL_X; this.blip.z = target?.z ?? STALL_Z;
      this.game.frameBlips.push(this.blip);
      this.setHud(this.penaltyT > 0 ? `BLEND LINE ${this.idx + 1}/3 - PENALTY ${Math.ceil(this.penaltyT)}s` : `BLEND ${this.idx + 1}/3 - ${this.outfit || 'no outfit'} - ${Math.ceil(this.timeLeft)}s`);
    } else {
      this.blip.x = STALL_X; this.blip.z = STALL_Z;
      this.game.frameBlips.push(this.blip);
      this.setHud('');
    }
    for (const g of this.guards) this.stepGuard(g, d);
    if (dx * dx + dz * dz < 120 * 120) for (const c of this.crowd) c.update(d);
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s;
    this.hud.textContent = s;
    this.hud.style.display = s ? '' : 'none';
  }

  debug() {
    return { active: this.active, visible: this.group.visible, line: this.idx + 1, outfit: this.outfit || 'none',
      coneDeg: this.guards.length ? Math.round(this.guards[0].half * 180 / Math.PI) : 0, blends: this.blends, wrongPicks: this.wrongPicks,
      peds: this.guards.filter((g) => g.model).length + this.crowd.length, open: this.open() };
  }

  dispose() {
    this.disposed = true;
    this.stop(false);
    this.game.gfx.scene.remove(this.group);
    for (const g of this.guards) { g.coneGeo.dispose(); g.coneMat.dispose(); }
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh && !this.guards.some((g) => g.cone === m)) m.geometry.dispose(); });
    this.racks?.handles.forEach((h) => h.remove());
    this.ring?.remove();
    this.hud?.remove();
    delete (this.game as any).undercoverBlend;
  }
}
