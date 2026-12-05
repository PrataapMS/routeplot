import { addDays, isISO, isTime } from './dates.js';
// The ways people travel between places. Adding a mode = adding one entry here.
export const MODES = {
  flight: {
    label: 'Flight',
    icon: '✈️',
    carrier: 'Airline',
    number: 'Flight number',
    numberHint: 'e.g. 6E 512',
    fromHint: 'Departure airport or city',
    toHint: 'Arrival airport or city',
    hasSeat: true,
    hasRef: true,
    verb: 'Fly',
  },
  train: {
    label: 'Train',
    icon: '🚆',
    carrier: 'Operator',
    number: 'Train number',
    numberHint: 'e.g. 12864',
    fromHint: 'From station',
    toHint: 'To station',
    hasSeat: true,
    hasRef: true,
    verb: 'Train',
  },
  bus: {
    label: 'Bus',
    icon: '🚌',
    carrier: 'Bus company',
    number: 'Bus or route',
    numberHint: 'optional',
    fromHint: 'From stop or city',
    toHint: 'To stop or city',
    hasSeat: true,
    hasRef: true,
    verb: 'Bus',
  },
  car: {
    label: 'Car',
    icon: '🚗',
    carrier: 'Driver or rental',
    number: '',
    numberHint: '',
    fromHint: 'Starting place',
    toHint: 'Destination',
    hasSeat: false,
    hasRef: false,
    verb: 'Drive',
  },
  trek: {
    label: 'Trek',
    icon: '🥾',
    carrier: 'Guide or group',
    number: '',
    numberHint: '',
    fromHint: 'Starting point',
    toHint: 'Camp or destination',
    hasSeat: false,
    hasRef: false,
    verb: 'Trek',
  },
  other: {
    label: 'Other',
    icon: '⛴️',
    carrier: 'Operator',
    number: 'Reference',
    numberHint: 'optional',
    fromHint: 'From',
    toHint: 'To',
    hasSeat: false,
    hasRef: true,
    verb: 'Travel',
  },
};
export const MODE_KEYS = Object.keys(MODES);
export const STATUSES = { idea: 'Idea', planned: 'Planned', booked: 'Booked' };
export const modeOf = (k) => MODES[k] || MODES.other;

// a short human line for a leg: "Flight 6E 512 · Bengaluru to Goa"
export function legTitle(leg) {
  const m = modeOf(leg.mode);
  const num = leg.number ? ` ${leg.number}` : '';
  return `${m.label}${num}`;
}
export const legRoute = (leg) => [leg.from, leg.to].filter(Boolean).join(' to ') || 'Route not set';

// Best guess for the arrival date, so people rarely have to set it.
// Both times known: arriving at an earlier clock time means the next day.
// Only the departure time: trains, buses and ferries leaving from 6 pm are usually overnight.
// Flights, drives and treks are assumed to arrive the same day unless the times say otherwise.
export const OVERNIGHT_FROM = '18:00';
export function predictArriveDate({ mode, departDate, departTime, arriveTime } = {}) {
  if (!isISO(departDate)) return '';
  if (isTime(departTime) && isTime(arriveTime)) return arriveTime < departTime ? addDays(departDate, 1) : departDate;
  if (
    isTime(departTime) &&
    !isTime(arriveTime) &&
    ['train', 'bus', 'other'].includes(mode) &&
    departTime >= OVERNIGHT_FROM
  )
    return addDays(departDate, 1);
  return departDate;
}
