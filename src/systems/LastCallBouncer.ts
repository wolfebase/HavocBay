import * as THREE from 'three';
import type { Game, System, Blip } from '../core/Game';
import { inst, type InstHandle } from '../render/SharedInst';
import { props } from '../render/PropKit';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Door kit on the north pavement of the z=0 road (desk at z=-11.5, 11.5 m off the centre line):
// desk + LAST CALL neon face the road, so the show camera on the road can see it.
const DX = 123, DESK_Z = -11.5, QUEUE_Z = -14.5, IN_Z = -8.5, OUT_Z = -26;
const NEAR = 300, SHIFT_S = 240, GOAL = 5, MAX_QUEUE = 3;
const _v = new THREE.Vector3();

type Kind = 'regular' | 'guest' | 'drunk' | 'fake' | 'dealer';
interface Def { name: string; kind: Kind; tell: string; line: string; shouldIn: boolean; look: 'worker' | 'gang' | 'casual'; sway: number; ring: number }
const DEFS: Def[] = [
  { name: 'Mara', kind: 'regular', tell: 'Steady gait, club jacket, greets you by name', line: 'Door has always been open for me, yeah?', shouldIn: true, look: 'worker', sway: 0, ring: 0x3cdc5a },
  { name: 'Piotr', kind: 'regular', tell: 'Calm, ticket ready, regulars nod at him', line: 'Same as last Friday, boss?', shouldIn: true, look: 'worker', sway: 0, ring: 0x3cdc5a },
  { name: 'June', kind: 'guest', tell: 'Clean shoes, polite, holds a ticket out', line: 'First time here - is this the right door?', shouldIn: true, look: 'casual', sway: 0.15, ring: 0x3cdc5a },
  { name: 'Theo', kind: 'guest', tell: 'New shoes, nervous smile, no drink on him', line: 'My friend said it was a good night here.', shouldIn: true, look: 'casual', sway: 0.2, ring: 0x3cdc5a },
  { name: 'Rex', kind: 'drunk', tell: 'Stumbling, glassy eyes, breath like a brewery', line: 'One more round, mate, I swear I just need one more...', shouldIn: false, look: 'gang', sway: 1, ring: 0xff4444 },
  { name: 'Danny', kind: 'drunk', tell: 'Swaying on the spot, spilled drink on his shirt', line: 'I know the owner, man. Let me in, let me in.', shouldIn: false, look: 'gang', sway: 1, ring: 0xff4444 },
  { name: 'Kyle', kind: 'fake', tell: 'Fidgeting, ID held at arm length, far too young', line: 'It is totally real. Totally. Look - right there.', shouldIn: false, look: 'casual', sway: 0.5, ring: 0xffc833 },
  { name: 'Vince', kind: 'fake', tell: 'Nervous, plastic ID, sweating in the cold', line: 'Please. My mates are already inside.', shouldIn: false, look: 'casual', sway: 0.5, ring: 0xffc833 },
  { name: 'Silas', kind: 'dealer', tell: 'Scarves the crowd, burner phone, no ticket', line: 'Business, boss. Quick in, quick out.', shouldIn: false, look: 'gang', sway: 0.3, ring: 0xff44cc },
  { name: 'Noa', kind: 'dealer', tell: 'Watching everyone, pockets heavy, no ticket', line: 'Just passing through. Let me blend in.', shouldIn: false, look: 'gang', sway: 0.3, ring: 0xff44cc },
];

interface DoorPed {
  def: Def; model: CharacterModel; state: 'walk' | 'wait' | 'leave' | 'gone';
  tx: number; tz: number; speed: number; swayPh: number; slot: number;
}

export class LastCallBouncer implements System {
  static anchor = { x: DX, z: DESK_Z, r: 40 };
  private group = new THREE.Group();
  private ring!: InstHandle;
  private doorRing!: InstHandle;
  private blip: Blip = { x: DX, z: DESK_Z, color: '#ff2fd6', size: 9 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private timeLeft = 0;
  private correct = 0;
  private wrong = 0;
  private crowd = 70;
  private spawnCd = 0;
  private acc = 0;
  private peds: DoorPed[] = [];
  private pool: CharacterModel[] = [];
  private poolIdx = 0;
  private gigPaid = false;

  constructor(private game: Game) {
    (game as any).lastCallBouncer = this;
    this.group.name = 'last-call-bouncer';
    this.game.gfx.scene.add(this.group);
    this.build();
    this.ring = inst.add('ring', { x: DX, y: 0.05, z: DESK_Z, scale: 3.4, color: 0xff2fd6, owner: this.group });
    this.doorRing = inst.add('ringThin', { x: DX, y: 0.06, z: QUEUE_Z, scale: 2.2, color: 0xffd23f, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 16px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    game.hud.region('bc').appendChild(this.hud);
    this.game.bus.on('playerDied', () => { if (!this.disposed) this.stopShift(false); });
  }

  private build() {
    props.add(this.group, 'desk', { x: DX, z: DESK_Z, rotY: Math.PI, text: 'LAST CALL', color: 0xff2fd6 });
    props.add(this.group, 'neon', { x: DX, y: 4.2, z: DESK_Z - 1.1, text: 'LAST CALL', color: 0xff2fd6 });
    props.add(this.group, 'barrier', { x: DX - 2.6, z: QUEUE_Z, rotY: 0.15, color: 0xff2fd6 });
    props.add(this.group, 'barrier', { x: DX + 2.6, z: QUEUE_Z, rotY: -0.15, color: 0xff2fd6 });
    props.add(this.group, 'lamp', { x: DX - 4.5, z: DESK_Z - 1, color: 0xff2fd6 });
    props.add(this.group, 'crates', { x: DX + 5, z: DESK_Z - 1.5, rotY: 0.4, color: 0x8a5a3a });
    props.add(this.group, 'cones', { x: DX - 4, z: QUEUE_Z - 3, color: 0xd8322a });
    props.add(this.group, 'bench', { x: DX + 4.5, z: QUEUE_Z - 2, rotY: -0.3, color: 0x2f8f5b });
    // Venue backdrop behind the desk: a PropKit billboard, not a plain coloured slab.
    props.add(this.group, 'billboard', { x: DX, z: DESK_Z - 1.8, text: 'LAST CALL', color: 0xff2fd6 });
  }

  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= 20 || h < 1; }

  busy(): boolean { return this.active; }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private takeModel(def: Def): CharacterModel | null {
    const fresh = () => {
      const m = new CharacterModel(MODELS[this.poolIdx++ % 2 ? 'woman' : 'man']);
      m.applyLook(randomLook(def.look, this.poolIdx % 2 === 1, () => 0.2 + (this.pool.length * 0.13) % 0.6));
      m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
      return m;
    };
    const free = this.pool.find((m) => !this.peds.some((p) => p.model === m));
    if (free) { free.object.visible = true; this.group.add(free.object); return free; }
    if (this.pool.length >= 4) return null;
    const m = fresh(); this.pool.push(m); this.group.add(m.object); return m;
  }

  private spawnArrival() {
    if (this.peds.filter((p) => p.state !== 'gone').length >= MAX_QUEUE + 1) return;
    const def = DEFS[Math.floor(Math.random() * DEFS.length)];
    const model = this.takeModel(def);
    if (!model) return;
    const slot = this.peds.filter((p) => p.state !== 'gone').length;
    const p: DoorPed = { def, model, state: 'walk', tx: DX, tz: QUEUE_Z - 1.2 - slot * 3, speed: 1.4 + Math.random() * 0.7, swayPh: Math.random() * 6, slot };
    model.object.position.set(DX + (Math.random() - 0.5) * 2, 0, OUT_Z + 2);
    model.object.rotation.y = Math.PI;
    model.locomote(p.speed);
    this.peds.push(p);
    this.doorRing.setColor(def.ring);
  }

  private activePed(): DoorPed | undefined {
    return this.peds.find((p) => p.state === 'wait');
  }

  private decide(letIn: boolean) {
    const p = this.activePed();
    if (!this.active || !p) return;
    const ok = letIn === p.def.shouldIn;
    if (ok) {
      this.correct++;
      this.crowd = Math.min(100, this.crowd + (letIn ? 5 : 6));
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'door call' });
      this.game.hud.toast(letIn ? 'LET IN - GOOD CALL' : 'TURNED AWAY - GOOD CALL', `+${PAY.job} dollars`);
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: _v.set(DX, 1, DESK_Z) });
    } else {
      this.wrong++;
      this.timeLeft = Math.max(0, this.timeLeft - 10);
      if (letIn) {
        this.crowd = Math.max(0, this.crowd - (p.def.kind === 'dealer' ? 14 : 11));
        const heat = p.def.kind === 'dealer' ? 25 : p.def.kind === 'drunk' ? 12 : 6;
        try { this.game.wanted?.addHeat(heat); } catch { /* wanted may be absent */ }
        this.game.hud.toast('WRONG - LET THEM IN', `${p.def.name} was a ${p.def.kind} - crowd -${p.def.kind === 'dealer' ? 14 : 11}, -10s`);
      } else {
        this.crowd = Math.max(0, this.crowd - (p.def.kind === 'regular' ? 12 : 8));
        this.game.hud.toast('WRONG - TURNED AWAY', `${p.def.name} was clean - the crowd goes cold, -10s`);
      }
      (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/error_001.ogg', { volume: 0.4, position: _v.set(DX, 1, DESK_Z) });
    }
    p.state = 'leave';
    p.tx = DX; p.tz = letIn ? IN_Z : OUT_Z;
    p.model.locomote(p.speed);
    this.advanceQueue();
    if (this.correct >= GOAL && !this.gigPaid) {
      this.gigPaid = true;
      this.game.bus.emit('cash', { amount: PAY.gig, reason: 'last call gig' });
      this.game.bus.emit('mission', { kind: 'pass', id: 'last-call-bouncer' });
      this.game.hud.toast('SHIFT NAILED', `${GOAL} clean calls - +${PAY.gig} dollars gig bonus`);
      this.stopShift(true);
    }
  }

  private advanceQueue() {
    let slot = 0;
    for (const p of this.peds) {
      if (p.state === 'walk') { p.slot = slot; p.tx = DX; p.tz = QUEUE_Z - 1.2 - slot * 3; slot++; }
    }
  }

  private async startShift() {
    if (this.active || !this.openHours()) return;
    const dlg = (this.game as any).dialogue;
    if (dlg?.play) {
      const pick = await dlg.play([
        { who: 'Lux', text: 'Last Call, 20:00 to 01:00. Read the door: clean folk in, drunks and fakes out. Five clean calls wins the gig.' },
        { who: 'player', text: 'What do I get?', choice: [{ label: 'Work the door', value: 'yes' }, { label: 'Not tonight', value: 'no' }] },
      ]);
      if (this.disposed || this.active || pick === 'no') return;
    }
    this.active = true; this.timeLeft = SHIFT_S; this.correct = 0; this.wrong = 0; this.crowd = 70; this.spawnCd = 0; this.gigPaid = false;
    this.game.bus.emit('mission', { kind: 'start', id: 'last-call-bouncer', text: 'Work the door - five clean calls' });
    this.game.hud.toast('SHIFT STARTED', `${SHIFT_S / 60} minutes - desk lets in, barrier turns away`);
  }

  private stopShift(_won: boolean) {
    if (!this.active) return;
    this.active = false;
    for (const p of this.peds) if (p.state === 'walk' || p.state === 'wait') { p.state = 'leave'; p.tx = DX; p.tz = OUT_Z; }
    if (!_won) this.game.bus.emit('mission', { kind: 'fail', id: 'last-call-bouncer' });
    this.setHud('');
  }

  private stepPed(p: DoorPed, dt: number) {
    const o = p.model.object;
    if (p.state === 'walk') {
      const dx = p.tx - o.position.x, dz = p.tz - o.position.z, d = Math.hypot(dx, dz);
      if (d < 0.25) {
        if (p.slot === 0 && !this.activePed()) { p.state = 'wait'; p.model.play('idle', 0.2); }
        else p.model.play('idle', 0.2);
        return;
      }
      const sp = Math.min(p.speed, d / Math.max(dt, 0.001));
      o.position.x += (dx / d) * sp * dt; o.position.z += (dz / d) * sp * dt;
      if (p.def.sway) o.position.x += Math.sin(this.game.time * 2.4 + p.swayPh) * 0.012;
      o.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(sp);
    } else if (p.state === 'wait') {
      o.rotation.y = Math.PI;
      if (p.def.sway) o.position.x = DX + Math.sin(this.game.time * 2.4 + p.swayPh) * 0.14 * p.def.sway;
      p.model.locomote(0);
    } else if (p.state === 'leave') {
      const dx = p.tx - o.position.x, dz = p.tz - o.position.z, d = Math.hypot(dx, dz);
      if (d < 0.25 || (p.tz === OUT_Z && o.position.z < OUT_Z - 1)) { p.state = 'gone'; o.visible = false; return; }
      o.position.x += (dx / d) * p.speed * dt; o.position.z += (dz / d) * p.speed * dt;
      o.rotation.y = Math.atan2(dx, dz);
      p.model.locomote(p.speed);
    }
    p.model.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const near = (cam.x - DX) ** 2 + (cam.z - DESK_Z) ** 2 < NEAR * NEAR;
    this.group.visible = near;
    if (!near) { this.setHud(''); return; }
    this.game.frameBlips.push(this.blip);
    const p = this.game.player.position;
    const atDoor = (p.x - DX) ** 2 + (p.z - DESK_Z) ** 2 < 36;
    const inter = (this.game as any).interact;

    if (!this.active) {
      if (this.openHours() && atDoor && !this.game.player.vehicle && !this.game.dead) {
        inter?.offer({ id: 'last-call-shift', x: DX, y: 1, z: DESK_Z, r: 4, priority: 3, label: `Work the door - ${SHIFT_S / 60} min shift` , act: () => this.startShift() });
        this.setHud(`LAST CALL - 20:00-01:00 - stand at the desk to start`);
      } else this.setHud('');
    } else {
      this.timeLeft -= dt;
      if (this.timeLeft <= 0 || this.crowd <= 20) { this.stopShift(false); }
      else {
        const act = this.activePed();
        if (act && atDoor && !this.game.player.vehicle && !this.game.dead) {
          inter?.offer({ id: 'last-call-let-in', x: DX, y: 1, z: DESK_Z, r: 3, priority: 4, label: `Let ${act.def.name} in`, act: () => this.decide(true) });
          inter?.offer({ id: 'last-call-turn-away', x: DX, y: 1, z: QUEUE_Z, r: 3, priority: 4, label: `Turn ${act.def.name} away`, act: () => this.decide(false) });
        }
        this.setHud(act
          ? `LAST CALL ${this.correct}/${GOAL} - ${Math.ceil(this.timeLeft)}s - crowd ${Math.round(this.crowd)} | ${act.def.name}: "${act.def.line}" (${act.def.tell})`
          : `LAST CALL ${this.correct}/${GOAL} - ${Math.ceil(this.timeLeft)}s - crowd ${Math.round(this.crowd)} - next arrival...`);
      }
    }

    if (this.active) {
      this.acc += dt;
      if (this.acc >= 1) {
        this.acc = 0;
        this.spawnCd -= 1;
        if (this.spawnCd <= 0) { this.spawnCd = 8; this.spawnArrival(); }
        // 1 Hz crowd check: city peds near the door warm it, wanted heat cools it.
        const peds = (this.game as any).pedestrians?.peds as { position: THREE.Vector3 }[] | undefined;
        if (peds) {
          let nearPeds = 0;
          for (let i = 0; i < peds.length; i++) {
            const q = peds[i].position;
            if ((q.x - DX) ** 2 + (q.z - DESK_Z) ** 2 < 900) nearPeds++;
          }
          if (nearPeds >= 3) this.crowd = Math.min(100, this.crowd + 1);
        }
        if (this.game.wanted && this.game.wanted.level >= 3) this.crowd = Math.max(0, this.crowd - 1);
      }
    }

    for (let i = this.peds.length - 1; i >= 0; i--) {
      const q = this.peds[i];
      if (q.state === 'gone') { this.peds.splice(i, 1); continue; }
      this.stepPed(q, dt);
    }
  }

  start() { this.startShift(); }
  stop() { this.stopShift(false); }
  cancel() { this.stopShift(false); }

  debug() {
    return { active: this.active, visible: this.group.visible, correct: this.correct, crowd: Math.round(this.crowd), peds: this.peds.length, hours: this.openHours(), timeLeft: Math.max(0, Math.ceil(this.timeLeft)) };
  }

  dispose() {
    this.disposed = true;
    this.stopShift(false);
    this.game.gfx.scene.remove(this.group);
    for (const m of this.pool) { this.game.gfx.scene.remove(m.object); }
    this.group.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) {
        if ((m.userData as any).ownGeo) m.geometry.dispose();
        if ((m.userData as any).ownMat) (m.material as THREE.Material).dispose();
      }
    });
    this.ring.remove(); this.doorRing.remove();
    this.hud?.remove();
    this.setHud('');
    delete (this.game as any).lastCallBouncer;
  }
}
