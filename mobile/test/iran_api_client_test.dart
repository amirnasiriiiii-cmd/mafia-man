import 'dart:convert';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mafia_man_app/services/iran_api_client.dart';

void main() {
  test('sends bearer token and strips untrusted userId', () async {
    http.Request? seen;
    final api = IranApiClient(
      baseUrl: 'https://iran.example.test/',
      getAccessToken: () async => 'session-token',
      client: MockClient((request) async {
        seen = request;
        return http.Response(
          jsonEncode({'success': true, 'rooms': []}),
          200,
          headers: {'content-type': 'application/json'},
        );
      }),
    );

    await api.social('getPublicRooms', {'mode': 'friendly', 'userId': 'fake'});
    expect(seen!.url.toString(), 'https://iran.example.test/api/social');
    expect(seen!.headers['authorization'], 'Bearer session-token');
    final body = jsonDecode(seen!.body) as Map<String, dynamic>;
    expect(body['action'], 'getPublicRooms');
    expect(body['mode'], 'friendly');
    expect(body.containsKey('userId'), isFalse);
  });

  test('surfaces HTTP conflict errors', () async {
    final api = IranApiClient(
      getAccessToken: () async => 'session-token',
      client: MockClient((_) async => http.Response.bytes(
        utf8.encode(jsonEncode({'success': false, 'message': 'ظرفیت تکمیل است.'})),
        409,
      )),
    );
    await expectLater(
      api.game('joinRoom', {'roomcode': 'F-ABC123'}),
      throwsA(isA<IranApiException>()
          .having((e) => e.statusCode, 'statusCode', 409)
          .having((e) => e.message, 'message', 'ظرفیت تکمیل است.')),
    );
  });

  test('does not make a request without a token', () async {
    var requested = false;
    final api = IranApiClient(
      getAccessToken: () async => null,
      client: MockClient((_) async {
        requested = true;
        return http.Response('{}', 200);
      }),
    );
    await expectLater(
      api.game('getState', {'roomcode': 'F-ABC123'}),
      throwsA(isA<IranApiException>()),
    );
    expect(requested, isFalse);
  });
}
