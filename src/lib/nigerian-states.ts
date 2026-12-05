export const NIGERIAN_STATES = [
  'Abia',
  'Adamawa',
  'Akwa Ibom',
  'Anambra',
  'Bauchi',
  'Bayelsa',
  'Benue',
  'Borno',
  'Cross River',
  'Delta',
  'Ebonyi',
  'Edo',
  'Ekiti',
  'Enugu',
  'FCT (Abuja)',
  'Gombe',
  'Imo',
  'Jigawa',
  'Kaduna',
  'Kano',
  'Katsina',
  'Kebbi',
  'Kogi',
  'Kwara',
  'Lagos',
  'Nasarawa',
  'Niger',
  'Ogun',
  'Ondo',
  'Osun',
  'Oyo',
  'Plateau',
  'Rivers',
  'Sokoto',
  'Taraba',
  'Yobe',
  'Zamfara',
] as const;

export type NigerianState = (typeof NIGERIAN_STATES)[number];

export const STATE_REGIONS = {
  lagos: ['Lagos'],
  southWest: ['Ogun', 'Oyo', 'Osun', 'Ondo', 'Ekiti'],
  northCentral: ['FCT (Abuja)', 'Kwara', 'Kogi', 'Niger', 'Nasarawa', 'Benue', 'Plateau'],
  southSouth: ['Rivers', 'Delta', 'Edo', 'Akwa Ibom', 'Cross River', 'Bayelsa'],
  southEast: ['Enugu', 'Anambra', 'Abia', 'Imo', 'Ebonyi'],
  northWest: ['Kano', 'Kaduna', 'Katsina', 'Sokoto', 'Kebbi', 'Jigawa', 'Zamfara'],
  northEast: ['Borno', 'Adamawa', 'Bauchi', 'Gombe', 'Taraba', 'Yobe'],
} as const;

export const NIGERIAN_BANKS = [
  { code: '058', name: 'Guaranty Trust Bank (GTBank)' },
  { code: '044', name: 'Access Bank' },
  { code: '057', name: 'Zenith Bank' },
  { code: '033', name: 'United Bank for Africa (UBA)' },
  { code: '011', name: 'First Bank of Nigeria' },
  { code: '070', name: 'Fidelity Bank' },
  { code: '221', name: 'Stanbic IBTC Bank' },
  { code: '214', name: 'First City Monument Bank (FCMB)' },
  { code: '232', name: 'Sterling Bank' },
  { code: '035', name: 'Wema Bank' },
  { code: '101', name: 'Providus Bank' },
  { code: '50211', name: 'Kuda Microfinance Bank' },
  { code: '50515', name: 'Moniepoint MFB' },
  { code: '999992', name: 'OPay' },
] as const;

export const NIGERIAN_COURIERS = [
  'GIG Logistics',
  'DHL Nigeria',
  'Kwik Delivery',
  'Fez Delivery',
  'Sendbox',
  'Red Star Express',
  'Topship',
  'Gokada Dispatch',
] as const;

export const NG_PHONE_REGEX = /^\+234[0-9]{10}$/;

/**
 * Normalizes Nigerian phone inputs like "0803 123 4567" or "2348031234567" into "+2348031234567".
 */
export function normalizeNigerianPhone(input: string): string {
  const cleaned = input.replace(/[\s\-().]/g, '');
  if (/^\+234[0-9]{10}$/.test(cleaned)) return cleaned;
  if (/^234[0-9]{10}$/.test(cleaned)) return `+${cleaned}`;
  if (/^0[789][01][0-9]{8}$/.test(cleaned)) return `+234${cleaned.slice(1)}`;
  if (/^[789][01][0-9]{8}$/.test(cleaned)) return `+234${cleaned}`;
  return cleaned;
}

export function isValidNigerianPhone(input: string): boolean {
  return NG_PHONE_REGEX.test(normalizeNigerianPhone(input));
}
