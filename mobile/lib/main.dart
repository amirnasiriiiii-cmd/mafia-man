import 'package:flutter/material.dart';
import 'screens/lobby_screen.dart';
import 'services/iran_api_client.dart';
import 'services/iran_auth_client.dart';
import 'services/session_store.dart';

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const MafiaManApp());
}

class MafiaManApp extends StatefulWidget {
  const MafiaManApp({super.key});
  @override
  State<MafiaManApp> createState() => _MafiaManAppState();
}

class _MafiaManAppState extends State<MafiaManApp> {
  final _session = IranSessionStore();
  late final _api = IranApiClient(getAccessToken: _session.readAccessToken);
  late final _auth = IranAuthClient();
  Map<String, dynamic>? _user;
  bool _loading = true;

  @override
  void initState() {
    super.initState();
    _restore();
  }

  Future<void> _restore() async {
    final active = await _session.hasSession();
    final user = active ? await _session.readUser() : null;
    if (!mounted) return;
    setState(() {
      _user = user;
      _loading = false;
    });
  }

  Future<void> _guestLogin() async {
    final result = await _auth.createGuest();
    final user = result['user'] as Map<String, dynamic>;
    await _session.save(accessToken: result['token'] as String, user: user);
    if (mounted) setState(() => _user = user);
  }

  Future<void> _logout() async {
    await _session.clear();
    if (mounted) setState(() => _user = null);
  }

  @override
  void dispose() {
    _api.close();
    _auth.close();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => MaterialApp(
        debugShowCheckedModeBanner: false,
        title: 'MAFIA MAN',
        theme: ThemeData(
          brightness: Brightness.dark,
          scaffoldBackgroundColor: const Color(0xFF080808),
          colorScheme: const ColorScheme.dark(
            primary: Color(0xFFD6AE55),
            secondary: Color(0xFFE6C875),
            surface: Color(0xFF17130D),
          ),
          appBarTheme: const AppBarTheme(
            backgroundColor: Color(0xFF090909),
            foregroundColor: Color(0xFFE6C875),
            centerTitle: true,
          ),
          cardTheme: CardThemeData(
            color: const Color(0xFF17130D),
            shape: RoundedRectangleBorder(
              borderRadius: BorderRadius.circular(18),
              side: const BorderSide(color: Color(0x665D4824)),
            ),
          ),
          inputDecorationTheme: InputDecorationTheme(
            filled: true,
            fillColor: const Color(0xFF15120D),
            border: OutlineInputBorder(borderRadius: BorderRadius.circular(14)),
          ),
        ),
        home: _loading
            ? const Scaffold(body: Center(child: CircularProgressIndicator()))
            : _user == null
                ? _WelcomeScreen(onGuestLogin: _guestLogin)
                : LobbyScreen(
                    api: _api,
                    user: _user!,
                    onLogout: _logout,
                  ),
      );
}

class _WelcomeScreen extends StatefulWidget {
  const _WelcomeScreen({required this.onGuestLogin});
  final Future<void> Function() onGuestLogin;
  @override
  State<_WelcomeScreen> createState() => _WelcomeScreenState();
}

class _WelcomeScreenState extends State<_WelcomeScreen> {
  bool _busy = false;
  String? _error;

  Future<void> _login() async {
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      await widget.onGuestLogin();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        body: SafeArea(
          child: Center(
            child: Padding(
              padding: const EdgeInsets.all(28),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  const Icon(Icons.shield_moon, size: 78, color: Color(0xFFD6AE55)),
                  const SizedBox(height: 18),
                  const Text('MAFIA MAN', style: TextStyle(
                    color: Color(0xFFE6C875), fontSize: 30,
                    fontWeight: FontWeight.w900, letterSpacing: 3,
                  )),
                  const SizedBox(height: 8),
                  const Text('ورود به دنیای مافیا'),
                  const SizedBox(height: 34),
                  SizedBox(
                    width: double.infinity,
                    child: FilledButton.icon(
                      onPressed: _busy ? null : _login,
                      icon: _busy
                          ? const SizedBox(width: 18,height: 18,child: CircularProgressIndicator(strokeWidth: 2))
                          : const Icon(Icons.person_outline),
                      label: Text(_busy ? 'در حال اتصال...' : 'ورود سریع به‌عنوان مهمان'),
                      style: FilledButton.styleFrom(
                        backgroundColor: const Color(0xFFD6AE55),
                        foregroundColor: Colors.black,
                        padding: const EdgeInsets.symmetric(vertical: 17),
                      ),
                    ),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 16),
                    Text(_error!, style: const TextStyle(color: Colors.redAccent)),
                  ],
                  const SizedBox(height: 22),
                  const Text('اتصال امن به سرور ایران', style: TextStyle(color: Colors.white38, fontSize: 12)),
                ],
              ),
            ),
          ),
        ),
      );
}
