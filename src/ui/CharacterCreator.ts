import type { Game, System } from '../core/Game';
import { LOOKS, SKIN_TONES, type Look } from '../entities/CharacterModel';
import { interiorSpots } from '../world/Interiors';
import { IS_PLAY, IS_STREAM } from './play/mode';

/** Hair colours (same 10 swatches CharacterModel.randomLook picks from). */
const HAIR_COLORS = [0x15110f, 0x2a1b12, 0x4a2f1c, 0x6a4326, 0x8c5a2b, 0xb8863f, 0xd8b66a, 0x8a3a1c, 0x8d8d8d, 0xdcdcdc];
const TOPS = [0xe9e9ea, 0x2f4a6d, 0x8a2f2f, 0x2e6b4a, 0xd9b24a, 0x3a3a40, 0xc9c0b0, 0x6b4fa0, 0xe07a3a, 0x4aa3b8, 0xb85a7a, 0x20242b, 0x7f8c4a, 0xf1e3c4, 0xff7a59, 0x35c1c9];
const BOTTOMS = [0x232b3a, 0x1b1f27, 0x2f3b52, 0x7d7258, 0x141416, 0x48494d, 0xb9b4a6, 0x4a3d2e, 0x3d4733, 0x2a2a2e, 0x5a4632, 0x232d42, 0x6b4a2b, 0x16181d, 0x2b3a55, 0x8a2f2f];
const SHOES = [0xeeeeee, 0x15151a, 0x4a3426, 0xa83232, 0x2a3a5a, 0x8a8a8a];
const HAIRS: (string | null)[] = [null, 'Hair_Buns', 'Hair_Buzzed', 'Hair_BuzzedFemale', 'Hair_Long', 'Hair_SimpleParted'];
type Val = string | number | boolean | null;
interface RowDef { key: string; label: string; values: Val[]; fmt: (v: Val) => string }

const ROWS: RowDef[] = [
  { key: 'body', label: 'BODY', values: ['man', 'woman'], fmt: (v) => String(v).toUpperCase() },
  { key: 'skin', label: 'SKIN', values: SKIN_TONES.slice(), fmt: (v) => '#' + Number(v).toString(16).padStart(6, '0') },
  { key: 'hair', label: 'HAIR', values: HAIRS.slice(), fmt: (v) => v === null ? 'NONE' : String(v).replace('Hair_', '').toUpperCase() },
  { key: 'hairColor', label: 'HAIR COLOUR', values: HAIR_COLORS.slice(), fmt: (v) => '#' + Number(v).toString(16).padStart(6, '0') },
  { key: 'beard', label: 'BEARD', values: [false, true], fmt: (v) => v ? 'YES' : 'NO' },
  { key: 'top', label: 'TOP', values: TOPS.slice(), fmt: (v) => '#' + Number(v).toString(16).padStart(6, '0') },
  { key: 'bottom', label: 'BOTTOM', values: BOTTOMS.slice(), fmt: (v) => '#' + Number(v).toString(16).padStart(6, '0') },
  { key: 'shoes', label: 'SHOES', values: [null, ...SHOES], fmt: (v) => v === null ? 'BARE FEET' : '#' + Number(v).toString(16).padStart(6, '0') },
  { key: 'sleeves', label: 'SLEEVES', values: ['none', 'short', 'long'], fmt: (v) => String(v).toUpperCase() },
  { key: 'legs', label: 'LEGS', values: ['long', 'shorts'], fmt: (v) => String(v).toUpperCase() },
  { key: 'hat', label: 'HAT', values: [null, 'cap', 'beanie'], fmt: (v) => v === null ? 'NONE' : String(v).toUpperCase() },
  { key: 'shades', label: 'SHADES', values: [false, true], fmt: (v) => v ? 'YES' : 'NO' },
];

function isColor(v: unknown): v is number { return typeof v === 'number' && Number.isFinite(v); }
function saneLook(raw: unknown): Look {
  const base: Look = { ...LOOKS.player, jacket: null, hat: null, hatColor: undefined, shades: false, face: null, tie: null, shirt: false, hood: false, dress: false };
  if (!raw || typeof raw !== 'object') return base;
  const r = raw as Record<string, unknown>;
  if (isColor(r.skin)) base.skin = r.skin;
  if (typeof r.hair === 'string' || r.hair === null) base.hair = r.hair;
  if (isColor(r.hairColor)) base.hairColor = r.hairColor;
  if (typeof r.beard === 'boolean') base.beard = r.beard;
  if (isColor(r.top)) base.top = r.top;
  if (isColor(r.bottom)) base.bottom = r.bottom;
  if (r.shoes === null || isColor(r.shoes)) base.shoes = r.shoes;
  if (r.sleeves === 'none' || r.sleeves === 'short' || r.sleeves === 'long') base.sleeves = r.sleeves;
  if (r.legs === 'long' || r.legs === 'shorts') base.legs = r.legs;
  if (r.hat === null || r.hat === 'cap' || r.hat === 'beanie') base.hat = r.hat;
  if (typeof r.shades === 'boolean') base.shades = r.shades;
  return base;
}

/** S430 [E2] - Character Creator. First start (no player.look in profile) opens once; mirrors at the
 *  respawn safehouse and the Thread & Tide changing room reopen it. W/S pick a row, Left/Right change it,
 *  A/D rotate the character, R randomises, Enter saves, Esc cancels. Every change previews live through
 *  player.applyLook(); body is stored and applies on next load (Player exposes no model-swap setter). */
export class CharacterCreator implements System {
  isOpen = false;
  private draft: Look;
  private body: 'man' | 'woman' = 'man';
  private savedBody: 'man' | 'woman' = 'man';
  private sel = 0;
  private root: HTMLDivElement;
  private dirty = true;
  private msg = '';
  private msgT = 0;
  private rot = 0;
  private baseYaw = 0;
  private savedFacing = 0;
  private savedCamDist = 6.5;
  private savedCamPitch = 0.28;
  private openedFrame = -1;
  private autoDelay = -1;
  private autoDone = false;
  private changeSpot: [number, number, number, number] | null = null;

  constructor(private game: Game) {
    (game as any).creator = this;
    const saved = (game as any).profile?.get?.('player', 'look', null) as { body?: unknown; look?: unknown } | null;
    if (saved && (saved.body === 'woman' || saved.body === 'man')) { this.savedBody = saved.body; this.body = saved.body; }
    this.draft = saneLook(saved?.look);
    this.applyDraft(); // queues until the GLB is ready, like Wardrobe's boot wear()
    this.root = document.createElement('div');
    this.root.id = 'creator';
    document.body.appendChild(this.root);
    const style = document.createElement('style');
    style.textContent = `
      #creator { position:fixed; right:3vw; top:50%; transform:translateY(-50%); width:min(400px,38vw); display:none; z-index:60; pointer-events:auto;
        padding:14px 16px 12px; box-sizing:border-box; color:#fff; font-family:var(--f-body, sans-serif);
        background:var(--glass); border:1px solid var(--edge); border-radius:10px; box-shadow:var(--lift), 0 8px 30px rgba(0,0,0,.5); text-shadow:0 2px 6px rgba(0,0,0,.85); }
      #creator.on { display:block; }
      #creator .cc-title { font-family:var(--f-disp, 'Bebas Neue'); font-size:calc(var(--fs-l, 28px) * .85); letter-spacing:3px; line-height:1; color:var(--c-accent, #6cf); }
      #creator .cc-sub { font-size:var(--fs-xs, 11px); opacity:.65; letter-spacing:1px; margin:2px 0 10px; }
      #creator .cc-row { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:6px 9px; border-radius:6px; border:1px solid transparent; cursor:pointer; }
      #creator .cc-row.sel { background:rgba(108,204,255,.14); border-color:var(--edge); }
      #creator .cc-name { font-weight:700; letter-spacing:1px; font-size:var(--fs-m, 15px); }
      #creator .cc-val { font-family:var(--f-disp, 'Bebas Neue'); letter-spacing:1px; font-size:calc(var(--fs-m, 15px) * 1.05); display:flex; align-items:center; gap:7px; }
      #creator .cc-dot { width:13px; height:13px; border-radius:50%; border:1px solid rgba(255,255,255,.55); display:inline-block; }
      #creator .cc-foot { display:flex; justify-content:space-between; align-items:baseline; margin-top:10px; padding-top:8px; border-top:1px solid rgba(255,255,255,.12); }
      #creator .cc-msg { font-size:var(--fs-xs, 11px); letter-spacing:1px; color:var(--c-gold, #ffd45a); min-height:14px; }
      #creator .cc-keys { font-size:var(--fs-xs, 11px); opacity:.55; margin-top:5px; letter-spacing:.5px; }`;
    document.head.appendChild(style);
    this.root.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
      if (!t) return;
      const i = Number(t.dataset.row);
      if (i === this.sel) this.step(1); else { this.sel = i; this.dirty = true; }
    });
    window.addEventListener('keydown', (e) => {
      if (!this.isOpen || e.repeat) return;
      if (e.code === 'Escape') { e.preventDefault(); e.stopPropagation(); this.cancel(); }
    }, true);
  }

  private profile() { return (this.game as any).profile as { get?: <T>(ns: string, k: string, d: T) => T; set?: (ns: string, k: string, v: unknown) => boolean } | undefined; }

  private applyDraft() {
    try { this.game.player.applyLook({ ...this.draft, jacket: null }); } catch { /* model not ready yet: queued on next open */ }
  }

  private valueOf(row: RowDef): Val {
    if (row.key === 'body') return this.body;
    const v = (this.draft as unknown as Record<string, Val>)[row.key];
    return v === undefined ? null : v;
  }

  private setValue(row: RowDef, v: Val) {
    if (row.key === 'body') {
      this.body = v === 'woman' ? 'woman' : 'man';
      this.say(this.body === 'woman' ? 'WOMAN - body applies on next load' : 'MAN - body applies on next load');
      this.dirty = true;
      return;
    }
    (this.draft as unknown as Record<string, Val>)[row.key] = v;
    this.applyDraft();
    this.dirty = true;
  }

  private step(d: number) {
    const row = ROWS[this.sel];
    const i = row.values.indexOf(this.valueOf(row));
    this.setValue(row, row.values[(i + d + row.values.length) % row.values.length]);
  }

  private randomize() {
    const pick = <T,>(a: readonly T[]): T => a[Math.floor(Math.random() * a.length)];
    this.body = Math.random() < 0.5 ? 'man' : 'woman';
    this.draft = {
      skin: pick(SKIN_TONES), hair: this.body === 'woman' ? pick(['Hair_Buns', 'Hair_Long', 'Hair_BuzzedFemale', 'Hair_SimpleParted', null]) : pick(HAIRS),
      hairColor: pick(HAIR_COLORS), beard: this.body === 'man' && Math.random() < 0.25,
      top: pick(TOPS), bottom: pick(BOTTOMS), shoes: Math.random() < 0.15 ? null : pick(SHOES),
      sleeves: pick(['none', 'short', 'long']), legs: Math.random() < 0.25 ? 'shorts' : 'long',
      hat: Math.random() < 0.25 ? pick(['cap', 'beanie']) : null, shades: Math.random() < 0.2,
    };
    this.applyDraft();
    this.say('RANDOMISED - Enter to keep');
    this.dirty = true;
  }

  private say(m: string) { this.msg = m; this.msgT = 3.5; this.dirty = true; }

  open() {
    const g = this.game, p = g.player;
    if (this.isOpen || p.vehicle || g.dead || !g.started) return;
    this.isOpen = true;
    this.openedFrame = g.frame;
    this.sel = 0; this.rot = 0; this.msg = '';
    p.frozen = true;
    this.savedFacing = p.facing; this.savedCamDist = g.camDist; this.savedCamPitch = g.camPitch;
    g.input.locked = false;
    g.input.consume('KeyE');
    this.baseYaw = p.facing;
    p.facing = this.baseYaw;
    this.root.classList.add('on');
    this.dirty = true;
  }

  private save() {
    const saved = { body: this.body, look: { ...this.draft, jacket: null } };
    this.profile()?.set?.('player', 'look', saved);
    this.savedBody = this.body;
    const net = (this.game as any).net;
    if (net && net.mode !== 'off') { try { net.sendJson({ t: 'look', look: saved }); } catch { /* net unavailable */ } }
    this.close();
    this.game.hud.toast('LOOK SAVED', this.body === 'woman' ? 'woman body applies on next load' : 'your new look is locked in');
  }

  private cancel() {
    const saved = this.profile()?.get?.('player', 'look', null) as { body?: unknown; look?: unknown } | null;
    if (saved) { this.draft = saneLook(saved.look); if (saved.body === 'woman' || saved.body === 'man') this.body = saved.body; }
    this.applyDraft();
    this.close();
  }

  private close() {
    if (!this.isOpen) return;
    this.isOpen = false;
    this.root.classList.remove('on');
    const g = this.game;
    g.player.frozen = false;
    g.player.facing = this.savedFacing;
    g.camDist = this.savedCamDist; g.camPitch = this.savedCamPitch;
    g.input.locked = document.pointerLockElement != null;
  }

  private findChangeSpot(): [number, number, number, number] | null {
    if (this.changeSpot) return this.changeSpot;
    try {
      const e = interiorSpots().find((s) => /thread/i.test(s.name) && s.changing);
      if (e?.changing) this.changeSpot = [e.changing[0], e.changing[1], e.changing[2], e.changing[3]];
    } catch { /* interiors not built yet */ }
    return this.changeSpot;
  }

  private offerMirrors() {
    const g = this.game;
    if (this.isOpen || !g.started || g.dead || g.player.vehicle) return;
    const interact = (g as any).interact as { offer?: (o: object) => void } | undefined;
    if (!interact?.offer) return;
    const p = g.player.position;
    const spots: Array<[number, number, number, string]> = [];
    try {
      const rp = (g as any).properties?.respawnPoint?.() as { x: number; z: number } | null | undefined;
      if (rp) spots.push([rp.x, 0.25, rp.z, 'mirror-respawn']);
    } catch { /* properties not ready */ }
    const cs = this.findChangeSpot();
    if (cs) spots.push([cs[0], cs[1], cs[2], 'mirror-changing']);
    if (!spots.length) spots.push([16, 0.18, 34, 'mirror-spawn']);
    for (const [x, y, z, id] of spots) {
      const dx = p.x - x, dz = p.z - z;
      if (dx * dx + dz * dz < 36) interact.offer({ id, x, y, z, r: 2.5, label: 'Mirror - Character Creator', act: () => this.open() });
    }
  }

  update(dt: number) {
    const g = this.game;
    if (this.msgT > 0) { this.msgT -= dt; if (this.msgT <= 0) { this.msg = ''; this.dirty = true; } }
    if (!this.isOpen) {
      // First ever start: no saved look yet. Open once, a couple of seconds in, on foot.
      // Never pops up by itself: on the stream (?auto) it covered the LOCAL MODEL panel; players open it from the pause
      // sheet ("Change your look") or a mirror. (IS_PLAY || IS_STREAM covers every page; kept as a flag for clarity.)
      if (!this.autoDone && !(IS_PLAY || IS_STREAM) && g.started && !g.dead && !g.player.vehicle) {
        if (this.autoDelay < 0) {
          const has = this.profile()?.get?.('player', 'look', null) != null;
          this.autoDelay = has ? -2 : 2;
        } else if (this.autoDelay >= 0) {
          this.autoDelay -= dt;
          if (this.autoDelay <= 0) { this.autoDone = true; this.open(); }
        }
      }
      this.offerMirrors();
      return;
    }
    if (g.timeScale < 0.05 || g.dead || g.player.vehicle) { this.close(); return; }
    g.input.locked = false;
    if (g.frame !== this.openedFrame) {
      const inp = g.input;
      if (inp.pressed('KeyW') || inp.pressed('ArrowUp')) this.sel = (this.sel - 1 + ROWS.length) % ROWS.length;
      if (inp.pressed('KeyS') || inp.pressed('ArrowDown')) this.sel = (this.sel + 1) % ROWS.length;
      if (inp.pressed('ArrowLeft')) this.step(-1);
      if (inp.pressed('ArrowRight')) this.step(1);
      if (inp.pressed('Enter') || inp.pressed('NumpadEnter')) this.save();
      if (inp.pressed('KeyR')) this.randomize();
    }
    const spin = g.input.axis('KeyA', 'KeyD');
    // A/D rotate the character around the camera, which stays fixed behind the base yaw.
    this.rot += spin * 2.4 * dt;
    g.player.facing = this.baseYaw + this.rot;
    g.camYaw = this.baseYaw; g.camPitch = 0.08; g.camDist = 3;
    if (this.dirty) this.render();
  }

  private render() {
    this.dirty = false;
    let h = `<div class="cc-title">CHARACTER CREATOR</div><div class="cc-sub">BE SOMEONE IN HAVOC BAY</div>`;
    ROWS.forEach((row, i) => {
      const v = this.valueOf(row);
      const dot = typeof v === 'number' ? `<span class="cc-dot" style="background:#${v.toString(16).padStart(6, '0')}"></span>` : '';
      h += `<div class="cc-row${i === this.sel ? ' sel' : ''}" data-row="${i}"><span class="cc-name">${row.label}</span><span class="cc-val">${dot}${row.fmt(v)}</span></div>`;
    });
    h += `<div class="cc-foot"><div class="cc-msg">${this.msg}</div><div class="cc-keys">W/S row · ←/→ change · A/D rotate · R random · ENTER save · ESC cancel</div></div>`;
    this.root.innerHTML = h;
  }

  debug() {
    return { active: true, visible: this.isOpen, open: this.isOpen, female: this.body === 'woman', savedFemale: this.savedBody === 'woman', row: ROWS[this.sel]?.key ?? '' };
  }
}
