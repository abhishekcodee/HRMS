import { describe, it, expect } from 'vitest';
import { parseCoordinates, osmEmbedUrl, formatDistance } from '../geofenceApi';

describe('parseCoordinates', () => {
  it('reads plain "lat, lng" text', () => {
    expect(parseCoordinates('19.1136, 72.8697')).toEqual({ latitude: 19.1136, longitude: 72.8697 });
    expect(parseCoordinates(' 19.1136 72.8697 ')).toEqual({ latitude: 19.1136, longitude: 72.8697 });
  });
  it('reads Google Maps links', () => {
    expect(parseCoordinates('https://www.google.com/maps/@19.1136,72.8697,17z')).toEqual({ latitude: 19.1136, longitude: 72.8697 });
    expect(parseCoordinates('https://maps.google.com/?q=19.1136,72.8697')).toEqual({ latitude: 19.1136, longitude: 72.8697 });
    expect(parseCoordinates('https://www.google.com/maps/place/X/@19.1,72.8,17z/data=!3m1!4b1!4m6!3m5!1s0x0:0x0!8m2!3d19.1136!4d72.8697'))
      .toEqual({ latitude: 19.1136, longitude: 72.8697 });
  });
  it('rejects nonsense and out-of-range values', () => {
    expect(parseCoordinates('')).toBeNull();
    expect(parseCoordinates('Andheri office')).toBeNull();
    expect(parseCoordinates('95, 72')).toBeNull();
    expect(parseCoordinates('0, 0')).toBeNull();
  });
});

describe('helpers', () => {
  it('builds an OpenStreetMap embed with a marker', () => {
    const url = osmEmbedUrl(19.1136, 72.8697, 200);
    expect(url).toContain('marker=19.113600,72.869700');
    expect(url).toContain('bbox=');
  });
  it('formats distances', () => {
    expect(formatDistance(null)).toBe('—');
    expect(formatDistance(180)).toBe('180 m');
    expect(formatDistance(2500)).toBe('2.5 km');
  });
});
