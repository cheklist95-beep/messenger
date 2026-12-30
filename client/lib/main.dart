import 'dart:convert';
import 'package:flutter/material.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;

const identityBase = String.fromEnvironment('SNICHAT_IDENTITY_URL', defaultValue: 'http://10.0.2.2:8090');
const secureStorage = FlutterSecureStorage();

void main() => runApp(const SnichatApp());

class SnichatApp extends StatelessWidget {
  const SnichatApp({super.key});
  @override
  Widget build(BuildContext context) => MaterialApp(
    debugShowCheckedModeBanner: false,
    title: 'Snichat',
    theme: ThemeData(brightness: Brightness.dark, scaffoldBackgroundColor: const Color(0xFF080B1B), colorScheme: ColorScheme.fromSeed(seedColor: const Color(0xFF8B5CF6), brightness: Brightness.dark), useMaterial3: true),
    home: const AuthGate(),
  );
}

class AuthGate extends StatefulWidget { const AuthGate({super.key}); @override State<AuthGate> createState() => _AuthGateState(); }
class _AuthGateState extends State<AuthGate> {
  bool _loading = true;
  Map<String, dynamic>? _user;
  @override void initState() { super.initState(); _restore(); }
  Future<void> _restore() async {
    final token = await secureStorage.read(key: 'session');
    if (token != null) {
      try {
        final response = await http.get(Uri.parse('$identityBase/v1/me'), headers: {'authorization': 'Bearer $token'}).timeout(const Duration(seconds: 12));
        if (response.statusCode == 200) _user = jsonDecode(response.body)['user'] as Map<String, dynamic>;
        else await secureStorage.delete(key: 'session');
      } catch (_) {}
    }
    if (mounted) setState(() => _loading = false);
  }
  @override Widget build(BuildContext context) {
    if (_loading) return const Scaffold(body: Center(child: CircularProgressIndicator()));
    if (_user != null) return HomeScreen(user: _user!, onLogout: () async { final token = await secureStorage.read(key: 'session'); if (token != null) { try { await http.post(Uri.parse('$identityBase/v1/logout'), headers: {'authorization': 'Bearer $token'}).timeout(const Duration(seconds: 5)); } catch (_) {} } await secureStorage.delete(key: 'session'); await secureStorage.delete(key: 'matrix_access_token'); await secureStorage.delete(key: 'matrix_homeserver'); await secureStorage.delete(key: 'matrix_user_id'); await secureStorage.delete(key: 'matrix_device_id'); if (mounted) setState(() => _user = null); });
    return AuthScreen(onAuthenticated: (user) { if (mounted) setState(() => _user = user); });
  }
}

class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key, required this.onAuthenticated});
  final ValueChanged<Map<String, dynamic>> onAuthenticated;
  @override State<AuthScreen> createState() => _AuthScreenState();
}
class _AuthScreenState extends State<AuthScreen> {
  final phone = TextEditingController(), code = TextEditingController(), password = TextEditingController(), nickname = TextEditingController();
  bool register = false, codeSent = false, verified = false, busy = false;
  String? verificationToken, error;
  Future<Map<String, dynamic>> post(String path, Map<String, dynamic> data) async {
    final response = await http.post(Uri.parse('$identityBase$path'), headers: {'content-type': 'application/json'}, body: jsonEncode(data)).timeout(const Duration(seconds: 15));
    final value = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode < 200 || response.statusCode >= 300) throw Exception(value['hint'] ?? value['message'] ?? value['error'] ?? 'Request failed');
    return value;
  }
  Future<void> run(Future<void> Function() action) async {
    setState(() { busy = true; error = null; });
    try { await action(); } catch (e) { if (mounted) setState(() => error = e.toString().replaceFirst('Exception: ', '')); }
    if (mounted) setState(() => busy = false);
  }
  Future<void> requestCode() => run(() async { await post('/v1/otp/request', {'phone': phone.text.trim()}); setState(() => codeSent = true); });
  Future<void> verifyCode() => run(() async { final result = await post('/v1/otp/verify', {'phone': phone.text.trim(), 'code': code.text.trim()}); setState(() { verificationToken = result['verificationToken'] as String; verified = true; }); });
  Future<void> createAccount() => run(() async {
    await post('/v1/register', {'phone': phone.text.trim(), 'verificationToken': verificationToken, 'password': password.text, 'nickname': nickname.text.trim()});
    final result = await post('/v1/login', {'phone': phone.text.trim(), 'password': password.text});
    await secureStorage.write(key: 'session', value: result['token'] as String);
    final matrix = result['matrix'];
    if (matrix is Map) {
      await secureStorage.write(key: 'matrix_access_token', value: matrix['accessToken']?.toString());
      await secureStorage.write(key: 'matrix_homeserver', value: matrix['homeserver']?.toString());
      await secureStorage.write(key: 'matrix_user_id', value: matrix['userId']?.toString());
      await secureStorage.write(key: 'matrix_device_id', value: matrix['deviceId']?.toString());
    }
    widget.onAuthenticated(Map<String, dynamic>.from(result['user'] as Map));
  });
  Future<void> login() => run(() async {
    final result = await post('/v1/login', {'phone': phone.text.trim(), 'password': password.text});
    await secureStorage.write(key: 'session', value: result['token'] as String);
    final matrix = result['matrix'];
    if (matrix is Map) {
      await secureStorage.write(key: 'matrix_access_token', value: matrix['accessToken']?.toString());
      await secureStorage.write(key: 'matrix_homeserver', value: matrix['homeserver']?.toString());
      await secureStorage.write(key: 'matrix_user_id', value: matrix['userId']?.toString());
      await secureStorage.write(key: 'matrix_device_id', value: matrix['deviceId']?.toString());
    }
    widget.onAuthenticated(Map<String, dynamic>.from(result['user'] as Map));
  });
  @override void dispose() { phone.dispose(); code.dispose(); password.dispose(); nickname.dispose(); super.dispose(); }
  InputDecoration field(String label, IconData icon) => InputDecoration(labelText: label, prefixIcon: Icon(icon), filled: true, fillColor: const Color(0xFF151A31), border: OutlineInputBorder(borderRadius: BorderRadius.circular(15), borderSide: BorderSide.none));
  @override Widget build(BuildContext context) => Scaffold(body: DecoratedBox(decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF101A3A), Color(0xFF080B1B), Color(0xFF1A1035)])), child: SafeArea(child: Center(child: SingleChildScrollView(padding: const EdgeInsets.all(24), child: ConstrainedBox(constraints: const BoxConstraints(maxWidth: 420), child: Column(crossAxisAlignment: CrossAxisAlignment.stretch, children: [
    Container(width: 76, height: 76, alignment: Alignment.center, decoration: BoxDecoration(borderRadius: BorderRadius.circular(24), gradient: const LinearGradient(colors: [Color(0xFF6D5AE6), Color(0xFF28A6C7)])), child: const Icon(Icons.bubble_chart_rounded, size: 42)),
    const SizedBox(height: 18), const Text('Snichat', textAlign: TextAlign.center, style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800)),
    const SizedBox(height: 6), const Text('Твои разговоры — твоя вселенная', textAlign: TextAlign.center, style: TextStyle(color: Color(0xFF9BA7C9))),
    const SizedBox(height: 28),
    if (!register) ...[
      TextField(controller: phone, keyboardType: TextInputType.phone, decoration: field('Номер телефона (+7...)', Icons.phone)),
      const SizedBox(height: 12), TextField(controller: password, obscureText: true, decoration: field('Пароль', Icons.lock_outline)),
      const SizedBox(height: 16), FilledButton(onPressed: busy ? null : login, child: Text(busy ? 'Входим…' : 'Войти')),
      TextButton(onPressed: busy ? null : () => setState(() { register = true; codeSent = false; verified = false; }), child: const Text('Создать аккаунт')),
    ] else ...[
      TextField(controller: phone, keyboardType: TextInputType.phone, decoration: field('Номер телефона (+7...)', Icons.phone)),
      const SizedBox(height: 10),
      if (!codeSent) FilledButton(onPressed: busy ? null : requestCode, child: const Text('Получить SMS-код')),
      if (codeSent && !verified) ...[TextField(controller: code, keyboardType: TextInputType.number, decoration: field('Код подтверждения', Icons.sms_outlined)), const SizedBox(height: 10), FilledButton(onPressed: busy ? null : verifyCode, child: const Text('Подтвердить номер'))],
      if (verified) ...[TextField(controller: nickname, decoration: field('Никнейм', Icons.person_outline)), const SizedBox(height: 10), TextField(controller: password, obscureText: true, decoration: field('Пароль (от 10 символов)', Icons.lock_outline)), const SizedBox(height: 10), FilledButton(onPressed: busy ? null : createAccount, child: const Text('Зарегистрироваться'))],
      TextButton(onPressed: busy ? null : () => setState(() { register = false; codeSent = false; verified = false; }), child: const Text('Уже есть аккаунт? Войти')),
    ],
    if (busy) const Padding(padding: EdgeInsets.only(top: 10), child: LinearProgressIndicator()),
    if (error != null) Padding(padding: const EdgeInsets.only(top: 12), child: Text(error!, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFFFF7B85)))),
    const SizedBox(height: 18), const Text('Подключение: $identityBase', textAlign: TextAlign.center, style: TextStyle(fontSize: 10, color: Color(0xFF7884A7))),
  ])))))));
  }
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.user, required this.onLogout});
  final Map<String, dynamic> user;
  final VoidCallback onLogout;
  @override State<HomeScreen> createState() => _HomeScreenState();
}
class _HomeScreenState extends State<HomeScreen> {
  int tab = 0;
  @override Widget build(BuildContext context) {
    final pages = [
      const _InfoPage(icon: Icons.forum_outlined, title: 'Твои чаты', subtitle: 'Подключение Matrix и E2EE — следующий этап разработки.'),
      const _InfoPage(icon: Icons.people_outline, title: 'Контакты', subtitle: 'Контакты Snichat появятся здесь.'),
      _InfoPage(icon: Icons.person_outline, title: widget.user['nickname']?.toString() ?? 'Профиль', subtitle: widget.user['phone']?.toString() ?? ''),
    ];
    return Scaffold(body: DecoratedBox(decoration: const BoxDecoration(gradient: LinearGradient(begin: Alignment.topLeft, end: Alignment.bottomRight, colors: [Color(0xFF101A3A), Color(0xFF080B1B), Color(0xFF1A1035)])), child: SafeArea(child: Column(children: [
      Padding(padding: const EdgeInsets.all(20), child: Row(children: [const Icon(Icons.bubble_chart_rounded, color: Color(0xFF9B8BFF), size: 30), const SizedBox(width: 10), const Expanded(child: Text('Snichat', style: TextStyle(fontSize: 24, fontWeight: FontWeight.w800))), IconButton(onPressed: widget.onLogout, tooltip: 'Выйти', icon: const Icon(Icons.logout))])),
      Expanded(child: pages[tab]),
    ]))), bottomNavigationBar: NavigationBar(selectedIndex: tab, onDestinationSelected: (value) => setState(() => tab = value), backgroundColor: const Color(0xFF10152A), destinations: const [NavigationDestination(icon: Icon(Icons.forum_outlined), label: 'Чаты'), NavigationDestination(icon: Icon(Icons.people_outline), label: 'Контакты'), NavigationDestination(icon: Icon(Icons.person_outline), label: 'Профиль')]));
  }
}

class _InfoPage extends StatelessWidget {
  const _InfoPage({required this.icon, required this.title, required this.subtitle});
  final IconData icon; final String title; final String subtitle;
  @override Widget build(BuildContext context) => Center(child: Padding(padding: const EdgeInsets.all(28), child: Column(mainAxisSize: MainAxisSize.min, children: [Icon(icon, size: 58, color: const Color(0xFF9B8BFF)), const SizedBox(height: 14), Text(title, style: const TextStyle(fontSize: 23, fontWeight: FontWeight.bold)), const SizedBox(height: 8), Text(subtitle, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFF9BA7C9)))])));
}