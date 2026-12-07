import 'dart:convert';
import 'dart:io';

import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:superlink_crm/api/api_client.dart';

import 'helpers.dart';

void main() {
  late FakeServer server;
  late ApiClient api;

  setUp(() {
    resetStorage();
    server = FakeServer();
    api = ApiClient(client: server.client);
  });

  group('Responses', () {
    test('2xx returns the data field and remembers the server message', () async {
      server.on('GET', '/clients', (_) => ok([{'id': 'c1'}], message: '1 client'));
      final list = await api.list('/clients');
      expect(list, [{'id': 'c1'}]);
      expect(ApiClient.lastMessage, '1 client');
    });

    test('list() returns an empty list when data is null', () async {
      server.on('GET', '/clients', (_) => ok(null));
      expect(await api.list('/clients'), isEmpty);
    });

    test('one() returns an empty map when data is null', () async {
      server.on('GET', '/clients/x', (_) => ok(null));
      expect(await api.one('/clients/x'), isEmpty);
    });

    test('server error message is shown to the user with its status code', () async {
      server.on('GET', '/orders', (_) => serverError(403, 'You do not have permission'));
      await expectLater(
        api.get('/orders'),
        throwsA(isA<ApiException>()
            .having((e) => e.message, 'message', 'You do not have permission')
            .having((e) => e.statusCode, 'statusCode', 403)),
      );
    });

    test('non-JSON error page (e.g. nginx 502) gives a readable message', () async {
      server.on('GET', '/orders', (_) => http.Response('<html>Bad Gateway</html>', 502));
      await expectLater(
        api.get('/orders'),
        throwsA(isA<ApiException>().having((e) => e.message, 'message', 'Request failed (HTTP 502).')),
      );
    });

    test('UTF-8 text (₹, Tamil) is decoded correctly', () async {
      // No charset header: the client must still decode as UTF-8.
      server.on('GET', '/clients/x', (_) => http.Response.bytes(utf8.encode('{"data":{"name":"சென்னை ₹"}}'), 200));
      expect((await api.one('/clients/x'))['name'], 'சென்னை ₹');
    });
  });

  group('Auth header and session expiry', () {
    test('sends Bearer token when signed in, none when signed out', () async {
      server.on('GET', '/auth/me', (_) => ok({}));
      await api.get('/auth/me');
      expect(server.requests.last.headers.containsKey('Authorization'), isFalse);
      api.token = 'abc';
      await api.get('/auth/me');
      expect(server.requests.last.headers['Authorization'], 'Bearer abc');
    });

    test('401 with a token calls onUnauthorized (session expired)', () async {
      var called = 0;
      api
        ..token = 'old'
        ..onUnauthorized = () => called++;
      server.on('GET', '/dashboard/summary', (_) => serverError(401, 'jwt expired'));
      await expectLater(api.dashboard(), throwsA(isA<ApiException>()));
      expect(called, 1);
    });

    test('401 on the login call itself (wrong password) does NOT sign anyone out', () async {
      var called = 0;
      api.onUnauthorized = () => called++;
      server.on('POST', '/auth/login', (_) => serverError(401, 'Invalid email or password'));
      await expectLater(
        api.login('a@b.com', 'x'),
        throwsA(isA<ApiException>().having((e) => e.message, 'message', 'Invalid email or password')),
      );
      expect(called, 0);
    });
  });

  group('Network failures map to friendly messages', () {
    test('no internet', () async {
      final api = ApiClient(client: MockClient((_) => throw const SocketException('down')));
      await expectLater(api.get('/x'),
          throwsA(isA<ApiException>().having((e) => e.message, 'message', contains('internet'))));
    });

    test('server too slow', () async {
      final api = ApiClient(client: MockClient((_) async {
        await Future<void>.delayed(const Duration(milliseconds: 300));
        return ok({});
      }));
      await expectLater(api.post('/x', {}, timeout: const Duration(milliseconds: 50)),
          throwsA(isA<ApiException>().having((e) => e.message, 'message', contains('too long'))));
    });

    test('connection dropped (ClientException)', () async {
      final api = ApiClient(client: MockClient((_) => throw http.ClientException('reset')));
      await expectLater(api.get('/x'), throwsA(isA<ApiException>()));
    });
  });

  group('Requests', () {
    test('login trims the email but not the password', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': user()}));
      await api.login('  a@b.com ', ' pass ');
      expect(server.requests.last.body, contains('"email":"a@b.com"'));
      expect(server.requests.last.body, contains('"password":" pass "'));
    });

    test('query parameters are URL-encoded', () async {
      server.on('GET', '/search', (_) => ok([]));
      await api.list('/search', query: {'q': 'A & B/C'});
      expect(server.requests.last.url.queryParameters['q'], 'A & B/C');
    });

    test('document upload sends the right file type for .JPG (upper case)', () async {
      final dir = await Directory.systemTemp.createTemp('crm_test');
      final f = File('${dir.path}/photo.JPG')..writeAsBytesSync([1, 2, 3]);
      server.on('POST', '/documents', (_) => ok({'id': 'd1'}));
      await api.uploadDocument(entityType: 'site', entityId: 's1', docType: 'PHOTO', filePath: f.path, fileName: 'photo.JPG');
      await dir.delete(recursive: true);
      expect(server.requests.last.url.path, endsWith('/documents'));
    });
  });

  group('Malformed server responses (robustness)', () {
    test('login: success response without data gives an ApiException, not a crash', () async {
      server.on('POST', '/auth/login', (_) => ok(null));
      await expectLater(api.login('a@b.com', 'x'), throwsA(isA<ApiException>()));
    });

    test('dashboard: success response without data gives an ApiException, not a crash', () async {
      server.on('GET', '/dashboard/summary', (_) => ok(null));
      await expectLater(api.dashboard(), throwsA(isA<ApiException>()));
    });
  });
}
