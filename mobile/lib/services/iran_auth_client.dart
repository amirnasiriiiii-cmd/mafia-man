import 'dart:convert';

import 'package:http/http.dart' as http;

class IranAuthException implements Exception {
  const IranAuthException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;
  @override
  String toString() => message;
}

class IranAuthClient {
  IranAuthClient({http.Client? client, String? baseUrl})
      : client = client ?? http.Client(),
        baseUrl = (baseUrl ??
                const String.fromEnvironment(
                  'MAFIA_API_BASE_URL',
                  defaultValue: 'https://109.122.251.67',
                ))
            .replaceFirst(RegExp(r'/+$'), '');

  final http.Client client;
  final String baseUrl;

  Future<Map<String, dynamic>> createGuest() async {
    final response = await client
        .post(
          Uri.parse('$baseUrl/api/auth/guest'),
          headers: const {
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: '{}',
        )
        .timeout(const Duration(seconds: 20));
    Map<String, dynamic> data;
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('Expected JSON object');
      }
      data = decoded;
    } catch (_) {
      throw IranAuthException(
        'پاسخ سرویس ورود قابل خواندن نیست.',
        statusCode: response.statusCode,
      );
    }
    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        data['success'] == false) {
      throw IranAuthException(
        data['message']?.toString() ?? 'ساخت حساب مهمان ناموفق بود.',
        statusCode: response.statusCode,
      );
    }
    final sessionValue = data['session'];
    final nestedToken = sessionValue is Map ? sessionValue['token'] : null;
    final token = (data['token'] ?? data['accessToken'] ?? nestedToken)?.toString();
    final userValue = data['user'] ?? data['account'] ?? data['profile'];
    if (token == null || token.trim().length < 20 || userValue is! Map) {
      throw const IranAuthException(
        'سرور ورود، اطلاعات نشست معتبر برنگرداند.',
      );
    }
    return {
      'token': token,
      'user': Map<String, dynamic>.from(userValue),
    };
  }

  void close() => client.close();
}
