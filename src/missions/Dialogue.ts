import * as THREE from 'three';
import type { Game } from '../core/Game';
import type { ContactKey, Objective, Run } from './types';
import type { Vec } from './Geo';
import { CONTACTS } from './content/contacts';
import { touchText } from '../ui/play/touchText';
import { IS_TOUCH } from '../core/Tier';
import { IS_PLAY, IS_STREAM } from '../ui/play/mode';
import { showFace } from '../ui/Faces';

export interface DialogueChoice { label: string; value: string }
export interface DialogueLine {
  who: ContactKey | 'player' | string;
  text: string;
  choice?: DialogueChoice[];
}
export interface DialogueOpts {
  at?: Vec;
  lookAt?: Vec;
  letterbox?: boolean;
  /** the speakers stand here in person, also outside a job (Contacts.ts) */
  people?: boolean;
}

interface Queued { lines: DialogueLine[]; opts: DialogueOpts; resolve: (v: string | null) => void }

const CHARS_PER_SEC = 45;
const DEMO_POS = { x: 11.5, z: 22 };

function speakerOf(who: DialogueLine['who']): { name: string; role: string; color: string; avatar: string } {
  if (who === 'player') return { name: 'YOU', role: 'Player', color: '#e8e8e8', avatar: 'Y' };
  const c = (CONTACTS as Record<string, { name: string; role: string; color: string; avatar: string }>)[who as string];
  if (c) return c;
  return { name: String(who).toUpperCase(), role: 'Havoc Bay', color: '#ffd84a', avatar: (String(who)[0] ?? '?').toUpperCase() };
}

function makeBubbleTexture(): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 128; c.height = 128;
  const g = c.getContext('2d')!;
  g.fillStyle = 'rgba(10,14,20,0.88)';
  g.strokeStyle = '#ffd84a'; g.lineWidth = 5;
  g.beginPath(); g.roundRect(14, 14, 100, 72, 16); g.fill(); g.stroke();
  g.beginPath(); g.moveTo(44, 84); g.lineTo(38, 112); g.lineTo(66, 84); g.closePath(); g.fill(); g.stroke();
  g.fillStyle = '#ffd84a'; g.font = 'bold 52px system-ui, sans-serif';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillText('? !', 64, 52);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

export class Dialogue {
  readonly game: Game;
  private playing = false;
  private queue: Queued[] = [];
  private lines: DialogueLine[] = [];
  private index = 0;
  private chars = 0;
  private lastChoice: string | null = null;
  private resolveCurrent: ((v: string | null) => void) | null = null;
  private startPos = new THREE.Vector3();
  private savedYaw = 0;
  private savedDist = 6.5;
  private camTween = -1;
  private camFrom = 0;
  private camTo = 0;
  private demoChoice: string | null = null;
  private nearDemo = false;
  private lastHint = '';
  private talkOffer = { id: 'dialogue-demo', x: DEMO_POS.x, y: 0.2, z: DEMO_POS.z, r: 3.5, label: 'Talk', priority: 1, act: () => this.playDemo() };

  private root: HTMLDivElement;
  private barTop: HTMLDivElement;
  private barBottom: HTMLDivElement;
  private card: HTMLDivElement;
  private avatar: HTMLDivElement;
  private nameEl: HTMLDivElement;
  private roleEl: HTMLDivElement;
  private textEl: HTMLDivElement;
  private hintEl: HTMLDivElement;
  private choicesEl: HTMLDivElement;
  private hint: HTMLDivElement;
  private marker: THREE.Sprite;
  private ring: THREE.Mesh;

  constructor(game: Game) {
    this.game = game;
    (game as any).dialogue = this;

    this.barTop = document.createElement('div');
    this.barBottom = document.createElement('div');
    for (const b of [this.barTop, this.barBottom]) {
      b.style.cssText = 'position:fixed;left:0;right:0;height:0;background:#000;z-index:60;pointer-events:none;transition:height .35s ease;';
    }
    this.barTop.style.top = '0'; this.barBottom.style.bottom = '0';

    this.card = document.createElement('div');
    this.card.id = 'dialogue-card'; // the stream HUD stacks it in its bottom-centre column (HUD.ts ADOPT)
    this.card.style.cssText = `position:fixed;left:${IS_PLAY ? 'calc(env(safe-area-inset-left) + 18px)' : '18px'};bottom:${IS_PLAY ? 'calc(env(safe-area-inset-bottom) + 18px)' : '18px'};z-index:61;display:none;max-width:min(620px,${IS_TOUCH ? 84 : 72}vw);` +
      'background:rgba(8,11,16,.86);border:1px solid rgba(255,216,74,.55);border-radius:12px;padding:12px 16px 10px;' +
      'color:#f2f2f2;font-family:system-ui,sans-serif;pointer-events:auto;cursor:pointer;';
    this.avatar = document.createElement('div');
    this.avatar.style.cssText = 'float:left;width:52px;height:52px;border-radius:50%;display:flex;align-items:center;justify-content:center;' +
      'font-weight:800;font-size:24px;margin-right:12px;border:2px solid #ffd84a;';
    this.nameEl = document.createElement('div');
    this.avatar.className = 'dc-avatar'; // the stream restyles these (style.css, #dialogue-card)
    this.nameEl.style.cssText = 'font-weight:800;letter-spacing:.06em;font-size:14px;';
    this.roleEl = document.createElement('div');
    this.roleEl.style.cssText = 'color:#9fb3c8;font-size:11px;margin-bottom:6px;';
    this.roleEl.className = 'dc-role';
    const wrap = document.createElement('div');
    wrap.style.overflow = 'hidden';
    wrap.append(this.nameEl, this.roleEl);
    this.textEl = document.createElement('div');
    this.textEl.style.cssText = 'clear:both;min-height:22px;font-size:16px;line-height:1.45;white-space:pre-wrap;';
    this.hintEl = document.createElement('div');
    this.hintEl.style.cssText = 'clear:both;margin-top:8px;color:#ffd84a;font-size:' + (IS_TOUCH ? 15 : 11) + 'px;letter-spacing:.12em;';
    this.hintEl.className = 'dc-hint';
    this.choicesEl = document.createElement('div');
    this.choicesEl.className = 'dc-choices';
    this.choicesEl.style.cssText = 'clear:both;margin-top:10px;display:flex;flex-direction:column;gap:6px;';
    this.card.append(this.avatar, wrap, this.textEl, this.hintEl, this.choicesEl);
    this.card.addEventListener('click', () => this.advance());
    this.root = document.createElement('div');
    this.root.append(this.barTop, this.barBottom, this.card);
    document.body.append(this.root);

    this.hint = document.createElement('div');
    this.hint.style.cssText = 'position:fixed;left:50%;bottom:22%;transform:translateX(-50%);z-index:55;display:none;' +
      'background:rgba(8,11,16,.8);border:1px solid #ffd84a;border-radius:8px;padding:6px 12px;color:#ffd84a;' +
      'font:700 13px system-ui,sans-serif;letter-spacing:.08em;pointer-events:none;';
    this.hint.textContent = 'E — TALK';
    document.body.append(this.hint);

    this.marker = new THREE.Sprite(new THREE.SpriteMaterial({ map: makeBubbleTexture(), depthTest: false, transparent: true }));
    this.marker.position.set(DEMO_POS.x, 2.3, DEMO_POS.z);
    this.marker.scale.set(1.5, 1.5, 1);
    this.marker.renderOrder = 999;
    game.gfx.scene.add(this.marker);
    this.ring = new THREE.Mesh(
      new THREE.RingGeometry(0.9, 1.15, 32),
      new THREE.MeshBasicMaterial({ color: 0xffd84a, transparent: true, opacity: 0.8, side: THREE.DoubleSide, depthWrite: false }),
    );
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.set(DEMO_POS.x, 0.22, DEMO_POS.z);
    game.gfx.scene.add(this.ring);
  }

  /** the line on the screen (Contacts.ts: who talks, who listens) */
  get now(): DialogueLine | null { return this.playing ? this.lines[this.index] ?? null : null; }
  /** somebody is speaking: about as long as it takes to say the line, not only while the letters run */
  get typing(): boolean { const l = this.now; return !!l && this.lineT < 1 + l.text.length / 15; }
  private lineT = 0;
  people = false;

  play(lines: DialogueLine[], opts: DialogueOpts = {}): Promise<string | null> {
    if (!lines.length) return Promise.resolve(null);
    return new Promise<string | null>((resolve) => {
      this.queue.push({ lines, opts, resolve });
      if (!this.playing) this.startNext();
    });
  }

  private startNext(): void {
    const next = this.queue.shift();
    if (!next) return;
    this.playing = true;
    if (IS_PLAY) { document.body.classList.add('hb-talk'); (this.game as any).missions?.hud?.clearCaptions?.(); } // play.css: no buttons that do nothing during a talk; one voice at a time
    this.lines = next.lines;
    this.people = !!next.opts.people;
    this.index = 0;
    this.chars = 0;
    this.lastChoice = null;
    this.resolveCurrent = next.resolve;
    this.startPos.copy(this.game.player.position);
    this.savedYaw = this.game.camYaw;
    this.savedDist = this.game.camDist;
    this.camTween = -1;
    this.game.input.virtual.clear();
    this.game.player.frozen = true;
    this.game.player.velocity.set(0, 0, 0);
    if (next.opts.at && next.opts.lookAt) {
      const dx = next.opts.at.x - next.opts.lookAt.x;
      const dz = next.opts.at.z - next.opts.lookAt.z;
      this.camFrom = this.savedYaw;
      this.camTo = Math.atan2(dx, dz);
      this.camTween = 0;
    }
    const lb = next.opts.letterbox !== false && IS_PLAY; // the stream's panels live at the screen edges: no black bars over them
    this.barTop.style.height = lb ? '11vh' : '0';
    this.barBottom.style.height = lb ? '11vh' : '0';
    this.card.style.display = 'block';
    this.showLine();
  }

  private showLine(): void {
    const line = this.lines[this.index];
    if (!line) { this.finish(this.lastChoice); return; }
    const sp = speakerOf(line.who);
    if (IS_STREAM) { this.avatar.textContent = sp.avatar; this.avatar.style.background = sp.color; } else showFace(this.avatar, String(line.who), sp.avatar, sp.color);
    this.avatar.style.color = '#0a0d12';
    this.nameEl.textContent = sp.name;
    this.nameEl.style.color = sp.color;
    this.roleEl.textContent = sp.role;
    this.lineT = 0;
    this.textEl.textContent = '';
    this.hintEl.textContent = '';
    this.choicesEl.innerHTML = '';
    this.chars = IS_STREAM ? Math.max(0, line.text.length - 1) : 0; // stream: whole line at once, so the plate keeps its size
  }

  private autoT = 0;
  private lineComplete(): boolean {
    return this.chars >= this.lines[this.index].text.length;
  }

  private renderChoices(): void {
    const line = this.lines[this.index];
    if (!line.choice?.length) { this.hintEl.textContent = IS_TOUCH ? 'TAP ▸' : 'SPACE ▸'; return; }
    this.hintEl.textContent = IS_TOUCH ? 'TAP AN ANSWER' : '1–3 TO ANSWER';
    this.choicesEl.innerHTML = '';
    line.choice.forEach((c, i) => {
      const b = document.createElement('button');
      b.textContent = `${i + 1}. ${c.label}`;
      b.style.cssText = 'text-align:left;background:#141a22;color:#f2f2f2;border:1px solid #ffd84a;border-radius:8px;' +
        'padding:8px 12px;font:600 14px system-ui,sans-serif;cursor:pointer;';
      b.addEventListener('click', (e) => { e.stopPropagation(); this.pickChoice(i); });
      this.choicesEl.append(b);
    });
  }

  private pickChoice(i: number): void {
    if (!this.playing || !this.lineComplete()) return;
    const c = this.lines[this.index].choice?.[i];
    if (!c) return;
    this.lastChoice = c.value;
    this.index++;
    this.showLine();
  }

  private advance(): void {
    if (!this.playing) return;
    if (!this.lineComplete()) {
      this.chars = this.lines[this.index].text.length;
      this.textEl.textContent = this.lines[this.index].text;
      this.renderChoices();
      return;
    }
    if (this.lines[this.index].choice?.length) return;
    this.index++;
    this.showLine();
  }

  private finish(value: string | null = null): void {
    const resolve = this.resolveCurrent;
    this.playing = false;
    if (IS_PLAY) document.body.classList.remove('hb-talk');
    this.resolveCurrent = null;
    this.lines = [];
    this.index = 0;
    this.camTween = -1;
    this.barTop.style.height = '0';
    this.barBottom.style.height = '0';
    this.card.style.display = 'none';
    this.game.player.frozen = false;
    this.game.player.velocity.set(0, 0, 0);
    this.game.camYaw = this.savedYaw;
    this.game.camDist = this.savedDist;
    resolve?.(value);
    if (this.queue.length) this.startNext();
  }

  private skip(): void {
    const cur = this.lines[this.index];
    if (cur?.choice?.length) { this.lastChoice = cur.choice[0].value; this.finish(cur.choice[0].value); return; }
    this.finish(null);
  }

  private playDemo(): void {
    this.demoChoice = null;
    void this.play([
      { who: 'vex', text: 'There you are. Havoc Bay is a city of doors, and somebody left yours wide open.' },
      { who: 'player', text: 'You look like trouble I have not been invoiced for yet.' },
      { who: 'brisk', text: 'Trouble is my middle name. The docks are quiet tonight, which means somebody is about to be loud.' },
      { who: 'vex', text: 'Pick a lane, kid. The city remembers what you do first.', choice: [
        { label: 'Start with the docks', value: 'docks' },
        { label: 'Start with the Neon Strip', value: 'strip' },
        { label: 'Start with a nap', value: 'nap' },
      ] },
      { who: 'brisk', text: 'Wise. Or at least, an answer.' },
    ], { at: { x: DEMO_POS.x, y: 1.4, z: DEMO_POS.z }, lookAt: { x: DEMO_POS.x, y: 1.4, z: DEMO_POS.z - 6 }, people: true }).then((v) => {
      this.demoChoice = v;
      if (v) this.game.hud.toast('CHOICE NOTED', v);
    });
  }

  update(dt: number): void {
    const g = this.game;
    const pp = g.player.position;
    // Online play: DEMO_POS is the shared spawn corner, so the big "?!" marker, ring and Talk prompt would greet every
    // player who joins. Hide them there (the stream and single-player keep the demo).
    const quiet = IS_PLAY && !!(g as any).net?.online;
    if (this.marker.visible === (quiet || this.playing)) { this.marker.visible = !quiet && !this.playing; this.ring.visible = !quiet; }
    this.nearDemo = !quiet && Math.hypot(pp.x - DEMO_POS.x, pp.z - DEMO_POS.z) < 600;
    if (this.nearDemo) {
      const t = g.time;
      this.marker.position.y = 2.3 + Math.sin(t * 2.2) * 0.18;
      const s = 1.45 + Math.sin(t * 2.2) * 0.1;
      this.marker.scale.set(s, s, 1);
      const ringMat = this.ring.material as THREE.MeshBasicMaterial;
      ringMat.opacity = 0.55 + Math.sin(t * 3) * 0.3;
    }
    const wantHint = !quiet && !this.playing && !g.dead && !g.player.vehicle && Math.hypot(pp.x - DEMO_POS.x, pp.z - DEMO_POS.z) < 3.5;
    const hintText = wantHint ? 'show' : '';
    if (IS_PLAY) {
      // play UI: one prompt for the whole city (src/systems/Interact.ts -> the play HUD's tappable prompt button)
      if (wantHint) (g as any).interact?.offer?.(this.talkOffer);
    } else if (hintText !== this.lastHint) {
      this.lastHint = hintText;
      this.hint.style.display = wantHint ? 'block' : 'none';
      if (wantHint && g.input.pressed('KeyE')) this.playDemo();
    } else if (wantHint && g.input.pressed('KeyE')) {
      this.playDemo();
    }

    if (!this.playing) return;
    this.lineT += dt;
    // the stream drives itself: nobody can press Space, so lines move on by themselves (first answer), and a camera cut ends the talk
    if ((g.autopilot as any)?.active) {
      if (!g.player.vehicle && g.player.position.distanceTo(this.startPos) > 5) { this.skip(); return; }
      this.autoT = this.lines[this.index] && this.lineComplete() ? this.autoT + dt : 0;
      if (this.autoT > Math.max(2.4, 1.2 + (this.lines[this.index]?.text.length ?? 0) / 18)) { this.autoT = 0; if (this.lines[this.index].choice?.length) this.pickChoice(0); else this.advance(); return; }
    }
    if (!g.player.vehicle && g.player.position.distanceTo(this.startPos) > 0.5) {
      g.player.position.copy(this.startPos);
      g.player.velocity.set(0, 0, 0);
    }
    if (this.camTween >= 0) {
      this.camTween += dt / 0.6;
      const k = Math.min(1, this.camTween);
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      let d = this.camTo - this.camFrom;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      g.camYaw = this.camFrom + d * e;
      g.camDist = this.savedDist + (4 - this.savedDist) * e;
      if (k >= 1) this.camTween = -1;
    }
    const input = g.input;
    if (input.pressed('Escape')) { input.consume('Escape'); this.skip(); return; }
    if (input.pressed('Space')) {
      input.consume('Space');
      this.advance();
      return;
    }
    for (let i = 0; i < 3; i++) {
      if (input.pressed(`Digit${i + 1}`)) { input.consume(`Digit${i + 1}`); this.pickChoice(i); return; }
    }
    const line = this.lines[this.index];
    if (!line) { this.finish(this.lastChoice); return; }
    if (!this.lineComplete()) {
      this.chars = Math.min(line.text.length, this.chars + dt * CHARS_PER_SEC);
      this.textEl.textContent = line.text.slice(0, Math.floor(this.chars));
      if (this.lineComplete()) this.renderChoices();
    }
  }

  debug(): Record<string, unknown> {
    return {
      active: true,
      visible: this.playing || this.nearDemo,
      playing: this.playing,
      line: this.playing ? this.index : -1,
      queued: this.queue.length,
      demoChoice: this.demoChoice,
    };
  }
}

export function talk(lines: DialogueLine[] | ((r: Run) => DialogueLine[])): Objective {
  let started = false;
  let done = false;
  return {
    text: () => 'Talk it through',
    update(r: Run): boolean {
      if (!started) {
        started = true;
        const d = (r.game as any).dialogue as Dialogue | undefined;
        if (!d) { done = true; return true; }
        void d.play(typeof lines === 'function' ? lines(r) : lines).then((v) => { r.vars.choice = v; done = true; });
      }
      return done;
    },
  };
}
