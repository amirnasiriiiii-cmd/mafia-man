import 'dart:convert';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:mafia_man_app/services/iran_auth_client.dart';

void main() {
  test('guest sign-in creates and returns an Iran bearer session', () async {
    http.Request? seen;
    final auth = IranAuthClient(
      baseUrl: 'https://iran.example.test',
      client: MockClient((request) async {
        seen = request;
        return http.Response.bytes(
          utf8.encode(jsonEncode({
            'success': true,
            'token': 'a' * 64,
            'user': {'id': 'usr_guest', 'display_name': 'مهمان'},
          })),
          201,
        );
      }),
    );
    final session = await auth.createGuest();
    expect(seen!.url.path, '/api/auth/guest');
    expect(seen!.method, 'POST');
    expect(session['token'], 'a' * 64);
    expect((session['user'] as Map)['id'], 'usr_guest');
  });

  test('guest sign-in reports API errors', () async {
    final auth = IranAuthClient(
      client: MockClient((_) async => http.Response.bytes(
        utf8.encode(jsonEncode({'success': false, 'message': 'امکان ساخت حساب نیست.'})),
        503,
      )),
    );
    await expectLater(
      auth.createGuest(),
      throwsA(isA<IranAuthException>()
          .having((e) => e.statusCode, 'statusCode', 503)
          .having((e) => e.message, 'message', 'امکان ساخت حساب نیست.')),
    );
  });
}
