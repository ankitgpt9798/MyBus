// Static catalogue used by the seed script.

export const CITY_POINTS: Record<string, string[]> = {
  Mumbai: ['Dadar East', 'Sion Circle', 'Vashi Plaza', 'Borivali West'],
  Pune: ['Swargate', 'Shivajinagar', 'Wakad Bridge', 'Hadapsar'],
  Delhi: ['Kashmere Gate ISBT', 'Anand Vihar ISBT', 'Dhaula Kuan'],
  Jaipur: ['Sindhi Camp', 'Narayan Singh Circle', 'Durgapura'],
  Agra: ['Idgah Bus Stand', 'Bijlighar', 'Sikandra'],
  Bengaluru: ['Majestic', 'Madiwala', 'Hebbal', 'Electronic City'],
  Chennai: ['Koyambedu CMBT', 'Guindy', 'Tambaram'],
  Hyderabad: ['Ameerpet', 'Kukatpally', 'Mehdipatnam', 'LB Nagar'],
  Ahmedabad: ['Paldi', 'Geeta Mandir', 'Iskcon Cross Road'],
  Goa: ['Panaji Kadamba Stand', 'Mapusa', 'Margao'],
};

// [cityA, cityB, distanceKm, durationMinutes, via stops from A to B]
// All 45 undirected pairs among the 10 cities (= 90 directed routes), so every From -> To search has buses.
export const ROUTE_PAIRS: [string, string, number, number, string[]][] = [
  // Original 13 corridors
  ['Mumbai', 'Pune', 150, 210, ['Lonavala']],
  ['Mumbai', 'Goa', 590, 660, ['Chiplun', 'Kankavli']],
  ['Mumbai', 'Ahmedabad', 530, 540, ['Vapi', 'Surat', 'Vadodara']],
  ['Pune', 'Goa', 450, 540, ['Satara', 'Kolhapur', 'Belagavi']],
  ['Pune', 'Hyderabad', 560, 600, ['Solapur', 'Zaheerabad']],
  ['Bengaluru', 'Chennai', 350, 390, ['Hosur', 'Vellore']],
  ['Bengaluru', 'Hyderabad', 570, 600, ['Anantapur', 'Kurnool']],
  ['Bengaluru', 'Goa', 560, 660, ['Tumakuru', 'Hubballi']],
  ['Chennai', 'Hyderabad', 630, 660, ['Nellore', 'Ongole']],
  ['Delhi', 'Jaipur', 280, 330, ['Gurugram', 'Behror']],
  ['Delhi', 'Agra', 230, 240, ['Noida', 'Mathura']],
  ['Jaipur', 'Agra', 240, 270, ['Dausa', 'Bharatpur']],
  ['Jaipur', 'Ahmedabad', 670, 720, ['Ajmer', 'Udaipur']],
  // Additional Mumbai corridors
  ['Mumbai', 'Bengaluru', 980, 960, ['Kolhapur', 'Hubballi', 'Davangere']],
  ['Mumbai', 'Hyderabad', 710, 780, ['Lonavala', 'Solapur', 'Zaheerabad']],
  ['Mumbai', 'Chennai', 1330, 1320, ['Kolhapur', 'Hubballi', 'Hosur']],
  ['Mumbai', 'Delhi', 1410, 1380, ['Surat', 'Vadodara', 'Udaipur', 'Ajmer']],
  ['Mumbai', 'Jaipur', 1150, 1140, ['Surat', 'Vadodara', 'Udaipur', 'Ajmer']],
  ['Mumbai', 'Agra', 1210, 1200, ['Nashik', 'Indore', 'Gwalior']],
  // Additional Pune corridors
  ['Pune', 'Bengaluru', 840, 840, ['Satara', 'Kolhapur', 'Hubballi', 'Davangere']],
  ['Pune', 'Chennai', 1190, 1170, ['Solapur', 'Kurnool', 'Tirupati']],
  ['Pune', 'Ahmedabad', 660, 690, ['Lonavala', 'Vapi', 'Surat', 'Vadodara']],
  ['Pune', 'Delhi', 1450, 1440, ['Nashik', 'Indore', 'Gwalior']],
  ['Pune', 'Jaipur', 1180, 1170, ['Nashik', 'Indore', 'Kota']],
  ['Pune', 'Agra', 1220, 1200, ['Nashik', 'Indore', 'Gwalior']],
  // Additional Delhi corridors
  ['Delhi', 'Ahmedabad', 950, 960, ['Gurugram', 'Ajmer', 'Udaipur']],
  ['Delhi', 'Goa', 1880, 1860, ['Udaipur', 'Vadodara', 'Surat', 'Kolhapur']],
  ['Delhi', 'Hyderabad', 1560, 1560, ['Gwalior', 'Bhopal', 'Nagpur']],
  ['Delhi', 'Bengaluru', 2150, 2100, ['Gwalior', 'Nagpur', 'Kurnool']],
  ['Delhi', 'Chennai', 2180, 2160, ['Gwalior', 'Nagpur', 'Ongole']],
  // Additional Jaipur corridors
  ['Jaipur', 'Goa', 1620, 1620, ['Udaipur', 'Vadodara', 'Surat', 'Chiplun']],
  ['Jaipur', 'Hyderabad', 1430, 1440, ['Kota', 'Bhopal', 'Nagpur']],
  ['Jaipur', 'Bengaluru', 1980, 1980, ['Udaipur', 'Surat', 'Kolhapur', 'Hubballi']],
  ['Jaipur', 'Chennai', 2060, 2040, ['Kota', 'Nagpur', 'Ongole']],
  // Additional Agra corridors
  ['Agra', 'Ahmedabad', 870, 870, ['Bharatpur', 'Ajmer', 'Udaipur']],
  ['Agra', 'Goa', 1710, 1710, ['Gwalior', 'Indore', 'Nashik', 'Kolhapur']],
  ['Agra', 'Hyderabad', 1350, 1350, ['Gwalior', 'Bhopal', 'Nagpur']],
  ['Agra', 'Bengaluru', 1920, 1920, ['Gwalior', 'Nagpur', 'Kurnool']],
  ['Agra', 'Chennai', 1960, 1950, ['Gwalior', 'Nagpur', 'Ongole']],
  // Additional Ahmedabad corridors
  ['Ahmedabad', 'Goa', 1100, 1110, ['Vadodara', 'Surat', 'Chiplun', 'Kankavli']],
  ['Ahmedabad', 'Hyderabad', 1220, 1200, ['Vadodara', 'Surat', 'Nashik', 'Solapur']],
  ['Ahmedabad', 'Bengaluru', 1490, 1470, ['Vadodara', 'Surat', 'Kolhapur', 'Hubballi']],
  ['Ahmedabad', 'Chennai', 1830, 1800, ['Vadodara', 'Nashik', 'Solapur', 'Tirupati']],
  // Additional Goa corridors
  ['Goa', 'Hyderabad', 660, 720, ['Belagavi', 'Solapur', 'Zaheerabad']],
  ['Goa', 'Chennai', 910, 930, ['Hubballi', 'Tumakuru', 'Vellore']],
];

export const CITY_CODES: Record<string, string> = {
  Mumbai: 'MUM',
  Pune: 'PNQ',
  Delhi: 'DEL',
  Jaipur: 'JAI',
  Agra: 'AGR',
  Bengaluru: 'BLR',
  Chennai: 'MAA',
  Hyderabad: 'HYD',
  Ahmedabad: 'AMD',
  Goa: 'GOI',
};

export const OPERATORS = [
  { name: 'SwiftWays Travels', phone: '+91 22 4000 1001', email: 'care@swiftways.example' },
  { name: 'Konkan Rider', phone: '+91 20 4000 2002', email: 'help@konkanrider.example' },
  { name: 'Royal Desert Lines', phone: '+91 141 400 3003', email: 'support@royaldesert.example' },
  { name: 'Deccan Star Travels', phone: '+91 40 4000 4004', email: 'care@deccanstar.example' },
  { name: 'Coastal Comfort', phone: '+91 44 4000 5005', email: 'hello@coastalcomfort.example' },
  { name: 'MetroLiner Express', phone: '+91 80 4000 6006', email: 'support@metroliner.example' },
];

export const BUS_MODELS = [
  { name: 'Volvo 9600 Multi-Axle A/C Sleeper (2+1)', type: 'sleeper', ac: true, amenities: ['wifi', 'charging', 'water', 'blanket', 'reading_light', 'cctv', 'gps'] },
  { name: 'Scania Metrolink A/C Seater (2+2)', type: 'seater', ac: true, amenities: ['charging', 'water', 'tv', 'cctv', 'gps'] },
  { name: 'BharatBenz A/C Sleeper (2+1)', type: 'sleeper', ac: true, amenities: ['charging', 'water', 'blanket', 'reading_light', 'gps'] },
  { name: 'Ashok Leyland Non A/C Seater (2+2)', type: 'seater', ac: false, amenities: ['water', 'gps'] },
  { name: 'Eicher Skyline Non A/C Sleeper (2+1)', type: 'sleeper', ac: false, amenities: ['charging', 'reading_light'] },
  { name: 'Volvo 9400 B11R A/C Seater (2+2)', type: 'seater', ac: true, amenities: ['wifi', 'charging', 'water', 'snacks', 'tv', 'cctv'] },
] as const;

// Rate per km by bus category.
export const FARE_PER_KM = { seater: { ac: 1.4, nonac: 1.0 }, sleeper: { ac: 2.0, nonac: 1.5 } } as const;

export interface DailyDeparture {
  time: [number, number];
  type: 'seater' | 'sleeper';
  ac: boolean;
  /** Operator rotation slot (0..5) balanced so every operator covers both seater/sleeper and AC/non-AC each day. */
  opSlot: number;
}

// 32 daily departures (IST hour, minute): 8 per departure-time filter slot
// (night 0-6, morning 6-12, afternoon 12-18, evening 18-24), spaced 45 min apart so ±10 min jitter
// never crosses a slot/day boundary or collides with an adjacent slot. Every slot has 2 buses of
// each category (AC sleeper, AC seater, Non-AC sleeper, Non-AC seater) and every operator covers all
// 4 categories and all 4 time slots daily (5-6 trips per operator).
export const DAILY_DEPARTURES: readonly DailyDeparture[] = [
  // Night (00:00–05:59)
  { time: [0, 30], type: 'sleeper', ac: true, opSlot: 0 },
  { time: [1, 15], type: 'sleeper', ac: true, opSlot: 4 },
  { time: [2, 0], type: 'seater', ac: true, opSlot: 1 },
  { time: [2, 45], type: 'seater', ac: true, opSlot: 5 },
  { time: [3, 30], type: 'sleeper', ac: false, opSlot: 2 },
  { time: [4, 15], type: 'sleeper', ac: false, opSlot: 5 },
  { time: [5, 0], type: 'seater', ac: false, opSlot: 3 },
  { time: [5, 45], type: 'seater', ac: false, opSlot: 4 },
  // Morning (06:00–11:59)
  { time: [6, 30], type: 'seater', ac: true, opSlot: 4 },
  { time: [7, 15], type: 'sleeper', ac: true, opSlot: 2 },
  { time: [8, 0], type: 'sleeper', ac: true, opSlot: 5 },
  { time: [8, 45], type: 'seater', ac: true, opSlot: 3 },
  { time: [9, 30], type: 'seater', ac: false, opSlot: 0 },
  { time: [10, 15], type: 'sleeper', ac: false, opSlot: 0 },
  { time: [11, 0], type: 'sleeper', ac: false, opSlot: 1 },
  { time: [11, 45], type: 'seater', ac: false, opSlot: 1 },
  // Afternoon (12:00–17:59)
  { time: [12, 30], type: 'seater', ac: true, opSlot: 2 },
  { time: [13, 15], type: 'sleeper', ac: true, opSlot: 1 },
  { time: [14, 0], type: 'sleeper', ac: false, opSlot: 4 },
  { time: [14, 45], type: 'seater', ac: true, opSlot: 4 },
  { time: [15, 30], type: 'seater', ac: false, opSlot: 5 },
  { time: [16, 15], type: 'sleeper', ac: false, opSlot: 0 },
  { time: [17, 0], type: 'sleeper', ac: true, opSlot: 3 },
  { time: [17, 45], type: 'seater', ac: false, opSlot: 5 },
  // Evening (18:00–23:59)
  { time: [18, 30], type: 'seater', ac: true, opSlot: 0 },
  { time: [19, 15], type: 'sleeper', ac: true, opSlot: 3 },
  { time: [20, 0], type: 'sleeper', ac: true, opSlot: 1 },
  { time: [20, 45], type: 'seater', ac: true, opSlot: 2 },
  { time: [21, 30], type: 'seater', ac: false, opSlot: 2 },
  { time: [22, 15], type: 'sleeper', ac: false, opSlot: 5 },
  { time: [23, 0], type: 'sleeper', ac: false, opSlot: 3 },
  { time: [23, 45], type: 'seater', ac: false, opSlot: 4 },
];

export const SHORT_DEPARTURES: [number, number][] = DAILY_DEPARTURES.map((d) => d.time);
export const LONG_DEPARTURES: [number, number][] = DAILY_DEPARTURES.map((d) => d.time);
