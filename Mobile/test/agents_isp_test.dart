import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:superlink_crm/api/api_client.dart';
import 'package:superlink_crm/screens/agents_screen.dart';
import 'package:superlink_crm/state/auth_state.dart';

import 'helpers.dart';

/// The AI Agents screen lists ISP renewal invoices still to arrive, and a billing
/// manager can mark one as received (which stops its reminder emails).
void main() {
  late FakeServer server;
  late ApiClient api;
  late AuthState auth;

  final ispAlert = {
    'id': 'a1',
    'isp_name': 'Bharti Airtel',
    'site_code': 'TGT-S-0001',
    'client_name': 'HDFC Bank',
    'renewal_date': '2026-12-10',
    'days_to_renewal': 3,
    'expected_amount': 8260,
    'isp_pay_by': '2027-01-09',
    'emails_sent': 1,
  };

  setUp(() {
    resetStorage();
    server = FakeServer();
    api = ApiClient(client: server.client);
    auth = AuthState(api);
  });

  Future<void> signedInAs(List<String> perms) async {
    server.on('POST', '/auth/login', (_) => ok({'token': 't', 'user': user(permissions: perms)}));
    await auth.signIn('a@b.com', 'x');
    server.on('GET', '/agents/overview', (_) => ok({'isp_invoice_alerts_open': [ispAlert]}));
  }

  Future<void> open(WidgetTester t) async {
    t.view.physicalSize = const Size(1080, 4000);
    t.view.devicePixelRatio = 2;
    addTearDown(t.view.reset);
    await t.pumpWidget(harness(const Scaffold(body: AgentsScreen()), api: api, auth: auth));
    await t.pumpAndSettle();
  }

  testWidgets('shows the ISP invoice still to arrive, with expected amount and pay-by date', (t) async {
    await signedInAs(['*']);
    await open(t);
    expect(find.text('ISP invoices to receive'), findsOneWidget);
    expect(find.text('Bharti Airtel · TGT-S-0001'), findsOneWidget);
    expect(find.textContaining('Expected ₹8,260 · pay ISP by 09 Jan 2027'), findsOneWidget);
    expect(find.text('in 3d'), findsOneWidget);
  });

  testWidgets('billing manager marks it received: invoice number and amount reach the server', (t) async {
    await signedInAs(['*']);
    Map<String, dynamic>? sent;
    server.on('POST', '/agents/isp-invoice-alerts/a1/received', (r) {
      sent = jsonDecode(r.body) as Map<String, dynamic>;
      return ok({'id': 'a1'}, message: 'Marked as received');
    });
    await open(t);
    await t.tap(find.text('Bharti Airtel · TGT-S-0001'));
    await t.pumpAndSettle();
    expect(find.text('ISP invoice received'), findsOneWidget);
    await t.enterText(find.widgetWithText(TextFormField, 'ISP invoice number'), 'AIRTEL/7781');
    await t.tap(find.text('Mark received'));
    await t.pumpAndSettle();
    expect(sent, isNotNull);
    expect(sent!['invoiceNumber'], 'AIRTEL/7781');
    expect(sent!['amount'], 8260);
    expect(server.count('GET', '/agents/overview'), 2, reason: 'list reloads after saving');
  });

  testWidgets('a user without billing.manage cannot open the form', (t) async {
    await signedInAs(['billing.view']);
    await open(t);
    await t.tap(find.text('Bharti Airtel · TGT-S-0001'));
    await t.pumpAndSettle();
    expect(find.text('ISP invoice received'), findsNothing);
    expect(server.count('POST', '/received'), 0);
  });
}
