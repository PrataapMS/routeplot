// @ts-check
// The data model in one place: which entity types exist, their fields, and what a valid value looks like.
// Used for local edits, synced changes and backups alike, so a bad value from any source is dropped
// before it can reach the screens. Unknown types and fields (written by a newer version of the app) are
// kept as opaque, size-limited values so that an older phone never erases them when it compacts the log.
import { isISO, isTime } from './dates.js';

const text = (max) => (v) =>
  v == null
    ? ''
    : typeof v === 'string'
      ? v.slice(0, max)
      : typeof v === 'number' && Number.isFinite(v)
        ? String(v).slice(0, max)
        : undefined;
const date = (v) => (v == null || v === '' ? '' : isISO(v) ? v : undefined);
const time = (v) => (v == null || v === '' ? '' : isTime(v) ? v : undefined);
const token = (v) =>
  v == null || v === '' ? '' : typeof v === 'string' && /^[a-z][a-z0-9_-]{0,23}$/.test(v) ? v : undefined; // forward compatible enums (mode, status)
const zone = (v) =>
  v == null || v === '' ? '' : typeof v === 'string' && /^[A-Za-z0-9_+\-/]{1,64}$/.test(v) ? v : undefined;
const ref = (v) => (v == null || v === '' ? '' : typeof v === 'string' && ID.test(v) ? v : undefined);
const bool = (v) => (typeof v === 'boolean' ? v : undefined);
const order = (v) =>
  v == null || v === ''
    ? ''
    : typeof v === 'number' && Number.isFinite(v)
      ? v
      : typeof v === 'string' && /^-?\d{1,9}(\.\d{1,6})?$/.test(v)
        ? v
        : undefined;

export const ID = /^(?!__proto__$)[A-Za-z0-9_-]{1,64}$/;
const NAME = text(200),
  NOTES = text(4000),
  SHORT = text(80),
  GEO = text(400); // GEO: a recognised place, see places.js

export const SCHEMA = {
  trip: { name: NAME, startDate: date, endDate: date, notes: NOTES, deleted: bool },
  stay: {
    tripId: ref,
    place: NAME,
    startDate: date,
    endDate: date,
    address: text(500),
    geo: GEO,
    status: token,
    notes: NOTES,
    deleted: bool,
  },
  act: {
    tripId: ref,
    title: NAME,
    date,
    time,
    endTime: time,
    place: NAME,
    geo: GEO,
    status: token,
    notes: NOTES,
    seq: order,
    deleted: bool,
  },
  leg: {
    tripId: ref,
    mode: token,
    from: NAME,
    to: NAME,
    fromGeo: GEO,
    toGeo: GEO,
    departDate: date,
    departTime: time,
    arriveDate: date,
    arriveTime: time,
    depTz: zone,
    arrTz: zone,
    carrier: text(120),
    number: SHORT,
    bookingRef: SHORT,
    seat: SHORT,
    status: token,
    notes: NOTES,
    seq: order,
    deleted: bool,
  },
};
export const TYPES = Object.fromEntries(Object.entries(SCHEMA).map(([k, f]) => [k, Object.keys(f)]));

const OPAQUE_TYPE = /^[a-z][a-z0-9]{0,15}$/;
const OPAQUE_FIELD = /^[a-z][A-Za-z0-9]{0,31}$/;
const opaque = (v) =>
  v === null || typeof v === 'boolean' || (typeof v === 'number' && Number.isFinite(v))
    ? v
    : typeof v === 'string' && v.length <= 2000
      ? v
      : undefined;

export const isType = (type) => typeof type === 'string' && (Object.hasOwn(SCHEMA, type) || OPAQUE_TYPE.test(type));

// Returns the value to store, or undefined if it must be dropped.
// strict: local edits may only use known types and fields; synced data may also carry unknown (newer) ones.
export function cleanField(type, key, value, { strict = false } = {}) {
  if (typeof key !== 'string') return undefined;
  const fields = Object.hasOwn(SCHEMA, type) ? SCHEMA[type] : null;
  if (fields && Object.hasOwn(fields, key)) return fields[key](value);
  if (strict || !OPAQUE_FIELD.test(key) || key in Object.prototype || key === 'id' || key === 'type') return undefined;
  return opaque(value);
}

// Hybrid logical clock stamps: 13-digit ms, 4-digit counter, device id. Fixed width, so they compare as strings.
export const STAMP = /^\d{13}-\d{4}-[0-9a-z]{1,16}$/;
export const stampMs = (t) => Number(t.slice(0, 13));
