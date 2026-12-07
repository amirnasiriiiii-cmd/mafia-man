import 'package:appwrite/appwrite.dart';

class MafiaAuthService {
  static const endpoint = 'https://fra.cloud.appwrite.io/v1';
  static const projectId = '6b07ab18000a7a4b0bcc';

  late final Client _client = Client()
      .setEndpoint(endpoint)
      .setProject(projectId);
  late final Account _account = Account(_client);

  Future<Map<String, dynamic>> signIn({
    required String email,
    required String password,
  }) async {
    await _account.createEmailPasswordSession(
      email: email.trim(),
      password: password,
    );
    return _loadCurrentProfile();
  }

  Future<Map<String, dynamic>> signInAsGuest({
    required String name,
    required int age,
    required String gender,
  }) async {
    try {
      await _account.get();
    } on AppwriteException {
      await _account.createAnonymousSession();
    }

    final profile = await _loadCurrentProfile();
    final prefs = Map<String, dynamic>.from(profile['prefs'] as Map? ?? {});
    prefs.addAll({
      'playerName': name.trim(),
      'playerAge': age,
      'playerGender': gender,
      'playerAvatarRef': prefs['playerAvatarRef'] ?? 'preset:masked',
    });
    await _account.updatePrefs(prefs: prefs);
    return _loadCurrentProfile();
  }

  Future<Map<String, dynamic>> register({
    required String email,
    required String password,
    required String name,
    required int age,
    required String gender,
  }) async {
    await _account.create(
      userId: ID.unique(),
      email: email.trim(),
      password: password,
      name: name.trim(),
    );
    await _account.createEmailPasswordSession(
      email: email.trim(),
      password: password,
    );
    final profile = await _loadCurrentProfile();
    final prefs = Map<String, dynamic>.from(profile['prefs'] as Map? ?? {});
    prefs.addAll({
      'playerName': name.trim(),
      'playerAge': age,
      'playerGender': gender,
      'playerAvatarRef': 'preset:masked',
    });
    await _account.updatePrefs(prefs: prefs);
    return _loadCurrentProfile();
  }

  Future<Map<String, dynamic>> _loadCurrentProfile() async {
    final user = await _account.get();
    final prefsResult = await _account.getPrefs();
    final prefs = Map<String, dynamic>.from(
      prefsResult['prefs'] as Map? ?? prefsResult,
    );
    return {
      'userId': user.$id,
      'email': user.email,
      'name': prefs['playerName'] ?? user.name,
      'prefs': prefs,
    };
  }

  Future<void> signOut() async {
    await _account.deleteSession(sessionId: 'current');
  }
}
