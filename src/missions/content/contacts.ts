import type { Contact, ContactKey } from '../types';

/** The four original mission contacts. */
export const CONTACTS: Record<ContactKey, Contact> = {
  vex: { key: 'vex', name: 'VEX', full: 'Vexanne "Vex" Moreau', color: '#ff3df0', role: 'Street-race fixer · Neon Strip', avatar: 'V' },
  brisk: { key: 'brisk', name: 'UNCLE BRISK', full: 'Bristow "Uncle" Brisk', color: '#ffae2e', role: 'Dockside smuggler · Rust Docks', avatar: 'B' },
  doc: { key: 'doc', name: 'DOC HOLLOWAY', full: 'Dr. June Holloway', color: '#5dff8f', role: 'Off-books clinic · Palm Flats', avatar: 'D' },
  lux: { key: 'lux', name: 'MADAME LUX', full: 'Lucienne Ashgrove', color: '#4dd8ff', role: 'High-society fence · Crown Heights', avatar: 'L' },
  hollis: { key: 'hollis', name: 'HOLLIS', full: 'Hollis "Gravel" Pike', color: '#d9a25a', role: 'Farmer, bootlegger & road racer · Harrow Fields', avatar: 'H' },
  marisol: { key: 'marisol', name: 'MARISOL', full: 'Marisol Vane', color: '#ff7a9c', role: 'Resort fixer · Hotel Fortuna, Isla Fortuna', avatar: 'M' },
  ace: { key: 'ace', name: 'ACE', full: 'Ozias "Ace" Varga', color: '#ffe066', role: 'Pilot & smuggler · Havoc Bay International', avatar: 'A' },
  corva: { key: 'corva', name: 'MAMA CORVA', full: 'Mama Corva', color: '#c86bff', role: 'Loan shark · Rust Docks laundromats', avatar: 'C' },
  wren: { key: 'wren', name: 'SILAS WREN', full: 'Silas Wren', color: '#9fd3c7', role: 'Developer · Crown Heights', avatar: 'W' },
};

/** Idle barks the phone's Messages app can show between jobs. */
export const IDLE_TEXTS: Record<ContactKey, string[]> = {
  vex: ['Bored? The Strip is never bored.', 'If it has wheels and a pulse, I want it.', 'Speed limits are suggestions, babe.'],
  brisk: ['Tide waits for no one, kid.', 'Keep your nose clean and your trunk empty.', 'The docks remember who shows up.'],
  doc: ['Hydrate. Then commit crimes.', 'I bill by the bullet.', 'Seatbelts save lives. Mostly yours.'],
  hollis: ['City folk drive like the road owes them money.', 'Corn grows, stills bubble, sheriffs nap. Good country.', 'Mount Havoc Road has eighty bends and I named every one.'],
  marisol: ['The spa is fully booked. So is the morgue. We are a full-service resort.', 'Every guest leaves Isla Fortuna happy. Or leaves.', 'Room service, darling. Discreet, deadly, and with a mint on the pillow.'],
  ace: ['Altitude is just money you haven\'t spent yet.', 'If the wings fall off, keep the receipt.', 'Clear skies, dirty cargo. My favourite forecast.'],
  lux: ['Darling, ambition is the only accessory that matters.', 'Every vault is just a door with an ego.', 'I collect two things: art and favours.'],
  corva: ['The docks remember who pays, and who does not.', 'Salt keeps fish. Smoke keeps secrets. I keep both.', 'No interest, no mercy. There is a third option: run errands.'],
  wren: ['Every tower I build is a debt somebody else will owe.', 'The bay is flat land waiting for a better story.', 'I do not chase people. I rezone them.'],
};

/** First-contact phone messages, sent once when a contact's first job / challenge unlocks (Progress.met). */
export const INTROS: Partial<Record<ContactKey, string[]>> = {
  marisol: [
    'Good evening, this is Marisol Vane, guest relations at Hotel Fortuna. Your reservation is... pending.',
    'Isla Fortuna is just across the bridge. We have races, waves, a fort with a view and a radar station that sees far too much.',
    'Do come by. Valet parking is complimentary. Witnesses are not.',
  ],
  ace: ["Name's Ace. Vex says you deliver. I fly things that don't show up on radar. Come see me on the airport apron."],
  hollis: [
    "Hollis Pike, out past the Ring at Harrow Fields. Heard you can drive.",
    "Got a hill climb up Mount Havoc, a downhill if you're brave, and a Ring Rush for the speed freaks. Markers are on your map.",
    "When you want real work, find me at the Starlite Diner. Bring an engine you don't love.",
  ],
};
