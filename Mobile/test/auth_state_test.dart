import 'dart:io';

import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/testing.dart';
import 'package:superlink_crm/api/api_client.dart';
import 'package:superlink_crm/state/auth_state.dart';

import 'helpers.dart';

void main() {
  TestWidgetsFlutterBinding.ensureInitialized();
  late FakeServer server;
  late ApiClient api;
  late AuthState auth;
  const storage = FlutterSecureStorage();

  setUp(() {
    resetStorage();
    server = FakeServer();
    api = ApiClient(client: server.client);
    auth = AuthState(api);
  });

  group('Sign in', () {
    test('success: stores the token, never the password', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 'jwt1', 'user': user()}));
      await auth.signIn('a@b.com', 'Secret123');
      expect(auth.status, AuthStatus.signedIn);
      expect(api.token, 'jwt1');
      expect(await storage.read(key: 'crm_token'), 'jwt1');
      expect((await storage.readAll()).values, isNot(contains('Secret123')));
    });

    test('wrong password: throws the server message and stays signed out', () async {
      server.on('POST', '/auth/login', (_) => serverError(401, 'Invalid email or password'));
      await expectLater(auth.signIn('a@b.com', 'bad'), throwsA(isA<ApiException>()));
      expect(auth.status, isNot(AuthStatus.signedIn));
      expect(await storage.read(key: 'crm_token'), isNull);
    });
  });

  group('App start (restore)', () {
    test('no saved token: goes to the sign-in screen', () async {
      await auth.restore();
      expect(auth.status, AuthStatus.signedOut);
    });

    test('saved token still valid: signed straight in', () async {
      resetStorage({'crm_token': 'jwt1'});
      server.on('GET', '/auth/me', (_) => ok(user()));
      await auth.restore();
      expect(auth.status, AuthStatus.signedIn);
      expect(auth.name, 'Test User');
    });

    test('saved token expired: token deleted, back to sign-in', () async {
      resetStorage({'crm_token': 'old'});
      server.on('GET', '/auth/me', (_) => serverError(401, 'jwt expired'));
      await auth.restore();
      expect(auth.status, AuthStatus.signedOut);
      expect(await storage.read(key: 'crm_token'), isNull);
    });

    test('offline at start: sign-in screen with a notice, token kept', () async {
      resetStorage({'crm_token': 'jwt1'});
      final api = ApiClient(client: MockClient((_) => throw const SocketException('down')));
      final auth = AuthState(api);
      await auth.restore();
      expect(auth.status, AuthStatus.signedOut);
      expect(auth.notice, contains('internet'));
      expect(await storage.read(key: 'crm_token'), 'jwt1');
    });

    test('server returns an unexpected answer: app must not hang on the spinner', () async {
      resetStorage({'crm_token': 'jwt1'});
      server.on('GET', '/auth/me', (_) => ok(null)); // success but no data
      try {
        await auth.restore();
      } catch (_) {}
      expect(auth.status, isNot(AuthStatus.loading),
          reason: 'A non-ApiException in restore() leaves the app on the loading spinner forever');
    });
  });

  group('During a session', () {
    test('token rejected mid-session: signed out with an explanation', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 'jwt1', 'user': user()}));
      server.on('GET', '/dashboard/summary', (_) => serverError(401, 'jwt expired'));
      await auth.signIn('a@b.com', 'x');
      await expectLater(api.dashboard(), throwsA(isA<ApiException>()));
      await Future<void>.delayed(Duration.zero);
      expect(auth.status, AuthStatus.signedOut);
      expect(auth.notice, contains('expired'));
      expect(await storage.read(key: 'crm_token'), isNull);
    });

    test('sign out clears token and user', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 'jwt1', 'user': user()}));
      await auth.signIn('a@b.com', 'x');
      await auth.signOut();
      expect(auth.status, AuthStatus.signedOut);
      expect(auth.user, isNull);
      expect(api.token, isNull);
      expect(await storage.read(key: 'crm_token'), isNull);
    });

    test('temporary password: must change, then cleared', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 'jwt1', 'user': user(mustChange: true)}));
      await auth.signIn('a@b.com', 'x');
      expect(auth.mustChangePassword, isTrue);
      auth.passwordChanged();
      expect(auth.mustChangePassword, isFalse);
    });
  });

  group('Permissions', () {
    Future<void> signInAs(List<String> perms, {String role = 'SALES'}) async {
      server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': user(permissions: perms, role: role)}));
      await auth.signIn('a@b.com', 'x');
    }

    test('company admin (*) can do everything', () async {
      await signInAs(['*']);
      expect(auth.can('billing.manage'), isTrue);
    });

    test('a user can only do what was granted', () async {
      await signInAs(['orders.view']);
      expect(auth.can('orders.view'), isTrue);
      expect(auth.can('billing.view'), isFalse);
    });

    test('missing permissions list means no access', () async {
      server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': {'id': 'u1'}}));
      await auth.signIn('a@b.com', 'x');
      expect(auth.can('orders.view'), isFalse);
    });

    test('field engineers only act on their own records', () async {
      await signInAs(['implementation.view'], role: 'FIELD_ENGINEER');
      expect(auth.ownsOnly, isTrue);
    });
  });
}
