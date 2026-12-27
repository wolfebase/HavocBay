/**
 * S515 — Local crew tag: wear it, the city notices.
 * Single-player only: update() returns early unless game.net?.mode === 'off'
 * and nothing is ever sent over the network. The player picks a 2-5 character
 * tag and one of 12 colours from a tap/click-friendly panel in
 * game.hud.region('bc'), saved in the game.profile `localcrew` namespace.
 * The tag floats as one sprite billboard above the player; local peds within
 * 12 m wave (face the player) when wanted is 0 and step aside when it is
 * above 0. Ped checks run at 4 Hz, never per frame.
 */
import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import type { Ped } from '../ai/Pedestrians';
import { SPAWN_CENTRE } from '../net/SharedSpawn';

const NS = 'localcrew';
const REACT_RADIUS = 12;
const REACT_EVERY = 0.25;
const REACT_COOLDOWN = 8;
const MAX_TAG = 5;

const COLOURS: { name: string; hex: string }[] = [
  { name: 'Gold', hex: '#f5c542' },
  { name: 'Red', hex: '#ff4a3d' },
  { name: 'Orange', hex: '#ff8a2a' },
  { name: 'Pink', hex: '#ff6ec7' },
  { name: 'Violet', hex: '#b07aff' },
  { name: 'Blue', hex: '#4db8ff' },
  { name: 'Cyan', hex: '#43e8d8' },
  { name: 'Green', hex: '#5fe06a' },
  { name: 'Lime', hex: '#c8f542' },
  { name: 'White', hex: '#f2f2f2' },
  { name: 'Silver', hex: '#b8c4cc' },
  { name: 'Black', hex: '#222222' },
];

const cleanTag = (raw: string): string => raw.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, MAX_TAG);
const isOff = (game: Game): boolean => (game as any).net?.mode === 'off';

export class LocalCrewTag implements System {
  tag = 'HAVOC';
  colour = COLOURS[0].hex;
  reactions = 0;
  waves = 0;
  stepAsides = 0;

  private sprite: THREE.Sprite;
  private tex: THREE.CanvasTexture;
  private ctx: CanvasRenderingContext2D;
  private texSig = '';
  private panel: HTMLDivElement | null = null;
  private inputEl: HTMLInputElement | null = null;
  private swatchEls: HTMLButtonElement[] = [];
  private previewEl: HTMLDivElement | null = null;
  private reactCd = 0;
  private reactT = 0;
  private lastReact = new Map<Ped, number>();
  private lastSig = '';

  constructor(private game: Game) {
    (game as any).localCrew = this;
    this.loadSaved();
    const canvas = document.createElement('canvas');
    canvas.width = 256; canvas.height = 80;
    this.ctx = canvas.getContext('2d')!;
    this.tex = new THREE.CanvasTexture(canvas);
    this.tex.colorSpace = THREE.SRGBColorSpace;
    this.tex.anisotropy = 4;
    const mat = new THREE.SpriteMaterial({ map: this.tex, depthTest: true, transparent: true });
    this.sprite = new THREE.Sprite(mat);
    this.sprite.name = 'local-crew-tag';
    this.sprite.center.set(0.5, 0.5);
    this.sprite.scale.set(2.6, 0.81, 1);
    this.sprite.renderOrder = 10;
    this.sprite.matrixAutoUpdate = true;
    this.game.gfx.scene.add(this.sprite);
    this.drawTag();
    this.game.bus.on('wantedChanged', (e: { level: number }) => {
      if (e.level > 0 && this.tag && isOff(this.game)) {
        this.game.hud.toast('CREW TAG SPOTTED', `${this.tag} is being watched - peds will step aside.`);
      }
    });
  }

  debug() {
    return {
      active: isOff(this.game) && this.tag.length >= 2,
      visible: this.sprite.visible,
      tag: this.tag,
      colour: this.colour,
      reactions: this.reactions,
      waves: this.waves,
      stepAsides: this.stepAsides,
    };
  }

  update(dt: number) {
    if (!isOff(this.game)) { this.sprite.visible = false; return; }
    const p = this.game.player;
    if (!p || this.game.dead) { this.sprite.visible = false; return; }
    if (this.tag.length < 2) { this.sprite.visible = false; return; }
    this.sprite.visible = !(this.game as any).dialogue?.playing && !p.vehicle && !(this.game as any).flying && !(this.game as any).firstSteps?.newcomer && p.position.y > -4; // not in a room below the street (it hid the room), not in a new player's first view; on foot only: over a car it covered the road ahead
    this.reactT += dt;
    this.sprite.position.set(p.position.x, p.position.y + 2.25, p.position.z);
    const pulse = 1 + Math.sin(this.game.time * 2.2) * 0.035;
    this.sprite.scale.set(1.15 * pulse, 0.36 * pulse, 1); // small: at 2.6 m it stood in the middle of the player's view
    // Offer near the start corner, every frame like other interact systems.
    try {
      const it = (this.game as any).interact;
      if (it?.offer) it.offer({ id: 'local-crew-tag', x: SPAWN_CENTRE.x, y: 1.2, z: SPAWN_CENTRE.z, r: 4.5, priority: 2, label: 'Crew tag', act: () => this.openPanel() });
    } catch { /* interact optional */ }
    if (this.reactT < REACT_EVERY) return;
    this.reactT = 0;
    this.scanPeds();
  }

  private scanPeds() {
    const peds = (this.game as any).pedestrians?.peds as Ped[] | undefined;
    if (!peds || peds.length === 0) return;
    const pp = this.game.player.position;
    const wanted = this.game.wanted?.level ?? 0;
    const now = this.game.time;
    for (let i = 0; i < peds.length; i++) {
      const ped = peds[i];
      if (!ped.alive || ped.state === 'dead' || ped.state === 'down' || ped.state === 'tumble') continue;
      const dx = ped.position.x - pp.x, dz = ped.position.z - pp.z;
      if (dx * dx + dz * dz > REACT_RADIUS * REACT_RADIUS) continue;
      const last = this.lastReact.get(ped) ?? -1e9;
      if (now - last < REACT_COOLDOWN) continue;
      this.lastReact.set(ped, now);
      if (wanted > 0) {
        this.stepAsides++; this.reactions++;
        const d = Math.max(1, Math.hypot(dx, dz));
        const side = (dx * dz >= 0 ? 1 : -1);
        try {
          (this.game as any).pedestrians?.goTo?.(ped, ped.position.x + (dx / d) * 3.4 - (dz / d) * side * 1.6, ped.position.z + (dz / d) * 3.4 + (dx / d) * side * 1.6, null, 2.4);
        } catch { /* ped gone: count anyway */ }
      } else {
        this.waves++; this.reactions++;
        ped.yaw = Math.atan2(dx, dz);
        if (ped.act === 'none') ped.timer = Math.max(ped.timer, 1.2);
      }
    }
    if (this.lastReact.size > 96) {
      for (const [k, v] of this.lastReact) if (now - v > REACT_COOLDOWN) this.lastReact.delete(k);
    }
  }

  private loadSaved() {
    try {
      const prof = (this.game as any).profile;
      if (!prof?.get) return;
      const tag = cleanTag(String(prof.get(NS, 'tag', '') ?? ''));
      const col = String(prof.get(NS, 'colour', '') ?? '');
      if (tag.length >= 2) this.tag = tag;
      if (COLOURS.some((c) => c.hex === col)) this.colour = col;
    } catch { /* profile optional: defaults stay */ }
  }

  private save() {
    try { (this.game as any).profile?.set?.(NS, 'tag', this.tag); (this.game as any).profile?.set?.(NS, 'colour', this.colour); } catch { /* ignore */ }
  }

  private drawTag() {
    const sig = `${this.tag}|${this.colour}`;
    if (sig === this.texSig) return;
    this.texSig = sig;
    const c = this.ctx;
    c.clearRect(0, 0, 256, 80);
    if (!this.tag) return;
    c.fillStyle = 'rgba(8,10,14,0.72)';
    c.beginPath(); c.roundRect(6, 8, 244, 64, 14); c.fill();
    c.strokeStyle = this.colour; c.lineWidth = 3;
    c.beginPath(); c.roundRect(6, 8, 244, 64, 14); c.stroke();
    c.font = '800 40px system-ui, sans-serif';
    c.textAlign = 'center'; c.textBaseline = 'middle';
    c.fillStyle = this.colour;
    c.fillText(this.tag, 128, 40);
    this.tex.needsUpdate = true;
  }

  openPanel() {
    if (!isOff(this.game)) return;
    if (!this.panel) this.buildPanel();
    if (!this.panel) return;
    this.panel.style.display = 'block';
    if (this.inputEl) this.inputEl.value = this.tag;
    this.refreshPanel();
  }

  closePanel() { if (this.panel) this.panel.style.display = 'none'; }

  private buildPanel() {
    const host = this.game.hud.region('bc');
    const panel = document.createElement('div');
    panel.setAttribute('style', 'display:none;box-sizing:border-box;width:min(92vw,420px);margin:8px auto;padding:14px;border-radius:14px;background:rgba(10,14,20,0.92);border:2px solid #f5c542;color:#f2f2f2;font:14px/1.45 system-ui,sans-serif;text-align:center;z-index:40;');
    const title = document.createElement('div');
    title.textContent = 'CREW TAG';
    title.setAttribute('style', 'font-weight:900;letter-spacing:2px;font-size:18px;margin-bottom:6px;');
    panel.appendChild(title);
    const hint = document.createElement('div');
    hint.textContent = 'Pick 2 to 5 letters or numbers. Peds wave when you are clean, and step aside when you are wanted.';
    hint.setAttribute('style', 'opacity:0.85;margin-bottom:10px;');
    panel.appendChild(hint);
    const input = document.createElement('input');
    input.type = 'text'; input.maxLength = MAX_TAG; input.value = this.tag;
    input.setAttribute('aria-label', 'Crew tag');
    input.setAttribute('style', 'width:100%;box-sizing:border-box;padding:12px;font-size:20px;font-weight:900;letter-spacing:4px;text-transform:uppercase;text-align:center;border-radius:10px;border:2px solid #f5c542;background:#141a22;color:#fff;margin-bottom:10px;');
    panel.appendChild(input);
    this.inputEl = input;
    const swatches = document.createElement('div');
    swatches.setAttribute('style', 'display:flex;flex-wrap:wrap;gap:8px;justify-content:center;margin-bottom:12px;');
    for (const col of COLOURS) {
      const b = document.createElement('button');
      b.type = 'button'; b.title = col.name; b.textContent = col.name;
      b.setAttribute('style', `min-height:44px;padding:8px 10px;border-radius:10px;border:2px solid #555;background:${col.hex};color:${col.hex === '#f5c542' || col.hex === '#ff8a2a' || col.hex === '#ff6ec7' || col.hex === '#43e8d8' || col.hex === '#5fe06a' || col.hex === '#c8f542' || col.hex === '#f2f2f2' || col.hex === '#b8c4cc' ? '#111' : '#fff'};font-weight:800;`);
      b.addEventListener('click', () => { this.colour = col.hex; this.refreshPanel(); this.drawTag(); });
      swatches.appendChild(b); this.swatchEls.push(b);
    }
    panel.appendChild(swatches);
    const preview = document.createElement('div');
    preview.setAttribute('style', 'font-size:30px;font-weight:900;letter-spacing:5px;padding:6px 0 12px;');
    panel.appendChild(preview); this.previewEl = preview;
    const row = document.createElement('div');
    row.setAttribute('style', 'display:flex;gap:8px;justify-content:center;');
    const save = document.createElement('button');
    save.type = 'button'; save.textContent = 'Save tag';
    save.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:0;background:#f5c542;color:#111;font-weight:900;');
    save.addEventListener('click', () => {
      const tag = cleanTag(this.inputEl?.value ?? '');
      if (tag.length < 2) { this.game.hud.toast('TAG TOO SHORT', 'Use at least 2 letters or numbers.'); return; }
      this.tag = tag; this.save(); this.drawTag(); this.refreshPanel();
      this.game.hud.toast('CREW TAG SET', `${this.tag} in ${this.colour} - the city will notice.`);
      this.closePanel();
    });
    const clear = document.createElement('button');
    clear.type = 'button'; clear.textContent = 'Remove tag';
    clear.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:2px solid #888;background:transparent;color:#fff;font-weight:900;');
    clear.addEventListener('click', () => { this.tag = ''; this.save(); this.drawTag(); this.refreshPanel(); this.closePanel(); });
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = 'Close';
    close.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:2px solid #888;background:transparent;color:#fff;font-weight:900;');
    close.addEventListener('click', () => this.closePanel());
    row.append(save, clear, close);
    panel.appendChild(row);
    host.appendChild(panel);
    this.panel = panel;
  }

  private refreshPanel() {
    if (!this.panel) return;
    const sig = `${this.tag}|${this.colour}`;
    if (sig === this.lastSig) return;
    this.lastSig = sig;
    if (this.previewEl) { this.previewEl.textContent = this.tag || 'NO TAG'; this.previewEl.style.color = this.colour; }
    for (let i = 0; i < this.swatchEls.length; i++) {
      this.swatchEls[i].style.outline = COLOURS[i].hex === this.colour ? '3px solid #fff' : 'none';
      this.swatchEls[i].style.outlineOffset = '2px';
    }
  }
}
