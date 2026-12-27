# Asset Credits

All assets live in `public/assets/`; see `public/assets/manifest.json` for per-file entries.

## Kenney (https://kenney.nl) — CC0 1.0 (public domain, no attribution required)
| Pack | URL |
|---|---|
| Car Kit 3.1 | https://kenney.nl/assets/car-kit |
| Watercraft Kit | https://kenney.nl/assets/watercraft-kit |
| City Kit Commercial | https://kenney.nl/assets/city-kit-commercial |
| City Kit Suburban | https://kenney.nl/assets/city-kit-suburban |
| City Kit Roads | https://kenney.nl/assets/city-kit-roads |
| City Kit Industrial | https://kenney.nl/assets/city-kit-industrial |
| Mini Characters | https://kenney.nl/assets/mini-characters |
| Blaster Kit | https://kenney.nl/assets/blaster-kit |
| Particle Pack | https://kenney.nl/assets/particle-pack |
| Impact Sounds | https://kenney.nl/assets/impact-sounds |
| Sci-fi Sounds | https://kenney.nl/assets/sci-fi-sounds |
| UI Audio | https://kenney.nl/assets/ui-audio |
| Digital Audio | https://kenney.nl/assets/digital-audio |
| Interface Sounds | https://kenney.nl/assets/interface-sounds |
| Music Jingles | https://kenney.nl/assets/music-jingles |

## Quaternius (https://quaternius.com) — CC0 1.0
| Pack | URL | Files |
|---|---|---|
| Universal Base Characters (Standard) | https://quaternius.itch.io/universal-base-characters | `characters/quaternius-ubc/{man,woman}.glb` (rebuilt: clothing zones, hats, jacket, hair layers; `tools/build_characters.py`) |
| Universal Animation Library (Standard) | https://opengameart.org/content/universal-animation-library | `characters/quaternius-ual/ual_ue.glb` (animation-only; `tools/ual_anims.py`) |
Pedestrians and the player use these. Evaluated and rejected: Quaternius *Ultimate Animated Character Pack* (CC0, chibi proportions like the Kenney minis).

## Kenney GLB models used by ModelProps (`public/assets/models/kenney/`) — CC0 1.0, Kenney (https://kenney.nl)
- Car Kit: `cars/sedan.glb`, `cars/sedan-sports.glb`, `cars/suv.glb`, `cars/taxi.glb`, `cars/race.glb`, `cars/hatchback-sports.glb` — https://kenney.nl/assets/car-kit
- Nature Kit: `trees/tree_default.glb`, `trees/tree_oak.glb`, `trees/tree_palmTall.glb` — https://kenney.nl/assets/nature-kit
- Furniture Kit: `props/bench.glb`, `props/benchCushion.glb` — https://kenney.nl/assets/furniture-kit
- Watercraft Kit (`public/assets/models/harbour/`): `boat-fishing-small.glb`, `boat-tug-a.glb`, `buoy.glb` — Kenney, https://kenney.nl/assets/watercraft-kit, CC0 1.0

## Poly Haven (https://polyhaven.com) — CC0 1.0
HDRIs (1k, `public/assets/hdri/`, used by HdriSkies): syferfontein_1d_clear_puresky, kiara_8_sunset, dikhololo_night, approaching_storm — https://polyhaven.com/a/<asset_id> (CC0 1.0, Poly Haven).
HDRIs (2k): kloofendal_48d_partly_cloudy_puresky, syferfontein_1d_clear_puresky, kiara_8_sunset, venice_sunset, modern_buildings_night, rooftop_night, shanghai_bund, dikhololo_night.
Textures (1k jpg): asphalt_02, road_damaged_clean, concrete_pavement, pavement_03, red_brick_03, brick_wall_02, plastered_wall_02, white_plaster_02, leafy_grass, coast_sand_01, concrete_floor_02, corrugated_iron (diff/nor_gl/rough/arm; Poly Haven, CC0, https://polyhaven.com/a/corrugated_iron).
Each: https://polyhaven.com/a/<asset_id>
Low tide textures (`public/assets/textures/tide/`, used by LowTide): damp_beach_sand, large_sandstone_blocks_01 (diff/nor_gl/rough 1k jpg; Poly Haven, CC0, https://polyhaven.com/a/damp_beach_sand and https://polyhaven.com/a/large_sandstone_blocks_01).
Cloud HDRI (`public/assets/hdri/clouds/`, probed by CloudDeck): kloofendal_48d_partly_cloudy_puresky_1k.hdr (1k hdr; Poly Haven, CC0, https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky).

## three.js example models — https://github.com/mrdoob/three.js/tree/dev/examples/models/gltf
- RobotExpressive.glb — CC0 (Tomás Laulhé, modified by Don McCurdy).
- Soldier.glb, Xbot.glb — Mixamo-derived characters/animations (Adobe Mixamo terms: free to use in projects, not CC0; do not redistribute as standalone asset packs). Replace before commercial release if in doubt.

## OpenGameArt.org (https://opengameart.org) — CC0 unless noted
Under `audio/oga/`. Page: https://opengameart.org/content/<slug>
- engine/engine_loop_*: racing-car-engine-sound-loops
- engine/motor_loops/*, vehicle/handbrake, sfx/crush, sfx/dull_explosion, sfx/bangs, weapons/gunshot_small: some-sounds-0 / various-sound-effects-0
- vehicle/car_pack/*: car-sound-effects-pack-low-quality
- vehicle/siren.mp3: sirens-and-alarm-noise
- vehicle/helicopter.mp3: helicopter-sounds
- vehicle/door_*.wav: cardoorsfx
- weapons/pistol, magnum, black_powder: gunshots
- weapons/shotty.wav, weapons/cz.wav: gunshot-sounds — **CC-BY 3.0, Copyright (c) 2009 Vincent Sevedge** (attribution required; included creativecommons.txt says CC-BY 3.0)
- weapons/explosion.wav: explosion-0; weapons/explosion_synth.flac: synthesized-explosion
- sfx/glass_breaking: glass-break; sfx/coin_pickup.ogg: coin-sounds
- sfx/supertuxkart_sfx_compilation.mp3: supertuxkart-sound-effects
- impacts/*: 75-cc0-breaking-falling-hit-sfx
- ambience/traffic_road.ogg: high-traffic-road-sounds
- music/: lofi-hip-hop, midnight-drive (synthwave), funked-up, bossa-nova (8bit), reggae
- music/rock_fight_for_better_future.mp3: fight-for-better-future-rockmetal (nene, CC0); music/house_funky.mp3: funky-house (Of Far Different Nature, CC0); music/hiphop_jam.ogg: funky-hip-hop-lofi-jam (CC0); music/jazz_chromatic.mp3: jazz-chromatic (Pro Sensory, CC0)

## Generated in-project
- audio/generated/tire_screech.wav — synthesized with numpy (own work, CC0).

## Realistic-proportion vehicles (public/assets/vehicles/) — CC0
- rgsdev-low-poly-vehicles/: "Free Low Poly Vehicles Pack" by Rgsdev (Raphael Goncalves), CC0 — https://opengameart.org/content/free-low-poly-vehicles-pack (sedan, sports, muscle, suv, van, hatchback, roadster, pickup, truck, taxi, police, ambulance, firetruck, bus). Converted with tools/convert_vehicle.py.
- quaternius-realistic-cars/: "Realistic Car Pack" (Nov 2018) by Quaternius, CC0 — https://quaternius.com/packs/cars.html (gt=SportsCar, coupe=SportsCar2, suv2=SUV). Converted with tools/convert_vehicle.py.

Harbour quay textures (public/assets/textures/harbour/, used by HarbourWaterPbr): cobblestone_02 (diff/nor_gl/rough 1k jpg; Poly Haven, CC0, https://polyhaven.com/a/cobblestone_02).

- HeroTraffic (S151): reuses the already-credited Kenney Car Kit GLBs (sedan, sedan-sports, suv, taxi, race, van, delivery) and the rgsdev bus GLB listed above - CC0, same sources.

Fortuna Bridge PBR textures (public/assets/textures/bridge/, used by BridgePbr): painted_metal_shutter and concrete_wall_001 (diff/nor_gl/rough 1k jpg; Poly Haven, CC0, https://polyhaven.com/a/painted_metal_shutter and https://polyhaven.com/a/concrete_wall_001).
Farm PBR textures (public/assets/textures/farms/, used by FarmPbr): wooden_planks (diff/nor_gl/rough 1k jpg; Poly Haven, CC0, https://polyhaven.com/a/wooden_planks). Reuses already-credited corrugated_iron, road_damaged_clean and leafy_grass.

## Radio music (public/assets/music/) - CC0 1.0
35 songs on the in-game radio stations, all CC0 1.0 from OpenGameArt.org: Holizna (Retro Wave, Lo-Fi and Chill, Happy Lo-Fi, Funk,
Chill Beats, Gamer Beats, Happy Pop Electronic, Relaxing Instrumentals, Title Screens collections, "Chills"), Zane Little Music,
Pro Sensory, congusbongus, omfgdude, Of Far Different Nature, nene, KarateStudios, TinyWorlds, Tarush Singhal, The Cynic Project (cynicmusic).
Per-file title, author and source page: `public/assets/music/LICENSES.md`. Station names, DJ lines and ads are original.

## Animals (public/assets/models/animals/*.bin) - CC0 1.0
Models by Quaternius, licence CC0 on the source pages (checked 2026-12-24); converted, smoothed, repainted and newly animated by tools/animals/bake.py (gaits and grazing are own work).
- "LowPoly Animated Farm Animal Pack" (https://opengameart.org/content/lowpoly-animated-farm-animal-pack): Cow, Horse, Llama, Pig, Sheep. goat is built from Sheep (horns, beard, slimmer body), deer and stag from Horse (antlers, ears, slimmer body).
- "Animated Animales Low Poly" (Animal Pack Vol. 2, https://opengameart.org/content/animated-animales-low-poly): Dog, Wolf, Cat. fox is built from Wolf.
- "5 Low poly animals" (https://opengameart.org/content/5-low-poly-animals): Chick; chicken is built from it (comb, wattle, tail).
