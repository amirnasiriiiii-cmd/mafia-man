import 'dart:convert';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';

class IranSessionStore {
  IranSessionStore({FlutterSecureStorage? storage})
      : _storage = storage ?? const FlutterSecureStorage();

  static const _tokenKey = 'mafiaman_iran_access_token';
  static const _userKey = 'mafiaman_iran_user';
  final FlutterSecureStorage _storage;

  Future<void> save({
    required String accessToken,
    required Map<String, dynamic> user,
  }) async {
    if (accessToken.trim().length < 20) {
      throw ArgumentError.value(accessToken, 'accessToken');
    }
    await _storage.write(key: _tokenKey, value: accessToken);
    await _storage.write(key: _userKey, value: jsonEncode(user));
  }

  Future<String?> readAccessToken() => _storage.read(key: _tokenKey);

  Future<Map<String, dynamic>?> readUser() async {
    final raw = await _storage.read(key: _userKey);
    if (raw == null || raw.isEmpty) return null;
    try {
      final value = jsonDecode(raw);
      return value is Map<String, dynamic> ? value : null;
    } catch (_) {
      return null;
    }
  }

  Future<bool> hasSession() async {
    final token = await readAccessToken();
    return token != null && token.trim().isNotEmpty;
  }

  Future<void> clear() async {
    await _storage.delete(key: _tokenKey);
    await _storage.delete(key: _userKey);
  }
}
