import 'dart:async';

import 'package:geolocator/geolocator.dart';

/// A single GPS reading taken when the employee taps Clock In / Clock Out.
class PunchLocation {
  final double latitude;
  final double longitude;
  final double accuracyM;
  final bool isMocked;

  const PunchLocation({
    required this.latitude,
    required this.longitude,
    required this.accuracyM,
    required this.isMocked,
  });

  Map<String, dynamic> toJson() => {
        'latitude': latitude,
        'longitude': longitude,
        'accuracy': accuracyM,
        'isMocked': isMocked,
      };
}

/// Why a location could not be read. The UI uses this to offer the right fix.
enum LocationProblem { servicesOff, denied, deniedForever, timeout, unknown }

class LocationException implements Exception {
  final LocationProblem problem;
  final String message;

  const LocationException(this.problem, this.message);

  @override
  String toString() => message;
}

class LocationService {
  /// How long to wait for a precise fix before giving up.
  static const Duration fixTimeout = Duration(seconds: 20);

  /// Ask for permission if needed and take one fresh, high-accuracy reading.
  /// Never uses a cached last-known position, so a punch always reflects where the phone is now.
  static Future<PunchLocation> getPunchLocation() async {
    if (!await Geolocator.isLocationServiceEnabled()) {
      throw const LocationException(
        LocationProblem.servicesOff,
        'Location is turned off on this phone. Turn it on to mark attendance.',
      );
    }

    var permission = await Geolocator.checkPermission();
    if (permission == LocationPermission.denied) {
      permission = await Geolocator.requestPermission();
    }
    if (permission == LocationPermission.denied) {
      throw const LocationException(
        LocationProblem.denied,
        'Allow location access so the app can confirm you are at work.',
      );
    }
    if (permission == LocationPermission.deniedForever) {
      throw const LocationException(
        LocationProblem.deniedForever,
        'Location access is blocked for this app. Open Settings and allow location.',
      );
    }

    try {
      final position = await Geolocator.getCurrentPosition(
        locationSettings: const LocationSettings(
          accuracy: LocationAccuracy.high,
          timeLimit: fixTimeout,
        ),
      );
      return PunchLocation(
        latitude: position.latitude,
        longitude: position.longitude,
        accuracyM: position.accuracy,
        isMocked: position.isMocked,
      );
    } on TimeoutException {
      throw const LocationException(
        LocationProblem.timeout,
        'Could not get a precise location. Move near a window or outdoors and try again.',
      );
    } on LocationServiceDisabledException {
      throw const LocationException(
        LocationProblem.servicesOff,
        'Location is turned off on this phone. Turn it on to mark attendance.',
      );
    } catch (_) {
      throw const LocationException(LocationProblem.unknown, 'Could not read your location. Please try again.');
    }
  }

  /// Straight-line distance in metres, for showing "You are 300 m from Head Office".
  static double distanceM(double lat1, double lng1, double lat2, double lng2) =>
      Geolocator.distanceBetween(lat1, lng1, lat2, lng2);

  static Future<bool> openAppSettings() => Geolocator.openAppSettings();

  static Future<bool> openLocationSettings() => Geolocator.openLocationSettings();
}
