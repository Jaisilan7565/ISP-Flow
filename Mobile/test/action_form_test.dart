import 'package:flutter/material.dart';
import 'package:flutter_test/flutter_test.dart';
import 'package:superlink_crm/api/api_client.dart';
import 'package:superlink_crm/state/auth_state.dart';
import 'package:superlink_crm/widgets/action_form.dart';

import 'helpers.dart';

/// The generic form behind "Record payment", "Credit note", "Quote won", etc.
void main() {
  late FakeServer server;
  late ApiClient api;

  setUp(() {
    resetStorage();
    server = FakeServer();
    api = ApiClient(client: server.client);
  });

  Widget paymentForm() => harness(
        ActionFormScreen(
          title: 'Payment received',
          saveLabel: 'Save payment',
          fields: const [
            FSpec('amount', 'Amount received ₹', type: FType.number, required: true),
            FSpec('tdsAmount', 'TDS deducted ₹', type: FType.number, initial: 0),
            FSpec('reference', 'Reference'),
          ],
          submit: (b) => api.post('/treasury/receipts', {...b, 'invoiceId': 'inv1'}),
        ),
        api: api,
        auth: AuthState(api),
      );

  Future<void> enterAmount(WidgetTester t, String amount) async {
    await t.enterText(find.byType(TextFormField).first, amount);
    await t.tap(find.text('Save payment'));
    await t.pumpAndSettle();
  }

  testWidgets('amount is required', (t) async {
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '');
    expect(find.text('Required'), findsOneWidget);
    expect(server.requests, isEmpty);
  });

  testWidgets('sends numbers as numbers and leaves out blank fields', (t) async {
    server.on('POST', '/treasury/receipts', (_) => ok({'id': 'r1'}));
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '25000.50');
    final body = server.requests.single.body;
    expect(body, contains('"amount":25000.5'));
    expect(body, contains('"tdsAmount":0'));
    expect(body, isNot(contains('reference')));
  });

  testWidgets('server rejection is shown and the form stays open', (t) async {
    server.on('POST', '/treasury/receipts', (_) => serverError(400, 'Amount exceeds outstanding'));
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '999999');
    expect(find.text('Amount exceeds outstanding'), findsOneWidget);
    expect(find.text('Save payment'), findsOneWidget);
  });

  testWidgets('double-tapping Save payment records only one payment', (t) async {
    server.on('POST', '/treasury/receipts', (_) => ok({'id': 'r1'}));
    await t.pumpWidget(paymentForm());
    await t.enterText(find.byType(TextFormField).first, '1000');
    await t.tap(find.text('Save payment'));
    await t.pump(const Duration(milliseconds: 80)); // a fast human double tap
    await t.tap(find.byType(FilledButton), warnIfMissed: false);
    await t.pumpAndSettle();
    expect(server.count('POST', '/treasury/receipts'), 1);
  });

  testWidgets('a minus sign cannot be typed, so payments are never negative', (t) async {
    server.on('POST', '/treasury/receipts', (_) => ok({'id': 'r1'}));
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '-5000');
    expect(server.requests.single.body, contains('"amount":5000'));
  });

  testWidgets('Indian-style amount "1,25,000" is read as 125000', (t) async {
    server.on('POST', '/treasury/receipts', (_) => ok({'id': 'r1'}));
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '1,25,000');
    expect(server.requests.single.body, contains('"amount":125000'));
  });

  testWidgets('letters cannot be typed into an amount', (t) async {
    await t.pumpWidget(paymentForm());
    await enterAmount(t, 'NaN');
    expect(t.takeException(), isNull);
    expect(find.text('Required'), findsOneWidget);
    expect(server.requests, isEmpty);
  });

  testWidgets('two decimal points are caught by validation', (t) async {
    await t.pumpWidget(paymentForm());
    await enterAmount(t, '1.2.3');
    expect(find.text('Enter a number'), findsOneWidget);
    expect(server.requests, isEmpty);
  });
}
