import 'api_client.dart';

/// Dropdown data shared by several forms.
extension Lookups on ApiClient {
  /// Active clients (customers) for order / request forms.
  Future<List<Map<String, dynamic>>> customers() async =>
      (await list('/admin/customers')).where((c) => c['is_active'] != false).toList();

  /// Users who can survey (for assigning feasibility / owning orders).
  Future<List<Map<String, dynamic>>> surveyors() =>
      list('/admin/users/lookup', query: {'role': 'FIELD_ENGINEER,OPERATIONS,COMMERCIAL_MANAGER,TENANT_ADMIN'});

  Future<List<Map<String, dynamic>>> users() => list('/admin/users/lookup');

  /// ISP vendors from Masters.
  Future<List<Map<String, dynamic>>> isps() async =>
      (await list('/admin/vendors', query: {'type': 'ISP'})).where((v) => v['is_active'] != false).toList();
}
