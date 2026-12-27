import * as THREE from 'three';
import type { Game, System } from '../core/Game';
import { CONTACTS } from './content/contacts';
import { PAY } from '../systems/Bank';
import { mats } from '../render/Mats';
import { inst, type InstHandle } from '../render/SharedInst';

/**
 * S533 Contact rivalries - play one contact against the other.
 *
 * A favour ledger over the seven story contacts. Passing a mission
 * (bus 'mission' kind 'pass', resolved to its contact through
 * game.missions.defs) raises that contact's trust by 1 and lowers every
 * paired rival by 1, clamped to -3..+3 and saved in profile ns 'story'
 * under 'trust'. Trust +3 unlocks a PAY.gig exclusive claimed from the
 * ledger board or the phone; trust falling to -3 sends a blipped tail
 * for 90 s that calls in one wanted star if you commit a crime within
 * 45 m of it. One static board at (176, 222), beside the Hot List giver
 * at (175.5, 205) - where the player goes after the third job (air-mail) -
 * one tail figure, no new venue and no network traffic.
 */

type RivalKey = 'vex' | 'brisk' | 'doc' | 'lux' | 'ace' | 'hollis' | 'marisol';
const KEYS: RivalKey[] = ['vex', 'brisk', 'doc', 'lux', 'ace', 'hollis', 'marisol'];
/** Symmetric rival pairs. Vex is courted by two rivals, so he costs both. */
const RIVALS: Record<RivalKey, RivalKey[]> = {
  vex: ['lux', 'marisol'],
  brisk: ['doc'],
  doc: ['brisk'],
  lux: ['vex'],
  ace: ['hollis'],
  hollis: ['ace'],
  marisol: ['vex'],
};
const BOARD = { x: 176, z: 222 }; // NEW PLACE: beside the Hot List giver (175.5, 205), off the x=164 street
const OFFER_R = 4.5;
const TRUST_MAX = 3;
const EXCLUSIVE_CD = 900; // real seconds between exclusives per contact
const TAIL_S = 90;
const TAIL_CD = 600;
const TAIL_RANGE = 45;
const MIN = -3;

export class ContactRivalries implements System {
  static anchor = { x: BOARD.x, z: BOARD.z, r: 80 };

  private group = new THREE.Group();
  private ring: InstHandle | null = null;
  private tailGroup = new THREE.Group();
  private tailPos = new THREE.Vector3();
  private tailName = '';
  private tailUntil = -1;
  private tailCdUntil = -1;
  private tailCalled = false;
  private trust: Record<RivalKey, number> = { vex: 0, brisk: 0, doc: 0, lux: 0, ace: 0, hollis: 0, marisol: 0 };
  private exclusiveCd = new Map<RivalKey, number>();
  private now = 0;
  private offerT = 0;
  private panel: HTMLDivElement | null = null;
  private panelBody: HTMLDivElement | null = null;
  private panelSig = '';
  private claimed = 0;
  private tails = 0;
  private disposed = false;

  constructor(private game: Game) {
    (game as any).contactRivalries = this;
    this.load();
    this.buildBoard();
    this.buildTail();
    this.registerPhone();
    game.bus.on('mission', (e) => this.onMission(e));
    game.bus.on('crime', (e) => this.onCrime(e));
  }

  debug() {
    return {
      active: true,
      visible: this.group.visible,
      contacts: KEYS.length,
      tailed: this.now < this.tailUntil,
      tail: this.now < this.tailUntil ? this.tailName : null,
      trust: { ...this.trust },
      claimed: this.claimed,
      tails: this.tails,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.ring?.remove();
    this.ring = null;
    this.game.gfx?.scene?.remove(this.group, this.tailGroup);
    this.panel?.remove();
    this.panel = null;
    delete (this.game as any).contactRivalries;
  }

  // ------------------------------------------------------------ persistence

  private load(): void {
    const prof = (this.game as any).profile;
    if (!prof || typeof prof.get !== 'function') return;
    try {
      const saved = prof.get('story', 'trust', {}) as Record<string, unknown> | null;
      if (saved && typeof saved === 'object') {
        for (const k of KEYS) {
          const v = Number((saved as Record<string, unknown>)[k]);
          if (Number.isFinite(v)) this.trust[k] = Math.max(MIN, Math.min(TRUST_MAX, Math.round(v)));
        }
      }
    } catch { /* ledger starts empty */ }
  }

  private save(): void {
    const prof = (this.game as any).profile;
    if (prof && typeof prof.set === 'function') {
      try { prof.set('story', 'trust', { ...this.trust }); } catch { /* storage is optional */ }
    }
  }

  // ------------------------------------------------------------ world props

  private buildBoard(): void {
    this.group.name = 'contact-rivalries';
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.09, 0.11, 3, 8), mats.std({ color: 0x3a3f4a, roughness: 0.6, metalness: 0.7 }));
    pole.position.set(BOARD.x, 1.5, BOARD.z);
    pole.castShadow = false;
    const board = new THREE.Mesh(new THREE.BoxGeometry(2.4, 1.5, 0.12), mats.std({ color: 0x14181f, roughness: 0.55, metalness: 0.3 }));
    board.position.set(BOARD.x, 2.45, BOARD.z);
    board.rotation.y = -Math.PI / 2;
    board.castShadow = false;
    const face = new THREE.Mesh(new THREE.BoxGeometry(2.1, 1.2, 0.04), mats.uniqueBasic({ color: 0x999280 })); // cream at 60%
    face.position.set(BOARD.x, 2.45, BOARD.z);
    face.rotation.y = -Math.PI / 2;
    face.translateZ(0.09);
    face.castShadow = false;
    const cap = new THREE.Mesh(new THREE.BoxGeometry(2.6, 0.12, 0.3), mats.std({ color: 0x8a2020, roughness: 0.4, metalness: 0.4 })); // dark red
    cap.position.set(BOARD.x, 3.32, BOARD.z);
    cap.rotation.y = -Math.PI / 2;
    cap.castShadow = false;
    for (const m of [pole, board, face, cap]) { m.matrixAutoUpdate = false; m.updateMatrix(); this.group.add(m); }
    this.game.gfx.scene.add(this.group);
    this.ring = inst.add('ring', { x: BOARD.x, y: 0.06, z: BOARD.z, scale: 3, color: 0xbf9a3f, owner: this.group });
  }

  private buildTail(): void {
    this.tailGroup.name = 'contact-rivalry-tail';
    this.tailGroup.visible = false;
    const body = new THREE.Mesh(new THREE.CylinderGeometry(0.26, 0.34, 1.25, 8), mats.std({ color: 0x22262e, roughness: 0.8 }));
    body.position.y = 0.85;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.24, 10, 8), mats.std({ color: 0xc9a189, roughness: 0.8 }));
    head.position.y = 1.68;
    const hat = new THREE.Mesh(new THREE.CylinderGeometry(0.34, 0.34, 0.08, 10), mats.std({ color: 0x111111, roughness: 0.6 }));
    hat.position.y = 1.9;
    for (const m of [body, head, hat]) m.castShadow = false;
    this.tailGroup.add(body, head, hat);
    this.game.gfx.scene.add(this.tailGroup);
  }

  // ------------------------------------------------------------ trust

  private onMission(e: { kind: string; id: string }): void {
    if (this.disposed || e.kind !== 'pass') return;
    const defs = ((this.game as any).missions as { defs?: { id: string; contact: RivalKey }[] } | undefined)?.defs;
    const def = defs?.find((d) => d.id === e.id);
    if (!def || !KEYS.includes(def.contact)) return;
    const prev: Record<RivalKey, number> = { ...this.trust };
    this.trust[def.contact] = Math.min(TRUST_MAX, this.trust[def.contact] + 1);
    for (const rival of RIVALS[def.contact]) {
      this.trust[rival] = Math.max(MIN, this.trust[rival] - 1);
    }
    this.save();
    const c = CONTACTS[def.contact];
    const rivals = RIVALS[def.contact].map((k) => CONTACTS[k].name).join(' and ');
    if (this.trust[def.contact] >= TRUST_MAX) {
      this.game.hud.toast(`${c.name} OWES YOU`, `trust ${this.trust[def.contact]} - exclusive ready at the ledger board. ${rivals} cooled off.`);
    } else {
      this.game.hud.toast(`${c.name} +1`, `trust ${this.trust[def.contact]} - ${rivals} ${RIVALS[def.contact].length > 1 ? 'cooled' : 'cooled'} off.`);
    }
    for (const k of KEYS) {
      if (prev[k] > MIN && this.trust[k] === MIN && this.now > this.tailCdUntil && this.now >= this.tailUntil) {
        this.startTail(k);
      }
    }
    if (this.panel && this.panel.style.display !== 'none') this.refreshPanel();
  }

  private exclusiveReady(k: RivalKey): boolean {
    return this.trust[k] >= TRUST_MAX && this.now >= (this.exclusiveCd.get(k) ?? -1);
  }

  private claimExclusive(k: RivalKey): void {
    if (!this.exclusiveReady(k)) return;
    this.exclusiveCd.set(k, this.now + EXCLUSIVE_CD);
    this.claimed++;
    this.game.bus.emit('cash', { amount: PAY.gig, reason: `contact exclusive: ${CONTACTS[k].name}` });
    this.game.hud.toast(`${CONTACTS[k].name} EXCLUSIVE`, `PAY.gig paid - ${PAY.gig} dollars. Next exclusive in 15 minutes.`);
    if (this.panel && this.panel.style.display !== 'none') this.refreshPanel();
  }

  private startTail(k: RivalKey): void {
    this.tailName = CONTACTS[k].name;
    this.tailUntil = this.now + TAIL_S;
    this.tailCdUntil = this.tailUntil + TAIL_CD;
    this.tailCalled = false;
    this.tails++;
    const p = this.game.player.position;
    this.tailPos.set(p.x + 12, 0, p.z + 12);
    this.tailGroup.visible = true;
    this.game.hud.toast('YOU ARE BEING TAILED', `${this.tailName} sent someone - stay clean for ${TAIL_S} seconds.`);
  }

  private onCrime(e: { kind: string; heat: number; position: THREE.Vector3 }): void {
    if (this.disposed || this.now >= this.tailUntil || this.tailCalled) return;
    if (Math.hypot(e.position.x - this.tailPos.x, e.position.z - this.tailPos.z) > TAIL_RANGE) return;
    this.tailCalled = true;
    try { this.game.wanted?.addHeat?.(100); } catch { /* wanted may be absent in tests */ }
    this.game.hud.toast('TAIL CALLED IT IN', `${this.tailName} spotted it - wanted +1 star.`);
  }

  // ------------------------------------------------------------ panel / phone

  private openPanel(): void {
    if (!this.panel) this.buildPanel();
    if (!this.panel) return;
    this.panel.style.display = 'block';
    this.refreshPanel();
  }

  private closePanel(): void { if (this.panel) this.panel.style.display = 'none'; }

  private buildPanel(): void {
    let host: HTMLElement | null = null;
    try { host = this.game.hud.region('bc'); } catch { host = null; }
    if (!host) return;
    const panel = document.createElement('div');
    panel.setAttribute('style', 'display:none;box-sizing:border-box;width:min(92vw,480px);margin:8px auto;padding:14px;border-radius:14px;background:rgba(10,14,20,0.94);border:2px solid #bf9a3f;color:#f2f2f2;font:14px/1.45 system-ui,sans-serif;text-align:center;z-index:40;');
    const title = document.createElement('div');
    title.textContent = 'CONTACT LEDGER - RIVALRIES';
    title.setAttribute('style', 'font-weight:900;letter-spacing:2px;font-size:17px;margin-bottom:4px;');
    const hint = document.createElement('div');
    hint.textContent = 'Passing a mission raises that contact and cools their rivals. Trust +3 unlocks an exclusive. Trust -3 sends a tail.';
    hint.setAttribute('style', 'opacity:0.85;margin-bottom:10px;');
    const body = document.createElement('div');
    const close = document.createElement('button');
    close.type = 'button';
    close.textContent = 'Close';
    close.setAttribute('style', 'min-height:44px;padding:10px 18px;border-radius:10px;border:2px solid #888;background:transparent;color:#fff;font-weight:900;margin-top:10px;');
    close.addEventListener('click', () => this.closePanel());
    panel.append(title, hint, body, close);
    host.appendChild(panel);
    this.panel = panel;
    this.panelBody = body;
  }

  private refreshPanel(): void {
    if (!this.panel || !this.panelBody || this.panel.style.display === 'none') return;
    const sig = KEYS.map((k) => `${k}:${this.trust[k]}:${this.exclusiveReady(k) ? 1 : 0}`).join('|')
      + `|tail:${this.now < this.tailUntil ? this.tailName : '-'}`;
    if (sig === this.panelSig) return;
    this.panelSig = sig;
    while (this.panelBody.firstChild) this.panelBody.removeChild(this.panelBody.firstChild);
    for (const k of KEYS) {
      const c = CONTACTS[k];
      const row = document.createElement('div');
      row.setAttribute('style', 'display:flex;justify-content:space-between;gap:8px;align-items:center;margin:6px 0;padding:8px;border:1px solid #333;border-radius:9px;');
      const left = document.createElement('span');
      left.textContent = `${c.name} - trust ${this.trust[k] > 0 ? '+' : ''}${this.trust[k]} - rivals ${RIVALS[k].map((r) => CONTACTS[r].name).join(', ')}`;
      left.setAttribute('style', `color:${c.color};font-weight:800;text-align:left;`);
      row.appendChild(left);
      if (this.exclusiveReady(k)) {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.textContent = `Claim exclusive (${PAY.gig} dollars)`;
        btn.setAttribute('style', 'min-height:44px;padding:8px 12px;border-radius:9px;border:2px solid #ffd45a;background:#2a2200;color:#fff;font-weight:900;');
        btn.addEventListener('click', () => this.claimExclusive(k));
        row.appendChild(btn);
      } else if (this.now < this.tailUntil && this.tailName === c.name) {
        const tag = document.createElement('span');
        tag.textContent = `TAILING - ${Math.max(0, Math.ceil(this.tailUntil - this.now))}s`;
        tag.setAttribute('style', 'color:#ff6b6b;font-weight:900;');
        row.appendChild(tag);
      }
      this.panelBody.appendChild(row);
    }
  }

  private registerPhone(): void {
    const phone = (this.game as any).phone;
    if (!phone || typeof phone.registerApp !== 'function') return;
    try {
      phone.registerApp({
        key: 'rivalries', name: 'RIVALRIES', glyph: '⚔',
        bg: 'linear-gradient(135deg,#8a2020,#bf9a3f)',
        rows: () => KEYS.map((k) => {
          const c = CONTACTS[k];
          return {
            t: `${c.name} - trust ${this.trust[k] > 0 ? '+' : ''}${this.trust[k]}`, c: c.color,
            s: this.exclusiveReady(k) ? `Exclusive ready - ${PAY.gig} dollars` : `Rivals: ${RIVALS[k].map((r) => CONTACTS[r].name).join(', ')}`,
            act: this.exclusiveReady(k) ? () => this.claimExclusive(k) : undefined,
          };
        }),
      });
    } catch { /* phone board is optional */ }
  }

  // ------------------------------------------------------------ frame

  update(dt: number): void {
    if (this.disposed || dt <= 0) return;
    this.now += dt;
    const p = this.game.player;
    if (!p) return;
    const pp = p.position;
    const dx = pp.x - BOARD.x, dz = pp.z - BOARD.z;
    const nearBoard = dx * dx + dz * dz < OFFER_R * OFFER_R;
    this.offerT -= dt;
    if (nearBoard && this.offerT <= 0) {
      this.offerT = 0.3;
      const interact = (this.game as any).interact;
      if (interact && typeof interact.offer === 'function') {
        interact.offer({
          id: 'contact-rivalries', x: BOARD.x, y: 1.2, z: BOARD.z, r: OFFER_R, priority: 3,
          label: 'Contact Ledger - rivalries', act: () => this.openPanel(),
        });
      }
    }
    // Tail: shadow the player 14 m behind, blip it, expire cleanly.
    if (this.now < this.tailUntil) {
      const fwd = Math.sin(p.facing ?? 0), fz = Math.cos(p.facing ?? 0);
      const wantX = pp.x - fwd * 14 + fz * 5;
      const wantZ = pp.z - fz * 14 - fwd * 5;
      const k = Math.min(1, dt * 2.2);
      this.tailPos.x += (wantX - this.tailPos.x) * k;
      this.tailPos.z += (wantZ - this.tailPos.z) * k;
      this.tailGroup.position.set(this.tailPos.x, this.game.city?.heightAt?.(this.tailPos.x, this.tailPos.z) ?? 0, this.tailPos.z);
      this.tailGroup.rotation.y = Math.atan2(pp.x - this.tailPos.x, pp.z - this.tailPos.z);
      this.game.frameBlips?.push({ x: this.tailPos.x, z: this.tailPos.z, color: '#ff6b6b', size: 12 });
      if (this.panel && this.panel.style.display !== 'none') this.refreshPanel();
    } else if (this.tailGroup.visible) {
      this.tailGroup.visible = false;
    }
    // Board ring breathes gold when an exclusive is ready, pink while tailed.
    if (this.ring) {
      const pulse = 3 + Math.sin(this.now * 3) * 0.25;
      this.ring.set(BOARD.x, 0.06, BOARD.z, pulse);
      const ready = KEYS.some((k) => this.exclusiveReady(k));
      this.ring.setColor(this.now < this.tailUntil ? 0xb05050 : ready ? 0xbf9a3f : 0x8a7a55);
    }
  }
}
