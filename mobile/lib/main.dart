// Flutter's stable Material library remains the supported cross-platform UI API.\n// ignore_for_file: deprecated_member_use\n\nimport 'package:appwrite/appwrite.dart';
import 'package:flutter/material.dart';

import 'services/auth_service.dart';

const gold = Color(0xFFD4AF37);
const background = Color(0xFF090909);
const panel = Color(0xFF171717);

void main() {
  WidgetsFlutterBinding.ensureInitialized();
  runApp(const MafiaManApp());
}

class MafiaManApp extends StatelessWidget {
  const MafiaManApp({super.key});

  @override
  Widget build(BuildContext context) {
    return MaterialApp(
      title: 'MAFIA MAN',
      debugShowCheckedModeBanner: false,
      theme: ThemeData(
        brightness: Brightness.dark,
        scaffoldBackgroundColor: background,
        colorScheme: const ColorScheme.dark(
          primary: gold,
          secondary: gold,
          surface: panel,
        ),
        useMaterial3: true,
        inputDecorationTheme: InputDecorationTheme(
          filled: true,
          fillColor: panel,
          labelStyle: const TextStyle(color: Colors.white70),
          border: OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: BorderSide(color: gold.withValues(alpha: .35)),
          ),
          enabledBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: BorderSide(color: gold.withValues(alpha: .25)),
          ),
          focusedBorder: OutlineInputBorder(
            borderRadius: BorderRadius.circular(14),
            borderSide: const BorderSide(color: gold, width: 1.4),
          ),
        ),
      ),
      home: const Directionality(
        textDirection: TextDirection.rtl,
        child: SignInScreen(),
      ),
    );
  }
}

class SignInScreen extends StatefulWidget {
  const SignInScreen({super.key});

  @override
  State<SignInScreen> createState() => _SignInScreenState();
}

class _SignInScreenState extends State<SignInScreen> {
  final _auth = MafiaAuthService();
  final _email = TextEditingController();
  final _password = TextEditingController();
  bool _obscure = true;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _email.dispose();
    _password.dispose();
    super.dispose();
  }

  Future<void> _run(Future<Map<String, dynamic>> Function() action) async {
    if (_busy) return;
    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final profile = await action();
      if (!mounted) return;
      Navigator.of(context).pushReplacement(
        MaterialPageRoute(
          builder: (_) => LobbyPlaceholderScreen(
            profile: profile,
            auth: _auth,
          ),
        ),
      );
    } on AppwriteException catch (e) {
      if (mounted) setState(() => _error = e.message ?? 'ارتباط با سرور ناموفق بود.');
    } catch (e) {
      if (mounted) setState(() => _error = 'خطا: $e');
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  Future<void> _login() async {
    final email = _email.text.trim();
    final password = _password.text;
    if (email.isEmpty || !email.contains('@') || password.isEmpty) {
      setState(() => _error = 'ایمیل و رمز عبور معتبر را وارد کن.');
      return;
    }
    await _run(() => _auth.signIn(email: email, password: password));
  }

  Future<void> _guest() async {
    final details = await showDialog<Map<String, dynamic>>(
      context: context,
      builder: (_) => const GuestProfileDialog(),
    );
    if (details == null || !mounted) return;
    await _run(() => _auth.signInAsGuest(
      name: details['name'] as String,
      age: details['age'] as int,
      gender: details['gender'] as String,
    ));
  }

  Future<void> _register() async {
    final result = await Navigator.of(context).push<Map<String, dynamic>>(
      MaterialPageRoute(builder: (_) => const RegisterScreen()),
    );
    if (result == null || !mounted) return;
    await _run(() => _auth.register(
      email: result['email'] as String,
      password: result['password'] as String,
      name: result['name'] as String,
      age: result['age'] as int,
      gender: result['gender'] as String,
    ));
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: SafeArea(
        child: LayoutBuilder(
          builder: (context, constraints) => SingleChildScrollView(
            padding: const EdgeInsets.symmetric(horizontal: 26, vertical: 24),
            child: ConstrainedBox(
              constraints: BoxConstraints(minHeight: constraints.maxHeight - 48),
              child: Column(
                mainAxisAlignment: MainAxisAlignment.center,
                children: [
                  Container(
                    width: 92,
                    height: 92,
                    decoration: BoxDecoration(
                      shape: BoxShape.circle,
                      border: Border.all(color: gold, width: 1.5),
                      gradient: const RadialGradient(
                        colors: [Color(0xFF302611), Color(0xFF111111)],
                      ),
                    ),
                    child: const Icon(Icons.diamond_outlined, color: gold, size: 45),
                  ),
                  const SizedBox(height: 22),
                  const Text(
                    'MAFIA MAN',
                    textDirection: TextDirection.ltr,
                    style: TextStyle(
                      color: gold,
                      fontSize: 29,
                      fontWeight: FontWeight.w800,
                      letterSpacing: 3.2,
                    ),
                  ),
                  const SizedBox(height: 8),
                  const Text('ورود به دنیای مافیا',
                      style: TextStyle(color: Colors.white70, fontSize: 16)),
                  const SizedBox(height: 34),
                  TextField(
                    controller: _email,
                    keyboardType: TextInputType.emailAddress,
                    textDirection: TextDirection.ltr,
                    decoration: const InputDecoration(
                      labelText: 'ایمیل',
                      prefixIcon: Icon(Icons.alternate_email, color: gold),
                    ),
                  ),
                  const SizedBox(height: 14),
                  TextField(
                    controller: _password,
                    obscureText: _obscure,
                    textDirection: TextDirection.ltr,
                    decoration: InputDecoration(
                      labelText: 'رمز عبور',
                      prefixIcon: const Icon(Icons.lock_outline, color: gold),
                      suffixIcon: IconButton(
                        onPressed: () => setState(() => _obscure = !_obscure),
                        icon: Icon(_obscure ? Icons.visibility : Icons.visibility_off),
                      ),
                    ),
                    onSubmitted: (_) => _login(),
                  ),
                  if (_error != null) ...[
                    const SizedBox(height: 14),
                    Text(_error!, textAlign: TextAlign.center,
                        style: const TextStyle(color: Colors.redAccent)),
                  ],
                  const SizedBox(height: 22),
                  SizedBox(
                    width: double.infinity,
                    height: 52,
                    child: FilledButton(
                      onPressed: _busy ? null : _login,
                      style: FilledButton.styleFrom(
                        backgroundColor: gold,
                        foregroundColor: Colors.black,
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                      child: _busy
                          ? const SizedBox(width: 22, height: 22,
                              child: CircularProgressIndicator(strokeWidth: 2, color: Colors.black))
                          : const Text('ورود به حساب', style: TextStyle(fontWeight: FontWeight.bold)),
                    ),
                  ),
                  const SizedBox(height: 12),
                  SizedBox(
                    width: double.infinity,
                    height: 50,
                    child: OutlinedButton(
                      onPressed: _busy ? null : _register,
                      style: OutlinedButton.styleFrom(
                        foregroundColor: gold,
                        side: BorderSide(color: gold.withValues(alpha: .7)),
                        shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(14)),
                      ),
                      child: const Text('ساخت حساب جدید'),
                    ),
                  ),
                  const SizedBox(height: 18),
                  TextButton(
                    onPressed: _busy ? null : _guest,
                    child: const Text('ورود به‌عنوان مهمان',
                        style: TextStyle(color: Colors.white70)),
                  ),
                  const SizedBox(height: 22),
                  Text(
                    'اتصال مستقیم و امن به حساب Appwrite',
                    textAlign: TextAlign.center,
                    style: TextStyle(color: Colors.white.withValues(alpha: .38), fontSize: 11),
                  ),
                ],
              ),
            ),
          ),
        ),
      ),
    );
  }
}

class GuestProfileDialog extends StatefulWidget {
  const GuestProfileDialog({super.key});

  @override
  State<GuestProfileDialog> createState() => _GuestProfileDialogState();
}

class _GuestProfileDialogState extends State<GuestProfileDialog> {
  final _name = TextEditingController();
  final _age = TextEditingController();
  String _gender = 'male';
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    _age.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _name.text.trim();
    final age = int.tryParse(_age.text.trim());
    if (name.length < 2 || age == null || age < 1 || age > 120) {
      setState(() => _error = 'نام و سن معتبر را وارد کن.');
      return;
    }
    Navigator.pop(context, {'name': name, 'age': age, 'gender': _gender});
  }

  @override
  Widget build(BuildContext context) {
    return AlertDialog(
      backgroundColor: panel,
      title: const Text('ساخت پروفایل مهمان'),
      content: Column(
        mainAxisSize: MainAxisSize.min,
        children: [
          TextField(controller: _name, decoration: const InputDecoration(labelText: 'نام بازیکن')),
          const SizedBox(height: 12),
          TextField(controller: _age, keyboardType: TextInputType.number,
              decoration: const InputDecoration(labelText: 'سن')),
          const SizedBox(height: 12),
          DropdownButtonFormField<String>(
            initialValue: _gender,
            decoration: const InputDecoration(labelText: 'جنسیت'),
            items: const [
              DropdownMenuItem(value: 'male', child: Text('مرد')),
              DropdownMenuItem(value: 'female', child: Text('زن')),
              DropdownMenuItem(value: 'other', child: Text('سایر')),
            ],
            onChanged: (value) => setState(() => _gender = value ?? 'male'),
          ),
          if (_error != null) Padding(
            padding: const EdgeInsets.only(top: 10),
            child: Text(_error!, style: const TextStyle(color: Colors.redAccent)),
          ),
        ],
      ),
      actions: [
        TextButton(onPressed: () => Navigator.pop(context), child: const Text('انصراف')),
        FilledButton(onPressed: _submit, child: const Text('ادامه')),
      ],
    );
  }
}

class RegisterScreen extends StatefulWidget {
  const RegisterScreen({super.key});

  @override
  State<RegisterScreen> createState() => _RegisterScreenState();
}

class _RegisterScreenState extends State<RegisterScreen> {
  final _name = TextEditingController();
  final _email = TextEditingController();
  final _password = TextEditingController();
  final _age = TextEditingController();
  String _gender = 'male';
  String? _error;

  @override
  void dispose() {
    _name.dispose();
    _email.dispose();
    _password.dispose();
    _age.dispose();
    super.dispose();
  }

  void _submit() {
    final name = _name.text.trim();
    final email = _email.text.trim();
    final password = _password.text;
    final age = int.tryParse(_age.text.trim());
    if (name.length < 2 || name.length > 50 ||
        !RegExp(r'^[^\s@]+@[^\s@]+\.[^\s@]+$').hasMatch(email) ||
        password.length < 8 || age == null || age < 1 || age > 120) {
      setState(() => _error = 'اطلاعات را بررسی کن؛ رمز عبور حداقل ۸ کاراکتر باشد.');
      return;
    }
    Navigator.pop(context, {
      'name': name, 'email': email, 'password': password,
      'age': age, 'gender': _gender,
    });
  }

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      appBar: AppBar(title: const Text('ساخت حساب جدید')),
      body: SafeArea(
        child: ListView(
          padding: const EdgeInsets.all(22),
          children: [
            const Text('ثبت‌نام در MAFIA MAN',
                style: TextStyle(color: gold, fontSize: 22, fontWeight: FontWeight.bold)),
            const SizedBox(height: 22),
            TextField(controller: _name, decoration: const InputDecoration(labelText: 'نام بازیکن')),
            const SizedBox(height: 12),
            TextField(controller: _age, keyboardType: TextInputType.number,
                decoration: const InputDecoration(labelText: 'سن')),
            const SizedBox(height: 12),
            DropdownButtonFormField<String>(
              initialValue: _gender,
              decoration: const InputDecoration(labelText: 'جنسیت'),
              items: const [
                DropdownMenuItem(value: 'male', child: Text('مرد')),
                DropdownMenuItem(value: 'female', child: Text('زن')),
                DropdownMenuItem(value: 'other', child: Text('سایر')),
              ],
              onChanged: (value) => setState(() => _gender = value ?? 'male'),
            ),
            const SizedBox(height: 12),
            TextField(controller: _email, keyboardType: TextInputType.emailAddress,
                textDirection: TextDirection.ltr,
                decoration: const InputDecoration(labelText: 'ایمیل')),
            const SizedBox(height: 12),
            TextField(controller: _password, obscureText: true,
                textDirection: TextDirection.ltr,
                decoration: const InputDecoration(labelText: 'رمز عبور (حداقل ۸ کاراکتر)')),
            if (_error != null) Padding(
              padding: const EdgeInsets.only(top: 14),
              child: Text(_error!, style: const TextStyle(color: Colors.redAccent)),
            ),
            const SizedBox(height: 22),
            SizedBox(height: 52, child: FilledButton(
              onPressed: _submit,
              style: FilledButton.styleFrom(backgroundColor: gold, foregroundColor: Colors.black),
              child: const Text('ثبت‌نام و ورود'),
            )),
          ],
        ),
      ),
    );
  }
}

class LobbyPlaceholderScreen extends StatelessWidget {
  const LobbyPlaceholderScreen({
    super.key,
    required this.profile,
    required this.auth,
  });

  final Map<String, dynamic> profile;
  final MafiaAuthService auth;

  @override
  Widget build(BuildContext context) {
    final name = profile['name']?.toString() ?? 'بازیکن';
    return Scaffold(
      appBar: AppBar(
        title: const Text('MAFIA MAN'),
        actions: [
          IconButton(
            tooltip: 'خروج',
            onPressed: () async {
              try {
                await auth.signOut();
              } finally {
                if (context.mounted) {
                  Navigator.of(context).pushAndRemoveUntil(
                    MaterialPageRoute(builder: (_) => const SignInScreen()),
                    (_) => false,
                  );
                }
              }
            },
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(26),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.verified_user_outlined, color: gold, size: 58),
              const SizedBox(height: 18),
              Text('خوش آمدی $name',
                  style: const TextStyle(color: gold, fontSize: 23, fontWeight: FontWeight.bold)),
              const SizedBox(height: 12),
              const Text(
                'ورود به حساب با موفقیت انجام شد. اتصال لابی و امکانات بازی در مرحله بعد اضافه می‌شود.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Colors.white70, height: 1.8),
              ),
              const SizedBox(height: 20),
              const Chip(
                avatar: Icon(Icons.cloud_done_outlined, color: gold),
                label: Text('حساب Appwrite متصل است'),
                backgroundColor: panel,
              ),
            ],
          ),
        ),
      ),
    );
  }
}
