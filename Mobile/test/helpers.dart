import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:http/testing.dart';
import 'package:provider/provider.dart';
import 'package:superlink_crm/api/api_client.dart';
import 'package:superlink_crm/state/auth_state.dart';

/// The server's standard envelope: { success, statusCode, message, data }.
http.Response ok(dynamic data, {String? message, int status = 200}) => http.Response(
      jsonEncode({'success': true, 'statusCode': status, 'message': message, 'data': data}),
      status,
      headers: {'content-type': 'application/json'},
    );

http.Response serverError(int status, String message) => http.Response(
      jsonEncode({'success': false, 'statusCode': status, 'message': message, 'data': null}),
      status,
      headers: {'content-type': 'application/json'},
    );

/// A fake CRM server. Every request is recorded; anything without a route
/// fails the test loudly, so no request can ever reach the real server.
class FakeServer {
  final routes = <String, http.Response Function(http.Request)>{};
  final requests = <http.Request>[];

  void on(String method, String path, http.Response Function(http.Request) handler) =>
      routes['$method $path'] = handler;

  late final MockClient client = MockClient((req) async {
    requests.add(req);
    final path = req.url.path.replaceFirst('/api/v1', '');
    final handler = routes['${req.method} $path'];
    if (handler == null) {
      throw StateError('Unexpected request in test: ${req.method} ${req.url}');
    }
    return handler(req);
  });

  int count(String method, String path) =>
      requests.where((r) => r.method == method && r.url.path.endsWith(path)).length;
}

Map<String, dynamic> user({List<String> permissions = const ['*'], String role = 'COMPANY_ADMIN', bool mustChange = false}) => {
      'id': 'u1',
      'name': 'Test User',
      'role': role,
      'role_label': 'Company Admin',
      'tenant_name': 'Test ISP',
      'permissions': permissions,
      'must_change_password': mustChange,
    };

void resetStorage([Map<String, String> values = const {}]) {
  FlutterSecureStorage.setMockInitialValues(Map.of(values));
  ApiClient.lastMessage = null;
}

/// Wraps a widget with the same providers main() sets up, using a fake server.
Widget harness(Widget child, {required ApiClient api, required AuthState auth}) => MultiProvider(
      providers: [
        Provider<ApiClient>.value(value: api),
        ChangeNotifierProvider<AuthState>.value(value: auth),
      ],
      child: MaterialApp(home: child),
    );
