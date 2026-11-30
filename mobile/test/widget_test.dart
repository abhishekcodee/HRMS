import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:shared_preferences/shared_preferences.dart';

import 'package:hrms_mobile/main.dart';

void main() {
  testWidgets('App starts and renders a MaterialApp', (WidgetTester tester) async {
    SharedPreferences.setMockInitialValues({});
    await tester.pumpWidget(const HrmsMobileApp());
    expect(find.byType(MaterialApp), findsOneWidget);
  });
}
