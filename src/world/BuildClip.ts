/**
 * What is built while the city goes up can be left out in some places (RoomCourts.ts: the open ground floors round the walk-in
 * buildings). The builders still draw all their random numbers, so nothing else in the city moves. `hidden` is only set inside the
 * constructor of City; DressKit, chunked() (Materials.ts), the alley decals and the street props ask it for every piece.
 */
export const clip: { hidden: ((x: number, y: number, z: number) => boolean) | null } = { hidden: null };
