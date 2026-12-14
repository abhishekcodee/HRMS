import 'package:flutter_test/flutter_test.dart';
import 'package:hrms_mobile/core/api_client.dart';
import 'package:hrms_mobile/core/location_service.dart';
import 'package:hrms_mobile/data/models/attendance_location_model.dart';

void main() {
  group('GeofenceInfo.fromJson', () {
    test('parses the /mobile/attendance/locations response', () {
      final info = GeofenceInfo.fromJson({
        'geofenceRequired': true,
        'geofenceCheckOut': false,
        'maxAccuracyM': 80,
        'locations': [
          {'id': 'a', 'name': 'Andheri office', 'latitude': 19.1136, 'longitude': '72.8697', 'radiusM': 200},
          {'id': 'b', 'name': 'Powai depot', 'latitude': 19.1176, 'longitude': 72.906, 'radiusM': 1500},
        ],
      });
      expect(info.required, isTrue);
      expect(info.checkOutFenced, isFalse);
      expect(info.maxAccuracyM, 80);
      expect(info.locations, hasLength(2));
      expect(info.locations.first.longitude, closeTo(72.8697, 1e-9));
      expect(info.describeSites(), 'Andheri office (200 m), Powai depot (1.5 km)');
    });

    test('defaults to geo-fencing off and check-out fenced when fields are missing', () {
      final info = GeofenceInfo.fromJson({});
      expect(info.required, isFalse);
      expect(info.checkOutFenced, isTrue);
      expect(info.locations, isEmpty);
      expect(info.describeSites(), contains('Contact HR'));
    });
  });

  test('PunchLocation.toJson sends the fields the API expects', () {
    const p = PunchLocation(latitude: 19.1, longitude: 72.8, accuracyM: 12.5, isMocked: false);
    expect(p.toJson(), {'latitude': 19.1, 'longitude': 72.8, 'accuracy': 12.5, 'isMocked': false});
  });

  test('ApiException keeps the server error code and details', () {
    final e = ApiException('Outside', statusCode: 403, code: 'OUTSIDE_GEOFENCE', details: {'distanceM': 900});
    expect(e.code, 'OUTSIDE_GEOFENCE');
    expect(e.details['distanceM'], 900);
    expect(e.toString(), 'Outside');
  });
}
