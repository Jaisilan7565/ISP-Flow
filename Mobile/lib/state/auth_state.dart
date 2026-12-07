import 'package:flutter/foundation.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';

import '../api/api_client.dart';

enum AuthStatus { loading, signedOut, signedIn }

/// Holds the signed-in user. The JWT lives in the phone's secure storage;
/// the password is never stored.
class AuthState extends ChangeNotifier {
  AuthState(this.api) {
    api.onUnauthorized = () => signOut(reason: 'Your session expired. Please sign in again.');
  }

  final ApiClient api;
  static const _storage = FlutterSecureStorage();
  static const _tokenKey = 'crm_token';

  AuthStatus status = AuthStatus.loading;
  Map<String, dynamic>? user;
  String? notice;

  String get name => (user?['name'] as String?) ?? '';
  String get company => (user?['tenant_name'] as String?) ?? '';
  String get roleLabel => (user?['role_label'] as String?) ?? '';
  String get role => (user?['role'] as String?) ?? '';
  String get userId => (user?['id'] as String?) ?? '';

  /// Field engineers act only on records they own (roles.js `ownsOnly`).
  bool get ownsOnly => role == 'FIELD_ENGINEER';

  /// New users and reset passwords must pick their own password first.
  bool get mustChangePassword => user?['must_change_password'] == true;

  void passwordChanged() {
    user = {...?user, 'must_change_password': false};
    notifyListeners();
  }

  bool can(String permission) {
    final perms = user?['permissions'];
    // Company Admin gets ['*'] from the server (same rule as roles.js `can`).
    return perms is List && (perms.contains('*') || perms.contains(permission));
  }

  /// On app start: reuse the saved token if the server still accepts it.
  /// Always ends signed in or signed out, never stuck on the loading spinner.
  Future<void> restore() async {
    String? saved;
    try {
      saved = await _storage.read(key: _tokenKey);
    } catch (_) {
      // Secure storage can fail (e.g. after a backup restore to a new phone).
      saved = null;
    }
    if (saved == null) {
      status = AuthStatus.signedOut;
      notifyListeners();
      return;
    }
    api.token = saved;
    try {
      user = await api.me();
      status = AuthStatus.signedIn;
    } on ApiException catch (e) {
      if (e.isUnauthorized) {
        await _deleteToken();
        api.token = null;
      } else {
        // Offline or odd reply at start: keep the token, let the user retry from the login screen.
        notice = e.message;
      }
      status = AuthStatus.signedOut;
    } catch (_) {
      notice = 'Could not check your saved sign-in. Please sign in again.';
      status = AuthStatus.signedOut;
    }
    notifyListeners();
  }

  Future<void> _deleteToken() async {
    try {
      await _storage.delete(key: _tokenKey);
    } catch (_) {}
  }

  Future<void> signIn(String email, String password) async {
    final res = await api.login(email, password);
    api.token = res['token'] as String;
    user = Map<String, dynamic>.from(res['user'] as Map);
    try {
      await _storage.write(key: _tokenKey, value: api.token);
    } catch (_) {
      // Signed in for this session; the user will just have to sign in again next launch.
    }
    notice = null;
    status = AuthStatus.signedIn;
    notifyListeners();
  }

  Future<void> signOut({String? reason}) async {
    await _deleteToken();
    api.token = null;
    user = null;
    notice = reason;
    status = AuthStatus.signedOut;
    notifyListeners();
  }
}
