import '../models/user_model.dart';
import '../models/dashboard_model.dart';
import '../models/leave_model.dart';
import '../models/payroll_model.dart';
import '../models/attendance_location_model.dart';
import '../../core/location_service.dart';
import '../../core/api_client.dart';
import '../../core/api_config.dart';
import '../../core/secure_storage.dart';

class MobileApiService {
  Future<Map<String, dynamic>> login(String email, String password, {String? companyCode}) async {
    final response = await ApiClient.post(
      ApiConfig.login,
      body: {
        'email': email,
        'password': password,
        if (companyCode != null && companyCode.isNotEmpty) 'companyCode': companyCode,
      },
    );

    if (response['success'] == true) {
      final token = response['data']['token'];
      final userJson = response['data']['user'];
      final companyId = userJson['companyId'] ?? userJson['company_id'] ?? '';

      final user = UserModel.fromJson(userJson);

      await SecureStorage.saveAuthData(
        token: token,
        companyId: companyId,
        userDataJson: userJson.toString(),
      );

      return {
        'token': token,
        'user': user,
        'companyId': companyId,
      };
    } else {
      throw ApiException(response['error']?['message'] ?? 'Login failed');
    }
  }

  Future<Map<String, dynamic>> fetchConfig() async {
    final response = await ApiClient.get(ApiConfig.mobileConfig);
    if (response['success'] == true) {
      final branding = CompanyBrandingModel.fromJson(response['data']['branding']);
      final user = UserModel.fromJson(response['data']['user']);
      final featureFlags = response['data']['featureFlags'];
      return {
        'branding': branding,
        'user': user,
        'featureFlags': featureFlags,
      };
    }
    throw ApiException('Failed to load company branding');
  }

  Future<DashboardModel> fetchDashboard({String? mode}) async {
    String url = ApiConfig.mobileDashboard;
    if (mode != null) {
      url += '?mode=$mode';
    }
    final response = await ApiClient.get(url);
    if (response['success'] == true) {
      return DashboardModel.fromJson(response['data']);
    }
    throw ApiException('Failed to load dashboard');
  }

  /// Clock in. [location] is null only when the phone could not provide one and the company does not require it.
  /// Throws [ApiException] with a code such as OUTSIDE_GEOFENCE when the server refuses the punch.
  Future<Map<String, dynamic>> checkIn({
    PunchLocation? location,
    String? address,
    String? notes,
  }) async {
    final response = await ApiClient.post(
      ApiConfig.checkIn,
      body: {
        ...?location?.toJson(),
        if (address != null) 'address': address,
        if (notes != null) 'notes': notes,
      },
    );
    if (response['success'] == true) {
      return response;
    }
    throw ApiException(response['error']?['message'] ?? 'Check-in failed');
  }

  Future<Map<String, dynamic>> checkOut({PunchLocation? location}) async {
    final response = await ApiClient.post(
      ApiConfig.checkOut,
      body: {...?location?.toJson()},
    );
    if (response['success'] == true) {
      return response;
    }
    throw ApiException(response['error']?['message'] ?? 'Check-out failed');
  }

  /// The employee's allowed punch locations and the company's geo-fencing rules.
  /// Older servers without this endpoint are treated as "geo-fencing off".
  Future<GeofenceInfo> fetchGeofenceInfo() async {
    try {
      final response = await ApiClient.get(ApiConfig.attendanceLocations);
      if (response['success'] == true && response['data'] is Map) {
        return GeofenceInfo.fromJson(Map<String, dynamic>.from(response['data']));
      }
    } on ApiException catch (e) {
      if (e.statusCode != 404) rethrow;
    }
    return GeofenceInfo.off;
  }

  Future<List<LeaveRequestModel>> fetchLeaveRequests() async {
    final response = await ApiClient.get(ApiConfig.leaveRequests);
    if (response['success'] == true) {
      final list = response['data'] as List? ?? [];
      return list.map((item) => LeaveRequestModel.fromJson(item)).toList();
    }
    throw ApiException('Failed to fetch leave requests');
  }

  Future<LeaveRequestModel> applyLeave({
    required String leaveType,
    required String startDate,
    required String endDate,
    String? reason,
  }) async {
    final response = await ApiClient.post(
      ApiConfig.applyLeave,
      body: {
        'leaveType': leaveType,
        'startDate': startDate,
        'endDate': endDate,
        'reason': reason,
      },
    );

    if (response['success'] == true) {
      return LeaveRequestModel.fromJson(response['data']);
    }
    throw ApiException(response['error']?['message'] ?? 'Failed to submit leave request');
  }

  Future<List<PayslipModel>> fetchPayslips() async {
    final response = await ApiClient.get(ApiConfig.payslips);
    if (response['success'] == true) {
      final list = response['data'] as List? ?? [];
      return list.map((item) => PayslipModel.fromJson(item)).toList();
    }
    throw ApiException('Failed to fetch payslips');
  }
}
