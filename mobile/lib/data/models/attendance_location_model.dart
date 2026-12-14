/// A work location where the employee is allowed to punch (from GET /mobile/attendance/locations).
class AttendanceLocation {
  final String id;
  final String name;
  final double latitude;
  final double longitude;
  final double radiusM;

  const AttendanceLocation({
    required this.id,
    required this.name,
    required this.latitude,
    required this.longitude,
    required this.radiusM,
  });

  factory AttendanceLocation.fromJson(Map<String, dynamic> json) => AttendanceLocation(
        id: (json['id'] ?? '').toString(),
        name: (json['name'] ?? 'Work location').toString(),
        latitude: _toDouble(json['latitude']),
        longitude: _toDouble(json['longitude']),
        radiusM: _toDouble(json['radiusM'] ?? json['radius_m']),
      );
}

/// The company's geo-fencing rules for this employee plus their allowed locations.
class GeofenceInfo {
  final bool required;
  final bool checkOutFenced;
  final double maxAccuracyM;
  final List<AttendanceLocation> locations;

  const GeofenceInfo({
    required this.required,
    required this.checkOutFenced,
    required this.maxAccuracyM,
    required this.locations,
  });

  static const GeofenceInfo off = GeofenceInfo(required: false, checkOutFenced: false, maxAccuracyM: 100, locations: []);

  factory GeofenceInfo.fromJson(Map<String, dynamic> json) => GeofenceInfo(
        required: json['geofenceRequired'] == true,
        checkOutFenced: json['geofenceCheckOut'] != false,
        maxAccuracyM: json['maxAccuracyM'] == null ? 100 : _toDouble(json['maxAccuracyM']),
        locations: ((json['locations'] as List?) ?? [])
            .whereType<Map>()
            .map((l) => AttendanceLocation.fromJson(Map<String, dynamic>.from(l)))
            .toList(),
      );

  /// "Andheri office (200 m), Powai depot (300 m)" for the dashboard card.
  String describeSites() {
    if (locations.isEmpty) return 'No work location set up yet. Contact HR.';
    return locations.map((l) => '${l.name} (${formatDistance(l.radiusM)})').join(', ');
  }
}

String formatDistance(double m) => m >= 1000 ? '${(m / 1000).toStringAsFixed(1)} km' : '${m.round()} m';

double _toDouble(dynamic v) {
  if (v is num) return v.toDouble();
  return double.tryParse('${v ?? ''}') ?? 0;
}
