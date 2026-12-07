import 'dart:convert';

import 'package:http/http.dart' as http;

typedef AccessTokenProvider = Future<String?> Function();

class IranApiException implements Exception {
  const IranApiException(this.message, {this.statusCode, this.details});

  final String message;
  final int? statusCode;
  final Map<String, dynamic>? details;

  @override
  String toString() => message;
}

/// Authenticated transport shared by the native Android game and social UI.
/// Identity is always derived by the Iran API from the bearer token.
class IranApiClient {
  IranApiClient({
    required this.getAccessToken,
    http.Client? client,
    String? baseUrl,
  })  : client = client ?? http.Client(),
        baseUrl = (baseUrl ??
                const String.fromEnvironment(
                  'MAFIA_API_BASE_URL',
                  defaultValue: 'https://109.122.251.67',
                ))
            .replaceFirst(RegExp(r'/+$'), '');

  final AccessTokenProvider getAccessToken;
  final http.Client client;
  final String baseUrl;

  Future<Map<String, dynamic>> _post(
    String namespace,
    String action, [
    Map<String, dynamic> payload = const {},
  ]) async {
    if (namespace != 'game' && namespace != 'social') {
      throw ArgumentError.value(namespace, 'namespace');
    }
    final token = await getAccessToken();
    if (token == null || token.trim().isEmpty) {
      throw const IranApiException('ابتدا وارد حساب شو.', statusCode: 401);
    }
    final body = <String, dynamic>{...payload, 'action': action}
      ..remove('userId');
    final response = await client
        .post(
          Uri.parse('$baseUrl/api/$namespace'),
          headers: {
            'Authorization': 'Bearer $token',
            'Content-Type': 'application/json',
            'Accept': 'application/json',
          },
          body: jsonEncode(body),
        )
        .timeout(const Duration(seconds: 15));

    Map<String, dynamic> result;
    try {
      final decoded = jsonDecode(utf8.decode(response.bodyBytes));
      if (decoded is! Map<String, dynamic>) {
        throw const FormatException('Expected JSON object');
      }
      result = decoded;
    } catch (_) {
      throw IranApiException(
        'پاسخ سرور ایران قابل خواندن نیست.',
        statusCode: response.statusCode,
      );
    }
    if (response.statusCode < 200 ||
        response.statusCode >= 300 ||
        result['success'] == false) {
      throw IranApiException(
        result['message']?.toString() ?? 'درخواست به سرور ایران ناموفق بود.',
        statusCode: response.statusCode,
        details: result,
      );
    }
    return result;
  }

  Future<Map<String, dynamic>> game(
    String action, [
    Map<String, dynamic> payload = const {},
  ]) =>
      _post('game', action, payload);

  Future<Map<String, dynamic>> social(
    String action, [
    Map<String, dynamic> payload = const {},
  ]) =>
      _post('social', action, payload);

  Future<Map<String, dynamic>> getPublicRooms(String mode) =>
      social('getPublicRooms', {'mode': mode});

  Future<Map<String, dynamic>> createRoom({
    required String roomType,
    required String scenario,
    required int maxPlayers,
    String? password,
  }) =>
      social('createRoom', {
        'roomType': roomType,
        'scenario': scenario,
        'maxPlayers': maxPlayers,
        if (password != null) 'password': password,
      });

  Future<Map<String, dynamic>> joinRoom(
    String roomcode, {
    String? password,
    String? playerName,
  }) =>
      game('joinRoom', {
        'roomcode': roomcode,
        if (password != null) 'password': password,
        if (playerName != null) 'playerName': playerName,
      });

  Future<Map<String, dynamic>> setReady(String roomcode, bool ready) =>
      game('setReady', {'roomcode': roomcode, 'isReady': ready});

  Future<Map<String, dynamic>> startGame(String roomcode) =>
      game('startGame', {'roomcode': roomcode});

  Future<Map<String, dynamic>> getState(String roomcode) =>
      game('getState', {'roomcode': roomcode});

  Future<Map<String, dynamic>> nightAction(
    String roomcode, {
    required String targetUserId,
    String? ability,
    String? guessRole,
    String? team,
  }) =>
      game('nightAction', {
        'roomcode': roomcode,
        'targetUserId': targetUserId,
        if (ability != null) 'ability': ability,
        if (guessRole != null) 'guessRole': guessRole,
        if (team != null) 'team': team,
      });

  Future<Map<String, dynamic>> submitVote(
    String roomcode,
    String targetUserId,
  ) =>
      game('submitVote', {
        'roomcode': roomcode,
        'targetUserId': targetUserId,
      });

  Future<Map<String, dynamic>> submitFinalVote(String roomcode) =>
      game('submitFinalVote', {'roomcode': roomcode});

  Future<Map<String, dynamic>> advancePhase(String roomcode) =>
      game('advancePhase', {'roomcode': roomcode});

  Future<Map<String, dynamic>> pauseGame(
    String roomcode,
    bool paused,
  ) =>
      game('pauseGame', {'roomcode': roomcode, 'isPaused': paused});

  Future<Map<String, dynamic>> sendChat(
    String roomcode,
    String content,
  ) =>
      social('sendChat', {'roomcode': roomcode, 'content': content});

  Future<Map<String, dynamic>> listChat(String roomcode) =>
      social('listChat', {'roomcode': roomcode});

  Future<Map<String, dynamic>> getVoiceToken(String roomcode) =>
      social('getVoiceToken', {'roomcode': roomcode});

  void close() => client.close();
}
