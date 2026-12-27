import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { los } from '../ai/Cover';
import type { Ped } from '../ai/PedTypes';
import { IS_PLAY } from '../ui/play/mode';

const MAX_WITNESSES = 8;
const MAX_PER_CRIME = 3;
const PED_RANGE = 45;
const COP_CAR_RANGE = 60;
const FOOT_COP_RANGE = 40;
const FLEE_RANGE = 60;
const AIM_RANGE = 15;
const CALL_MIN = 4;
const CALL_MAX = 7;
/** the phone sign over a caller: at least so many m wide and never less than so many pixels of the page (a phone held sideways is about 390 high) */
const ICON_M = 0.7, ICON_PX = 30, ICON_PART = 0.036;
const HEAD_Y = 1.95, ICON_Y = 2.2;
/** getting away in time stops the call: m from the witness, on foot and in a car (a car is remembered further) */
const GONE_FOOT = 55, GONE_CAR = 150;
/** the most one phone call can report */
const MAX_REPORT = 100;
/** ?witness=old: heat first and taken back in the same step (stars flash, "HEAT LOST"), getting away does not help */
const V2 = (() => { try { return new URLSearchParams(location.search).get('witness') !== 'old'; } catch { return true; } })();
const TIP_KEY = 'hb.tips.witness';

/** red disc with a white receiver and a point down to the head: flat colours by corner, drawn back to front, one mesh for all callers. 1 m wide, the point at y = 0 */
function phoneSign(): THREE.BufferGeometry {
  const pos: number[] = [], col: number[] = [], c = new THREE.Color(), CY = 0.68;
  const put = (g: THREE.BufferGeometry, hex: number) => { const n = g.index ? g.toNonIndexed() : g, p = n.attributes.position; c.set(hex); for (let i = 0; i < p.count; i++) { pos.push(p.getX(i), p.getY(i), 0); col.push(c.r, c.g, c.b); } n.dispose(); g.dispose(); };
  const point = (w: number, y: number) => new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([-w, CY - 0.36, 0, 0, y, 0, w, CY - 0.36, 0], 3));
  put(point(0.26, 0), 0xffffff); put(new THREE.CircleGeometry(0.5, 32).translate(0, CY, 0), 0xffffff); put(point(0.17, 0.1), 0xe8132e); put(new THREE.CircleGeometry(0.435, 32).translate(0, CY, 0), 0xe8132e);
  const turn = (g: THREE.BufferGeometry) => g.rotateZ(Math.PI * 0.75).translate(-0.055, CY - 0.055, 0); // the usual slant of a receiver
  put(turn(new THREE.RingGeometry(0.2, 0.33, 14, 1, Math.PI * 0.02, Math.PI * 0.96)), 0xffffff);
  for (const s of [-1, 1]) put(turn(new THREE.PlaneGeometry(0.21, 0.19).translate(s * 0.255, -0.06, 0)), 0xffffff);
  const g = new THREE.BufferGeometry(); g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g;
}

interface Witness {
  ped: Ped;
  t: number;
  delay: number;
  group: number;
  phase: number;
  crimeX: number;
  crimeZ: number;
  pending: number;
  district: string;
  /** s until the phone is put back into the hand of somebody who was startled */
  again: number;
  blip: { x: number; z: number; color: string; size: number };
}

export class Witnesses implements System {
  witnesses: Witness[] = [];
  called = 0;
  dropped = 0;
  private groupSeq = 0;
  private tipped = !IS_PLAY;
  private lastHeat = -1;
  private mesh: THREE.InstancedMesh;
  private mat = new THREE.Matrix4();
  private quat = new THREE.Quaternion();
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private from = new THREE.Vector3();
  private to = new THREE.Vector3();
  private fwd = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).witnesses = this;
    // seen through cars and trees: the player must find the caller within seconds
    const material = new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, depthWrite: false, depthTest: false, fog: false, toneMapped: false, side: THREE.DoubleSide });
    this.mesh = new THREE.InstancedMesh(phoneSign(), material, MAX_WITNESSES);
    this.mesh.renderOrder = 40;
    this.mesh.name = 'witness-phones';
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = false;
    this.mesh.visible = false;
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.game.gfx.scene.add(this.mesh);
    if (!V2) game.bus.on('crime', (e) => this.onCrime(e));
    try { if (localStorage.getItem(TIP_KEY)) this.tipped = true; } catch { /* private mode */ }
  }

  debug() {
    return {
      active: this.witnesses.length > 0,
      visible: this.mesh.visible,
      witnesses: this.witnesses.length,
      called: this.called,
      dropped: this.dropped,
    };
  }

  private disguised(): boolean {
    const w = (this.game as any).wardrobe;
    if (!w) return false;
    const d = w.disguise;
    return typeof d === 'function' ? !!d() : typeof d === 'number' ? d > 0 : !!d;
  }

  private copNear(pos: THREE.Vector3): boolean {
    const wanted = this.game.wanted;
    if (wanted) {
      const units = wanted.units;
      for (let i = 0; i < units.length; i++) {
        const car = units[i].car;
        if (!car || car.destroyed) continue;
        const dx = car.position.x - pos.x;
        const dz = car.position.z - pos.z;
        if (dx * dx + dz * dz > COP_CAR_RANGE * COP_CAR_RANGE) continue;
        this.from.set(car.position.x, car.position.y + 1.2, car.position.z);
        this.to.set(pos.x, pos.y + 1.2, pos.z);
        if (los(this.game, this.from, this.to)) return true;
      }
    }
    const cops: any[] = (this.game as any).footCops?.cops ?? [];
    for (let i = 0; i < cops.length; i++) {
      const c = cops[i];
      if (!c || !c.alive || !c.position) continue;
      const dx = c.position.x - pos.x;
      const dz = c.position.z - pos.z;
      if (dx * dx + dz * dz <= FOOT_COP_RANGE * FOOT_COP_RANGE) return true;
    }
    return false;
  }

  private refund(heat: number): number {
    const wanted = this.game.wanted;
    if (!wanted) return 0;
    const pre = this.lastHeat >= 0 ? this.lastHeat : Math.max(0, wanted.heat - heat);
    let amount = wanted.heat - pre;
    if (amount > heat) amount = heat;
    if (amount > wanted.heat) amount = wanted.heat;
    if (amount <= 0) return 0;
    wanted.addHeat(-amount);
    return amount;
  }

  private pickCandidates(pos: THREE.Vector3): Ped[] {
    const peds: Ped[] = (this.game as any).pedestrians?.peds ?? [];
    const best: { ped: Ped; d2: number }[] = [];
    for (let i = 0; i < peds.length; i++) {
      const ped = peds[i];
      if (!ped || !ped.alive) continue;
      if (ped.state === 'dead' || ped.state === 'down' || ped.state === 'tumble' || ped.state === 'getup') continue;
      if ((ped as any).room >= 0) continue;
      if (this.witnesses.some((w) => w.ped === ped)) continue;
      const dx = ped.position.x - pos.x;
      const dz = ped.position.z - pos.z;
      const d2 = dx * dx + dz * dz;
      if (d2 > PED_RANGE * PED_RANGE) continue;
      this.from.set(ped.position.x, ped.position.y + 1.6, ped.position.z);
      this.to.set(pos.x, pos.y + 1.2, pos.z);
      if (!los(this.game, this.from, this.to)) continue;
      let slot = -1;
      for (let j = 0; j < best.length; j++) {
        if (d2 < best[j].d2) {
          slot = j;
          break;
        }
      }
      if (slot < 0) {
        if (best.length < MAX_PER_CRIME) best.push({ ped, d2 });
      } else {
        best.splice(slot, 0, { ped, d2 });
        if (best.length > MAX_PER_CRIME) best.pop();
      }
    }
    const out: Ped[] = [];
    for (let i = 0; i < best.length; i++) out.push(best[i].ped);
    return out;
  }

  private stopPed(ped: Ped, delay: number, pos: THREE.Vector3) {
    const yaw = Math.atan2(pos.x - ped.position.x, pos.z - ped.position.z);
    ped.yaw = yaw;
    const beh = (this.game as any).pedestrians?.beh;
    if (beh && typeof beh.setAct === 'function') {
      beh.setAct(ped, 'stand', delay + 1.5, yaw);
      beh.addPhone?.(ped, true);
      return;
    }
    ped.state = 'idle';
    ped.act = 'stand';
    ped.actT = delay + 1.5;
    ped.lookYaw = yaw;
    ped.clip = null;
    ped.mode = 'ring';
    ped.arrive = null;
    ped.speedOv = 0;
    ped.cross = null;
    ped.goal = null;
  }

  /**
   * Wanted asks before it counts a crime. true = no police saw it: it counts only once somebody has phoned (the nearest three who can see it, 4 to 7 s), and not
   * at all when nobody was there. Whoever is phoning already adds a second crime to the same call.
   */
  hold(e: { heat: number; position: THREE.Vector3 }): boolean {
    if (!V2 || !this.game.wanted || e.heat <= 0 || !e.position || this.copNear(e.position)) return false;
    let group = -1;
    for (const w of this.witnesses) if ((w.ped.position.x - e.position.x) ** 2 + (w.ped.position.z - e.position.z) ** 2 < PED_RANGE * PED_RANGE) { group = w.group; break; }
    if (group >= 0) { for (const w of this.witnesses) if (w.group === group) w.pending = Math.max(w.pending, Math.min(MAX_REPORT, w.pending + e.heat)); return true; }
    const seen = this.witnesses.length < MAX_WITNESSES ? this.pickCandidates(e.position) : [];
    if (seen.length) this.phone(seen, e.position, e.heat);
    return true;
  }

  private phone(candidates: Ped[], at: THREE.Vector3, amount: number) {
    let district = 'the bay';
    try { district = this.game.city.districtAt(at.x, at.z).name; } catch { /* open country */ }
    const delay = (CALL_MIN + Math.random() * (CALL_MAX - CALL_MIN)) * (this.disguised() ? 1.4 : 1), group = ++this.groupSeq;
    for (const ped of candidates) {
      if (this.witnesses.length >= MAX_WITNESSES) break;
      this.stopPed(ped, delay, at);
      this.witnesses.push({ ped, t: delay, delay, group, phase: Math.random() * Math.PI * 2, crimeX: at.x, crimeZ: at.z, pending: amount, district, again: 0.5, blip: { x: 0, z: 0, color: '#ff4455', size: 7 } });
    }
    this.tip();
  }

  /** the first time somebody phones: what it means and what helps. Counts as read only if there was room for it */
  private tip() {
    if (this.tipped || !(this.game as any).started) return;
    const g = this.game as any, hud = g.missions?.hud;
    if (!hud || g.dialogue?.playing || hud.capT > 0 || hud.capQueue?.length) return;
    this.tipped = true;
    const talk = !!g.witnessBribes && !g.hud?.calm?.fresh; // in a new player's first minutes Interact shows no such prompt: promise only what works
    hud.caption('TIP', '#ffd84a', `Somebody saw that and is calling the police. Get away${talk ? ', or go and talk to them' : ' from here'}`, 6);
    try { localStorage.setItem(TIP_KEY, '1'); } catch { /* ignore */ }
  }

  private onCrime(e: { heat: number; position: THREE.Vector3 }) {
    const wanted = this.game.wanted;
    if (!wanted || e.heat <= 0 || !e.position) return;
    if (this.copNear(e.position)) {
      this.lastHeat = wanted.heat;
      return;
    }
    const candidates = this.witnesses.length < MAX_WITNESSES ? this.pickCandidates(e.position) : [];
    const amount = this.refund(e.heat);
    if (candidates.length === 0) {
      this.lastHeat = wanted.heat;
      return;
    }
    let district = 'the bay';
    try {
      district = this.game.city.districtAt(e.position.x, e.position.z).name;
    } catch {
      district = 'the bay';
    }
    const delayBase = CALL_MIN + Math.random() * (CALL_MAX - CALL_MIN);
    const delay = this.disguised() ? delayBase * 1.4 : delayBase;
    const group = ++this.groupSeq;
    for (let i = 0; i < candidates.length && this.witnesses.length < MAX_WITNESSES; i++) {
      const ped = candidates[i];
      this.stopPed(ped, delay, e.position);
      this.witnesses.push({
        ped,
        t: delay,
        delay,
        group,
        phase: Math.random() * Math.PI * 2,
        crimeX: e.position.x,
        crimeZ: e.position.z,
        pending: amount,
        district, again: 0.5, blip: { x: 0, z: 0, color: '#ff4455', size: 7 },
      });
    }
    this.lastHeat = wanted.heat;
  }

  private resolveGroup(group: number) {
    let pending = 0, cx = 0, cz = 0;
    let district = 'the bay';
    for (let i = 0; i < this.witnesses.length; i++) {
      if (this.witnesses[i].group === group) {
        pending = this.witnesses[i].pending; cx = this.witnesses[i].crimeX; cz = this.witnesses[i].crimeZ;
        district = this.witnesses[i].district;
        break;
      }
    }
    this.witnesses = this.witnesses.filter((w) => w.group !== group);
    if (pending <= 0.5) return;
    const wanted = this.game.wanted;
    if (!wanted) return;
    const car = this.game.player.vehicle; if (car) { cx = car.position.x; cz = car.position.z; } // they tell the police which way a car went; somebody on foot is gone round the corner
    if (V2) (wanted as any).phoned(pending * 0.8, cx, cz); else wanted.addHeat(pending * 0.8);
    this.called++;
    this.game.bus.emit('toast', { big: 'WITNESS CALLED IT IN', small: `District: ${district}` });
  }

  private dropAt(index: number) {
    const w = this.witnesses[index];
    this.witnesses.splice(index, 1);
    this.dropped++;
    const floaters = (this.game as any).floaters;
    if (floaters && typeof floaters.spawn === 'function') {
      this.pos.set(w.ped.position.x, w.ped.position.y + ICON_Y, w.ped.position.z);
      floaters.spawn('CALL DROPPED', this.pos, '#ffb13d', 0.9);
    }
  }

  private aimAt(ped: Ped): boolean {
    const player = this.game.player;
    if (!player.aimHold || player.vehicle) return false;
    const dx = ped.position.x - player.position.x;
    const dz = ped.position.z - player.position.z;
    const d2 = dx * dx + dz * dz;
    if (d2 > AIM_RANGE * AIM_RANGE || d2 < 0.001) return false;
    this.fwd.set(Math.sin(player.facing), 0, Math.cos(player.facing));
    return (dx * this.fwd.x + dz * this.fwd.z) / Math.sqrt(d2) > 0.95;
  }

  update(dt: number) {
    if (dt <= 0) return;
    const wanted = this.game.wanted;
    if (wanted) this.lastHeat = wanted.heat;
    if (this.witnesses.length === 0) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    for (let i = this.witnesses.length - 1; i >= 0; i--) {
      const w = this.witnesses[i];
      const ped = w.ped;
      if (!ped.alive) {
        this.dropAt(i);
        continue;
      }
      if (V2) {
        const p = this.game.player, far = p.vehicle ? GONE_CAR : GONE_FOOT;
        if ((ped.position.x - p.position.x) ** 2 + (ped.position.z - p.position.z) ** 2 > far * far) { this.dropAt(i); continue; }
      }
      const dx = ped.position.x - w.crimeX;
      const dz = ped.position.z - w.crimeZ;
      if (dx * dx + dz * dz > FLEE_RANGE * FLEE_RANGE || this.aimAt(ped)) {
        this.dropAt(i);
        continue;
      }
      if (!ped.phone && (w.again -= dt) <= 0) { w.again = 0.5; (this.game as any).pedestrians?.beh?.addPhone?.(ped, true); }
      w.t -= dt;
      if (w.t <= 0) {
        this.resolveGroup(w.group);
        break;
      }
    }
    const cam = this.game.gfx.camera; this.quat.copy(cam.quaternion); this.fwd.set(0, 0, -1).applyQuaternion(this.quat);
    const perM = (2 * Math.tan((cam.fov * Math.PI) / 360) * Math.max(ICON_PX / Math.max(200, window.innerHeight), ICON_PART)) / (cam.zoom || 1);
    for (let slot = 0; slot < MAX_WITNESSES; slot++) {
      if (slot < this.witnesses.length) {
        const w = this.witnesses[slot];
        this.pos.set(w.ped.position.x, w.ped.position.y + HEAD_Y, w.ped.position.z);
        const deep = (this.pos.x - cam.position.x) * this.fwd.x + (this.pos.y - cam.position.y) * this.fwd.y + (this.pos.z - cam.position.z) * this.fwd.z;
        this.scl.setScalar(Math.max(ICON_M, deep * perM) * (1 + 0.12 * Math.sin(this.game.time * 9 + w.phase))); // beats about its point, which stays on the head
        this.mat.compose(this.pos, this.quat, this.scl);
        if (!IS_PLAY) { w.blip.x = w.ped.position.x; w.blip.z = w.ped.position.z; this.game.frameBlips.push(w.blip); } // the play page's small map draws callers itself (PlayMap)
      } else {
        this.pos.set(0, -100, 0);
        this.scl.set(0, 0, 0);
        this.mat.compose(this.pos, this.quat, this.scl);
      }
      this.mesh.setMatrixAt(slot, this.mat);
    }
    this.mesh.instanceMatrix.needsUpdate = true;
  }
}
