import * as THREE from 'three';
import { O } from '../Objectives';
import { dismount } from '../Craft';
import type { Target } from '../Targets';
import type { MissionDef, Objective, Run } from '../types';
import type { Game } from '../../core/Game';

/**
 * UNCLE BRISK — Duck Shoot (night trial, medal times, 19:00–01:00): Brisk bet his boat that you can clear Dot's
 * rigged gallery on the Sunset Pier midway. Three rounds from the mark at the platform front (x 150, z 703):
 *   1 Duck Row   — 8 tin ducks on a rail strung across the midway at z 721.5 (just above the festoon lights)
 *   2 Swan Song  — two rails, opposite directions; white swans cost +3 s
 *   3 Last Call  — bandit boards pop up on the booth roofs (x 132.8 / 167.2); blue "guest" boards cost +3 s
 * Shots fly over the fair-goers wandering the aisle (PedSites.siteFair, x 145–158, z 702–744): hit a real person and
 * it is over. All targets sit < 15° above the eye line (camera pitch clamp). Score = time + penalties.
 * Targets register in the mission TargetRegistry, so the ordinary pistol (Weapons.rayHit) hits them; the gallery's
 * licence keeps the gunfire from raising heat while the game runs.
 */
const PY = 2.0;                        // pier deck (Coast PIER_Y)
const MARK = { x: 150, z: 703 };
const RAIL_Z = 721.5, RX0 = 131, RX1 = 169;
// booth roofs in clear line of fire from the mark (the far west booths at z 740/746 sit behind a 1.2 m post at (139, 729))
const ROOFS: [number, number, number][] = [[132.8, 703, Math.PI / 2], [132.8, 709, Math.PI / 2], [132.8, 715, Math.PI / 2], [167.2, 703, -Math.PI / 2], [167.2, 709, -Math.PI / 2]];
const PEN = 3;
const clock = (t: number) => `${Math.floor(t / 60)}:${(t % 60).toFixed(1).padStart(4, '0')}`;

type Kind = 'duck' | 'swan' | 'bandit' | 'guest';
interface Tgt extends Target { kind: Kind; mesh: THREE.Group; fall: number; up: number }

let geo: { duck: THREE.BufferGeometry; board: THREE.BufferGeometry; bar: THREE.BufferGeometry; rail: THREE.BufferGeometry; curtain: THREE.BufferGeometry } | null = null;
let mats: Record<Kind | 'mask' | 'smile' | 'rail' | 'curtain', THREE.MeshStandardMaterial> | null = null;
function kit() {
  if (!geo) {
    const body = new THREE.BoxGeometry(0.8, 0.36, 0.1).translate(0, 0.18, 0), head = new THREE.BoxGeometry(0.3, 0.3, 0.1).translate(0.28, 0.5, 0), beak = new THREE.BoxGeometry(0.16, 0.08, 0.1).translate(0.5, 0.5, 0);
    const parts = [body, head, beak];
    // tiny merge (positions + normals only)
    const pos: number[] = [], nor: number[] = [], idx: number[] = [];
    for (const p of parts) { const o = pos.length / 3; pos.push(...(p.attributes.position.array as Float32Array)); nor.push(...(p.attributes.normal.array as Float32Array)); for (const i of p.index!.array as Uint16Array) idx.push(i + o); p.dispose(); }
    const duck = new THREE.BufferGeometry(); duck.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); duck.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); duck.setIndex(idx);
    geo = { duck, board: new THREE.BoxGeometry(0.8, 1.4, 0.08).translate(0, 0.7, 0), bar: new THREE.BoxGeometry(0.62, 0.16, 0.1).translate(0, 1.12, 0), rail: new THREE.BoxGeometry(RX1 - RX0 + 3, 0.07, 0.07), curtain: new THREE.BoxGeometry(0.9, 1.2, 0.5) };
    const m = (c: number, e: number, k = 0.9) => new THREE.MeshStandardMaterial({ color: c, emissive: e, emissiveIntensity: k, roughness: 0.5, metalness: 0.3 });
    mats = { duck: m(0xffd23a, 0xb88a10), swan: m(0xf6f6f2, 0x8a8a90, 0.6), bandit: m(0xd8323a, 0x7a1014), guest: m(0x3a7ad8, 0x123a7a), mask: m(0x111111, 0x000000, 0), smile: m(0xffe46a, 0xa08010), rail: m(0x2a2c30, 0x000000, 0), curtain: m(0xc21f3a, 0x3a0810, 0.5) };
  }
  return { geo: geo!, mats: mats! };
}

/** one subscription per Game: count pedestrians shot (pedHit, not by a vehicle) */
const watched = new WeakSet<object>();
let pedShots = 0;
function watchPeds(g: Game) { if (watched.has(g)) return; watched.add(g); g.bus.on('pedHit', (e) => { if (!e.byVehicle) pedShots++; }); }

/** gallery round: spawns its targets in start(), moves them, removes them in end() */
function round(name: string, need: number, spawn: (add: (k: Kind, x: number, y: number, z: number, yaw: number) => Tgt) => void, move: (ts: Tgt[], t: number, dt: number, r: Run) => void, score: (r: Run) => string): Objective {
  const ts: Tgt[] = [], extras: THREE.Object3D[] = [];
  let t = 0, hits = 0, shots0 = 0, run: Run | undefined;
  const reg = (r: Run) => (r.game as any).targets as { add(t: Target): void; remove(t: Target): void } | undefined;
  return {
    text: () => `${name} — ${hits}/${need}${run ? `  ·  ${score(run)}` : ''}`,
    start(r) {
      run = r; t = 0; hits = 0; shots0 = pedShots;
      const { geo: G, mats: M } = kit(), scene = r.game.gfx.scene;
      spawn((k, x, y, z, yaw) => {
        const g = new THREE.Group();
        if (k === 'duck' || k === 'swan') { const d = new THREE.Mesh(G.duck, M[k]); if (k === 'swan') d.scale.setScalar(1.2); g.add(d); }
        else { g.add(new THREE.Mesh(G.board, M[k])); g.add(new THREE.Mesh(G.bar, k === 'bandit' ? M.mask : M.smile)); }
        g.position.set(x, y, z); g.rotation.y = yaw; scene.add(g);
        const self: Tgt = {
          get avoid() { return self.kind === 'swan' || self.kind === 'guest'; },
          kind: k, mesh: g, fall: -1, up: 1, position: new THREE.Vector3(x, y, z), radius: k === 'duck' || k === 'swan' ? 0.48 : 0.45, height: k === 'duck' || k === 'swan' ? 0.75 : 1.4, alive: true,
          damage() {
            if (!self.alive) return;
            self.alive = false; self.fall = 0;
            const kk = self.kind; // Last Call re-kinds boards on every pop
            (r.game as any).fx?.emit?.('sparks', self.position, { count: 14, color: kk === 'duck' ? 0xffd23a : 0xffffff });
            if (kk === 'duck' || kk === 'bandit') hits++;
            else { r.vars.pen = (r.vars.pen ?? 0) + PEN; r.toast('', kk === 'swan' ? `NOT THE SWANS! +${PEN} s` : `THAT'S A GUEST! +${PEN} s`); }
          },
        };
        ts.push(self); reg(r)?.add(self);
        return self;
      });
      // rails + end curtains (rounds 1–2 only use them; harmless in 3)
      if (name !== 'Last Call') for (const y of [PY + 4.85, PY + 6.15]) {
        const rail = new THREE.Mesh(G.rail, M.rail); rail.position.set((RX0 + RX1) / 2, y, RAIL_Z + 0.12); scene.add(rail); extras.push(rail);
        for (const x of [RX0 - 1, RX1 + 1]) { const c = new THREE.Mesh(G.curtain, M.curtain); c.position.set(x, y + 0.5, RAIL_Z); scene.add(c); extras.push(c); }
      }
    },
    update(r, dt) {
      t += dt;
      const w = r.game.wanted;
      if (w.level === 0) w.heat = 0; // licensed gallery
      if (pedShots > shots0) return 'You shot a fair-goer — Dot calls it';
      move(ts, t, dt, r);
      for (const x of ts) {
        x.mesh.position.copy(x.position);
        if (x.fall >= 0) { x.fall += dt; x.mesh.rotation.x = -Math.min(1, x.fall / 0.25) * Math.PI / 2; if (x.fall > 0.45) x.mesh.visible = false; }
        else x.mesh.scale.y = x.up;
      }
      return hits >= need;
    },
    end(r) {
      const scene = r.game.gfx.scene;
      for (const x of ts) { reg(r)?.remove(x); scene.remove(x.mesh); }
      for (const e of extras) scene.remove(e);
      ts.length = 0; extras.length = 0;
    },
  };
}

/** rail motion: x wraps between the curtains; dead targets keep riding (hidden) */
const ride = (ts: Tgt[], t: number, sel: (x: Tgt, i: number) => { x0: number; v: number } | null) => {
  const L = RX1 - RX0;
  ts.forEach((x, i) => { const s = sel(x, i); if (!s) return; const u = ((((s.x0 - RX0) + s.v * t) % L) + L) % L; x.position.x = RX0 + u; x.mesh.visible = x.fall < 0.45 && u > 0.4 && u < L - 0.4; });
};

function duckShoot(): MissionDef {
  const fmt = (r: Run) => `${clock(r.t)}${r.vars.pen ? `  (+${r.vars.pen} s)` : ''}`;
  return {
    id: 'duck-shoot', title: 'Duck Shoot', tag: 'FAIR NIGHT', kind: 'trial', contact: 'brisk', giver: { x: 150, z: 699 }, requires: ['test-drive'], hours: [19, 1],
    blurb: 'Night fair on Sunset Pier. Three rounds of Dot\'s rigged gallery, a crowd in the aisle, and Uncle Brisk\'s boat on the line.', reward: { cash: 2500, respect: 110 },
    medals: { gold: 70, silver: 90, bronze: 120, unit: 's', lower: true },
    bot: { mode: [{ when: '^(Duck Row|Swan Song|Last Call)', mode: 'shoot' }] },
    intro: ['I bet Dot my boat you could clear her gallery. Don\'t make me swim home, kid.', 'Ducks, swans, cut-outs. Shoot over the crowd, not into it.'],
    // lines of fire from the eye on the mark to both rail ends and every roof spot (thin box): booths / wheel / ramp in the way?
    course: () => {
      const eye = { x: MARK.x, y: PY + 1.5, z: MARK.z }, pts: { x: number; y: number; z: number }[] = [eye];
      for (const y of [PY + 5.3, PY + 6.6]) for (const x of [RX0 + 1, RX1 - 1]) pts.push({ x, y, z: RAIL_Z - 0.5 }, eye);
      for (const [x, z] of ROOFS) pts.push({ x: x + (x < MARK.x ? 0.6 : -0.6), y: PY + 4.0, z }, eye);
      return { kind: 'air', pts, half: 0.25, hy: 0.25 };
    },
    travel: () => ({ x: 158, z: 540 }), // pier root on the beach (the deck itself is not in heightAt); start puts you on the mark
    build(r) {
      const g = r.game;
      watchPeds(g);
      let pops: Kind[] = [], popI = 0, popT = 0, cur: Tgt | null = null, spot = -1;
      return [
        O.call((r) => {
          const h = g.gfx.timeOfDay;
          if (h < 19 && h >= 1) { g.gfx.timeOfDay = 20.5; r.toast('', 'Night falls on Sunset Pier'); }
          dismount(g);
          g.player.teleport(new THREE.Vector3(MARK.x, PY + 0.05, MARK.z - 5));
          g.camYaw = Math.PI; // camera behind the player, looking down the midway (+z)
          const W = (g as any).weapons;
          if (W) { W.give('pistol', 90); if (W.current !== 1) { W.current = 1; W.reloading = 0; } }
          r.vars.pen = 0;
        }),
        O.goTo(MARK, 2.2, { text: 'Step up to the mark — Viper 9mm: hold RMB to aim, LMB to fire', onFoot: true, color: '#ffae2e' }),
        O.call((r) => r.card('ROUND 1', 'DUCK ROW — 8 ducks', '#ffae2e', undefined, 1.6)),
        round('Duck Row', 8, (add) => { for (let i = 0; i < 8; i++) add('duck', RX0 + i * 4.75, PY + 4.9, RAIL_Z, 0); },
          (ts, t) => ride(ts, t, (_x, i) => ({ x0: RX0 + i * 4.75, v: 3.6 })), fmt),
        O.checkpoint('Round 2'),
        O.call((r) => r.card('ROUND 2', 'SWAN SONG — 10 ducks · spare the swans', '#ffae2e', undefined, 1.8)),
        round('Swan Song', 10, (add) => {
          // upper rail (y +6.2) runs left, lower (y +4.9) runs right; a swan every 4th slot
          for (let i = 0; i < 7; i++) add(i === 2 || i === 5 ? 'swan' : 'duck', RX0 + i * 5.4, PY + 6.2, RAIL_Z, Math.PI);
          for (let i = 0; i < 7; i++) add(i === 1 || i === 4 ? 'swan' : 'duck', RX0 + i * 5.4 + 2.7, PY + 4.9, RAIL_Z, 0);
        }, (ts, t) => ride(ts, t, (x, i) => ({ x0: x.mesh.userData.x0 ?? (x.mesh.userData.x0 = x.position.x), v: i < 7 ? -4.6 : 3.8 })), fmt),
        O.checkpoint('Round 3'),
        O.call((r) => {
          r.card('ROUND 3', 'LAST CALL — 10 bandits on the booth roofs · not the guests', '#ffae2e', undefined, 1.8);
          pops = ['bandit', 'bandit', 'guest', 'bandit', 'bandit', 'bandit', 'guest', 'bandit', 'bandit', 'guest', 'bandit', 'bandit', 'guest', 'bandit', 'guest'];
          popI = 0; popT = -1.2; cur = null; spot = -1;
        }),
        round('Last Call', 10, (add) => {
          // one board per roof spot, all folded down; the sequencer raises one at a time
          ROOFS.forEach(([x, z, yaw], i) => { const b = add(i % 2 ? 'guest' : 'bandit', x, PY + 3.35, z, yaw); b.alive = false; b.up = 0.02; b.mesh.visible = false; });
        }, (ts, _t, dt) => {
          popT += dt;
          if (cur && (popT > 1.6 || !cur.alive)) {
            if (cur.alive && cur.kind === 'bandit') pops.push('bandit'); // missed: comes back later
            if (cur.alive) { cur.alive = false; cur.mesh.visible = false; }
            cur = null; popT = 0;
          }
          if (!cur && popT > 0.35 && popI < pops.length) {
            let k = Math.floor(Math.random() * ts.length); if (k === spot) k = (k + 1) % ts.length;
            spot = k; cur = ts[k];
            const want = pops[popI++];
            if (cur.kind !== want) { cur.kind = want; const { mats: M } = kit(); (cur.mesh.children[0] as THREE.Mesh).material = M[want]; (cur.mesh.children[1] as THREE.Mesh).material = want === 'bandit' ? M.mask : M.smile; }
            cur.alive = true; cur.fall = -1; cur.up = 0.02; cur.mesh.rotation.x = 0; cur.mesh.visible = true; popT = 0;
          }
          if (cur && cur.alive) cur.up = Math.min(1, cur.up + dt / 0.15);
        }, fmt),
        O.call((r) => {
          r.vars.score = r.t + (r.vars.pen ?? 0);
          if (!r.vars.pen) r.bonus('Clean sheet', 500);
          r.say(r.vars.pen ? 'Dot\'s counting the swans. I\'m keeping the boat.' : 'Not a feather out of place. Dot owes ME a boat now.');
        }),
      ];
    },
  };
}

export const FAIR_TRIALS: MissionDef[] = [duckShoot()];
