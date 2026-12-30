import 'package:flutter/material.dart';
import 'package:supabase_flutter/supabase_flutter.dart';

class SupabaseAuthGate extends StatelessWidget {
  const SupabaseAuthGate({super.key});

  @override
  Widget build(BuildContext context) {
    return StreamBuilder<AuthState>(
      stream: Supabase.instance.client.auth.onAuthStateChange,
      builder: (context, snapshot) {
        final session = Supabase.instance.client.auth.currentSession;
        if (session == null) return const SupabaseAuthScreen();
        return const SupabaseAccountScreen();
      },
    );
  }
}

class SupabaseAuthScreen extends StatefulWidget {
  const SupabaseAuthScreen({super.key});

  @override
  State<SupabaseAuthScreen> createState() => _SupabaseAuthScreenState();
}

class _SupabaseAuthScreenState extends State<SupabaseAuthScreen> {
  final _phone = TextEditingController();
  final _password = TextEditingController();
  final _nickname = TextEditingController();
  bool _register = false;
  bool _busy = false;
  String? _error;

  @override
  void dispose() {
    _phone.dispose();
    _password.dispose();
    _nickname.dispose();
    super.dispose();
  }

  Future<void> _submit() async {
    final phone = _phone.text.trim();
    final password = _password.text;
    final nickname = _nickname.text.trim();
    if (!RegExp(r'^\+[1-9][0-9]{7,14}$').hasMatch(phone)) {
      setState(() => _error = 'Введи номер в международном формате, например +79991234567.');
      return;
    }
    if (password.length < 10) {
      setState(() => _error = 'Пароль должен содержать минимум 10 символов.');
      return;
    }
    if (_register && (nickname.length < 2 || nickname.length > 32)) {
      setState(() => _error = 'Никнейм должен содержать от 2 до 32 символов.');
      return;
    }

    setState(() {
      _busy = true;
      _error = null;
    });
    try {
      final auth = Supabase.instance.client.auth;
      if (_register) {
        final result = await auth.signUp(
          phone: phone,
          password: password,
          data: {'nickname': nickname},
        );
        if (result.session == null) {
          throw StateError(
            'Сервер запросил подтверждение телефона. Для входа без SMS отключи Phone confirmations в настройках Supabase Auth.',
          );
        }
      } else {
        await auth.signInWithPassword(phone: phone, password: password);
      }
    } on AuthException catch (error) {
      if (mounted) setState(() => _error = error.message);
    } catch (error) {
      if (mounted) setState(() => _error = error.toString().replaceFirst('Bad state: ', ''));
    } finally {
      if (mounted) setState(() => _busy = false);
    }
  }

  InputDecoration _decoration(String label, IconData icon) => InputDecoration(
        labelText: label,
        prefixIcon: Icon(icon),
        filled: true,
        fillColor: const Color(0xFF151A31),
        border: OutlineInputBorder(
          borderRadius: BorderRadius.circular(15),
          borderSide: BorderSide.none,
        ),
      );

  @override
  Widget build(BuildContext context) => Scaffold(
        body: DecoratedBox(
          decoration: const BoxDecoration(
            gradient: LinearGradient(
              begin: Alignment.topLeft,
              end: Alignment.bottomRight,
              colors: [Color(0xFF101A3A), Color(0xFF080B1B), Color(0xFF1A1035)],
            ),
          ),
          child: SafeArea(
            child: Center(
              child: SingleChildScrollView(
                padding: const EdgeInsets.all(24),
                child: ConstrainedBox(
                  constraints: const BoxConstraints(maxWidth: 420),
                  child: Column(
                    crossAxisAlignment: CrossAxisAlignment.stretch,
                    children: [
                      const Icon(Icons.bubble_chart_rounded, size: 68, color: Color(0xFF9B8BFF)),
                      const SizedBox(height: 12),
                      const Text('Snichat', textAlign: TextAlign.center,
                          style: TextStyle(fontSize: 30, fontWeight: FontWeight.w800)),
                      const SizedBox(height: 26),
                      TextField(
                        controller: _phone,
                        keyboardType: TextInputType.phone,
                        decoration: _decoration('Телефон (+79991234567)', Icons.phone),
                      ),
                      if (_register) ...[
                        const SizedBox(height: 10),
                        TextField(
                          controller: _nickname,
                          textCapitalization: TextCapitalization.words,
                          decoration: _decoration('Никнейм', Icons.person_outline),
                        ),
                      ],
                      const SizedBox(height: 10),
                      TextField(
                        controller: _password,
                        obscureText: true,
                        decoration: _decoration('Пароль (от 10 символов)', Icons.lock_outline),
                      ),
                      const SizedBox(height: 16),
                      FilledButton(
                        onPressed: _busy ? null : _submit,
                        child: Text(_busy
                            ? 'Подождите…'
                            : _register ? 'Создать аккаунт' : 'Войти'),
                      ),
                      TextButton(
                        onPressed: _busy
                            ? null
                            : () => setState(() {
                                  _register = !_register;
                                  _error = null;
                                }),
                        child: Text(_register ? 'Уже есть аккаунт? Войти' : 'Создать аккаунт'),
                      ),
                      if (_error != null) ...[
                        const SizedBox(height: 10),
                        Text(_error!, textAlign: TextAlign.center,
                            style: const TextStyle(color: Color(0xFFFF7B85))),
                      ],
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
}

class SupabaseAccountScreen extends StatelessWidget {
  const SupabaseAccountScreen({super.key});

  @override
  Widget build(BuildContext context) {
    final user = Supabase.instance.client.auth.currentUser;
    final phone = user?.phone ?? '';
    final nickname = user?.userMetadata?['nickname']?.toString() ?? 'Пользователь';
    return Scaffold(
      backgroundColor: const Color(0xFF080B1B),
      appBar: AppBar(
        title: const Text('Snichat'),
        backgroundColor: const Color(0xFF10152A),
        actions: [
          IconButton(
            tooltip: 'Выйти',
            onPressed: () => Supabase.instance.client.auth.signOut(),
            icon: const Icon(Icons.logout),
          ),
        ],
      ),
      body: Center(
        child: Padding(
          padding: const EdgeInsets.all(24),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(Icons.verified_user_outlined, size: 58, color: Color(0xFF9B8BFF)),
              const SizedBox(height: 16),
              Text(nickname, style: const TextStyle(fontSize: 22, fontWeight: FontWeight.bold)),
              const SizedBox(height: 6),
              Text(phone, style: const TextStyle(color: Color(0xFF9BA7C9))),
              const SizedBox(height: 22),
              const Text(
                'Аккаунт Supabase подключён. Чаты и E2EE ещё не переключены на новый сервер — старый Matrix-клиент не используется в этом режиме.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFFB7C0DC)),
              ),
            ],
          ),
        ),
      ),
    );
  }
}
