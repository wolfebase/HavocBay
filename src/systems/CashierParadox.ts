import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import type { Game, System, Blip } from '../core/Game';
import { mats } from '../render/Mats';
import { inst } from '../render/SharedInst';
import { PAY } from './Bank';
import { CharacterModel, MODELS, randomLook } from '../entities/CharacterModel';

// Cashier's Paradox: a robber demands 80 dollars at each of 3 tills. Pay and the
// room clears (but pay twice in a row and you wait 10 s + 10 heat); refuse and
// you keep the cash but the alarm gives you only 15 s to empty that till.
// The fun is a choice with a price, made door by door. Hours 19:00-23:00, on foot.
const CX = 164, CZ = 266, SX = 177; // road centre, shopfront 13 m east on the sidewalk, 20 m north along it
const OPEN = 19, CLOSE = 23, NEAR = 300;
const PAY_DEMAND = 80, ALARM_S = 15, RUN_S = 180, COOL_S = 10;
const TILLS = [{ x: 176, z: 260 }, { x: 176, z: 266 }, { x: 176, z: 272 }];
const _c = new THREE.Color();

function tint(g: THREE.BufferGeometry, hex: number): THREE.BufferGeometry {
  const n = (g.index ? g.index.count : g.attributes.position.count) * 3;
  const arr = new Float32Array(n); _c.setHex(hex);
  for (let i = 0; i < n; i += 3) { arr[i] = _c.r; arr[i + 1] = _c.g; arr[i + 2] = _c.b; }
  g.setAttribute('color', new THREE.BufferAttribute(arr, 3)); return g;
}

type Phase = 'idle' | 'confront' | 'cleared' | 'alarm' | 'cool';

export class CashierParadox implements System {
  static anchor = { x: SX, z: CZ, r: 140 };
  private group = new THREE.Group();
  private ring: ReturnType<typeof inst.add> | null = null;
  private drawer: THREE.Mesh | null = null;
  private regFlags: THREE.MeshStandardMaterial[] = [];
  private blip: Blip = { x: SX, z: CZ, color: '#b8924e', size: 10 };
  private hud: HTMLDivElement | null = null;
  private lastHud = '';
  private disposed = false;
  private active = false;
  private phase: Phase = 'idle';
  private door = 0;            // current till 0..2
  private emptied = 0;
  private runT = 0;
  private doorT = 0;            // alarm / cooldown countdown
  private lastWasPay = false;
  private checkAcc = 0;
  private lastRingColor = 0;
  private talking = false;
  private robber: CharacterModel | null = null;
  private distractor: CharacterModel | null = null;
  private cashier: CharacterModel | null = null;
  private rx = 0; private rz = 0; private ryaw = 0; private rSpeed = 0;
  private dx = 0; private dz = 0; private dyaw = 0; private dSpeed = 0; private dWait = 0;
  private myGeos: THREE.BufferGeometry[] = [];

  constructor(private game: Game) {
    (game as any).cashierParadox = this;
    this.group.name = 'cashier-paradox';
    this.group.userData.hero = true;
    game.gfx.scene.add(this.group);
    this.build();
    this.buildPeople();
    this.ring = inst.add('ring', { x: SX, y: 0.06, z: CZ, scale: 5, color: 0xb8924e, owner: this.group });
    this.hud = document.createElement('div');
    this.hud.style.cssText = 'font:700 18px Rajdhani,sans-serif;color:#ffd98a;text-shadow:0 2px 4px #000;pointer-events:none;text-align:center';
    this.hud.style.display = 'none';
    game.hud.region('bc').appendChild(this.hud);
    game.bus.on('playerDied', () => { if (!this.disposed && this.active) this.stop('Caught - the heist is over'); });
  }

  busy(): boolean { return this.active; }
  private openHours(): boolean { const h = this.game.gfx.timeOfDay; return h >= OPEN && h < CLOSE; }

  // Parliament of tills: three old brass registers on one walnut counter
  // (x 176.2, z 262..270, with short stubs at z 260 and 272), oxblood/cream
  // awning above, brass bell and string ball on the counter.
  private build() {
    const parts: THREE.BufferGeometry[] = [];
    const bx = (x: number, y: number, z: number, sx: number, sy: number, sz: number, hex: number) => {
      const g = new THREE.BoxGeometry(sx, sy, sz).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    const cy = (x: number, y: number, z: number, r: number, h: number, hex: number, seg = 10) => {
      const g = new THREE.CylinderGeometry(r, r, h, seg).toNonIndexed(); g.translate(x, y, z); parts.push(tint(g, hex));
    };
    // Walnut counter + cream marble tops: main run and two short stubs.
    bx(176.2, 0.5, 266, 1.1, 1.0, 8.4, 0x6b4a33);
    bx(176.2, 1.03, 266, 1.2, 0.06, 8.6, 0xefe4cc);
    for (const z of [260, 272]) { bx(176.2, 0.5, z, 1.1, 1.0, 2.0, 0x6b4a33); bx(176.2, 1.03, z, 1.2, 0.06, 2.2, 0xefe4cc); }
    // Three brass registers: rounded back, flower pattern, cream keys, price flag.
    for (const t of TILLS) {
      const x = 176.2, y = 1.06, z = t.z;
      bx(x, y + 0.4, z, 0.62, 0.8, 0.5, 0xb8924e);
      const back = new THREE.CylinderGeometry(0.31, 0.31, 0.5, 12, 1, false, Math.PI, Math.PI).toNonIndexed();
      back.rotateX(Math.PI / 2); back.translate(x, y + 0.4, z - 0.25); parts.push(tint(back, 0xa8873f));
      for (let i = 0; i < 5; i++) { // flower dots on the front face
        const g = new THREE.CylinderGeometry(0.05, 0.05, 0.03, 8).toNonIndexed();
        g.rotateZ(Math.PI / 2); g.translate(x + 0.32, y + 0.35, z - 0.16 + i * 0.08); parts.push(tint(g, i % 2 ? 0xefe4cc : 0xd9705a));
      }
      for (let i = 0; i < 6; i++) { // cream key row
        const g = new THREE.CylinderGeometry(0.035, 0.035, 0.03, 8).toNonIndexed();
        g.rotateZ(Math.PI / 2); g.translate(x + 0.32, y + 0.68, z - 0.2 + i * 0.08); parts.push(tint(g, 0xefe4cc));
      }
      bx(x, y + 0.9, z - 0.2, 0.05, 0.3, 0.05, 0x6b4a33); // flag post
      bx(x, y + 1.08, z, 0.05, 0.2, 0.36, 0x6b4a33); // flag frame
    }
    // Oxblood/cream awning, sloped, above the counter.
    for (let i = 0; i < 6; i++) {
      const g = new THREE.BoxGeometry(2.4, 0.08, 1.3).toNonIndexed();
      g.rotateX(-0.18); g.translate(176.2, 3.3, 262.5 + i * 1.35); parts.push(tint(g, i % 2 ? 0x7a2e2e : 0xefe4cc));
    }
    bx(176.2, 1.6, 262.2, 0.08, 3.2, 0.08, 0x3a3a3a);
    bx(176.2, 1.6, 269.8, 0.08, 3.2, 0.08, 0x3a3a3a);
    // Brass bell and a ball of string on the counter.
    cy(175.7, 1.12, 264.5, 0.09, 0.06, 0xb8924e, 12);
    const dome = new THREE.SphereGeometry(0.09, 10, 6, 0, Math.PI * 2, 0, Math.PI / 2).toNonIndexed();
    dome.translate(175.7, 1.15, 264.5); parts.push(tint(dome, 0xd4af5e));
    cy(175.7, 1.15, 264.5, 0.03, 0.06, 0x6b4a33, 8);
    const ball = new THREE.SphereGeometry(0.11, 10, 8).toNonIndexed();
    ball.translate(176.7, 1.17, 267.6); parts.push(tint(ball, 0xefe4cc));
    const geo = mergeGeometries(parts, false);
    parts.forEach((g) => g.dispose());
    if (geo) {
      this.myGeos.push(geo);
      const mesh = new THREE.Mesh(geo, mats.std({ vertexColors: true, roughness: 0.65, metalness: 0.35 }));
      mesh.castShadow = false; mesh.receiveShadow = true;
      mesh.matrixAutoUpdate = false; mesh.updateMatrix();
      this.group.add(mesh);
    }
    // Price-flag faces (one unique material each, dimmed when a till empties)
    // with a small warm bulb behind each flag in one glow mesh.
    const bulbParts: THREE.BufferGeometry[] = [];
    TILLS.forEach((t, i) => {
      const fm = mats.unique({ color: 0xefe4cc, emissive: 0xffc27a, emissiveIntensity: 0.7, roughness: 0.3 });
      this.regFlags.push(fm);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(0.3, 0.14), fm);
      face.position.set(176.2 + 0.04, 1.06 + 1.08, t.z);
      face.rotation.y = Math.PI / 2;
      face.castShadow = false;
      this.group.add(face);
      const b = new THREE.SphereGeometry(0.045, 8, 6).toNonIndexed();
      b.translate(176.2 + 0.05, 1.06 + 1.18, t.z + 0.16); bulbParts.push(tint(b, 0xffc27a));
    });
    const bgeo = mergeGeometries(bulbParts, false);
    bulbParts.forEach((g) => g.dispose());
    if (bgeo) {
      this.myGeos.push(bgeo);
      const bulbs = new THREE.Mesh(bgeo, mats.basic({ vertexColors: true }));
      bulbs.castShadow = false; this.group.add(bulbs);
    }
    // One drawer front, recycled every 15 s: jumps open at one register, shuts.
    const dparts: THREE.BufferGeometry[] = [];
    const dg = new THREE.BoxGeometry(0.08, 0.22, 0.42).toNonIndexed(); dg.translate(0, 0, 0); dparts.push(tint(dg, 0xa8873f));
    const hg = new THREE.CylinderGeometry(0.03, 0.03, 0.24, 8).toNonIndexed(); hg.rotateX(Math.PI / 2); hg.translate(0.07, 0, 0); dparts.push(tint(hg, 0x6b4a33));
    const dgeo = mergeGeometries(dparts, false);
    dparts.forEach((g) => g.dispose());
    if (dgeo) {
      this.myGeos.push(dgeo);
      this.drawer = new THREE.Mesh(dgeo, mats.std({ vertexColors: true, roughness: 0.6, metalness: 0.4 }));
      this.drawer.castShadow = false;
      this.group.add(this.drawer);
    }
  }

  private makePed(model: string, female: boolean, kind: 'gang' | 'casual' | 'worker', x: number, z: number): CharacterModel {
    const m = new CharacterModel(MODELS[model]);
    m.applyLook(randomLook(kind, female, () => 0.3 + x * 0.01 + z * 0.003));
    m.object.position.set(x, 0, z);
    m.whenReady.then(() => m.play('idle', 0)).catch(() => {});
    this.group.add(m.object);
    return m;
  }

  private buildPeople() {
    this.robber = this.makePed('man', false, 'gang', TILLS[0].x - 2, TILLS[0].z);
    this.distractor = this.makePed('woman', true, 'casual', SX - 3, 263);
    this.cashier = this.makePed('woman', true, 'worker', SX + 1, CZ);
    this.placePeople();
  }

  private placePeople() {
    const t = TILLS[this.door] ?? TILLS[0];
    this.rx = t.x - 2.2; this.rz = t.z; this.ryaw = Math.PI / 2; this.rSpeed = 0;
    this.dx = t.x - 3.5; this.dz = t.z - 3; this.dyaw = 0.6; this.dSpeed = 0; this.dWait = 1;
    if (this.robber) { this.robber.object.position.set(this.rx, 0, this.rz); this.robber.object.rotation.y = this.ryaw; }
    if (this.distractor) { this.distractor.object.position.set(this.dx, 0, this.dz); this.distractor.object.rotation.y = this.dyaw; }
    if (this.cashier) { this.cashier.object.position.set(SX + 1, 0, CZ); this.cashier.object.rotation.y = -Math.PI / 2; }
  }

  private setHud(s: string) {
    if (s === this.lastHud || !this.hud) return;
    this.lastHud = s; this.hud.textContent = s; this.hud.style.display = s ? '' : 'none';
  }

  private addHeat(h: number) { try { this.game.wanted?.addHeat(h); } catch { /* heat is a bonus, not a gate */ } }

  private start() {
    if (this.active || !this.openHours()) return;
    this.active = true; this.door = 0; this.emptied = 0; this.runT = RUN_S;
    this.phase = 'confront'; this.lastWasPay = false; this.doorT = 0;
    this.placePeople();
    this.game.bus.emit('mission', { kind: 'start', id: 'cashier-paradox', text: '3 tills - pay 80 or refuse, door by door' });
    this.game.hud.toast('CASHIER\'S PARADOX', 'A robber at the till - pay or refuse, door by door');
    (this.game as any).audio?.play('/assets/audio/kenney-interface-sounds/bong_001.ogg', { volume: 0.5, position: new THREE.Vector3(SX, 1, CZ) });
  }

  private async confront() {
    if (this.talking || this.phase !== 'confront') return;
    const t = TILLS[this.door];
    const dlg = (this.game as any).dialogue as { play(l: { who: string; text: string; choice?: { label: string; value: string }[] }[]): Promise<string | null> } | undefined;
    if (!dlg?.play) { this.decide(this.game.player.cash >= PAY_DEMAND); return; } // no dialogue: pay if you can
    this.talking = true;
    const pick = await dlg.play([
      { who: 'Robber', text: `Hands up. ${PAY_DEMAND} dollars, or the alarm goes off and we do this loud.` },
      { who: 'player', text: 'The till is right there. Why are you making this weird?', choice: [
        { label: `Pay ${PAY_DEMAND} dollars - clear the room`, value: 'pay' },
        { label: 'Refuse - keep the cash, start the alarm', value: 'refuse' },
      ] },
    ]).catch(() => null);
    this.talking = false;
    if (this.disposed || !this.active || this.phase !== 'confront') return;
    this.decide(pick === 'pay');
  }

  private decide(pay: boolean) {
    if (!pay) {
      this.phase = 'alarm'; this.doorT = ALARM_S;
      this.addHeat(25);
      this.game.hud.toast('ALARM!', `Refused - empty till ${this.door + 1} in ${ALARM_S}s`);
      (this.game as any).pedestrians?.scare?.(new THREE.Vector3(TILLS[this.door].x, 0, TILLS[this.door].z), 14);
      if (this.cashier) this.cashier.object.visible = false;
      return;
    }
    if (this.game.player.cash < PAY_DEMAND) { this.game.hud.toast('NOT ENOUGH CASH', `${PAY_DEMAND} dollars needed`); return; }
    this.game.bus.emit('cash', { amount: -PAY_DEMAND, reason: 'paid the robber' });
    const double = this.lastWasPay;
    this.lastWasPay = true;
    this.phase = 'cleared';
    this.game.hud.toast('ROOM CLEARED', `Paid ${PAY_DEMAND} dollars - the till is yours`);
    if (this.robber) this.robber.object.visible = false;
    if (this.distractor) this.distractor.object.visible = false;
    if (double) {
      this.phase = 'cool'; this.doorT = COOL_S; this.addHeat(10);
      this.game.hud.toast('TOO EASY?', `Second pay in a row: ${COOL_S}s wait + 10 heat`);
    }
  }

  private emptyTill() {
    if (!this.active || (this.phase !== 'cleared' && this.phase !== 'alarm')) return;
    const i = this.door;
    this.emptied++;
    const fm = this.regFlags[i]; if (fm) { fm.emissiveIntensity = 0; fm.color.setHex(0x555555); }
    this.game.bus.emit('cash', { amount: 260, reason: 'till emptied' });
    this.game.hud.toast(`TILL ${i + 1} EMPTY`, '+260 dollars');
    if (this.cashier) this.cashier.object.visible = true;
    if (this.emptied >= 3) { this.finish(true); return; }
    this.door++;
    this.lastWasPay = this.phase === 'cleared' ? this.lastWasPay : false;
    this.phase = 'confront';
    this.placePeople();
    this.robber && (this.robber.object.visible = true);
    this.distractor && (this.distractor.object.visible = true);
  }

  private finish(ok: boolean) {
    if (ok) {
      this.game.bus.emit('mission', { kind: 'pass', id: 'cashier-paradox' });
      this.game.bus.emit('cash', { amount: PAY.heist, reason: 'cashier paradox heist' });
      this.game.hud.toast('HEIST BANKED', `All 3 tills: +${PAY.heist} dollars`);
    } else this.game.bus.emit('mission', { kind: 'fail', id: 'cashier-paradox' });
    this.stop(ok ? '' : 'Heist failed');
  }

  private stop(msg: string) {
    if (!this.active && msg) { /* still show the toast */ }
    this.active = false; this.phase = 'idle'; this.door = 0; this.emptied = 0;
    if (this.robber) this.robber.object.visible = true;
    if (this.distractor) this.distractor.object.visible = true;
    if (this.cashier) this.cashier.object.visible = true;
    for (const fm of this.regFlags) { fm.emissiveIntensity = 0.7; fm.color.setHex(0xefe4cc); }
    this.setHud('');
    if (msg) this.game.hud.toast('CASHIER\'S PARADOX', msg);
  }

  private stepPeople(dt: number) {
    const p = this.game.player.position;
    if (this.robber) {
      if (this.phase === 'confront' || this.phase === 'alarm') {
        this.robber.object.rotation.y = Math.atan2(p.x - this.rx, p.z - this.rz);
        this.robber.locomote(0);
      } else if (this.robber.object.visible) { this.robber.object.visible = false; }
      this.robber.update(dt);
    }
    if (this.distractor && this.active && (this.phase === 'confront' || this.phase === 'alarm')) {
      // The distraction plays itself: pace between the tills, never blocking the lanes.
      this.dWait -= dt;
      const t = TILLS[this.door];
      const tx = t.x - 3.5, tz = t.z + (this.dWait < 0 ? 4 : -4);
      const dx = tx - this.dx, dz = tz - this.dz, d = Math.hypot(dx, dz);
      if (d > 0.4 && this.dWait < 0) { this.dSpeed = 1.6; this.dx += (dx / d) * 1.6 * dt; this.dz += (dz / d) * 1.6 * dt; this.dyaw = Math.atan2(dx, dz); }
      else { this.dSpeed = 0; if (d <= 0.4) this.dWait = 1.2; }
      this.distractor.object.position.set(this.dx, 0, this.dz);
      this.distractor.object.rotation.y = this.dyaw;
      this.distractor.locomote(this.dSpeed);
      this.distractor.update(dt);
    }
    this.cashier?.update(dt);
  }

  update(dt: number) {
    const cam = this.game.gfx.camera.position;
    const dx = cam.x - CX, dz = cam.z - CZ;
    this.group.visible = dx * dx + dz * dz < NEAR * NEAR;
    if (!this.group.visible) return;
    const d = Math.min(dt, 0.05);
    const p = this.game.player.position;
    const onFoot = !this.game.player.vehicle && !this.game.dead;
    const nearShop = onFoot && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 36;
    const hour = this.game.gfx.timeOfDay;
    const open = hour >= OPEN && hour < CLOSE;

    if (this.active) {
      this.runT -= d;
      if (this.runT <= 0) { this.game.hud.toast('TOO SLOW', 'The heist went cold'); this.finish(false); return; }
      if (this.phase === 'alarm') {
        this.doorT -= d;
        if (this.doorT <= 0) { this.game.hud.toast('ALARM RANG', 'Cops on the way - heist over'); this.addHeat(40); this.finish(false); return; }
      } else if (this.phase === 'cool') {
        this.doorT -= d;
        if (this.doorT <= 0) { this.phase = 'confront'; this.placePeople(); this.robber && (this.robber.object.visible = true); this.distractor && (this.distractor.object.visible = true); }
      }
      const t = TILLS[this.door];
      const nearTill = onFoot && (p.x - t.x) ** 2 + (p.z - t.z) ** 2 < 16;
      if (nearTill && !this.talking) {
        if (this.phase === 'confront') (this.game as any).interact?.offer({ id: 'cashier-confront', x: t.x, y: 1, z: t.z, r: 4, priority: 5, label: `Till ${this.door + 1}/3 - robber demands ${PAY_DEMAND} dollars`, act: () => void this.confront() });
        else if (this.phase === 'cleared') (this.game as any).interact?.offer({ id: 'cashier-empty', x: t.x, y: 1, z: t.z, r: 4, priority: 5, hold: 1.5, label: `Empty till ${this.door + 1}/3`, act: () => this.emptyTill() });
        else if (this.phase === 'alarm') (this.game as any).interact?.offer({ id: 'cashier-empty', x: t.x, y: 1, z: t.z, r: 4, priority: 5, hold: 1, label: `Alarm! Empty till ${this.door + 1} - ${Math.ceil(this.doorT)}s`, act: () => this.emptyTill() });
      }
      this.stepPeople(d);
      const rc = this.phase === 'alarm' ? 0xff3333 : 0xb8924e;
      if (this.ring && this.lastRingColor !== rc) { this.lastRingColor = rc; this.ring.setColor(rc); }
      this.setHud(this.phase === 'alarm' ? `ALARM ${Math.ceil(this.doorT)}s - TILL ${this.door + 1}/3 - emptied ${this.emptied}/3` :
        this.phase === 'cool' ? `PAID TWICE - ${Math.ceil(this.doorT)}s wait - emptied ${this.emptied}/3` :
        `TILL ${this.door + 1}/3 - emptied ${this.emptied}/3 - ${Math.ceil(this.runT)}s left`);
      this.game.frameBlips.push(this.blip);
    } else {
      this.stepPeople(d);
      if (this.robber) this.robber.object.visible = true;
      if (this.distractor) this.distractor.object.visible = true;
      if (this.cashier) this.cashier.object.visible = true;
      if (nearShop && open) {
        (this.game as any).interact?.offer({ id: 'cashier-start', x: SX, y: 1, z: CZ, r: 6, priority: 4, label: `Start the till paradox - 3 tills, bank ${PAY.heist} dollars`, act: () => this.start() });
        this.setHud(`TILL - pay or refuse, door by door - bank ${PAY.heist} dollars`);
      } else this.setHud('');
      if (open && (p.x - SX) ** 2 + (p.z - CZ) ** 2 < 2500) this.game.frameBlips.push(this.blip);
    }
    // One drawer jumps open every 15 s at one register, then shuts again.
    if (this.drawer) {
      const cyc = this.game.time % 15;
      const idx = Math.floor(this.game.time / 15) % 3;
      const t = TILLS[idx];
      const open = cyc < 1.2 ? Math.sin((cyc / 1.2) * Math.PI) * 0.22 : 0;
      this.drawer.position.set(176.2 + 0.35 + open, 1.06 + 0.28 - open * 0.15, t.z);
    }
    // 1 Hz door check: re-anchor people to the current till if a door advanced silently.
    this.checkAcc += d;
    if (this.checkAcc >= 1) {
      this.checkAcc = 0;
      if (this.active && this.phase === 'confront' && this.robber?.object.visible === false) this.placePeople();
    }
    void open;
  }

  debug() {
    const cityPeds = (this.game as any).pedestrians?.peds?.length ?? 0;
    return { active: this.active, visible: this.group.visible, phase: this.phase, door: this.door + 1, emptied: this.emptied, open: this.openHours(), cityPeds, playerCash: this.game.player?.cash ?? 0 };
  }

  dispose() {
    this.disposed = true;
    this.active = false;
    this.game.gfx.scene.remove(this.group);
    for (const g of this.myGeos) g.dispose();
    for (const fm of this.regFlags) fm.dispose();
    this.ring?.remove(); this.ring = null;
    this.hud?.remove(); this.hud = null;
    delete (this.game as any).cashierParadox;
  }
}
