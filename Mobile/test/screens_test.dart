import 'dart:io';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:superlink_crm/api/api_client.dart';
import 'package:superlink_crm/screens/admin/change_password_screen.dart';
import 'package:superlink_crm/screens/home_shell.dart';
import 'package:superlink_crm/screens/login_screen.dart';
import 'package:superlink_crm/state/auth_state.dart';
import 'package:superlink_crm/widgets/common.dart';

import 'helpers.dart';

void main() {
  late FakeServer server;
  late ApiClient api;
  late AuthState auth;

  setUp(() {
    resetStorage();
    server = FakeServer();
    api = ApiClient(client: server.client);
    auth = AuthState(api);
  });

  Future<void> signedInAs(List<String> perms) async {
    server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': user(permissions: perms)}));
    await auth.signIn('a@b.com', 'x');
    server.requests.clear();
  }

  group('Login screen', () {
    Finder field(String label) => find.widgetWithText(TextFormField, label);

    testWidgets('empty form shows both validation messages and sends nothing', (t) async {
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: auth));
      await t.tap(find.text('Sign in'));
      await t.pump();
      expect(find.text('Enter your email'), findsOneWidget);
      expect(find.text('Enter your password'), findsOneWidget);
      expect(server.requests, isEmpty);
    });

    testWidgets('email without @ is rejected', (t) async {
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: auth));
      await t.enterText(field('Email'), 'vimal');
      await t.enterText(field('Password'), 'x');
      await t.tap(find.text('Sign in'));
      await t.pump();
      expect(find.text('Enter your email'), findsOneWidget);
      expect(server.requests, isEmpty);
    });

    testWidgets('wrong password shows the server message', (t) async {
      server.on('POST', '/auth/login', (_) => serverError(401, 'Invalid email or password'));
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: auth));
      await t.enterText(field('Email'), 'a@b.com');
      await t.enterText(field('Password'), 'bad');
      await t.tap(find.text('Sign in'));
      await t.pumpAndSettle();
      expect(find.text('Invalid email or password'), findsOneWidget);
      expect(find.text('Sign in'), findsOneWidget, reason: 'button usable again');
    });

    testWidgets('no internet shows a friendly message', (t) async {
      server.on('POST', '/auth/login', (_) => throw const SocketException('down'));
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: auth));
      await t.enterText(field('Email'), 'a@b.com');
      await t.enterText(field('Password'), 'x');
      await t.tap(find.text('Sign in'));
      await t.pumpAndSettle();
      expect(find.textContaining('Check your internet connection'), findsOneWidget);
    });

    // A slow server (2 s), so the second tap lands while the first request is still running.
    ApiClient slowApi(List<http.BaseRequest> seen) => ApiClient(client: MockClient((req) async {
          seen.add(req);
          await Future<void>.delayed(const Duration(seconds: 2));
          return serverError(401, 'Invalid email or password');
        }));

    testWidgets('double-tapping Sign in sends only one request', (t) async {
      final seen = <http.BaseRequest>[];
      final api = slowApi(seen);
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: AuthState(api)));
      await t.enterText(field('Email'), 'a@b.com');
      await t.enterText(field('Password'), 'x');
      await t.tap(find.text('Sign in'));
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(find.byType(FilledButton), warnIfMissed: false);
      await t.pump(const Duration(seconds: 3));
      expect(seen, hasLength(1));
    });

    testWidgets('pressing Enter twice on the password field sends only one request', (t) async {
      final seen = <http.BaseRequest>[];
      final api = slowApi(seen);
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: AuthState(api)));
      await t.enterText(field('Email'), 'a@b.com');
      await t.enterText(field('Password'), 'x');
      await t.tap(field('Password'));
      await t.testTextInput.receiveAction(TextInputAction.done);
      await t.pump(const Duration(milliseconds: 200));
      await t.tap(field('Password')); // focus again, as a user tapping back into the field
      await t.pump();
      await t.testTextInput.receiveAction(TextInputAction.done);
      await t.pump(const Duration(seconds: 3));
      expect(seen, hasLength(1), reason: 'onFieldSubmitted calls _submit() without checking _busy');
    });

    testWidgets('unexpected server answer shows an error instead of failing silently', (t) async {
      server.on('POST', '/auth/login', (_) => ok(null));
      await t.pumpWidget(harness(const LoginScreen(), api: api, auth: auth));
      await t.enterText(field('Email'), 'a@b.com');
      await t.enterText(field('Password'), 'x');
      await t.tap(find.text('Sign in'));
      await t.pumpAndSettle();
      final crash = t.takeException();
      expect(crash, isNull, reason: 'Uncaught ${crash.runtimeType} escaped the sign-in button');
      expect(find.textContaining('Unexpected reply'), findsOneWidget);
      expect(find.text('Sign in'), findsOneWidget, reason: 'button usable again');
    });
  });

  group('Change password rules', () {
    Future<void> fill(WidgetTester t, String current, String next, String again) async {
      final fields = find.byType(TextFormField);
      await t.enterText(fields.at(0), current);
      await t.enterText(fields.at(1), next);
      await t.enterText(fields.at(2), again);
      await t.tap(find.widgetWithText(FilledButton, 'Change password'));
      await t.pump();
    }

    testWidgets('too short / letters only / numbers only are rejected', (t) async {
      await signedInAs(['*']);
      await t.pumpWidget(harness(const ChangePasswordScreen(forced: true), api: api, auth: auth));
      for (final bad in ['abc123', 'abcdefghij', '1234567890']) {
        await fill(t, 'Temp1234', bad, bad);
        expect(find.textContaining('8–72 characters'), findsOneWidget, reason: bad);
      }
      expect(server.requests, isEmpty);
    });

    testWidgets('new password must differ and must match', (t) async {
      await signedInAs(['*']);
      await t.pumpWidget(harness(const ChangePasswordScreen(forced: true), api: api, auth: auth));
      await fill(t, 'Temp1234', 'Temp1234', 'Temp1234');
      expect(find.text('Must differ from the current one'), findsOneWidget);
      await fill(t, 'Temp1234', 'NewPass99', 'NewPass98');
      expect(find.text('Does not match'), findsOneWidget);
      expect(server.requests, isEmpty);
    });

    testWidgets('valid change calls the server and clears the flag', (t) async {
      server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': user(mustChange: true)}));
      await auth.signIn('a@b.com', 'x');
      server.on('POST', '/auth/change-password', (_) => ok(null, message: 'Password changed'));
      await t.pumpWidget(harness(const ChangePasswordScreen(forced: true), api: api, auth: auth));
      await fill(t, 'Temp1234', 'NewPass99', 'NewPass99');
      await t.pumpAndSettle();
      expect(server.count('POST', '/auth/change-password'), 1);
      expect(auth.mustChangePassword, isFalse);
    });
  });

  group('Menu shows only what the role may use', () {
    List<String> menuFor(List<String> perms) {
      final a = AuthState(api)..user = user(permissions: perms);
      return modules.where((m) => canSee(a, m.perm)).map((m) => m.label).toList();
    }

    test('company admin sees all 15 menus', () {
      expect(menuFor(['*']), hasLength(15));
    });

    test('no permissions: only Dashboard and Settings', () {
      expect(menuFor([]), ['Dashboard', 'Settings']);
    });

    test('billing.view opens Invoices, Payments & treasury and the AI menus', () {
      expect(menuFor(['billing.view']),
          containsAll(['Invoices', 'Payments & treasury', 'AI assistant', 'AI agents', 'Balances']));
    });

    test('treasury.view alone opens Payments & treasury but not Invoices', () {
      final m = menuFor(['treasury.view']);
      expect(m, contains('Payments & treasury'));
      expect(m, isNot(contains('Invoices')));
    });

    test('Team opens for users.manage, feasibility.assign or implementation.manage', () {
      for (final p in ['users.manage', 'feasibility.assign', 'implementation.manage']) {
        expect(menuFor([p]), contains('Team'), reason: p);
      }
      expect(menuFor(['orders.view']), isNot(contains('Team')));
    });
  });

  group('Home screen', () {
    void dashboardRoute() => server.on('GET', '/dashboard/summary', (_) => ok({
          'today': '2026-12-04',
          'money': {'outstanding': '125000.50', 'collected': 50000, 'billed': 175000, 'live_mrc': 9000},
          'pipeline': {'feasibility': {'NEW': 2, 'DONE': 1}, 'quotes': {}, 'sites': {'LIVE': 4}, 'invoices': {}},
          'alerts': [
            {'title': 'Invoice overdue', 'severity': 'bad', 'ref': 'INV-1'},
            {'title': 'Invoice overdue', 'severity': 'bad', 'ref': 'INV-2'},
          ],
          'recent': [],
        }));

    testWidgets('dashboard shows money in rupees, pipeline counts and grouped alerts', (t) async {
      await signedInAs(['*']);
      dashboardRoute();
      await t.pumpWidget(harness(const HomeShell(), api: api, auth: auth));
      await t.pumpAndSettle();
      expect(find.text('₹1,25,001'), findsOneWidget); // Indian grouping, rounded
      expect(find.text('3'), findsWidgets); // feasibility 2 + 1
      expect(find.text('Invoice overdue'), findsOneWidget); // two rows grouped into one line
    });

    testWidgets('dashboard error shows Try again, and retry recovers', (t) async {
      await signedInAs(['*']);
      var calls = 0;
      server.on('GET', '/dashboard/summary', (_) => ++calls == 1 ? serverError(500, 'Database busy') : ok({'today': '2026-12-04'}));
      await t.pumpWidget(harness(const HomeShell(), api: api, auth: auth));
      await t.pumpAndSettle();
      expect(find.text('Database busy'), findsOneWidget);
      await t.tap(find.text('Try again'));
      await t.pumpAndSettle();
      expect(find.text('Database busy'), findsNothing);
      expect(find.text('Pipeline'), findsOneWidget);
    });

    testWidgets('empty dashboard does not crash', (t) async {
      await signedInAs(['*']);
      server.on('GET', '/dashboard/summary', (_) => ok({}));
      await t.pumpWidget(harness(const HomeShell(), api: api, auth: auth));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('Nothing flagged. All clear.'), findsOneWidget);
    });

    testWidgets('sign out from the menu asks first, then signs out', (t) async {
      await signedInAs(['*']);
      dashboardRoute();
      // The test font draws every letter as a wide square, so long menu labels
      // overflow here. Checked separately on the emulator at large font sizes.
      final orig = FlutterError.onError;
      FlutterError.onError = (d) {
        if (!d.toString().contains('overflowed')) orig?.call(d);
      };
      addTearDown(() => FlutterError.onError = orig);
      await t.pumpWidget(harness(const HomeShell(), api: api, auth: auth));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('Open navigation menu'));
      await t.pumpAndSettle();
      await t.scrollUntilVisible(find.text('Sign out'), 200,
          scrollable: find.descendant(of: find.byType(NavigationDrawer), matching: find.byType(Scrollable)).first);
      await t.tap(find.text('Sign out'));
      await t.pumpAndSettle();
      expect(t.takeException(), isNull);
      expect(find.text('Sign out?'), findsOneWidget);
      await t.tap(find.widgetWithText(FilledButton, 'Sign out'));
      await t.pumpAndSettle();
      expect(auth.status, AuthStatus.signedOut);
    });

    testWidgets('a limited user sees a limited menu', (t) async {
      await signedInAs(['orders.view']);
      dashboardRoute();
      await t.pumpWidget(harness(const HomeShell(), api: api, auth: auth));
      await t.pumpAndSettle();
      await t.tap(find.byTooltip('Open navigation menu'));
      await t.pumpAndSettle();
      Finder inMenu(String s) => find.descendant(of: find.byType(NavigationDrawer), matching: find.text(s));
      expect(inMenu('Client orders'), findsOneWidget);
      expect(inMenu('Invoices'), findsNothing);
      expect(inMenu('Team'), findsNothing);
    });
  });

  group('Formatting', () {
    test('money: Indian grouping, accepts Postgres numeric strings, null → ₹0', () {
      expect(money(12345678), '₹1,23,45,678');
      expect(money('2500.40'), '₹2,500');
      expect(money(null), '₹0');
      expect(money('abc'), '₹0');
    });

    test('dates: readable, and never crash on bad input', () {
      expect(shortDate('2026-12-03'), '03 Dec 2026');
      expect(shortDate(null), '—');
      expect(shortDate('not a date'), 'not a date');
    });
  });
}
