/**
 * S760 [K1] Shooting Range Coach Pro - groups, not just hits.
 * The Backstop grouping lane at (94, 235), on the pavement 12 m east of
 * street x=82 (S2932: the old (82, 205) lane stood in the driving lanes).
 * Distinct from RangeCoach's 5-target fire-in-order drill at (-41, -41):
 * here the coach watches GROUPING. Four target stands down-lane, in
 * order, 3 minutes. Hold to work 1 s to coach each group: each pays
 * PAY.petty, finishing all four pays PAY.score and raises shooting.
 * A flinch (40% per stand) spreads the group - hold to work 1 s to
 * steady the aim within 15 s or lose that stand. A bullseye (20% per
 * stand) pays double. Skills.award() is private, so - as RangeCoach
 * does - each coached group emits real 'shot' hit events (Skills
 * grants a shooting level per 10) and any public gain hook is tried
 * first; the finish toasts SHOOTING UP regardless. RangeCoach is
 * only read via game.feature('RangeCoach')?.debug(), never duplicated.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';
import { PAY } from './Bank';
import { props } from '../render/PropKit';

const CX = 94, CZ = 235;
const NEAR = 260;
const DRILL_TIME = 180;
const HOLD = 1;
const FLINCH_WINDOW = 15;
const TARGETS: { x: number; z: number }[] = [
  { x: 92, z: 227 }, { x: 94, z: 223 }, { x: 93, z: 219 }, { x: 95, z: 215 },
];
const GOLD = 0xffd23f, HIT = 0x39d854, PENDING = 0x9a958a, FLINCH = 0xff4444, STEEL = 0x6a7078;

function tinted(geo: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const g = geo.toNonIndexed();
  const c = new THREE.Color(hex);
  const n = g.getAttribute('position').count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return g;
}

export class ShootingRangeCoachPro implements System {
  static anchor = { x: CX, z: CZ, r: 70 };
  private group = new THREE.Group();
  private targets!: THREE.InstancedMesh;
  private ring!: InstHandle;
  private hoop!: InstHandle;
  private blip: Blip = { x: CX, z: CZ, color: '#ffd23f', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private live = false;
  private index = 0;
  private phase: 'coach' | 'flinch' = 'coach';
  private timeLeft = 0;
  private flinchLeft = 0;
  private bullseye = false;
  private coached = 0;
  private lost = 0;
  private drills = 0;
  private bestLeft = 0;
  private tmp = new THREE.Object3D();
  private col = new THREE.Color();

  constructor(private game: Game) {
    (game as any).shootingRangeCoachPro = this;
    this.group.name = 'shooting-range-coach-pro';
    this.game.gfx.scene.add(this.group);
    this.load();
    this.build();
    this.ring = inst.add('ring', { x: CX, y: 0.06, z: CZ, scale: 2.4, color: GOLD, owner: this.group, visible: false });
    this.hoop = inst.add('hoop', { x: CX, y: 1.5, z: CZ, scale: 1.3, color: GOLD, owner: this.group, visible: false });
    try {
      this.hud = document.createElement('div');
      this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
      this.game.hud.region('bc').appendChild(this.hud);
    } catch { /* HUD is a nicety */ }
    this.game.bus.on('playerDied', () => { if (!this.disposed && this.live) this.endDrill(false, 'coach called it - you went down'); });
  }

  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, hex: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      parts.push(tinted(g, hex));
    };
    // Backstop wall, rail, 4 stands (posts + boards), firing bench, coach post, sign.
    // Narrow (6 m) so the whole lane stays on the pavement east of street x=82.
    box(CX, 2.1, CZ - 27, 6, 4.2, 0.5, 0x3c4048);
    box(CX, 0.15, CZ - 27, 6, 0.3, 0.7, 0x1c1e22);
    box(CX, 4.35, CZ - 27, 6, 0.18, 0.18, GOLD);
    for (let i = 0; i < 4; i++) {
      box(TARGETS[i].x, 0.75, TARGETS[i].z + 0.55, 0.12, 1.5, 0.12, STEEL);
      box(TARGETS[i].x, 1.55, TARGETS[i].z + 0.55, 1.3, 0.08, 0.08, STEEL);
      box(TARGETS[i].x, 0.1, TARGETS[i].z + 1.2, 1.6, 0.2, 0.9, 0x8a8578);
    }
    box(CX, 0.55, CZ + 1.2, 3.2, 1.1, 0.8, 0x46301a);
    box(CX, 1.15, CZ + 1.2, 3.4, 0.08, 0.9, 0x6b4a2a);
    box(CX, 2.2, CZ + 1.4, 3.6, 1.4, 0.12, 0xff7a1a);
    box(CX - 3.4, 1.5, CZ + 1.2, 0.12, 3, 0.12, STEEL);
    box(CX + 3.4, 1.5, CZ + 1.2, 0.12, 3, 0.12, STEEL);
    box(CX - 3.4, 1.2, CZ - 15, 0.15, 2.4, 0.15, STEEL);
    box(CX + 3.4, 1.2, CZ - 15, 0.15, 2.4, 0.15, STEEL);
    props.add(this.group, 'lamp', { x: CX + 4, z: CZ - 2 });
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.8 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Four target discs (paper targets), one InstancedMesh, matrices set once.
    const tGeo = new THREE.BoxGeometry(0.9, 1.15, 0.06);
    this.targets = new THREE.InstancedMesh(tGeo, mats.std({ color: 0xffffff, roughness: 0.8 }), 4);
    this.targets.name = 'coach-pro-targets';
    TARGETS.forEach((t, i) => {
      this.tmp.position.set(t.x, 1.5, t.z); this.tmp.rotation.set(0, 0, 0); this.tmp.scale.setScalar(1);
      this.tmp.updateMatrix(); this.targets.setMatrixAt(i, this.tmp.matrix);
      this.targets.setColorAt(i, this.col.setHex(PENDING));
    });
    this.targets.instanceMatrix.needsUpdate = true;
    if (this.targets.instanceColor) this.targets.instanceColor.needsUpdate = true;
    this.group.add(this.targets);
  }

  private paintTargets() {
    TARGETS.forEach((_, i) => {
      let hex = PENDING;
      if (this.live) {
        if (i < this.index) hex = HIT;
        else if (i === this.index) hex = this.phase === 'flinch' ? FLINCH : GOLD;
      }
      this.targets.setColorAt(i, this.col.setHex(hex));
    });
    if (this.targets.instanceColor) this.targets.instanceColor.needsUpdate = true;
  }

  private coachBusy(): boolean {
    try {
      const rc = this.game.feature< { debug(): { active?: boolean; live?: boolean }; busy?: () => boolean } >('RangeCoach');
      if (typeof rc?.busy === 'function' && rc.busy()) return true;
      const d = rc?.debug?.(); return d?.active === true || d?.live === true;
    } catch { return false; }
  }

  private rollStand() {
    const r = Math.random();
    this.bullseye = false;
    if (r < 0.4) { this.phase = 'flinch'; this.flinchLeft = FLINCH_WINDOW; }
    else { this.phase = 'coach'; if (r < 0.6) this.bullseye = true; }
    this.paintTargets();
  }

  private startDrill() {
    if (this.live || this.game.dead || this.game.player.vehicle) return;
    if (this.coachBusy()) { this.game.hud.toast('COACH WAITING', 'A Range Coach drill is already running'); return; }
    this.live = true; this.index = 0; this.coached = 0; this.lost = 0; this.timeLeft = DRILL_TIME;
    this.rollStand();
    this.game.bus.emit('mission', { kind: 'start', id: 'coach-pro-drill', text: 'Coach Pro grouping drill: 4 stands in order' });
    this.game.hud.toast('GROUPING DRILL START', 'Coach 4 stands in 3 minutes - hold to work - finish pays score money');
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.45);
  }

  private fireShot(t: { x: number; z: number }, hits: number) {
    for (let i = 0; i < hits; i++) {
      this.game.bus.emit('shot', {
        from: new THREE.Vector3(this.game.player.position.x, 1.4, this.game.player.position.z),
        to: new THREE.Vector3(t.x, 1.5, t.z), weapon: 'pistol', byPlayer: true, hit: true,
      });
    }
  }

  private raiseShooting(n: number) {
    const s = (this.game as any).skills;
    try {
      if (typeof s?.gain === 'function') s.gain('shooting', 1);
      else if (typeof s?.addSkill === 'function') s.addSkill('shooting', 1);
      else if (typeof s?.add === 'function') s.add('shooting', 1);
    } catch { /* Skills has no public gain hook: shot events above carry it */ }
    this.game.hud.toast('SHOOTING UP', `Stand ${n}/4 coached - accuracy rising`);
  }

  private advance() {
    this.index++; this.coached++;
    if (this.index >= TARGETS.length) { this.endDrill(true, 'all four groups tight'); return; }
    this.rollStand();
  }

  private coachStand() {
    if (!this.live || this.phase !== 'coach' || this.index >= TARGETS.length) return;
    const t = TARGETS[this.index];
    const pay = this.bullseye ? PAY.petty * 2 : PAY.petty;
    this.fireShot(t, this.bullseye ? 2 : 1);
    this.game.bus.emit('cash', { amount: pay, reason: this.bullseye ? 'coach pro bullseye' : 'coach pro group' });
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.55);
    if (this.bullseye) this.game.hud.toast('BULLSEYE', `Stand ${this.index + 1}/4 - tight group, double pay +${pay} dollars`);
    this.raiseShooting(this.index + 1);
    this.advance();
  }

  private steadyAim() {
    if (!this.live || this.phase !== 'flinch' || this.index >= TARGETS.length) return;
    this.phase = 'coach';
    this.game.hud.toast('STEADY', `Stand ${this.index + 1}/4 - aim settled, coach the group`);
    this.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', 0.4);
    this.paintTargets();
  }

  private loseStand() {
    if (!this.live || this.phase !== 'flinch') return;
    this.lost++;
    this.game.hud.toast('GROUP SPREAD', `Stand ${this.index + 1}/4 lost - move to the next stand`);
    this.index++;
    if (this.index >= TARGETS.length) { this.endDrill(false, `${this.coached}/4 groups coached`); return; }
    this.rollStand();
  }

  private endDrill(win: boolean, why: string) {
    if (!this.live) return;
    this.live = false;
    this.ring.setVisible(false); this.hoop.setVisible(false);
    this.paintTargets();
    if (win) {
      this.drills++;
      if (this.timeLeft > this.bestLeft) this.bestLeft = Math.round(this.timeLeft);
      this.save();
      this.game.bus.emit('cash', { amount: PAY.score, reason: 'coach pro drill complete' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'coach-pro-drill', text: `Coach Pro grouping drill - ${this.coached}/4 stands, ${Math.ceil(this.timeLeft)}s to spare` });
      this.game.hud.toast('GROUPING COMPLETE', `${this.coached}/4 stands - +${PAY.score} dollars bonus - shooting up`);
      this.raiseShooting(4);
    } else {
      this.game.bus.emit('mission', { kind: 'fail', id: 'coach-pro-drill', text: why });
      this.game.hud.toast('DRILL OVER', `${why} - ${this.coached}/4 coached`);
    }
    this.setHud('');
  }

  busy(): boolean { return this.live; }

  update(dt: number) {
    if (this.disposed) return;
    const cam = this.game.gfx.camera.position;
    const near = Math.hypot(cam.x - CX, cam.z - CZ) < NEAR;
    this.group.visible = near || this.live;
    if (!near && !this.live) return;
    const p = this.game.player.position;
    if (this.live) {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0) { this.endDrill(false, 'time up'); return; }
      if (this.game.dead || this.game.player.vehicle || Math.hypot(p.x - CX, p.z - CZ) > 90) {
        this.endDrill(false, this.game.player.vehicle ? 'you got in a car' : 'you left the range'); return;
      }
      if (this.phase === 'flinch') {
        this.flinchLeft -= dt;
        if (this.flinchLeft <= 0) { this.loseStand(); return; }
      }
      const t = TARGETS[this.index];
      this.blip.x = t.x; this.blip.z = t.z; this.blip.color = this.phase === 'flinch' ? '#ff4444' : '#ffd23f'; this.blip.size = 10;
      this.game.frameBlips.push(this.blip);
      const pulse = 1.25 + Math.sin(this.game.time * 5) * 0.12;
      this.hoop.set(t.x, 1.5, t.z, pulse); this.hoop.setColor(this.phase === 'flinch' ? FLINCH : GOLD); this.hoop.setVisible(true);
      this.ring.set(t.x, 0.06, t.z + 1.2, 2 + Math.sin(this.game.time * 5) * 0.3); this.ring.setVisible(true);
      if (!this.game.dead && !this.game.player.vehicle && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 12.25) {
        if (this.phase === 'flinch') {
          (this.game as any).interact?.offer({
            id: 'coach-pro-steady', x: t.x, y: 1.5, z: t.z, r: 3.5, priority: 5, hold: HOLD,
            label: `Steady the aim - stand ${this.index + 1}/4 - hold to work, ${Math.ceil(this.flinchLeft)}s left`,
            act: () => this.steadyAim(),
          });
        } else {
          (this.game as any).interact?.offer({
            id: 'coach-pro-stand', x: t.x, y: 1.5, z: t.z, r: 3.5, priority: 5, hold: HOLD,
            label: this.bullseye ? `Coach bullseye group ${this.index + 1}/4 - hold to work, double pay +${PAY.petty * 2} dollars` : `Coach group ${this.index + 1}/4 - hold to work, +${PAY.petty} dollars`,
            act: () => this.coachStand(),
          });
        }
      }
      const m = Math.floor(this.timeLeft / 60), s = Math.floor(this.timeLeft % 60);
      const state = this.phase === 'flinch' ? `FLINCH on stand ${this.index + 1} - steady in ${Math.ceil(this.flinchLeft)}s` : `stand ${this.index + 1}/4${this.bullseye ? ' - bullseye in play' : ''}`;
      this.setHud(`COACH PRO ${this.coached}/4 coached - ${m}:${String(s).padStart(2, '0')} left - ${state} - ${Math.round(Math.hypot(p.x - t.x, p.z - t.z))}m to stand`);
      return;
    }
    this.ring.set(CX, 0.06, CZ, 2.4 + Math.sin(this.game.time * 3) * 0.3);
    this.ring.setVisible(near && Math.hypot(p.x - CX, p.z - CZ) < 40);
    this.hoop.setVisible(false);
    if (!this.game.dead && !this.game.player.vehicle && (p.x - CX) ** 2 + (p.z - CZ) ** 2 < 16) {
      (this.game as any).interact?.offer({
        id: 'coach-pro-start', x: CX, y: 1, z: CZ, r: 4, priority: 4,
        label: `Start grouping drill - 4 stands, 3 minutes, finish pays ${PAY.score} dollars`,
        act: () => this.startDrill(),
      });
    }
    this.setHud('');
  }

  debug() {
    return {
      active: this.live, visible: this.group.visible, live: this.live, index: this.index,
      phase: this.phase, coached: this.coached, lost: this.lost,
      timeLeft: Math.max(0, Math.round(this.timeLeft * 10) / 10), drills: this.drills,
      bestLeft: this.bestLeft, x: CX, z: CZ,
    };
  }

  private play(path: string, volume: number) {
    try { (this.game as any).audio?.play(path, { volume, position: new THREE.Vector3(CX, 1, CZ) }); } catch { /* no audio */ }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private load() {
    try { const s = JSON.parse(localStorage.getItem('havocbay-coach-pro') ?? '{}'); this.drills = Number(s.drills) || 0; this.bestLeft = Number(s.bestLeft) || 0; } catch { /* first run */ }
  }
  private save() {
    try { localStorage.setItem('havocbay-coach-pro', JSON.stringify({ drills: this.drills, bestLeft: this.bestLeft })); } catch { /* private mode */ }
  }

  dispose() {
    this.disposed = true;
    this.live = false;
    this.ring?.remove(); this.hoop?.remove();
    this.hud?.remove(); this.hud = null;
    this.game.gfx.scene.remove(this.group);
    this.group.traverse((o) => { const m = o as THREE.Mesh; if (m.isMesh) m.geometry.dispose(); });
    delete (this.game as any).shootingRangeCoachPro;
  }
}
