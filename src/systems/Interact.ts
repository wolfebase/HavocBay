/**
 * The Interaction Arbiter - one E prompt for the whole city.
 * Systems call offer() every frame with what they would like to show; this
 * system resolves the offers present when its update() starts (offers made
 * during the frame resolve next frame), picks the highest priority / nearest,
 * shows a single pill prompt and fires the action on E (or a hold for
 * hold > 0). No offer means no DOM work and no per-frame allocation.
 * Players with several offers in reach step to the next one with MORE_KEY or the small button beside the prompt (InteractPick.ts): two features
 * at one spot need no move and no priority war. Never on the stream page.
 * Demo: an INFO POST at (16, 30) next to the spawn.
 */
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System } from '../core/Game';
import { IS_PLAY } from '../ui/play/mode';
import { IS_TOUCH } from '../core/Tier';
import { InteractPick } from './InteractPick';
import { offerText } from '../ui/play/OfferText';
import { StartMarks } from './StartMarks';

/** the next offer in reach. Tab (map) and Q (weapon wheel, radio) are taken; the full stop is used by nothing else */
export const MORE_KEY = 'Period';

export interface InteractOffer {
  id: string;
  x: number;
  y: number;
  z: number;
  r: number;
  label: string;
  priority?: number;
  hold?: number;
  vehicleOk?: boolean;
  act: () => void;
}

const FILL_WORDS = new Set(['hold', 'press', 'start', 'with', 'from', 'your', 'take', 'into', 'this', 'that', 'here', 'dollars', 'cash', 'seconds', 'begin', 'then', 'best', 'free']);
const OLD = 'old-line';
const MAX_OFFERS = 64;
const MAX_COOLDOWNS = 16;
const COOLDOWN_S = 0.4;
/** taken off the priority of a prompt that follows the player without a run (see follows()): any real place, person or car wins */
const FOLLOW_PENALTY = 1000;
const RING_C = 2 * Math.PI * 12;

function coloured(geo: THREE.BufferGeometry, color: number): THREE.BufferGeometry {
  const c = new THREE.Color(color);
  const n = geo.attributes.position.count;
  const arr = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) { arr[i * 3] = c.r; arr[i * 3 + 1] = c.g; arr[i * 3 + 2] = c.b; }
  geo.setAttribute('color', new THREE.BufferAttribute(arr, 3));
  return geo;
}

export class Interact implements System {
  private game: Game;
  // Preallocated offer slots, copied by offer() - never allocated per frame.
  private ids: string[] = new Array(MAX_OFFERS).fill('');
  private xs = new Float32Array(MAX_OFFERS);
  private ys = new Float32Array(MAX_OFFERS);
  private zs = new Float32Array(MAX_OFFERS);
  private rs = new Float32Array(MAX_OFFERS);
  private prios = new Float32Array(MAX_OFFERS);
  private holds = new Float32Array(MAX_OFFERS);
  private own = new Map<string, { x: number; z: number; moved: boolean }>(); // offers seen at the player's position (one small entry per id)
  private follow: boolean[] = new Array(MAX_OFFERS).fill(false);
  /** QA: called for every offer in reach when the prompt is chosen (id, own priority, follows the player, label) */
  trace: ((id: string, priority: number, follows: boolean, label: string) => void) | null = null;
  private vehOk = new Array(MAX_OFFERS).fill(false);
  private ambient: boolean[] = new Array(MAX_OFFERS).fill(false); // not part of a run or mission of the player
  private acts: Array<(() => void) | null> = new Array(MAX_OFFERS).fill(null);
  private inbox = 0;
  private from: any[] = new Array(MAX_OFFERS).fill(null); // the feature that made the offer, until it is resolved
  private readonly choice = new InteractPick();
  /** the prompt line of a feature that reads the E key itself (old(), below) */
  private oldText = ''; private oldHold = 0; private curOld = false; private same = new Map<string, boolean>();
  private reach = new Int32Array(MAX_OFFERS + 1);
  // The resolved offer for this frame.
  private curId = '';
  private curLabel = '';
  private curHold = 0;
  private curAct: (() => void) | null = null;
  private curValid = false;
  private holdProgress = 0;
  private coolIds: string[] = new Array(MAX_COOLDOWNS).fill('');
  private coolUntil = new Float64Array(MAX_COOLDOWNS);
  private coolNext = 0;
  private pill!: HTMLDivElement;
  private keyCap!: HTMLSpanElement;
  private labelEl!: HTMLSpanElement;
  private ring!: SVGCircleElement;
  private ringWrap!: HTMLDivElement;
  private shownId = '';
  private shownLabel = '';
  private shownHold = -1;
  private postMat!: THREE.MeshStandardMaterial;
  private lastNight = -1;
  actAt = 0; // performance.now() of the last action taken (HudArbiter: a run that begins now is the player's)
  private group = new THREE.Group();
  private demoOffer: InteractOffer;
  private marks: StartMarks;

  constructor(game: Game) {
    this.game = game;
    (game as any).interact = this;
    if (IS_PLAY) { this.choice.nearest = true; this.choice.cap = 3; }
    this.demoOffer = {
      id: 'info-post', x: 16, y: 0.18, z: 30, r: 2.2, label: 'Welcome to Havoc Bay',
      act: () => game.hud.toast('HAVOC BAY', 'Press E near anything that glows'),
    };
    this.buildPost();
    this.buildPill();
    this.marks = new StartMarks(game);
    if (IS_TOUCH && IS_PLAY) game.input.askedE = () => {
      const s = (game as any).sysWatch?.now;
      if (!s || typeof s !== 'object' || s === this || this.wantE || !(s.active === true || s.running === true || this.running(s))) return; // two of three have no busy()
      if (s !== this.begunBy && performance.now() - this.lineAt < 3000) this.begunBy = s; // began with a line, not with an offer
      if (s === this.begunBy || (game.hud as any).calm?.own?.()) this.wantE = true;
    };
  }
  /** touch: the player's running game asked for the E key in the last frame. With no offer and no line in reach the prompt button says "Use" */
  private wantE = false; /** the feature whose offer or line the player used last */ begunBy: any = null; private curFrom: any = null; private lineAt = -1e9;

  private buildPost() {
    const fx = -4.5, fz = -8;
    const fl = Math.hypot(fx, fz) || 1;
    const nx = fx / fl, nz = fz / fl;
    const yaw = Math.atan2(nx, nz);
    const parts: THREE.BufferGeometry[] = [];
    const post = coloured(new THREE.BoxGeometry(0.24, 1.6, 0.24), 0x39424a);
    post.translate(0, 0.8, 0);
    parts.push(post);
    const cap = coloured(new THREE.BoxGeometry(0.5, 0.1, 0.5), 0x20262c);
    cap.translate(0, 1.66, 0);
    parts.push(cap);
    const panel = coloured(new THREE.BoxGeometry(1.05, 0.72, 0.08), 0x39e6ff);
    const m = new THREE.Matrix4().makeRotationY(yaw).setPosition(nx * 0.16, 1.12, nz * 0.16);
    panel.applyMatrix4(m);
    parts.push(panel);
    const merged = mergeGeometries(parts.map((p) => p.toNonIndexed()), false);
    if (merged) {
      this.postMat = new THREE.MeshStandardMaterial({
        vertexColors: true, roughness: 0.55, metalness: 0.35,
        emissive: new THREE.Color(0x22d3ee), emissiveIntensity: 0.22,
      });
      const mesh = new THREE.Mesh(merged, this.postMat);
      mesh.position.set(16, 0, 30);
      mesh.matrixAutoUpdate = false;
      mesh.updateMatrix();
      mesh.castShadow = false;
      mesh.receiveShadow = false;
      mesh.name = 'info-post';
      this.group.add(mesh);
    }
    this.group.name = 'interact';
    this.game.gfx.scene.add(this.group);
  }

  private buildPill() {
    const root = document.createElement('div');
    root.id = 'hb-interact';
    root.style.cssText = 'position:fixed;left:50%;bottom:22%;transform:translateX(-50%);display:flex;align-items:center;gap:10px;' +
      'padding:8px 16px 8px 10px;border-radius:999px;background:rgba(8,13,20,.74);border:1px solid rgba(57,230,255,.5);' +
      'backdrop-filter:blur(6px);font-family:Rajdhani,system-ui,sans-serif;font-size:20px;font-weight:600;letter-spacing:.06em;color:#fff;' +
      'opacity:0;transition:opacity .15s ease;pointer-events:none;z-index:40;white-space:nowrap;';
    this.keyCap = document.createElement('span');
    this.keyCap.textContent = 'E';
    this.keyCap.style.cssText = 'display:inline-flex;align-items:center;justify-content:center;min-width:28px;height:28px;padding:0 6px;' +
      'border-radius:6px;background:#22d3ee;color:#06242b;font-weight:700;box-shadow:0 0 12px rgba(34,211,238,.8);';
    this.labelEl = document.createElement('span');
    this.ringWrap = document.createElement('div');
    this.ringWrap.style.cssText = 'display:none;align-items:center;justify-content:center;';
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('width', '28');
    svg.setAttribute('height', '28');
    svg.setAttribute('viewBox', '0 0 28 28');
    svg.style.transform = 'rotate(-90deg)';
    const bg = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    bg.setAttribute('cx', '14'); bg.setAttribute('cy', '14'); bg.setAttribute('r', '12');
    bg.setAttribute('fill', 'none'); bg.setAttribute('stroke', 'rgba(255,255,255,.25)'); bg.setAttribute('stroke-width', '3');
    this.ring = document.createElementNS('http://www.w3.org/2000/svg', 'circle');
    this.ring.setAttribute('cx', '14'); this.ring.setAttribute('cy', '14'); this.ring.setAttribute('r', '12');
    this.ring.setAttribute('fill', 'none'); this.ring.setAttribute('stroke', '#39e6ff'); this.ring.setAttribute('stroke-width', '3');
    this.ring.setAttribute('stroke-dasharray', String(RING_C));
    this.ring.setAttribute('stroke-dashoffset', String(RING_C));
    this.ring.setAttribute('stroke-linecap', 'round');
    svg.appendChild(bg); svg.appendChild(this.ring);
    this.ringWrap.appendChild(svg);
    root.appendChild(this.keyCap);
    root.appendChild(this.labelEl);
    root.appendChild(this.ringWrap);
    document.body.appendChild(root);
    this.pill = root;
    this.offer = this.offer.bind(this); // features often take a detached reference: const offer = game.interact?.offer
  }

  offer(o: InteractOffer): void {
    if (!o || typeof o.act !== 'function' || this.inbox >= MAX_OFFERS || !this.invited()) return;
    let slot = -1;
    for (let i = 0; i < this.inbox; i++) if (this.ids[i] === o.id) { slot = i; break; }
    if (slot < 0) slot = this.inbox++;
    this.ids[slot] = o.id;
    this.xs[slot] = o.x; this.ys[slot] = o.y; this.zs[slot] = o.z;
    this.rs[slot] = o.r > 0 ? o.r : 2;
    this.follow[slot] = this.follows(o);
    this.prios[slot] = (o.priority ?? 0) - (this.follow[slot] ? FOLLOW_PENALTY : 0);
    this.holds[slot] = o.hold ?? 0;
    this.vehOk[slot] = o.vehicleOk === true;
    this.ambient[slot] = this.vehOk[slot] && this.passing() && ((o.priority ?? 0) <= -500 || !this.running()); // a filler (the radio) is never worth a prompt at speed
    this.acts[slot] = o.act;
    this.labels[slot] = o.label;
    this.from[slot] = IS_PLAY ? (this.game as any).sysWatch?.now ?? null : null;
  }

  /** An offer at the player's own position is in reach everywhere. During the feature's run (busy()) that is right ("drop", "bail
   *  out"); outside a run it is an invitation that would cover the door, person or car in front of the player. */
  private follows(o: InteractOffer): boolean {
    const g = this.game as any, p = g.player, a = p.position, v = p.vehicle?.position;
    if (Math.abs(o.x - a.x) + Math.abs(o.z - a.z) > 0.05 && !(v && Math.abs(o.x - v.x) + Math.abs(o.z - v.z) <= 0.05)) return false;
    // standing exactly on a stall's own point is not following: the offer must have moved along with the player at least once
    const r = this.own.get(o.id);
    if (!r) { this.own.set(o.id, { x: o.x, z: o.z, moved: false }); return false; }
    if (!r.moved) { if (Math.abs(o.x - r.x) + Math.abs(o.z - r.z) < 0.3) return false; r.moved = true; }
    const sys = g.sysWatch?.now; // the feature whose update() is making this offer
    if (!sys) return false;
    try { return typeof sys.busy === 'function' ? !sys.busy() : typeof sys.active === 'boolean' ? !sys.active : false; } catch { return false; }
  }

  /** a player (never the stream) drives past at more than walking pace: Calm.ts */
  private passing(): boolean { return IS_PLAY && !!(this.game.hud as any).calm?.fast; }
  /** a new player's first minutes (Calm.ts): only jobs and what the player began themselves may put up a prompt */
  private invited(): boolean {
    const c = IS_PLAY ? (this.game.hud as any).calm : null;
    return !c?.on || !c.fresh || c.own();
  }
  private running(s: any = (this.game as any).sysWatch?.now): boolean {
    const g = this.game as any;
    if (!s || typeof s !== 'object') return false;
    if (s === g.missions) return true;
    try { return !!s.busy?.(); } catch { return false; }
  }

  /** the one who gives the next story job stands within 8 m: nothing else asks for the button (PlayHud reads it for its own lines too) */
  story = false;
  /** a run that the player began here, or the mission. busy() alone also means street events that start themselves */
  private ours(s: any): boolean { return !!s && (s === (this.game as any).missions || ((s === this.begunBy || !!(this.game.hud as any).calm?.began?.(s)) && this.running(s))); }

  private onCooldown(id: string): boolean {
    const now = performance.now() / 1000;
    for (let i = 0; i < MAX_COOLDOWNS; i++) if (this.coolIds[i] === id) return now < this.coolUntil[i];
    return false;
  }

  private setCooldown(id: string): void {
    const now = performance.now() / 1000;
    for (let i = 0; i < MAX_COOLDOWNS; i++) if (this.coolIds[i] === id) { this.coolUntil[i] = now + COOLDOWN_S; return; }
    this.coolIds[this.coolNext] = id;
    this.coolUntil[this.coolNext] = now + COOLDOWN_S;
    this.coolNext = (this.coolNext + 1) % MAX_COOLDOWNS;
  }

  /** ~350 older features draw an "E - ..." line and read the key themselves. PlayHud hands that line over every frame ('' = none): it is one more
   *  choice at the spot, below every real offer. While it is chosen the press goes through to the feature, untouched. */
  old(text: string, hold: number): void {
    if (!text && this.oldText && !this.drawn) return; // a line() of this frame stands
    this.oldText = text; this.oldHold = hold; this.drawn = true;
  }
  /** The same for a feature that reads the key itself and draws nothing: call it every frame while a press of E would do something here.
   *  Without it a phone has no button for it. The nearest thing to an offer in one line; a new feature should make a real offer(). */
  line(text: string, hold = 0): void {
    if (!IS_PLAY || this.oldText || !this.invited()) return;
    this.oldText = text; this.oldHold = hold; this.drawn = false;
  }
  private drawn = false; private lastLine = '';
  /** a feature with both an offer and a line for the same thing: they share a longer word */
  private twin(label: string): boolean {
    if (this.oldText !== this.lastLine) { this.lastLine = this.oldText; this.same.clear(); }
    let s = this.same.get(label);
    if (s === undefined) {
      if (this.same.size > 64) this.same.clear();
      const words: string[] = label.toLowerCase().match(/[a-z]{4,}/g) ?? [], line: string[] = this.oldText.toLowerCase().match(/[a-z]{4,}/g) ?? [];
      s = words.some((w) => !FILL_WORDS.has(w) && line.includes(w)); this.same.set(label, s);
    }
    return s;
  }

  /** the player asks for the next offer in reach (button beside the prompt) */
  next(): void { this.choice.next(); }

  private resolve(dt: number): void {
    this.curValid = false;
    this.curAct = null;
    this.choice.more = 0;
    if (this.game.dead) return;
    const ui = document.getElementById('ui');
    if (ui && ui.dataset.mode !== 'play') return;
    const p = this.game.player;
    if (!p) return;
    const inVehicle = !!p.vehicle;
    let best = -1;
    let bestDist = 0;
    let n = 0, twin = false;
    this.story = IS_PLAY && !!(this.game as any).missions?.giverNear;
    this.curOld = false;
    if (IS_PLAY) { this.choice.begin(); if (this.game.input.pressed(MORE_KEY)) this.choice.next(); }
    for (let i = 0; i < this.inbox; i++) {
      if (inVehicle && (!this.vehOk[i] || this.ambient[i])) continue;
      if (this.onCooldown(this.ids[i])) continue;
      const dx = p.position.x - this.xs[i];
      const dz = p.position.z - this.zs[i];
      const dist = Math.hypot(dx, dz) + 0.5 * this.rise(p.position.y, i);
      if (dist > this.rs[i]) continue;
      if (this.story && !this.ids[i].startsWith('mission-') && !this.ours(this.from[i])) continue;
      if (this.trace) this.trace(this.ids[i], this.prios[i] + (this.follow[i] ? FOLLOW_PENALTY : 0), this.follow[i], this.labels[i]);
      if (IS_PLAY) { if (this.oldText && !twin) twin = this.twin(this.labels[i]); this.reach[n++] = i; this.choice.add(this.ids[i], this.prios[i], dist, this.follow[i], this.ids[i].startsWith('mission-') || this.ours(this.from[i])); continue; }
      if (best < 0 || this.prios[i] > this.prios[best] || (this.prios[i] === this.prios[best] && dist < bestDist)) {
        best = i; bestDist = dist;
      }
    }
    if (IS_PLAY) {
      if (this.wantE && !this.oldText && n === 0) { this.curId = OLD; this.curLabel = 'Use'; this.curHold = 0; this.curOld = this.curValid = true; return; }
      if (this.oldText && !twin && (!this.story || this.ours(this.begunBy))) { this.reach[n++] = -2; this.choice.add(OLD, -1, 0, false, false); }
      const k = this.choice.pick(dt); best = k < 0 ? -1 : this.reach[k];
      if (best === -2) { this.curId = OLD; this.curLabel = this.oldText; this.curHold = this.oldHold; this.curOld = this.curValid = true; return; }
    }
    if (best < 0) return;
    this.curId = this.ids[best];
    this.curLabel = this.labels[best];
    this.curHold = this.holds[best];
    this.curAct = this.acts[best]; this.curFrom = this.from[best];
    this.curValid = true;
  }

  /** height between the player and offer i. Many features on a hill wrote y: 1, a point deep in the ground: such an offer counts as lying on the ground (rooms below the street keep theirs) */
  private rise(py: number, i: number): number {
    const y = this.ys[i], d = Math.abs(py - y);
    if (d < 2 || y < -1.5 || py < y) return d;
    const g = this.game.city?.heightAt?.(this.xs[i], this.zs[i]) ?? 0;
    return y < g ? Math.min(d, Math.abs(py - g - 1)) : d;
  }

  private labels: string[] = new Array(MAX_OFFERS).fill('');

  private first = false;

  update(dt: number): void {
    if (!this.first) {
      // Run before every feature from the next frame on: ~400 files read KeyE themselves, and those updated earlier acted on the
      // same press as the prompt on screen (holding E at the first mission moved the player across the city).
      this.first = true;
      const S = this.game.systems, i = S.indexOf(this);
      if (i > 0) { S.splice(i, 1); S.unshift(this); }
    }
    // Resolve only the offers present when this update starts; offers made
    // during the frame resolve on the next update.
    this.marks.update(dt);
    this.resolve(dt);
    this.wantE = false;
    if (!this.drawn) this.oldText = '';
    for (let i = 0; i < this.inbox; i++) this.from[i] = null;
    this.inbox = 0;
    // Demo offer, written after resolution so it shows next frame.
    this.offer(this.demoOffer);
    if (this.curValid && this.curAct) this.activate(dt);
    else { this.hide(); if (this.curOld && this.curHold <= 0 && this.game.input.pressed('KeyE')) this.actAt = this.lineAt = performance.now(); }
    const night = Math.round((this.game.gfx.night ?? 0) * 20) / 20;
    if (night !== this.lastNight && this.postMat) {
      this.lastNight = night;
      this.postMat.emissiveIntensity = 0.22 + night * 0.55;
    }
  }

  private activate(dt: number): void {
    if (this.curId !== this.shownId || this.curLabel !== this.shownLabel || this.curHold !== this.shownHold) {
      this.shownId = this.curId; this.shownLabel = this.curLabel; this.shownHold = this.curHold;
      this.labelEl.textContent = this.curLabel;
      this.keyCap.textContent = this.curHold > 0 ? 'HOLD E' : 'E';
      this.keyCap.style.minWidth = this.curHold > 0 ? '62px' : '28px';
      this.ringWrap.style.display = this.curHold > 0 ? 'inline-flex' : 'none';
      this.holdProgress = 0;
    }
    this.pill.style.opacity = '1';
    if (this.curHold > 0) {
      this.game.input.consume('KeyE'); // this press belongs to the hold: features that read the key themselves must not act on it too
      if (this.game.input.down('KeyE')) {
        this.holdProgress += dt;
        const frac = Math.min(1, this.holdProgress / this.curHold);
        this.ring.setAttribute('stroke-dashoffset', String(RING_C * (1 - frac)));
        if (this.holdProgress >= this.curHold) this.fire();
      } else {
        this.holdProgress = 0;
        this.ring.setAttribute('stroke-dashoffset', String(RING_C));
      }
    } else if (this.game.input.pressed('KeyE')) {
      this.fire();
    }
  }

  private fire(): void {
    const act = this.curAct, who = this.curFrom, label = this.curLabel;
    const id = this.curId;
    const was = IS_PLAY && this.running(who);
    this.curValid = false;
    this.curAct = null;
    this.setCooldown(id);
    this.choice.used();
    this.game.input.consume('KeyE');
    this.hide();
    if (act && this.curFrom) this.begunBy = this.curFrom;
    if (act) { this.actAt = performance.now(); try { act(); } catch (e) { console.error('interact act failed', e); } }
    // what the short words on the button left out, once, as a card when a run really began
    if (IS_PLAY && act && who && !was && !id.startsWith('mission-') && this.running(who)) { const o = offerText(label); if (o.rest) this.game.hud.toast(o.text, o.rest, 4); }
  }

  private hide(): void {
    this.shownId = ''; this.shownLabel = ''; this.shownHold = -1;
    this.holdProgress = 0;
    this.pill.style.opacity = '0';
  }

  /** Read-only view of the offer resolved this frame, for the play HUD's prompt button (null = nothing offered).
   *  Returns one reused object: copy fields, do not keep it. */
  current(): { id: string; label: string; hold: number; progress: number; more: number } | null {
    if (!this.curValid) return null;
    const v = this.view;
    v.id = this.curId; v.label = this.curLabel; v.hold = this.curHold; v.more = this.choice.more;
    v.progress = this.curHold > 0 ? Math.min(1, this.holdProgress / this.curHold) : 0;
    return v;
  }
  private view = { id: '', label: '', hold: 0, progress: 0, more: 0 };

  debug() {
    return { active: this.curValid, visible: this.curValid, offers: this.inbox, shown: this.curValid ? this.curId : '', more: this.choice.more };
  }
}
