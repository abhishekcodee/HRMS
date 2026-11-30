import 'package:flutter/material.dart';
import 'package:google_fonts/google_fonts.dart';

/// Frappe-style look shared with the web app: neutral greys, flat bordered cards,
/// filled inputs and compact controls. The company brand colour drives primary actions.
class AppTheme {
  static const Color _defaultBrand = Color(0xFF4F46E5);

  // Neutral palette (same values as the web theme)
  static const Color textPrimary = Color(0xFF171717);
  static const Color textSecondary = Color(0xFF525252);
  static const Color textMuted = Color(0xFF7C7C7C);
  static const Color border = Color(0xFFEDEDED);
  static const Color subtle = Color(0xFFF8F8F8);
  static const Color input = Color(0xFFF3F3F3);

  static const Color darkBg = Color(0xFF0F0F0F);
  static const Color darkSurface = Color(0xFF171717);
  static const Color darkBorder = Color(0xFF2A2A2A);
  static const Color darkInput = Color(0xFF232323);

  static Color parseHexColor(String hexString, {Color fallback = _defaultBrand}) {
    try {
      final buffer = StringBuffer();
      if (hexString.length == 6 || hexString.length == 7) buffer.write('ff');
      buffer.write(hexString.replaceFirst('#', ''));
      return Color(int.parse(buffer.toString(), radix: 16));
    } catch (_) {
      return fallback;
    }
  }

  static ThemeData createTheme({
    String? brandHexColor,
    String? secondaryHexColor,
    bool isDark = false,
  }) {
    final primaryColor = parseHexColor(brandHexColor ?? '#4F46E5');
    final secondaryColor = parseHexColor(secondaryHexColor ?? '#4F46E5');
    final bg = isDark ? darkBg : subtle;
    final surface = isDark ? darkSurface : Colors.white;
    final line = isDark ? darkBorder : border;
    final fill = isDark ? darkInput : input;
    final onSurface = isDark ? const Color(0xFFF3F3F3) : textPrimary;
    final muted = isDark ? const Color(0xFF999999) : textMuted;

    final colorScheme = ColorScheme.fromSeed(
      seedColor: primaryColor,
      primary: primaryColor,
      secondary: secondaryColor,
      brightness: isDark ? Brightness.dark : Brightness.light,
      surface: surface,
      onSurface: onSurface,
      outline: line,
      outlineVariant: line,
    );

    final base = isDark ? ThemeData.dark().textTheme : ThemeData.light().textTheme;
    final textTheme = GoogleFonts.interTextTheme(base).apply(bodyColor: onSurface, displayColor: onSurface);
    final radius = BorderRadius.circular(8);

    return ThemeData(
      useMaterial3: true,
      colorScheme: colorScheme,
      textTheme: textTheme,
      scaffoldBackgroundColor: bg,
      dividerColor: line,
      dividerTheme: DividerThemeData(color: line, thickness: 1, space: 1),
      appBarTheme: AppBarTheme(
        backgroundColor: surface,
        foregroundColor: onSurface,
        surfaceTintColor: Colors.transparent,
        elevation: 0,
        scrolledUnderElevation: 0,
        centerTitle: false,
        shape: Border(bottom: BorderSide(color: line)),
        titleTextStyle: GoogleFonts.inter(fontSize: 17, fontWeight: FontWeight.w600, color: onSurface),
        iconTheme: IconThemeData(color: isDark ? const Color(0xFFC7C7C7) : textSecondary, size: 22),
      ),
      cardTheme: CardThemeData(
        elevation: 0,
        margin: EdgeInsets.zero,
        color: surface,
        surfaceTintColor: Colors.transparent,
        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(10), side: BorderSide(color: line)),
      ),
      elevatedButtonTheme: ElevatedButtonThemeData(
        style: ElevatedButton.styleFrom(
          backgroundColor: primaryColor,
          foregroundColor: Colors.white,
          elevation: 0,
          minimumSize: const Size(64, 40),
          padding: const EdgeInsets.symmetric(horizontal: 16, vertical: 10),
          shape: RoundedRectangleBorder(borderRadius: radius),
          textStyle: GoogleFonts.inter(fontWeight: FontWeight.w500, fontSize: 14),
        ),
      ),
      outlinedButtonTheme: OutlinedButtonThemeData(
        style: OutlinedButton.styleFrom(
          foregroundColor: onSurface,
          minimumSize: const Size(64, 40),
          side: BorderSide(color: isDark ? const Color(0xFF383838) : const Color(0xFFDCDCDC)),
          shape: RoundedRectangleBorder(borderRadius: radius),
          textStyle: GoogleFonts.inter(fontWeight: FontWeight.w500, fontSize: 14),
        ),
      ),
      textButtonTheme: TextButtonThemeData(
        style: TextButton.styleFrom(
          foregroundColor: primaryColor,
          shape: RoundedRectangleBorder(borderRadius: radius),
          textStyle: GoogleFonts.inter(fontWeight: FontWeight.w500, fontSize: 14),
        ),
      ),
      chipTheme: ChipThemeData(
        side: BorderSide.none,
        shape: const StadiumBorder(),
        labelStyle: GoogleFonts.inter(fontSize: 12, fontWeight: FontWeight.w500),
        padding: const EdgeInsets.symmetric(horizontal: 4),
      ),
      listTileTheme: ListTileThemeData(
        iconColor: muted,
        titleTextStyle: GoogleFonts.inter(fontSize: 15, fontWeight: FontWeight.w500, color: onSurface),
        subtitleTextStyle: GoogleFonts.inter(fontSize: 13, color: muted),
      ),
      inputDecorationTheme: InputDecorationTheme(
        filled: true,
        fillColor: fill,
        labelStyle: GoogleFonts.inter(fontSize: 14, color: muted),
        hintStyle: GoogleFonts.inter(fontSize: 14, color: muted),
        border: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide.none),
        enabledBorder: OutlineInputBorder(borderRadius: radius, borderSide: BorderSide.none),
        focusedBorder: OutlineInputBorder(
          borderRadius: radius,
          borderSide: BorderSide(color: isDark ? const Color(0xFF4A4A4A) : const Color(0xFFC7C7C7)),
        ),
        errorBorder: OutlineInputBorder(borderRadius: radius, borderSide: const BorderSide(color: Color(0xFFCC2929))),
        contentPadding: const EdgeInsets.symmetric(horizontal: 12, vertical: 12),
      ),
      snackBarTheme: SnackBarThemeData(
        behavior: SnackBarBehavior.floating,
        shape: RoundedRectangleBorder(borderRadius: radius),
        backgroundColor: textPrimary,
        contentTextStyle: GoogleFonts.inter(color: Colors.white, fontSize: 14),
      ),
      progressIndicatorTheme: ProgressIndicatorThemeData(color: primaryColor),
    );
  }
}
