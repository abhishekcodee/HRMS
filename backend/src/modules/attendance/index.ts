import { Router } from 'express';
import { requireRole } from '../../middleware/authMiddleware.js';
import { requireHr } from '../../security/accessControl.js';
import {
  createRegularization,
  getAttendanceCalendar,
  listRegularizations,
  reviewRegularization,
  setManualAttendance,
} from './attendanceCorrectionController.js';
import {
  createFeedLinkHandler,
  downloadAttendanceWorkbookHandler,
  getFeedLinkHandler,
  revokeFeedLinkHandler,
} from './attendanceFeedController.js';
import {
  createLocation,
  deactivateLocation,
  getGeofenceSettingsHandler,
  getLocationEmployees,
  listLocations,
  listPunchAttempts,
  setLocationEmployees,
  updateGeofenceSettingsHandler,
  updateLocation,
} from '../geofence/geofenceController.js';

/**
 * Attendance Module Boundary
 * Responsibilities: Processed attendance calculation, work duration, shift rules.
 * Employees do NOT manually create raw attendance.
 */
const router = Router();

// Live Excel link management (the public feed itself is mounted at /api/v1/attendance-feed/:token)
router.get('/feed-link', requireRole(['admin', 'employer']), getFeedLinkHandler);
router.post('/feed-link', requireRole(['admin', 'employer']), createFeedLinkHandler);
router.delete('/feed-link', requireRole(['admin', 'employer']), revokeFeedLinkHandler);
router.get('/export.xlsx', requireRole(['admin', 'employer']), downloadAttendanceWorkbookHandler);

// Attendance calendar, employee correction requests and HR manual corrections
router.get('/calendar', getAttendanceCalendar);
router.get('/regularizations', listRegularizations);
router.post('/regularizations', createRegularization);
router.patch('/regularizations/:id', requireHr, reviewRegularization);
router.put('/manual', requireHr, setManualAttendance);

// Geo-fenced mobile attendance: work locations, who may punch where, rules and punch-attempt report (HR only)
router.get('/locations', requireHr, listLocations);
router.post('/locations', requireHr, createLocation);
router.patch('/locations/:id', requireHr, updateLocation);
router.delete('/locations/:id', requireHr, deactivateLocation);
router.get('/locations/:id/employees', requireHr, getLocationEmployees);
router.put('/locations/:id/employees', requireHr, setLocationEmployees);
router.get('/geofence-settings', requireHr, getGeofenceSettingsHandler);
router.put('/geofence-settings', requireHr, updateGeofenceSettingsHandler);
router.get('/punch-attempts', requireHr, listPunchAttempts);

export const attendanceModule = {
  name: 'attendance',
  version: '1.0.0',
  router,
};
