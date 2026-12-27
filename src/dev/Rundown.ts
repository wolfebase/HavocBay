import type { Mood } from '../audio/MusicBus';
import type { Shot } from './FilmCam';

/**
 * The running order of the stream show (played by Showreel). Four acts, each with its own light, weather and music; an act is a
 * handful of short scenes that alternate action, beauty and the newest work of the local model. Times in seconds.
 *   fly    a camera flight from `eye` to `to`, looking at `look` (checked before it goes on air)
 *   chase / heist / race   DemoDrive stages the cars, FilmCam films them
 *   stunt  a car off one of the city's ramps, in slow motion
 *   boat / skydive   the old reel segments, shorter
 *   train  a ride on the monorail (ShowRail.ts); story = theft, chase and escape with the same car (ShowStory.ts), at most every 30 min
 *   built  something the local model built: its newest ship, else one of its recent ones (also the on-air tests)
 */
export type V3 = [number, number, number];
export interface Scene {
  type: 'fly' | 'chase' | 'heist' | 'race' | 'stunt' | 'boat' | 'skydive' | 'built' | 'fireworks' | 'air' | 'walk' | 'train' | 'story';
  over?: string; head?: string; dur?: number;
  /** what the place is called: the same one never comes twice in a row */ area?: string;
  eye?: V3; to?: V3; look?: V3; fov?: number;
  /** city district the chase starts in */ district?: string;
  shots?: Shot[]; ramp?: RegExp;
  /** the hour moves from the first to the second while the scene is on air / the weather that comes up meanwhile (LightArc.ts) */ tods?: [number, number]; clears?: 'clear' | 'overcast';
  /** boat: three rivals on the line beside it */ rivals?: boolean; /** air: the helicopter flies behind the monorail, which is what the camera films */ follow?: boolean;
  /** fly: the camera follows something that moves; `eye` and `look` are not used (ShowLive.ts) */ live?: 'match' | 'crossing' | 'liner' | 'linerDeck' | 'ferry' | 'lane' | 'court'; /* 'lane' uses eye, to and look */
  /** features this scene is about: built for it if the stream has left them out so far (StreamShowreelPolicy.want) */ needs?: string[];
  /** a chase with the police helicopter */ heli?: boolean;
  /** air: starts at `eye`, flies towards `look`, filmed from the side `bias` [x, z] */ craft?: 'heli' | 'kestrel' | 'pelican' | 'arrow'; speed?: number; bias?: [number, number];
}
export interface Act { name: string; mood: Mood; tod: number; /** the hour it ends at */ arc?: number; wx: 'clear' | 'rain' | 'storm' | 'overcast' | 'fog'; scenes: Scene[] }

const F = {
  bay: { type: 'fly', area: 'bay', over: 'Havoc Bay', head: 'A city that builds itself', eye: [250, 48, 600], to: [120, 88, 400], look: [0, 75, -60], dur: 9 },
  wheel: { type: 'fly', area: 'pier', over: 'Sunset Pier', head: 'The Bay Wheel', eye: [225, 13, 850], to: [95, 22, 842], look: [150, 30, 726], dur: 9 },
  towers: { type: 'fly', area: 'towers', over: 'Crown Heights', head: 'The skyline', eye: [-230, 120, 260], to: [-40, 142, 300], look: [0, 95, -20], dur: 9 },
  neon: { type: 'fly', area: 'neon', over: 'Neon Strip', head: 'After dark', eye: [164, 9, 390], to: [164, 10, 262], look: [164, 8, 90], dur: 9, fov: 58 },
  canyon: { type: 'fly', area: 'canyon', over: 'Midtown', head: 'Between the towers', eye: [82, 8, 262], to: [82, 20, 150], look: [30, 62, -70], dur: 9, fov: 60 },
  bridge: { type: 'fly', area: 'bridge', over: 'Fortuna Bridge', head: 'The road to the island', eye: [-285, 26, 740], to: [-300, 58, 930], look: [-410, 60, 900], dur: 9 },
  island: { type: 'fly', area: 'island', over: 'Isla Fortuna', head: 'Across the water', eye: [-640, 56, 1640], to: [-520, 44, 1610], look: [-430, 14, 1858], dur: 9 },
  docks: { type: 'fly', area: 'docks', over: 'Rust Docks', head: 'The container port', eye: [-790, 24, 130], to: [-745, 34, -20], look: [-630, 24, 20], dur: 9 },
  summit: { type: 'fly', area: 'summit', over: 'Mount Havoc', head: 'The whole bay from the top', eye: [-760, 238, -985], to: [-700, 226, -930], look: [0, 40, -60], dur: 9 },
  beach: { type: 'fly', area: 'beach', over: 'Sunset Shore', head: 'Along the beach', eye: [-150, 6.5, 588], to: [-35, 11, 602], look: [150, 24, 720], dur: 9 },
  marina: { type: 'fly', area: 'marina', over: 'Sunset Shore', head: 'The marina', eye: [-468, 24, 730], to: [-505, 17, 688], look: [-585, 5, 585], dur: 9 },
  palm: { type: 'fly', area: 'palm', over: 'Palm Flats', head: 'Quiet streets', eye: [470, 34, -40], to: [425, 26, -130], look: [300, 5, -185], dur: 9 },
  strip: { type: 'fly', area: 'strip', over: 'Neon Strip', head: 'The strip at night', eye: [164, 22, 34], to: [164, 11, 150], look: [164, 13, 320], dur: 9, fov: 56 },
  docksNight: { type: 'fly', area: 'docks', over: 'Rust Docks', head: 'The night shift', eye: [-745, 30, -90], to: [-790, 22, 60], look: [-630, 20, 10], dur: 9 },
  patrol: { type: 'air', area: 'patrol', craft: 'heli', over: 'Air patrol', head: 'Over the rooftops', eye: [-360, 98, 330], look: [300, 98, 330], speed: 26, bias: [0, 1], shots: ['side', 'low', 'front'], dur: 13 },
  rail: { type: 'air', area: 'rail', craft: 'heli', follow: true, over: 'Bayline Monorail', head: 'A shadow over the line', eye: [-243, 26, 0], look: [100, 26, 0], speed: 14, shots: ['front', 'low', 'side', 'heli'], dur: 13 },
  market: { type: 'fly', area: 'market', over: 'Crown Heights', head: 'The night market', eye: [-160, 10, -5.5], to: [-138, 9, -5.5], look: [-95, 2.5, -12], dur: 10, fov: 48 },
  morning: { type: 'fly', area: 'morning', live: 'crossing', over: 'Crown Heights', head: 'The city goes to work', dur: 9, tods: [7.9, 8.1] },
  match: { type: 'fly', area: 'match', live: 'match', needs: ['Stadium'], over: 'Tidewater Stadium', head: 'Match day', dur: 25.5, tods: [14.9, 15.1] },
  liner: { type: 'fly', area: 'liner', live: 'liner', needs: ['OceanLiner'], over: 'Sunset Shore', head: 'The SS Baydream', dur: 10 },
  linerDeck: { type: 'fly', area: 'deck', live: 'linerDeck', needs: ['OceanLiner', 'Carnival'], over: 'SS Baydream', head: 'The city over the bow', dur: 11 },
  ferry: { type: 'fly', area: 'ferry', live: 'ferry', needs: ['FerryFleet'], over: 'Puerto Fortuna', head: 'The morning ferry', dur: 11 },
  carnival: { type: 'fly', area: 'carnival', needs: ['Carnival'], over: 'Sunset Shore', head: 'Carnival over the water', eye: [318, 15, 580], to: [312, 14, 586], look: [268.5, 9, 635], dur: 10, tods: [20.2, 20.4] },
  plaza: { type: 'fly', area: 'plaza', live: 'lane', over: 'Neon Strip', head: 'Pixel Row after dark', eye: [190.4, 3.7, 144.5], to: [191.2, 2.9, 126], look: [191, 2.7, 98], dur: 10, fov: 58 },
  courts: { type: 'fly', area: 'courts', live: 'court', needs: ['BasketballCourts'], over: 'Sunset Shore', head: 'Night game by the sea', dur: 23 },
  carousel: { type: 'fly', area: 'carousel', needs: ['RingTossCarousel'], over: 'Neon Strip', head: 'The old carousel', eye: [313, 2.2, 337.6], to: [304, 2.7, 336.6], look: [302, 3.1, 352], dur: 10, fov: 56 },
  walkNeon: { type: 'walk', area: 'walk-neon', over: 'Neon Strip', head: 'Among the people', eye: [173, 0, 300], to: [173, 0, 250], shots: ['walk', 'walkfront'], dur: 13 },
  walkTown: { type: 'walk', area: 'walk-town', over: 'Crown Heights', head: 'Downtown on foot', eye: [9.2, 0, 66], to: [9.2, 0, 16], shots: ['walkfront', 'walk'], dur: 13 },
  ride: { type: 'train', area: 'ride', over: 'Bayline Monorail', head: 'Front row over Crown Heights', shots: ['cab', 'pass', 'cab'], dur: 15 },
  rideNight: { type: 'train', area: 'ride', over: 'Bayline Monorail', head: 'The last train to Neon Gate', shots: ['pass', 'cab'], dur: 15 },
  prop: { type: 'air', area: 'prop', craft: 'kestrel', over: 'Bay flight', head: 'A morning over the coast', eye: [-420, 105, 640], look: [400, 105, 640], speed: 46, bias: [0, 1], shots: ['side', 'front', 'low'], dur: 12 },
  jet: { type: 'air', area: 'jet', craft: 'arrow', over: 'Low pass', head: 'Along the coast', eye: [760, 62, 900], look: [-200, 62, 830], speed: 82, bias: [0, 1], shots: ['side', 'low', 'front'], dur: 10 },
  stormy: { type: 'fly', area: 'storm', over: 'Weather warning', head: 'Lightning over the towers', eye: [255, 62, 262], to: [160, 88, 200], look: [0, 105, -80], dur: 10 },
  dusk: { type: 'fly', area: 'dusk', over: 'Havoc Bay', head: 'The lights come on', eye: [250, 48, 600], to: [120, 88, 400], look: [0, 75, -60], dur: 17, tods: [18.7, 20.6] },
  dawn: { type: 'fly', area: 'dawn', over: 'Mount Havoc', head: 'After the storm, the sun', eye: [-760, 238, -985], to: [-700, 226, -930], look: [0, 40, -60], dur: 18, tods: [5.45, 7.2], clears: 'clear' },
} satisfies Record<string, Scene>;

const CHASE: Shot[] = ['front', 'cop', 'fly', 'side', 'heli', 'low'];
const RACE: Shot[] = ['front', 'side', 'low', 'fly', 'heli'];
const B: Scene = { type: 'built' };
const story = (district: string, over: string, head: string): Scene => ({ type: 'story', district, over, head, dur: 36, shots: CHASE });

export const ACTS: Act[] = [
  { name: 'golden', mood: 'cinematic', tod: 17, arc: 18.7, wx: 'clear', scenes: [
    F.bay as Scene, story('beach', 'Sunset Shore', 'Somebody else\'s car'), { type: 'chase', district: 'beach', over: 'Police chase', dur: 30, shots: CHASE }, B, F.wheel as Scene, F.liner as Scene,
    { type: 'stunt', ramp: /Pier End/, area: 'pier-jump', over: 'Stunt', head: 'Off the end of the pier', dur: 9 }, F.palm as Scene, F.patrol as Scene, F.linerDeck as Scene, F.rail as Scene, B,
    { type: 'race', over: 'Street race', dur: 24, shots: RACE }, F.bridge as Scene, B, F.dusk as Scene, F.carnival as Scene] },
  { name: 'neon', mood: 'chase', tod: 21.3, wx: 'clear', scenes: [
    F.neon as Scene, F.walkNeon as Scene, story('neon', 'Neon Strip', 'Gone by midnight'), { type: 'chase', heli: true, district: 'neon', over: 'Police chase', dur: 30, shots: ['cop', 'front', 'side', 'fly', 'heli'] }, B, F.strip as Scene,
    { type: 'heist', district: 'downtown', over: 'Bank job', head: 'The getaway van', dur: 30, shots: ['front', 'cop', 'heli', 'side', 'fly'] }, B, F.plaza as Scene, F.market as Scene, F.rideNight as Scene, F.towers as Scene,
    { type: 'fireworks' }, F.canyon as Scene, F.courts as Scene, B, F.carousel as Scene, F.docksNight as Scene] },
  { name: 'storm', mood: 'chase', tod: 4.9, arc: 5.4, wx: 'storm', scenes: [
    F.stormy as Scene, { type: 'chase', district: 'downtown', over: 'Chase in the storm', dur: 30, shots: ['side', 'cop', 'front', 'fly', 'heli'] }, B, F.dawn as Scene] },
  { name: 'day', mood: 'drive', tod: 9.4, wx: 'clear', scenes: [
    F.morning as Scene, F.beach as Scene, { type: 'skydive', over: 'Skydive', head: 'Out over the city', dur: 13 }, B, F.docks as Scene, F.ride as Scene, F.walkTown as Scene, F.match as Scene,
    { type: 'race', over: 'Street race', dur: 24, shots: ['side', 'front', 'low', 'heli', 'fly'] }, F.marina as Scene, { type: 'boat', rivals: true, over: 'Boat race', head: 'Off the line', dur: 15, shots: ['wave', 'wake', 'wave'] }, B, F.prop as Scene,
    { type: 'stunt', ramp: /Storm Drain/, area: 'drain-jump', over: 'Stunt', head: 'Over the storm drain', dur: 9 }, F.island as Scene, F.ferry as Scene, F.jet as Scene,
    { type: 'boat', over: 'Speedboat', head: 'Along the shore', dur: 16, shots: ['side', 'low', 'side', 'front'] }, B] },
];
