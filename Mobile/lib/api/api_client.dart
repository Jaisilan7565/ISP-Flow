import 'dart:async';
import 'dart:convert';
import 'dart:io';

import 'package:http/http.dart' as http;
import 'package:http_parser/http_parser.dart';

import '../config.dart';

/// Error with a message that is safe to show to the user.
class ApiException implements Exception {
  ApiException(this.message, {this.statusCode});
  final String message;
  final int? statusCode;
  bool get isUnauthorized => statusCode == 401;
  @override
  String toString() => message;
}

/// Thin wrapper over the ISP-Flow REST API (/api/v1).
/// Every response is { success, statusCode, message, data, meta }; this returns `data`.
class ApiClient {
  ApiClient({http.Client? client}) : _http = client ?? http.Client();

  final http.Client _http;
  String? token;

  /// The server's message from the last successful call (e.g. "3 cycle invoice(s) generated").
  static String? lastMessage;

  /// Called when the server rejects the token (expired / user deactivated).
  void Function()? onUnauthorized;

  Map<String, String> get _headers => {
        'Content-Type': 'application/json',
        'Accept': 'application/json',
        if (token != null) 'Authorization': 'Bearer $token',
      };

  Uri _uri(String path, [Map<String, String>? query]) =>
      Uri.parse('$apiBase$path').replace(queryParameters: query);

  Future<dynamic> get(String path, {Map<String, String>? query}) =>
      _send(() => _http.get(_uri(path, query), headers: _headers));

  Future<dynamic> post(String path, Map<String, dynamic> body,
          {Duration timeout = const Duration(seconds: 30)}) =>
      _send(() => _http.post(_uri(path), headers: _headers, body: jsonEncode(body)),
          timeout: timeout);

  Future<dynamic> put(String path, Map<String, dynamic> body) =>
      _send(() => _http.put(_uri(path), headers: _headers, body: jsonEncode(body)));

  Future<dynamic> patch(String path, Map<String, dynamic> body) =>
      _send(() => _http.patch(_uri(path), headers: _headers, body: jsonEncode(body)));

  Future<dynamic> delete(String path) => _send(() => _http.delete(_uri(path), headers: _headers));

  /// GET that returns a list (empty list when data is null).
  Future<List<Map<String, dynamic>>> list(String path, {Map<String, String>? query}) async {
    final d = await get(path, query: query);
    return d is List ? d.whereType<Map>().map(Map<String, dynamic>.from).toList() : [];
  }

  /// GET that returns one object (empty map when data is null).
  Future<Map<String, dynamic>> one(String path, {Map<String, String>? query}) async {
    final d = await get(path, query: query);
    return d is Map ? Map<String, dynamic>.from(d) : {};
  }

  /// The data of a call that must return an object. A missing or wrongly shaped
  /// reply (server update, proxy page, bug) becomes a readable ApiException
  /// instead of a TypeError the screens cannot show.
  static Map<String, dynamic> _object(dynamic data) {
    if (data is Map) return Map<String, dynamic>.from(data);
    throw ApiException('Unexpected reply from the CRM server. Please try again.');
  }

  static List<dynamic> _array(dynamic data) => data is List ? List<dynamic>.from(data) : [];

  /// Multipart upload to POST /documents (field "file").
  Future<dynamic> uploadDocument({
    required String entityType,
    required String entityId,
    required String docType,
    required String filePath,
    required String fileName,
  }) {
    return _send(() async {
      final req = http.MultipartRequest('POST', _uri('/documents'))
        ..headers.addAll({'Accept': 'application/json', if (token != null) 'Authorization': 'Bearer $token'})
        ..fields.addAll({'entityType': entityType, 'entityId': entityId, 'docType': docType})
        ..files.add(await http.MultipartFile.fromPath('file', filePath, filename: fileName, contentType: _mime(fileName)));
      return http.Response.fromStream(await _http.send(req));
    }, timeout: const Duration(minutes: 3));
  }

  /// Server accepts PDF, images, Word, Excel, CSV (upload.middleware.js ALLOWED).
  static MediaType _mime(String name) {
    final ext = name.split('.').last.toLowerCase();
    const map = {
      'pdf': 'application/pdf',
      'png': 'image/png',
      'jpg': 'image/jpeg',
      'jpeg': 'image/jpeg',
      'webp': 'image/webp',
      'doc': 'application/msword',
      'docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'xls': 'application/vnd.ms-excel',
      'xlsx': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      'csv': 'text/csv',
    };
    return MediaType.parse(map[ext] ?? 'application/octet-stream');
  }

  /// Download link for a document. The server accepts the token as a query
  /// parameter on this route only, so it opens in the phone's browser / viewer.
  String documentUrl(String id) => '$apiBase/documents/$id/download?token=$token';

  Future<dynamic> _send(Future<http.Response> Function() call,
      {Duration timeout = const Duration(seconds: 30)}) async {
    http.Response res;
    try {
      res = await call().timeout(timeout);
    } on SocketException {
      throw ApiException('Cannot reach the CRM server. Check your internet connection.');
    } on TimeoutException {
      throw ApiException('The server took too long to answer. Please try again.');
    } on http.ClientException {
      throw ApiException('Cannot reach the CRM server.');
    }

    Map<String, dynamic>? body;
    try {
      final decoded = jsonDecode(utf8.decode(res.bodyBytes));
      if (decoded is Map<String, dynamic>) body = decoded;
    } catch (_) {
      // Non-JSON (e.g. nginx error page)
    }

    if (res.statusCode >= 200 && res.statusCode < 300) {
      lastMessage = body?['message'] as String?;
      return body?['data'];
    }
    final message = (body?['message'] as String?) ??
        'Request failed (HTTP ${res.statusCode}).';
    if (res.statusCode == 401 && token != null) onUnauthorized?.call();
    throw ApiException(message, statusCode: res.statusCode);
  }

  // ── Endpoints used by the app ──────────────────────────────────────────

  /// Returns { token, user }. Both must be present or sign-in cannot continue.
  Future<Map<String, dynamic>> login(String email, String password) async {
    final res = _object(await post('/auth/login', {'email': email.trim(), 'password': password}));
    if (res['token'] is! String || res['user'] is! Map) {
      throw ApiException('Unexpected reply from the CRM server. Please try again.');
    }
    return res;
  }

  Future<Map<String, dynamic>> me() async => _object(await get('/auth/me'));

  Future<Map<String, dynamic>> dashboard() async => _object(await get('/dashboard/summary'));

  Future<Map<String, dynamic>> agentsOverview() async => _object(await get('/agents/overview'));

  Future<Map<String, dynamic>> balances() async => _object(await get('/agents/balances'));

  Future<List<dynamic>> invoiceAlerts({String? status}) async =>
      _array(await get('/agents/invoice-alerts', query: status == null ? null : {'status': status}));

  Future<List<dynamic>> reminders() async =>
      _array(await get('/agents/reminders', query: {'limit': '50'}));

  /// AI assistant (Gemini on the server, with read-only CRM tools).
  Future<Map<String, dynamic>> chat(String question, List<Map<String, String>> history) async =>
      _object(await post(
        '/agents/chat',
        {'question': question, 'history': history},
        timeout: const Duration(seconds: 90),
      ));
}
