import 'package:flutter/material.dart';
import '../data/models/dashboard_model.dart';
import '../data/models/leave_model.dart';
import '../data/models/payroll_model.dart';
import '../data/models/attendance_location_model.dart';
import '../data/services/mobile_api_service.dart';
import '../core/api_client.dart';
import '../core/location_service.dart';

class DashboardProvider extends ChangeNotifier {
  final MobileApiService _apiService = MobileApiService();

  DashboardModel? _dashboard;
  List<LeaveRequestModel> _leaveRequests = [];
  List<PayslipModel> _payslips = [];

  bool _isLoading = false;
  bool _isActionLoading = false;
  String? _errorMessage;
  String? _successMessage;

  // Geo-fenced attendance
  GeofenceInfo _geofence = GeofenceInfo.off;
  bool _isLocating = false;
  LocationProblem? _locationProblem;
  String? _errorCode;

  DashboardModel? get dashboard => _dashboard;
  List<LeaveRequestModel> get leaveRequests => _leaveRequests;
  List<PayslipModel> get payslips => _payslips;

  bool get isLoading => _isLoading;
  bool get isActionLoading => _isActionLoading;
  String? get errorMessage => _errorMessage;
  String? get successMessage => _successMessage;
  GeofenceInfo get geofence => _geofence;

  /// True while the phone is getting a GPS fix (before the punch is sent).
  bool get isLocating => _isLocating;

  /// Set when the last punch failed because the location could not be read.
  LocationProblem? get locationProblem => _locationProblem;

  /// API error code of the last failed punch, e.g. OUTSIDE_GEOFENCE.
  String? get errorCode => _errorCode;

  void clearMessages() {
    _errorMessage = null;
    _successMessage = null;
    _errorCode = null;
    _locationProblem = null;
    notifyListeners();
  }

  Future<void> loadDashboard({String? mode}) async {
    _isLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      _dashboard = await _apiService.fetchDashboard(mode: mode);
      await loadGeofence();
    } catch (e) {
      _errorMessage = e.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  /// Refresh the company's geo-fencing rules and this employee's allowed locations.
  Future<void> loadGeofence() async {
    try {
      _geofence = await _apiService.fetchGeofenceInfo();
    } catch (_) {
      // Keep the last known rules; the server checks every punch anyway.
    }
  }

  /// Read GPS for a punch. Returns null (and lets the punch go ahead without location) only when the
  /// company does not require geo-fencing for this punch. Throws [LocationException] otherwise.
  Future<PunchLocation?> _locationForPunch({required bool fenced}) async {
    _isLocating = true;
    notifyListeners();
    try {
      return await LocationService.getPunchLocation();
    } on LocationException {
      if (fenced) rethrow;
      return null;
    } finally {
      _isLocating = false;
      notifyListeners();
    }
  }

  Future<bool> _punch({required bool isCheckIn, String? address, String? notes}) async {
    _isActionLoading = true;
    _errorMessage = null;
    _successMessage = null;
    _errorCode = null;
    _locationProblem = null;
    notifyListeners();

    try {
      await loadGeofence();
      final fenced = _geofence.required && (isCheckIn || _geofence.checkOutFenced);
      final location = await _locationForPunch(fenced: fenced);
      final res = isCheckIn
          ? await _apiService.checkIn(location: location, address: address, notes: notes)
          : await _apiService.checkOut(location: location);
      _successMessage = res['message'] ?? (isCheckIn ? 'Checked in successfully!' : 'Checked out successfully!');
      await loadDashboard(mode: 'employee');
      return true;
    } on LocationException catch (e) {
      _locationProblem = e.problem;
      _errorMessage = e.message;
      return false;
    } on ApiException catch (e) {
      _errorCode = e.code;
      _errorMessage = e.message;
      return false;
    } catch (e) {
      _errorMessage = e.toString();
      return false;
    } finally {
      _isActionLoading = false;
      notifyListeners();
    }
  }

  Future<bool> checkIn({String? address, String? notes}) => _punch(isCheckIn: true, address: address, notes: notes);

  Future<bool> checkOut() => _punch(isCheckIn: false);

  Future<void> loadLeaveRequests() async {
    _isLoading = true;
    notifyListeners();

    try {
      _leaveRequests = await _apiService.fetchLeaveRequests();
    } catch (e) {
      _errorMessage = e.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }

  Future<bool> applyLeave({
    required String leaveType,
    required String startDate,
    required String endDate,
    String? reason,
  }) async {
    _isActionLoading = true;
    _errorMessage = null;
    notifyListeners();

    try {
      final request = await _apiService.applyLeave(
        leaveType: leaveType,
        startDate: startDate,
        endDate: endDate,
        reason: reason,
      );
      _leaveRequests.insert(0, request);
      _successMessage = 'Leave request submitted successfully!';
      await loadDashboard();
      return true;
    } catch (e) {
      _errorMessage = e.toString();
      return false;
    } finally {
      _isActionLoading = false;
      notifyListeners();
    }
  }

  Future<void> loadPayslips() async {
    _isLoading = true;
    notifyListeners();

    try {
      _payslips = await _apiService.fetchPayslips();
    } catch (e) {
      _errorMessage = e.toString();
    } finally {
      _isLoading = false;
      notifyListeners();
    }
  }
}
