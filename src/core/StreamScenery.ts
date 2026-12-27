/**
 * Anchored features that belong to the picture of the city (billboards, birds, parks, harbours ...), not to a game the player starts, and what the show drives, flies or is chased by. The stream's thinning
 * (StreamShowreelPolicy.ts, `?acts=N`) never leaves them out; rooms (`Room*`), material sets (`*Pbr`), shops and other lasting places are kept by name. An unknown name counts as an activity.
 */
const NAMES = `
Planes Boats PlayerHeli PoliceHeli Roadblocks SkyDiveTower NorthRow AirShow AirTraffic AirfieldLights AirshipHangar ArcadeFrontDefence BalloonBombDrop BalloonRides Balloons BananaPeelGrandPrix BasketballCourts BayFog
BayWaterRippleSleepDiet Birds Blimp BounceYard BubbleTrouble BumperCarArena BuskerBlock CableCars CarWashShootout CaravanPark Carnival CasinoBoat Circus
CityChallenge ClockTower CloudBar CloudCity CloudPicnic CloudWhale ConcertArena ConstructionSite Corvids CrabCup CruiseDay CrystalCaves DiscoBarge DockYard
DogPark Doppelganger DragonKite DriveIn DrivingRange DrivingSchool DroneShow DuckFlotilla Eclipse Fireworks FishMarketAuction FishingTournament FleaMarket
FloatingMarket FlowerMarket FoodAlley FoodChampionship FootballPitch FortLife Funicular GalleonDeck GhostShip GhostShipHaul GhostTour GiantChess
GraffitiCrewTurf GraffitiFest GrainSiloLoot GrandCanalRowers HarbourModels HauntedFairground Heatwave Heliport HeroGlass HeroPeds HeroStreet HoloGates
Houseboats InflatableCourse JellyfishBloom JellyfishJam KartCircuit KelpGateSmuggle KiteFestival LanternNight Lido LighthouseFogSignal LighthouseKeeper
Lightning LiveBillboards LivingBillboard LowTide MagnetCraneSnatch MagnetFishing ManholeMafia Marathon Meteors MiniGolfLeague ModelProps MoonGarden
MoonJellyDrift MoonPool MotoCompound MuralFestival MushroomCave MushroomCaveChef NeonManta NightFerryCatShelter NightMarket NightPhoto NightSwim OceanLiner
OtterColony PaperPlanePostal PaperPlanes Parade Parasailing Parrots ParticleEmitterSleepDiet ParticleFarDiet PayphoneDeadDrop PbrCity PenguinPostOffice Penguins
PetParade PettingZoo PhantomTaxi PhotoHunt PianoCarryUpstairs PianoDuet ProduceTerminal PuppyPatrol QuayCrane RainGardens Regatta Roadworks RollingStage
RoofFarm RooftopAntenna RooftopDominoCascade SandYachts Sandcastle ScrapYard SeaLife SeaMonster SeabedSalvage SeagullCourierUnion SeagullGoldRush
SeagullWhisperer Seals Seasons Sewer SewerClearer SharkCage Shipyard SignalTower SkatePark SkyBazaar SkyGarden SkyKites SkyLanternParade SkyPost SkylineFarDiet
SkylineSkyhook Skywriter SolarFarm SquidEncounter StreetFair StreetLife StreetOrchestra StreetPiano StreetPianoBusker Submersible Suburbia Subway TennisClub
TideClock TidePoolLab TideStranger TidepoolTreasureTides TimeCapsuleDig TimeSlip TrainCargoHop TreehouseVillage Turtles Ufo UndercityMarket UnderwaterMailRoom
UnderwaterPost Velodrome VillageFair VolcanoEmberRoast Volleyball WakeboardSchool WaterBalloons WaterFxConsolidated WaterFxDiet2 WeatherLife WindowLife
WishingFountain Witnesses WreckingBall Zoo`;
const SET = new Set(NAMES.trim().split(/\s+/));
export const isScenery = (name: string): boolean => SET.has(name) || /^Room|(?:Pbr|Shop|Garage|Bank|Station|Casino|Museum|Market|Hospital|Airport|Stadium|Clinic|Safehouse|Harbou?r)$/.test(name);

/** finished backlog items (docs/BACKLOG.md) as [id, bold title, rest of the line] */
function* finished(log: string): Generator<[string, string, string]> { for (const m of log.matchAll(/^- \[x\][^\n]*?\b(S\d+)\b([^*\n]*(?:\*\*([^*]*)\*\*)?[^\n]*)/gm)) yield [m[1], m[3] ?? '', m[2]]; }
const filesIn = (s: string) => [...s.slice(0, 400).matchAll(/src\/(?:systems|world)\/(\w+)\.ts/g)].map((m) => m[1]);
/** rebuilt and new places, newest first: [look] / [wild] / new-file items from S2662 on, not the small repairs */
export function rebuiltIn(log: string): Set<string> {
  const out = new Set<string>(); for (const [id, , rest] of finished(log)) if (+id.slice(1) >= 2662 && /\[look\]|\[wild\]|new file/.test(rest)) for (const f of filesIn(rest)) out.add(f);
  return new Set([...out].reverse());
}
/** a rebuilt place is shown although a few metres of it are in a lane; from this many metres on it waits for its repair like the others */
export const REBUILT_MAX_M = 20;
/** docs/in-lane.json: metres of driving lane that each feature's props block, measured with tools/qa/examples/lane-props.mjs (how: tools/in-lane.mjs) */
export interface InLane { at: string; doneThen: string[]; features: Record<string, { m: number }> }
/** features with `min` (4) m or more in a lane, without those named by a lane / road item that was finished after the measurement */
export function laneBlocked(d: InLane, log: string, min = 4): Set<string> {
  const out = new Set(Object.keys(d.features).filter((n) => d.features[n].m >= min)), then = new Set(d.doneThen);
  for (const [id, title, rest] of finished(log)) if (!then.has(id) && /\b(lanes?|roads?|crossings?)\b/i.test(title)) for (const f of [...filesIn(rest), ...(title.match(/\b[A-Z]\w+/g) ?? [])]) out.delete(f); // the title too: the model often rewrites the text behind it
  return out;
}
