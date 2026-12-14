import { describe, it, expect } from 'vitest';
import { distanceMeters, matchLocation, nowInZone, previousDate, formatDistance, GeoLocation } from '../src/modules/geofence/geoMath.js';
import { evaluatePunch, readPunchInput, GEOFENCE_DEFAULTS, GeofenceSettings } from '../src/modules/geofence/geofenceService.js';

// Two sites in Mumbai, about 9 km apart
const OFFICE: GeoLocation = { id: 'loc-office', name: 'Andheri office', latitude: 19.1136, longitude: 72.8697, radiusM: 200 };
const DEPOT: GeoLocation = { id: 'loc-depot', name: 'Powai depot', latitude: 19.1176, longitude: 72.906, radiusM: 300 };

/** A point `metres` north of a location (1° latitude ≈ 111,195 m). */
const north = (loc: GeoLocation, metres: number) => ({ lat: loc.latitude + metres / 111195, lng: loc.longitude });

const ON: GeofenceSettings = { ...GEOFENCE_DEFAULTS, geofenceRequired: true };

describe('distanceMeters', () => {
  it('is zero for the same point', () => {
    expect(distanceMeters(19.1, 72.8, 19.1, 72.8)).toBe(0);
  });
  it('gives 111.195 km for one degree of longitude on the equator', () => {
    expect(Math.round(distanceMeters(0, 72, 0, 73))).toBe(111195);
  });
  it('measures short offsets accurately', () => {
    const p = north(OFFICE, 150);
    expect(Math.round(distanceMeters(OFFICE.latitude, OFFICE.longitude, p.lat, p.lng))).toBe(150);
  });
});

describe('matchLocation', () => {
  it('matches a point inside the radius', () => {
    const p = north(OFFICE, 120);
    const m = matchLocation(p.lat, p.lng, [OFFICE, DEPOT]);
    expect(m.location?.id).toBe('loc-office');
    expect(m.distanceM).toBe(120);
  });
  it('does not match a point just outside the radius but reports the nearest site', () => {
    const p = north(OFFICE, 230);
    const m = matchLocation(p.lat, p.lng, [OFFICE, DEPOT]);
    expect(m.location).toBeNull();
    expect(m.nearest?.id).toBe('loc-office');
    expect(m.nearestDistanceM).toBe(230);
  });
  it('picks the closest when radii overlap', () => {
    const big: GeoLocation = { ...DEPOT, id: 'big', latitude: OFFICE.latitude + 0.002, longitude: OFFICE.longitude, radiusM: 1000 };
    const m = matchLocation(OFFICE.latitude, OFFICE.longitude, [big, OFFICE]);
    expect(m.location?.id).toBe('loc-office');
  });
});

describe('nowInZone (server may run in UTC)', () => {
  it('converts UTC to India time, including the date change after 18:30 UTC', () => {
    const at = new Date('2026-12-14T19:00:00Z'); // 00:30 on 15 Dec in India
    expect(nowInZone('Asia/Kolkata', at)).toEqual({ date: '2026-12-15', time: '00:30:00', minutes: 30 });
  });
  it('gives 10:15 IST for 04:45 UTC', () => {
    const n = nowInZone('Asia/Kolkata', new Date('2026-12-14T04:45:00Z'));
    expect(n.time).toBe('10:15:00');
    expect(n.minutes).toBe(615);
  });
  it('falls back to India time for an unknown zone', () => {
    expect(nowInZone('Not/AZone', new Date('2026-12-14T04:45:00Z')).time).toBe('10:15:00');
  });
  it('previousDate crosses month and year boundaries', () => {
    expect(previousDate('2027-01-01')).toBe('2026-12-31');
    expect(previousDate('2028-03-01')).toBe('2028-02-29');
  });
});

describe('readPunchInput', () => {
  it('accepts numbers sent as strings and both accuracy keys', () => {
    expect(readPunchInput({ latitude: '19.1', longitude: '72.8', accuracy: '12.5', isMocked: 'true' }))
      .toEqual({ latitude: 19.1, longitude: 72.8, accuracyM: 12.5, isMocked: true });
    expect(readPunchInput({ accuracyM: 8 }).accuracyM).toBe(8);
    expect(readPunchInput({}).latitude).toBeNull();
  });
});

describe('evaluatePunch', () => {
  const inside = { ...north(OFFICE, 50) };
  const good = { latitude: inside.lat, longitude: inside.lng, accuracyM: 15, isMocked: false };

  it('with geofencing off, allows any punch and still records and matches the location', () => {
    const d = evaluatePunch(good, [OFFICE], GEOFENCE_DEFAULTS);
    expect(d.allowed).toBe(true);
    expect(d.match?.location?.id).toBe('loc-office');
    expect(evaluatePunch({ latitude: null, longitude: null, accuracyM: null, isMocked: false }, [], GEOFENCE_DEFAULTS).allowed).toBe(true);
  });

  it('allows a precise punch inside an allowed location', () => {
    const d = evaluatePunch(good, [OFFICE, DEPOT], ON);
    expect(d.allowed).toBe(true);
    expect(d.match?.location?.name).toBe('Andheri office');
  });

  it('refuses a punch outside every location with the nearest site in the message', () => {
    const p = north(OFFICE, 900);
    const d = evaluatePunch({ ...good, latitude: p.lat, longitude: p.lng }, [OFFICE], ON);
    expect(d.allowed).toBe(false);
    expect(d.code).toBe('OUTSIDE_GEOFENCE');
    expect(d.httpStatus).toBe(403);
    expect(d.message).toContain('900 m from Andheri office');
  });

  it('refuses when location is missing, invalid or (0,0)', () => {
    expect(evaluatePunch({ latitude: null, longitude: null, accuracyM: null, isMocked: false }, [OFFICE], ON).code).toBe('LOCATION_REQUIRED');
    expect(evaluatePunch({ ...good, latitude: 95 }, [OFFICE], ON).code).toBe('LOCATION_INVALID');
    expect(evaluatePunch({ ...good, latitude: 0, longitude: 0 }, [OFFICE], ON).code).toBe('LOCATION_INVALID');
  });

  it('refuses imprecise or missing accuracy readings', () => {
    expect(evaluatePunch({ ...good, accuracyM: 250 }, [OFFICE], ON).code).toBe('LOCATION_INACCURATE');
    expect(evaluatePunch({ ...good, accuracyM: null }, [OFFICE], ON).code).toBe('LOCATION_INACCURATE');
    expect(evaluatePunch({ ...good, accuracyM: 250 }, [OFFICE], { ...ON, geofenceMaxAccuracyM: 300 }).allowed).toBe(true);
  });

  it('refuses fake (mock) locations unless the company allows them', () => {
    expect(evaluatePunch({ ...good, isMocked: true }, [OFFICE], ON).code).toBe('MOCK_LOCATION');
    expect(evaluatePunch({ ...good, isMocked: true }, [OFFICE], { ...ON, geofenceBlockMocked: false }).allowed).toBe(true);
  });

  it('refuses when no location is set up for the employee', () => {
    const d = evaluatePunch(good, [], ON);
    expect(d.code).toBe('NO_LOCATIONS_CONFIGURED');
  });
});

describe('formatDistance', () => {
  it('uses metres below 1 km and km above', () => {
    expect(formatDistance(350)).toBe('350 m');
    expect(formatDistance(1234)).toBe('1.2 km');
  });
});
