import type { Vehicle } from '../../entities/Vehicle';
import type { Gunman } from '../Actors';
import { O } from '../Objectives';
import { dist2, P, type Vec } from '../Geo';
import type { MissionDef, Run } from '../types';
import { PLACES, PARK, PATIENTS } from './places';

/** Pick up to n rooftop perches (low buildings) around a point, edge nearest the point. Empty if the city has no data. */
export function rooftops(r: Run, at: Vec, n: number, maxD = 80): { x: number; y: number; z: number }[] {
  const bs: any[] = Array.isArray((r.game.city as any).buildings) ? (r.game.city as any).buildings : [];
  const out: { x: number; y: number; z: number }[] = [];
  const cands = bs.filter((b) => typeof b?.x === 'number' && b.h > 3 && b.h < 22 && dist2(b, at) < maxD && dist2(b, at) > 18)
    .sort((a, b) => dist2(a, at) - dist2(b, at));
  for (const b of cands) {
    // roof edge point nearest `at`, stepped 0.8 m inside the parapet
    const hx = b.w / 2 - 0.8, hz = b.d / 2 - 0.8;
    const x = Math.max(b.x - hx, Math.min(b.x + hx, at.x)), z = Math.max(b.z - hz, Math.min(b.z + hz, at.z));
    if (out.some((o) => Math.hypot(o.x - x, o.z - z) < 16)) continue;
    out.push({ x, y: b.h + 0.18, z });
    if (out.length >= n) break;
  }
  return out;
}

/** DOC HOLLOWAY — off-books clinic. Rescue & firefight missions. */
export const DOC_MISSIONS: MissionDef[] = [
  {
    id: 'golden-hour', title: 'Golden Hour', contact: 'doc', giver: PLACES.docClinic, requires: ['scrap-metal'],
    blurb: 'Ambulance run: three patients, one clock.', reward: { cash: 4500, respect: 220 }, unlockCar: 'ambulance',
    intro: ["Three patients who can't go to a real hospital. Long story. Several long stories.", 'Take the Lifeline, collect them, and get back here before anyone flatlines.'],
    outro: 'All three breathing. You have a future in medicine. A short, illegal one.',
    build(r) {
      let amb: Vehicle | null = null, left = 80;
      const pts = [...PATIENTS].sort(() => Math.random() - 0.5).slice(0, 3);
      const people: Gunman[] = [];
      const pickups = pts.flatMap((p, i) => [
        O.goTo(p, 8, { text: `Pick up patient ${i + 1} of 3 — stop beside them`, inVehicle: () => amb, stop: true, hold: 1.0, color: '#ff5050' }),
        O.call((r) => {
          left += 30;
          const gm = people[i]; if (gm) r.actors.despawnGunman(gm);
          r.toast('PATIENT ABOARD', `+30 s  ·  ${i + 1} / 3`);
          r.game.bus.emit('mission', { kind: 'checkpoint', id: r.def.id });
        }),
      ]);
      return [
        O.call((r) => {
          amb = r.actors.spawnCar('ambulance', PARK.ambulance, { parked: true });
          for (const p of pts) people.push(r.actors.spawnGunman(p.x, p.z, { hostile: false, range: 0, health: 60, tint: 0xd8d8f0, strafe: 0 }));
          r.failIf(() => people.some((p) => !p.alive), 'You killed a patient');
        }),
        O.enterVehicle(() => amb, 'Get in the Lifeline ambulance'),
        O.call((r) => { if (amb) amb.siren = true; r.say('Sirens on. Traffic will mostly move. Mostly.'); }),
        O.all([
          O.seq([...pickups, O.goTo(PLACES.docClinicBay, 9, { text: "Rush them to Doc's clinic", inVehicle: () => amb, stop: true })]),
          O.custom('', (_r, dt) => { left -= dt; return left <= 0 ? 'A patient flatlined' : false; }, { bg: true, timeLeft: () => Math.max(0, left) }),
          O.keepVehicleHealthAbove(() => amb, 8, 'AMBULANCE'),
        ]),
      ];
    },
  },
  {
    id: 'bad-medicine', title: 'Bad Medicine', contact: 'doc', giver: PLACES.docRoof, requires: ['golden-hour'],
    blurb: 'A crew on the rooftops. Clear them out.', reward: { cash: 6500, respect: 280 },
    intro: ["Pill-pushers set up shop on the rooftops by Hollow Pines. They've been shooting my patients.", 'Rifle, armour, my blessing. Take the high ground away from them.'],
    outro: "Quiet at last. I'll patch the holes in you for free. This once.",
    build(r) {
      const crew: Gunman[] = [];
      const at = PLACES.docShootout;
      return [
        O.call((r) => {
          (r.game as any).weapons?.give('rifle', 200);
          r.game.player.armor = 100;
          r.toast('+200 RIFLE · FULL ARMOUR', 'AR-Rattler — press 5');
        }),
        O.goTo(at, 70, { text: 'Head to the Hollow Pines block', beam: false }),
        O.call((r) => {
          const roofs = rooftops(r, at, 5);
          for (const p of roofs) crew.push(r.actors.spawnGunman(p.x, p.z, { accuracy: 0.32, range: 95, health: 60, strafe: 0, tint: 0x2a4a2a }, p.y));
          const ground: Vec[] = [{ x: at.x + 11.5, z: at.z + 11.5 }, { x: at.x - 11.5, z: at.z + 11.5 }, { x: at.x + 11.5, z: at.z - 11.5 }, { x: at.x - 11.5, z: at.z - 11.5 }, { x: at.x + 11.5, z: at.z - 0.5 * P }, { x: at.x - 11.5, z: at.z + 0.5 * P }];
          for (let i = 0; crew.length < 8 && i < ground.length; i++) crew.push(r.actors.spawnGunman(ground[i].x, ground[i].z, { accuracy: 0.3, range: 70, health: 100, tint: 0x2a4a2a }));
          r.say(roofs.length ? "They're up top! Watch the roof edges." : "They're dug in around the junction. Use cover.");
        }),
        O.eliminate(() => crew, 'Take out the rooftop crew'),
      ];
    },
  },
];
