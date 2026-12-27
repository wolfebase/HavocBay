import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { CharacterModel, MODELS, type Look } from '../entities/CharacterModel';
import { PAY } from '../systems/Bank';
import { inst } from '../render/SharedInst';

/** S541 - Loopback party: echo bots meet at Club Marea.
 *  Loopback-only: every entry point returns immediately unless
 *  `game.net?.mode === 'loop'`, so single-player and the stream without
 *  `&net=loop` pay zero and real online play is untouched. No server
 *  messages, no PvP damage. The net transport keeps its own echo bots
 *  private (snapshots only), so the three party guests are scripted
 *  CharacterModels using the same roster names as the loopback room
 *  (NeonMoth, Captain_Rust, SaltyGiulia): they walk in from the beach
 *  over 30 s, chat canned original lines in speech bubbles, and dance
 *  on the club LED floor for 3 minutes. Staying within 30 m pays
 *  PAY.job; drifting more than 30 m for 10 s ends the party unpaid. */

const DOOR = { x: -144, z: 1918 };
const FLOOR = { x: -125, z: 1919, y: 2.5 };
const ARRIVE_S = 30;
const DANCE_S = 180;
const LEAVE_R = 30;
const LEAVE_S = 10;
const FAR_M = 600;
const COOLDOWN_S = 15;

interface BotDef {
  name: string;
  def: typeof MODELS.man;
  look: Look;
  spawn: { x: number; z: number };
  spot: { x: number; z: number };
  danceK: number;
}

const BOTS: BotDef[] = [
  {
    name: 'NeonMoth', def: MODELS.man, danceK: 3,
    look: { skin: 0xdcc0a4, hair: 'Hair_Buzzed', hairColor: 0x15110f, top: 0xff2e88, bottom: 0x232d42, shoes: 0x15151a, sleeves: 'short', legs: 'long', jacket: 0x4a1030, hat: null, shades: true },
    spawn: { x: -158, z: 1932 }, spot: { x: -128, z: 1916.5 },
  },
  {
    name: 'Captain_Rust', def: MODELS.man, danceK: 4,
    look: { skin: 0xbd9473, hair: 'Hair_SimpleParted', hairColor: 0x6a4326, top: 0x22d3ee, bottom: 0x3d4733, shoes: 0xeeeeee, sleeves: 'long', legs: 'long', jacket: 0x0f3a4d, hat: 'cap', hatColor: 0xffc62e, shades: false },
    spawn: { x: -162, z: 1904 }, spot: { x: -122.5, z: 1921.5 },
  },
  {
    name: 'SaltyGiulia', def: MODELS.woman, danceK: 2,
    look: { skin: 0xe9d0bb, hair: 'Hair_Long', hairColor: 0x8c5a2b, top: 0xffc62e, bottom: 0x2a2a2e, shoes: 0xf15bb5, sleeves: 'short', legs: 'long', jacket: 0x7a3a22, hat: null, shades: false },
    spawn: { x: -152, z: 1948 }, spot: { x: -125, z: 1917.5 },
  },
];

const ARRIVAL_LINES = [
  'made it to Marea. the echo travels fast',
  'loopback party, aisle three. do not stand on my toes',
  'I walked here. my ping insisted I was closer',
  'club lights, good. my battery, bad. dance anyway',
];
const DANCE_LINES = [
  'three minutes, no lag spikes. this is the good life',
  'someone call this a party, I am counting on the pay',
  'my feet are local, my soul is an echo',
  'stay in range, host. the floor remembers leavers',
  'this beat syncs better than the snapshot ring',
  'echo bots dance best at 118 bpm, scientifically',
  'no server messages were harmed making this party',
];
const LEAVE_LINES = ['host drifted off. echo bots regroup', 'party over. I will be at the pier, probably', 'thirty metres. that is where the echo fades'];

interface BotState {
  model: CharacterModel | null;
  from: THREE.Vector3;
  to: THREE.Vector3;
  delay: number;
  travel: number;
  arrived: boolean;
  phase: number;
}

type Phase = 'idle' | 'arriving' | 'dancing';

export class LoopbackParty implements System {
  static anchor = { x: -144, z: 1918, r: 40 };

  private built = false;
  private group = new THREE.Group();
  private bots: BotState[] = BOTS.map((b, i) => ({
    model: null, from: new THREE.Vector3(b.spawn.x, 0, b.spawn.z), to: new THREE.Vector3(b.spot.x, FLOOR.y, b.spot.z),
    delay: i * 5, travel: 14 + i * 3, arrived: false, phase: i * 2.1,
  }));
  private phase: Phase = 'idle';
  private phaseT = 0;
  private awayT = 0;
  private cooldown = 0;
  private nextChat = 2;
  private chatIdx = 0;
  private ring: ReturnType<typeof inst.add> | null = null;
  private panel: HTMLDivElement | null = null;
  private panelText = '';
  private bubblePanel: HTMLDivElement | null = null;
  private bubbleStyle: HTMLStyleElement | null = null;
  private bubbleEls: HTMLDivElement[] = [];
  private bubbleUntil = [-1, -1, -1];
  private readonly _v = new THREE.Vector3();

  constructor(private game: Game) {
    (game as any).loopbackParty = this;
    this.group.name = 'loopback-party';
    this.group.visible = false;
  }

  private loop(): boolean {
    return ((this.game as any).net as { mode?: string } | undefined)?.mode === 'loop';
  }

  private groundY(x: number, z: number): number {
    try {
      const y = (this.game.city as any)?.heightAt?.(x, z);
      return typeof y === 'number' && Number.isFinite(y) ? y : 0;
    } catch { return 0; }
  }

  private build(): void {
    this.group.visible = false;
    this.game.gfx.scene.add(this.group);
    BOTS.forEach((bd, i) => {
      try {
        const m = new CharacterModel(bd.def);
        m.applyLook(bd.look);
        const from = this.bots[i].from;
        from.y = this.groundY(bd.spawn.x, bd.spawn.z);
        m.object.position.copy(from);
        m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
        this.group.add(m.object);
        this.bots[i].model = m;
      } catch { /* a failed model must never break the club */ }
    });
    try {
      this.ring = inst.add('ring', { x: FLOOR.x, y: FLOOR.y + 0.08, z: FLOOR.z, scale: 4, color: 0xffc62e, owner: this.group, visible: false });
    } catch { this.ring = null; }
    this.built = true;
  }

  private ensurePanel(): void {
    if (this.panel) return;
    const host = (this.game as any).hud?.region?.('bc') as HTMLElement | undefined;
    const el = document.createElement('div');
    el.id = 'hb-loopback-party';
    el.style.cssText = 'display:none;margin:6px auto 0;width:min(440px,80vw);padding:8px 12px 10px;border-radius:10px;' +
      'background:rgba(8,13,20,.82);border:1px solid rgba(255,46,136,.7);color:#fff;text-align:center;' +
      'font:600 14px/1.35 Rajdhani,system-ui,sans-serif;pointer-events:none;';
    const title = document.createElement('div');
    title.style.cssText = 'font-size:16px;letter-spacing:.08em;color:#ff8fc0;margin-bottom:4px;';
    title.textContent = 'LOOPBACK PARTY - CLUB MAREA';
    const body = document.createElement('div');
    el.appendChild(title);
    el.appendChild(body);
    (host ?? document.body).appendChild(el);
    this.panel = el;
    this.panelText = '';
  }

  private setPanelText(s: string): void {
    if (this.panelText === s) return;
    this.panelText = s;
    if (this.panel) this.panel.childNodes[1].textContent = s;
  }

  private ensureBubbles(): void {
    if (this.bubblePanel) return;
    const style = document.createElement('style');
    style.textContent = [
      '#hb-party-bubbles{position:fixed;inset:0;pointer-events:none;z-index:25;overflow:hidden}',
      '.hb-party-b{position:absolute;left:0;top:0;display:none;max-width:250px;padding:6px 10px;',
      'background:#101820;color:#ff8fc0;border:1px solid rgba(255,46,136,.7);border-radius:10px;',
      'font:600 14px/1.25 Rajdhani,system-ui,sans-serif;box-shadow:0 2px 10px rgba(0,0,0,.45);text-align:center}',
      '.hb-party-b b{display:block;font-size:11px;letter-spacing:.08em;color:#9fd8ff;margin-bottom:1px}',
    ].join('');
    document.head.appendChild(style);
    this.bubbleStyle = style;
    const panel = document.createElement('div');
    panel.id = 'hb-party-bubbles';
    document.body.appendChild(panel);
    this.bubblePanel = panel;
    for (let i = 0; i < 3; i++) {
      const el = document.createElement('div');
      el.className = 'hb-party-b';
      panel.appendChild(el);
      this.bubbleEls.push(el);
    }
  }

  private bubble(botIdx: number, pool: string[]): void {
    if (!this.bubblePanel) this.ensureBubbles();
    const el = this.bubbleEls[botIdx];
    if (!el) return;
    const bold = document.createElement('b');
    bold.textContent = (BOTS[botIdx]?.name ?? 'ECHO BOT').toUpperCase();
    el.replaceChildren(bold, document.createTextNode(pool[this.chatIdx++ % pool.length]));
    this.bubbleUntil[botIdx] = this.game.time + 4;
  }

  private updateBubbles(): void {
    if (!this.bubblePanel) return;
    const cam = this.game.gfx.camera;
    for (let i = 0; i < 3; i++) {
      const el = this.bubbleEls[i];
      const m = this.bots[i]?.model;
      if (!el || !m || this.phase === 'idle' || this.game.time > this.bubbleUntil[i]) {
        if (el) el.style.display = 'none';
        continue;
      }
      this._v.copy(m.object.position); this._v.y += 2.6;
      if (this._v.distanceTo(cam.position) > 140) { el.style.display = 'none'; continue; }
      this._v.project(cam);
      if (!Number.isFinite(this._v.x) || this._v.z > 1) { el.style.display = 'none'; continue; }
      el.style.display = 'block';
      el.style.left = `${((this._v.x * 0.5 + 0.5) * window.innerWidth).toFixed(1)}px`;
      el.style.top = `${((-this._v.y * 0.5 + 0.5) * window.innerHeight).toFixed(1)}px`;
    }
  }

  private start(): void {
    if (this.phase !== 'idle' || !this.bots.some((b) => b.model)) return;
    this.ensurePanel();
    this.ensureBubbles();
    this.phase = 'arriving';
    this.phaseT = 0;
    this.awayT = 0;
    this.nextChat = 2;
    for (let i = 0; i < this.bots.length; i++) {
      const b = this.bots[i];
      b.arrived = false;
      b.from.set(BOTS[i].spawn.x, this.groundY(BOTS[i].spawn.x, BOTS[i].spawn.z), BOTS[i].spawn.z);
      b.to.set(BOTS[i].spot.x, FLOOR.y, BOTS[i].spot.z);
      if (b.model) {
        b.model.object.position.copy(b.from);
        b.model.whenReady.then(() => b.model!.play('walk', 0.1)).catch(() => {});
      }
    }
    this.ring?.setVisible(true);
    if (this.panel) this.panel.style.display = 'block';
    this.game.hud?.toast('ECHO BOTS INVITED', '3 bots walking in over 30 s - get to the dance floor', 4);
  }

  private end(won: boolean): void {
    const wasWon = won;
    this.phase = 'idle';
    this.phaseT = 0;
    this.awayT = 0;
    this.cooldown = COOLDOWN_S;
    this.ring?.setVisible(false);
    if (this.panel) this.panel.style.display = 'none';
    for (const b of this.bots) {
      b.arrived = false;
      if (!b.model) continue;
      b.model.dance(0);
      b.model.whenReady.then(() => b.model!.play('idle', 0.1)).catch(() => {});
    }
    if (wasWon) {
      this.game.bus.emit('cash', { amount: PAY.job, reason: 'loopback-party' });
      this.game.hud?.toast('PARTY PULLED', `+${PAY.job} dollars - the echo bots loved it`, 4);
    } else {
      this.game.hud?.toast('PARTY ENDED', 'you drifted away from the club floor', 4);
      if (this.loop()) {
        const idx = Math.floor(Math.random() * this.bots.length);
        this.bubble(idx, LEAVE_LINES);
      }
    }
    this.updateBubbles();
  }

  private updateArriving(dt: number): void {
    this.phaseT += dt;
    let allIn = this.bots.every((b) => !!b.model);
    for (const b of this.bots) {
      if (!b.model) continue;
      if (!b.arrived) {
        const p = Math.min(1, Math.max(0, (this.phaseT - b.delay) / b.travel));
        const e = p * p * (3 - 2 * p);
        b.model.object.position.lerpVectors(b.from, b.to, e);
        b.model.object.rotation.y = Math.atan2(b.to.x - b.from.x, b.to.z - b.from.z);
        b.model.update(dt);
        if (p >= 1) {
          b.arrived = true;
          b.model.whenReady.then(() => b.model!.play('idle', 0.1)).catch(() => {});
        } else {
          allIn = false;
        }
      }
    }
    const arrivedCount = this.bots.filter((b) => b.arrived).length;
    this.setPanelText(`bots arriving ${arrivedCount}/3 - ${Math.max(0, Math.ceil(ARRIVE_S - this.phaseT))} s until the floor fills - stay within 30 m`);
    this.nextChat -= dt;
    if (this.nextChat <= 0) {
      this.nextChat = 7 + Math.random() * 5;
      this.bubble(Math.floor(Math.random() * this.bots.length), ARRIVAL_LINES);
    }
    if (allIn || this.phaseT >= ARRIVE_S) {
      this.phase = 'dancing';
      this.phaseT = 0;
      this.nextChat = 1.5;
      for (let i = 0; i < this.bots.length; i++) {
        const b = this.bots[i];
        b.arrived = true;
        if (b.model) {
          b.model.object.position.copy(b.to);
          b.model.dance(BOTS[i].danceK, 118 + i * 4);
        }
      }
    }
  }

  private updateDancing(dt: number): void {
    this.phaseT += dt;
    const p = this.game.player;
    for (let i = 0; i < this.bots.length; i++) {
      const b = this.bots[i];
      if (!b.model) continue;
      b.model.object.position.set(
        b.to.x + Math.sin(this.game.time * 1.7 + b.phase) * 0.35,
        FLOOR.y,
        b.to.z + Math.cos(this.game.time * 1.3 + b.phase) * 0.35,
      );
      if (p) b.model.object.rotation.y = Math.atan2(p.position.x - b.model.object.position.x, p.position.z - b.model.object.position.z);
      b.model.update(dt);
    }
    const left = Math.max(0, Math.ceil(DANCE_S - this.phaseT));
    this.setPanelText(`bots dancing 3/3 - ${Math.floor(left / 60)}:${String(left % 60).padStart(2, '0')} left - stay within 30 m to get paid`);
    this.nextChat -= dt;
    if (this.nextChat <= 0) {
      this.nextChat = 9 + Math.random() * 5;
      this.bubble(Math.floor(Math.random() * this.bots.length), DANCE_LINES);
    }
    if (this.phaseT >= DANCE_S) this.end(true);
  }

  update(dt: number): void {
    if (!this.loop()) {
      if (this.phase !== 'idle') this.end(false);
      if (this.panel) this.panel.style.display = 'none';
      this.group.visible = false;
      return;
    }
    if (!this.built) this.build();
    if (this.cooldown > 0) this.cooldown -= dt;
    const p = this.game.player;
    if (!p) return;
    const camDist = Math.hypot(this.game.gfx.camera.position.x - FLOOR.x, this.game.gfx.camera.position.z - FLOOR.z);
    this.group.visible = this.phase !== 'idle' && camDist <= FAR_M;
    if (camDist > FAR_M && this.phase === 'idle') return;
    if (this.phase === 'idle') {
      const interact = (this.game as any).interact;
      const doorDist = Math.hypot(p.position.x - DOOR.x, p.position.z - DOOR.z);
      if (interact && typeof interact.offer === 'function' && doorDist < 6.5 && !p.vehicle && this.cooldown <= 0) {
        interact.offer({
          id: 'loopback-party-invite', x: DOOR.x, y: this.groundY(DOOR.x, DOOR.z) + 1, z: DOOR.z, r: 6, priority: 4,
          label: 'Invite echo bots to a Club Marea party', act: () => this.start(),
        });
      }
      return;
    }
    // Party live: leaving the floor for 10 s ends it unpaid.
    const floorDist = Math.hypot(p.position.x - FLOOR.x, p.position.z - FLOOR.z);
    if (floorDist > LEAVE_R) {
      this.awayT += dt;
      if (this.awayT >= LEAVE_S) { this.end(false); return; }
    } else {
      this.awayT = 0;
    }
    if (this.phase === 'arriving') this.updateArriving(dt);
    else this.updateDancing(dt);
    this.updateBubbles();
  }

  dispose(): void {
    if (this.ring) { this.ring.remove(); this.ring = null; }
    if (this.panel) { this.panel.remove(); this.panel = null; }
    if (this.bubblePanel) { this.bubblePanel.remove(); this.bubblePanel = null; }
    if (this.bubbleStyle) { this.bubbleStyle.remove(); this.bubbleStyle = null; }
    this.game.gfx.scene.remove(this.group);
    delete (this.game as any).loopbackParty;
  }

  debug(): { active: boolean; visible: boolean; bots: number; party: string; arriving: number } {
    return {
      active: this.loop(),
      visible: this.built && this.group.visible,
      bots: this.bots.filter((b) => b.arrived).length,
      party: this.phase,
      arriving: this.phase === 'arriving' ? this.bots.filter((b) => !b.arrived).length : 0,
    };
  }
}
