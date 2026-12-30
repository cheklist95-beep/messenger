import 'dart:convert';

import 'package:flutter/material.dart';
import 'package:flutter/services.dart';
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:http/http.dart' as http;
import 'package:matrix/matrix.dart';

import 'matrix_service.dart';

const identityBase = String.fromEnvironment(
  'SNICHAT_IDENTITY_URL',
  defaultValue: 'http://10.0.2.2:8090',
);
const secureStorage = FlutterSecureStorage();

void main() => runApp(const SnichatApp());

class SnichatApp extends StatelessWidget {
  const SnichatApp({super.key});

  @override
  Widget build(BuildContext context) => MaterialApp(
        debugShowCheckedModeBanner: false,
        title: 'Snichat',
        theme: ThemeData(
          brightness: Brightness.dark,
          scaffoldBackgroundColor: const Color(0xFF080B1B),
          colorScheme: ColorScheme.fromSeed(
            seedColor: const Color(0xFF8B5CF6),
            brightness: Brightness.dark,
          ),
          useMaterial3: true,
        ),
        home: const AuthGate(),
      );
}

class AuthGate extends StatefulWidget {
  const AuthGate({super.key});

  @override
  State<AuthGate> createState() => _AuthGateState();
}

class _AuthGateState extends State<AuthGate> {
  bool _loading = true;
  Map<String, dynamic>? _user;

  @override
  void initState() {
    super.initState();
    _restore();
  }

  Future<void> _restore() async {
    final token = await secureStorage.read(key: 'session');
    if (token != null) {
      try {
        final response = await http
            .get(
              Uri.parse('$identityBase/v1/me'),
              headers: {'authorization': 'Bearer $token'},
            )
            .timeout(const Duration(seconds: 12));
        if (response.statusCode == 200) {
          _user = jsonDecode(response.body)['user'] as Map<String, dynamic>;
        } else {
          await secureStorage.delete(key: 'session');
        }
      } catch (_) {}
    }
    if (mounted) setState(() => _loading = false);
  }

  Future<void> _logout() async {
    final token = await secureStorage.read(key: 'session');
    if (token != null) {
      try {
        await http
            .post(
              Uri.parse('$identityBase/v1/logout'),
              headers: {'authorization': 'Bearer $token'},
            )
            .timeout(const Duration(seconds: 5));
      } catch (_) {}
    }
    for (final key in [
      'session',
      'matrix_access_token',
      'matrix_homeserver',
      'matrix_user_id',
      'matrix_device_id',
      'matrix_recovery_key',
      'matrix_recovery_key_pending_notice',
    ]) {
      await secureStorage.delete(key: key);
    }
    if (mounted) setState(() => _user = null);
  }

  @override
  Widget build(BuildContext context) {
    if (_loading) {
      return const Scaffold(body: Center(child: CircularProgressIndicator()));
    }
    if (_user != null) {
      return HomeScreen(user: _user!, onLogout: _logout);
    }
    return AuthScreen(
      onAuthenticated: (user) {
        if (mounted) setState(() => _user = user);
      },
    );
  }
}

class AuthScreen extends StatefulWidget {
  const AuthScreen({super.key, required this.onAuthenticated});

  final ValueChanged<Map<String, dynamic>> onAuthenticated;

  @override
  State<AuthScreen> createState() => _AuthScreenState();
}

class _AuthScreenState extends State<AuthScreen> {
  final phone = TextEditingController();
  final code = TextEditingController();
  final password = TextEditingController();
  final nickname = TextEditingController();
  bool register = false;
  bool codeSent = false;
  bool verified = false;
  bool busy = false;
  String? verificationToken;
  String? error;

  Future<Map<String, dynamic>> post(
    String path,
    Map<String, dynamic> data,
  ) async {
    final response = await http
        .post(
          Uri.parse('$identityBase$path'),
          headers: {'content-type': 'application/json'},
          body: jsonEncode(data),
        )
        .timeout(const Duration(seconds: 15));
    final value = jsonDecode(response.body) as Map<String, dynamic>;
    if (response.statusCode < 200 || response.statusCode >= 300) {
      throw Exception(
        value['hint'] ?? value['message'] ?? value['error'] ?? 'Request failed',
      );
    }
    return value;
  }

  Future<void> run(Future<void> Function() action) async {
    setState(() {
      busy = true;
      error = null;
    });
    try {
      await action();
    } catch (e) {
      if (mounted) {
        setState(() => error = e.toString().replaceFirst('Exception: ', ''));
      }
    }
    if (mounted) setState(() => busy = false);
  }

  Future<void> _saveMatrixSession(Map<String, dynamic> result) async {
    final matrix = result['matrix'];
    if (matrix is! Map) return;
    await secureStorage.write(
      key: 'matrix_access_token',
      value: matrix['accessToken']?.toString(),
    );
    await secureStorage.write(
      key: 'matrix_homeserver',
      value: matrix['homeserver']?.toString(),
    );
    await secureStorage.write(
      key: 'matrix_user_id',
      value: matrix['userId']?.toString(),
    );
    await secureStorage.write(
      key: 'matrix_device_id',
      value: matrix['deviceId']?.toString(),
    );
  }

  Future<void> requestCode() => run(() async {
        await post('/v1/otp/request', {'phone': phone.text.trim()});
        setState(() => codeSent = true);
      });

  Future<void> verifyCode() => run(() async {
        final result = await post('/v1/otp/verify', {
          'phone': phone.text.trim(),
          'code': code.text.trim(),
        });
        setState(() {
          verificationToken = result['verificationToken'] as String;
          verified = true;
        });
      });

  Future<void> createAccount() => run(() async {
        await post('/v1/register', {
          'phone': phone.text.trim(),
          'verificationToken': verificationToken,
          'password': password.text,
          'nickname': nickname.text.trim(),
        });
        final result = await post('/v1/login', {
          'phone': phone.text.trim(),
          'password': password.text,
        });
        await secureStorage.write(
          key: 'session',
          value: result['token'] as String,
        );
        await _saveMatrixSession(result);
        widget.onAuthenticated(
          Map<String, dynamic>.from(result['user'] as Map),
        );
      });

  Future<void> login() => run(() async {
        final result = await post('/v1/login', {
          'phone': phone.text.trim(),
          'password': password.text,
        });
        await secureStorage.write(
          key: 'session',
          value: result['token'] as String,
        );
        await _saveMatrixSession(result);
        widget.onAuthenticated(
          Map<String, dynamic>.from(result['user'] as Map),
        );
      });

  @override
  void dispose() {
    phone.dispose();
    code.dispose();
    password.dispose();
    nickname.dispose();
    super.dispose();
  }

  InputDecoration field(String label, IconData icon) => InputDecoration(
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
              colors: [
                Color(0xFF101A3A),
                Color(0xFF080B1B),
                Color(0xFF1A1035),
              ],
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
                      Container(
                        width: 76,
                        height: 76,
                        alignment: Alignment.center,
                        decoration: BoxDecoration(
                          borderRadius: BorderRadius.circular(24),
                          gradient: const LinearGradient(
                            colors: [Color(0xFF6D5AE6), Color(0xFF28A6C7)],
                          ),
                        ),
                        child: const Icon(
                          Icons.bubble_chart_rounded,
                          size: 42,
                        ),
                      ),
                      const SizedBox(height: 18),
                      const Text(
                        'Snichat',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 30,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                      const SizedBox(height: 6),
                      const Text(
                        'Твои разговоры — твоя вселенная',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Color(0xFF9BA7C9)),
                      ),
                      const SizedBox(height: 28),
                      if (!register) ...[
                        TextField(
                          controller: phone,
                          keyboardType: TextInputType.phone,
                          decoration: field(
                            'Номер телефона (+7...)',
                            Icons.phone,
                          ),
                        ),
                        const SizedBox(height: 12),
                        TextField(
                          controller: password,
                          obscureText: true,
                          decoration: field('Пароль', Icons.lock_outline),
                        ),
                        const SizedBox(height: 16),
                        FilledButton(
                          onPressed: busy ? null : login,
                          child: Text(busy ? 'Входим…' : 'Войти'),
                        ),
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => setState(() {
                                    register = true;
                                    codeSent = false;
                                    verified = false;
                                  }),
                          child: const Text('Создать аккаунт'),
                        ),
                      ] else ...[
                        TextField(
                          controller: phone,
                          keyboardType: TextInputType.phone,
                          decoration: field(
                            'Номер телефона (+7...)',
                            Icons.phone,
                          ),
                        ),
                        const SizedBox(height: 10),
                        if (!codeSent)
                          FilledButton(
                            onPressed: busy ? null : requestCode,
                            child: const Text('Получить SMS-код'),
                          ),
                        if (codeSent && !verified) ...[
                          TextField(
                            controller: code,
                            keyboardType: TextInputType.number,
                            decoration: field(
                              'Код подтверждения',
                              Icons.sms_outlined,
                            ),
                          ),
                          const SizedBox(height: 10),
                          FilledButton(
                            onPressed: busy ? null : verifyCode,
                            child: const Text('Подтвердить номер'),
                          ),
                        ],
                        if (verified) ...[
                          TextField(
                            controller: nickname,
                            decoration: field('Никнейм', Icons.person_outline),
                          ),
                          const SizedBox(height: 10),
                          TextField(
                            controller: password,
                            obscureText: true,
                            decoration: field(
                              'Пароль (от 10 символов)',
                              Icons.lock_outline,
                            ),
                          ),
                          const SizedBox(height: 10),
                          FilledButton(
                            onPressed: busy ? null : createAccount,
                            child: const Text('Зарегистрироваться'),
                          ),
                        ],
                        TextButton(
                          onPressed: busy
                              ? null
                              : () => setState(() {
                                    register = false;
                                    codeSent = false;
                                    verified = false;
                                  }),
                          child: const Text('Уже есть аккаунт? Войти'),
                        ),
                      ],
                      if (busy)
                        const Padding(
                          padding: EdgeInsets.only(top: 10),
                          child: LinearProgressIndicator(),
                        ),
                      if (error != null)
                        Padding(
                          padding: const EdgeInsets.only(top: 12),
                          child: Text(
                            error!,
                            textAlign: TextAlign.center,
                            style: const TextStyle(color: Color(0xFFFF7B85)),
                          ),
                        ),
                      const SizedBox(height: 18),
                      const Text(
                        'Подключение: $identityBase',
                        textAlign: TextAlign.center,
                        style: TextStyle(
                          fontSize: 10,
                          color: Color(0xFF7884A7),
                        ),
                      ),
                    ],
                  ),
                ),
              ),
            ),
          ),
        ),
      );
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key, required this.user, required this.onLogout});

  final Map<String, dynamic> user;
  final Future<void> Function() onLogout;

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  SnichatMatrixService? _matrix;
  bool _connecting = true;
  String? _matrixError;
  int _tab = 0;

  @override
  void initState() {
    super.initState();
    _connect();
  }

  Future<void> _connect() async {
    try {
      final service = await SnichatMatrixService.connect();
      if (!mounted) {
        await service.client.dispose();
        return;
      }
      setState(() {
        _matrix = service;
        _connecting = false;
      });
      final recoveryKey = await secureStorage.read(
        key: 'matrix_recovery_key_pending_notice',
      );
      if (recoveryKey != null && mounted) {
        await secureStorage.delete(key: 'matrix_recovery_key_pending_notice');
        if (!mounted) return;
        await showDialog<void>(
          context: context,
          barrierDismissible: false,
          builder: (dialogContext) => AlertDialog(
            title: const Text('Ключ восстановления E2EE'),
            content: SelectableText(
              'Сохрани этот ключ отдельно. Он понадобится для восстановления '
              'зашифрованных чатов на новом устройстве.\n\n$recoveryKey',
            ),
            actions: [
              TextButton(
                onPressed: () async {
                  await Clipboard.setData(ClipboardData(text: recoveryKey));
                  if (dialogContext.mounted) Navigator.pop(dialogContext);
                },
                child: const Text('Скопировать и закрыть'),
              ),
            ],
          ),
        );
      }
    } catch (e) {
      if (mounted) {
        setState(() {
          _connecting = false;
          _matrixError = e.toString().replaceFirst('Exception: ', '');
        });
      }
    }
  }

  Future<void> _logout() async {
    try {
      await _matrix?.logout();
    } catch (_) {}
    await widget.onLogout();
  }

  @override
  Widget build(BuildContext context) {
    final matrix = _matrix?.client;
    return Scaffold(
      body: DecoratedBox(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [
              Color(0xFF101A3A),
              Color(0xFF080B1B),
              Color(0xFF1A1035),
            ],
          ),
        ),
        child: SafeArea(
          child: Column(
            children: [
              Padding(
                padding: const EdgeInsets.fromLTRB(20, 12, 12, 12),
                child: Row(
                  children: [
                    const Icon(
                      Icons.bubble_chart_rounded,
                      color: Color(0xFF9B8BFF),
                      size: 30,
                    ),
                    const SizedBox(width: 10),
                    const Expanded(
                      child: Text(
                        'Snichat',
                        style: TextStyle(
                          fontSize: 24,
                          fontWeight: FontWeight.w800,
                        ),
                      ),
                    ),
                    IconButton(
                      onPressed: _logout,
                      tooltip: 'Выйти',
                      icon: const Icon(Icons.logout),
                    ),
                  ],
                ),
              ),
              Expanded(
                child: _connecting
                    ? const Center(child: CircularProgressIndicator())
                    : matrix == null
                        ? _ConnectionError(
                            message: _matrixError ?? 'Matrix не подключён',
                            onRetry: () {
                              setState(() {
                                _connecting = true;
                                _matrixError = null;
                              });
                              _connect();
                            },
                          )
                        : IndexedStack(
                            index: _tab,
                            children: [
                              MatrixRoomList(client: matrix),
                              _ContactsPage(client: matrix),
                              _ProfilePage(user: widget.user),
                            ],
                          ),
              ),
            ],
          ),
        ),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (value) => setState(() => _tab = value),
        backgroundColor: const Color(0xFF10152A),
        destinations: const [
          NavigationDestination(
            icon: Icon(Icons.forum_outlined),
            label: 'Чаты',
          ),
          NavigationDestination(
            icon: Icon(Icons.people_outline),
            label: 'Контакты',
          ),
          NavigationDestination(
            icon: Icon(Icons.person_outline),
            label: 'Профиль',
          ),
        ],
      ),
    );
  }
}

class _ConnectionError extends StatelessWidget {
  const _ConnectionError({required this.message, required this.onRetry});

  final String message;
  final VoidCallback onRetry;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.cloud_off_outlined,
                size: 54,
                color: Color(0xFFFF9A9A),
              ),
              const SizedBox(height: 14),
              const Text(
                'Нет соединения с чатами',
                style: TextStyle(fontSize: 21, fontWeight: FontWeight.bold),
              ),
              const SizedBox(height: 8),
              Text(message, textAlign: TextAlign.center),
              const SizedBox(height: 16),
              FilledButton(
                onPressed: onRetry,
                child: const Text('Повторить'),
              ),
            ],
          ),
        ),
      );
}

class MatrixRoomList extends StatelessWidget {
  const MatrixRoomList({super.key, required this.client});

  final Client client;

  Future<void> _newChat(BuildContext context) async {
    final input = await showDialog<String>(
      context: context,
      builder: (_) => const _NewChatDialog(),
    );
    if (input == null || input.trim().isEmpty || !context.mounted) return;
    try {
      if (!client.encryptionEnabled) {
        throw StateError('На этой платформе пока не подключён модуль E2EE. Чаты не будут созданы без шифрования.');
      }
      String? matrixUserId;
      if (input.startsWith('@')) {
        matrixUserId = input.trim();
      } else if (RegExp(r'^\+[1-9]\d{7,14}$').hasMatch(input.trim())) {
        final session = await secureStorage.read(key: 'session');
        if (session == null) throw StateError('Сессия истекла. Войди заново.');
        final response = await http
            .post(
              Uri.parse('$identityBase/v1/users/lookup'),
              headers: {
                'content-type': 'application/json',
                'authorization': 'Bearer $session',
              },
              body: jsonEncode({'phone': input.trim()}),
            )
            .timeout(const Duration(seconds: 12));
        final result = jsonDecode(response.body) as Map<String, dynamic>;
        if (response.statusCode != 200) {
          throw StateError(result['error']?.toString() ?? 'Пользователь не найден');
        }
        matrixUserId = (result['user'] as Map<String, dynamic>)['matrixUserId'] as String?;
        if (matrixUserId == null || matrixUserId.isEmpty) {
          throw StateError('У пользователя ещё не настроен зашифрованный чат.');
        }
      }
      final roomId = matrixUserId != null
          ? await client.startDirectChat(
              UserId(matrixUserId),
              enableEncryption: true,
            )
          : await client.createGroupChat(
              groupName: input.trim(),
              enableEncryption: true,
            );
      final room = client.getRoomById(roomId);
      if (room != null && context.mounted) {
        Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => MatrixRoomPage(room: room)),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Не удалось создать чат: $e')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.transparent,
        floatingActionButton: FloatingActionButton(
          onPressed: () => _newChat(context),
          tooltip: 'Новый чат',
          backgroundColor: const Color(0xFF7867F0),
          child: const Icon(Icons.add),
        ),
        body: StreamBuilder(
          stream: client.onSync.stream,
          builder: (context, _) {
            final rooms = client.rooms.where((room) => !room.isSpace).toList();
            if (rooms.isEmpty) {
              return Center(
                child: Padding(
                  padding: const EdgeInsets.all(28),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.forum_outlined,
                        size: 58,
                        color: Color(0xFF9B8BFF),
                      ),
                      const SizedBox(height: 14),
                      const Text(
                        'Пока нет чатов',
                        style: TextStyle(
                          fontSize: 22,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        'Нажми +, чтобы начать личный или групповой чат.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Color(0xFF9BA7C9)),
                      ),
                    ],
                  ),
                ),
              );
            }
            return ListView.separated(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 88),
              itemCount: rooms.length,
              separatorBuilder: (_, __) =>
                  const Divider(height: 1, indent: 72),
              itemBuilder: (context, index) {
                final room = rooms[index];
                final title = room.getLocalizedDisplayname();
                return ListTile(
                  leading: CircleAvatar(
                    backgroundColor: const Color(0xFF29244E),
                    child: Text(
                      title.trim().isEmpty ? '?' : title.characters.first,
                    ),
                  ),
                  title: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    room.lastEvent?.body ?? 'Нет сообщений',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: room.notificationCount > 0
                      ? Badge(label: Text('${room.notificationCount}'))
                      : null,
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute(
                      builder: (_) => MatrixRoomPage(room: room),
                    ),
                  ),
                );
              },
            );
          },
        ),
      );
}

class _NewChatDialog extends StatefulWidget {
  const _NewChatDialog();

  @override
  State<_NewChatDialog> createState() => _NewChatDialogState();
}

class _NewChatDialogState extends State<_NewChatDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: const Text('Новый чат'),
        content: TextField(
          controller: _controller,
          autofocus: true,
          decoration: const InputDecoration(
            hintText: '+79991234567 или название группы',
            helperText:
                'Номер телефона Snichat — для личного чата. Любой другой текст — название группы.',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, _controller.text.trim()),
            child: const Text('Создать'),
          ),
        ],
      );
}

class MatrixRoomPage extends StatefulWidget {
  const MatrixRoomPage({super.key, required this.room});

  final Room room;

  @override
  State<MatrixRoomPage> createState() => _MatrixRoomPageState();
}

class _MatrixRoomPageState extends State<MatrixRoomPage> {
  final _input = TextEditingController();
  Timeline? _timeline;
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.room
        .getTimeline(onUpdate: () {
          if (mounted) setState(() {});
        })
        .then((timeline) {
          if (mounted) {
            setState(() => _timeline = timeline);
          } else {
            timeline.cancelSubscriptions();
          }
        })
        .catchError((Object error) {
          if (mounted) setState(() => _error = error.toString());
        });
  }

  @override
  void dispose() {
    _timeline?.cancelSubscriptions();
    _input.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await widget.room.sendTextEvent(text);
      _input.clear();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
    if (mounted) setState(() => _sending = false);
  }

  @override
  Widget build(BuildContext context) {
    final events = _timeline?.events
            .where((event) => event.type == EventTypes.Message)
            .toList() ??
        [];
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.room.getLocalizedDisplayname()),
        backgroundColor: const Color(0xFF10152A),
      ),
      body: Column(
        children: [
          Expanded(
            child: _timeline == null
                ? const Center(child: CircularProgressIndicator())
                : ListView.builder(
                    reverse: true,
                    padding: const EdgeInsets.all(12),
                    itemCount: events.length,
                    itemBuilder: (context, index) {
                      final event = events[index];
                      final mine = event.senderId == widget.room.client.userID;
                      return Align(
                        alignment:
                            mine ? Alignment.centerRight : Alignment.centerLeft,
                        child: Container(
                          constraints: const BoxConstraints(maxWidth: 320),
                          margin: const EdgeInsets.symmetric(vertical: 4),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 10,
                          ),
                          decoration: BoxDecoration(
                            color: mine
                                ? const Color(0xFF5545B8)
                                : const Color(0xFF202743),
                            borderRadius: BorderRadius.circular(16),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              if (!mine)
                                Text(
                                  event.senderFromMemoryOrFallback
                                      .calcDisplayname(),
                                  style: const TextStyle(
                                    color: Color(0xFFBDB3FF),
                                    fontSize: 11,
                                  ),
                                ),
                              Text(event.body),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Text(
                _error!,
                style: const TextStyle(color: Color(0xFFFF8B96)),
              ),
            ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _input,
                      minLines: 1,
                      maxLines: 5,
                      onSubmitted: (_) => _send(),
                      decoration: InputDecoration(
                        hintText: 'Сообщение…',
                        filled: true,
                        fillColor: const Color(0xFF171D36),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(24),
                          borderSide: BorderSide.none,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filled(
                    onPressed: _sending ? null : _send,
                    icon: _sending
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.send_rounded),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ContactsPage extends StatelessWidget {
  const _ContactsPage({required this.client});

  final Client client;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: const [
              Icon(
                Icons.people_outline,
                size: 58,
                color: Color(0xFF9B8BFF),
              ),
              SizedBox(height: 14),
              Text(
                'Контакты',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
              ),
              SizedBox(height: 8),
              Text(
                'Список пользователей и синхронизация телефонной книги — следующий этап.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFF9BA7C9)),
              ),
            ],
          ),
        ),
      );
}

class _ProfilePage extends StatelessWidget {
  const _ProfilePage({required this.user});

  final Map<String, dynamic> user;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.account_circle_outlined,
                size: 58,
                color: Color(0xFF9B8BFF),
              ),
              const SizedBox(height: 14),
              Text(
                user['nickname']?.toString() ?? 'Профиль',
                style: const TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                user['phone']?.toString() ?? '',
                style: const TextStyle(color: Color(0xFF9BA7C9)),
              ),
            ],
          ),
        ),
      );
}
).hasMatch(input.trim())) {
        final session = await secureStorage.read(key: 'session');
        if (session == null) throw StateError('Сессия истекла. Войди заново.');
        final response = await http
            .post(
              Uri.parse('$identityBase/v1/users/lookup'),
              headers: {
                'content-type': 'application/json',
                'authorization': 'Bearer $session',
              },
              body: jsonEncode({'phone': input.trim()}),
            )
            .timeout(const Duration(seconds: 12));
        final result = jsonDecode(response.body) as Map<String, dynamic>;
        if (response.statusCode != 200) {
          throw StateError(result['error']?.toString() ?? 'Пользователь не найден');
        }
        matrixUserId = (result['user'] as Map<String, dynamic>)['matrixUserId'] as String?;
        if (matrixUserId == null || matrixUserId.isEmpty) {
          throw StateError('У пользователя ещё не настроен зашифрованный чат.');
        }
      }
      final roomId = matrixUserId != null
          ? await client.startDirectChat(
              UserId(matrixUserId),
              enableEncryption: true,
            )
          : await client.createGroupChat(
              groupName: input.trim(),
              enableEncryption: true,
            );
      final room = client.getRoomById(roomId);
      if (room != null && context.mounted) {
        Navigator.of(context).push(
          MaterialPageRoute(builder: (_) => MatrixRoomPage(room: room)),
        );
      }
    } catch (e) {
      if (context.mounted) {
        ScaffoldMessenger.of(context).showSnackBar(
          SnackBar(content: Text('Не удалось создать чат: $e')),
        );
      }
    }
  }

  @override
  Widget build(BuildContext context) => Scaffold(
        backgroundColor: Colors.transparent,
        floatingActionButton: FloatingActionButton(
          onPressed: () => _newChat(context),
          tooltip: 'Новый чат',
          backgroundColor: const Color(0xFF7867F0),
          child: const Icon(Icons.add),
        ),
        body: StreamBuilder(
          stream: client.onSync.stream,
          builder: (context, _) {
            final rooms = client.rooms.where((room) => !room.isSpace).toList();
            if (rooms.isEmpty) {
              return Center(
                child: Padding(
                  padding: const EdgeInsets.all(28),
                  child: Column(
                    mainAxisSize: MainAxisSize.min,
                    children: [
                      const Icon(
                        Icons.forum_outlined,
                        size: 58,
                        color: Color(0xFF9B8BFF),
                      ),
                      const SizedBox(height: 14),
                      const Text(
                        'Пока нет чатов',
                        style: TextStyle(
                          fontSize: 22,
                          fontWeight: FontWeight.bold,
                        ),
                      ),
                      const SizedBox(height: 8),
                      const Text(
                        'Нажми +, чтобы начать личный или групповой чат.',
                        textAlign: TextAlign.center,
                        style: TextStyle(color: Color(0xFF9BA7C9)),
                      ),
                    ],
                  ),
                ),
              );
            }
            return ListView.separated(
              padding: const EdgeInsets.fromLTRB(12, 8, 12, 88),
              itemCount: rooms.length,
              separatorBuilder: (_, __) =>
                  const Divider(height: 1, indent: 72),
              itemBuilder: (context, index) {
                final room = rooms[index];
                final title = room.getLocalizedDisplayname();
                return ListTile(
                  leading: CircleAvatar(
                    backgroundColor: const Color(0xFF29244E),
                    child: Text(
                      title.trim().isEmpty ? '?' : title.characters.first,
                    ),
                  ),
                  title: Text(
                    title,
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  subtitle: Text(
                    room.lastEvent?.body ?? 'Нет сообщений',
                    maxLines: 1,
                    overflow: TextOverflow.ellipsis,
                  ),
                  trailing: room.notificationCount > 0
                      ? Badge(label: Text('${room.notificationCount}'))
                      : null,
                  onTap: () => Navigator.of(context).push(
                    MaterialPageRoute(
                      builder: (_) => MatrixRoomPage(room: room),
                    ),
                  ),
                );
              },
            );
          },
        ),
      );
}

class _NewChatDialog extends StatefulWidget {
  const _NewChatDialog();

  @override
  State<_NewChatDialog> createState() => _NewChatDialogState();
}

class _NewChatDialogState extends State<_NewChatDialog> {
  final _controller = TextEditingController();

  @override
  void dispose() {
    _controller.dispose();
    super.dispose();
  }

  @override
  Widget build(BuildContext context) => AlertDialog(
        title: const Text('Новый чат'),
        content: TextField(
          controller: _controller,
          autofocus: true,
          decoration: const InputDecoration(
            hintText: '@user:server или название группы',
            helperText:
                'Укажи Matrix ID пользователя (@имя:сервер) или название группы.',
          ),
        ),
        actions: [
          TextButton(
            onPressed: () => Navigator.pop(context),
            child: const Text('Отмена'),
          ),
          FilledButton(
            onPressed: () => Navigator.pop(context, _controller.text.trim()),
            child: const Text('Создать'),
          ),
        ],
      );
}

class MatrixRoomPage extends StatefulWidget {
  const MatrixRoomPage({super.key, required this.room});

  final Room room;

  @override
  State<MatrixRoomPage> createState() => _MatrixRoomPageState();
}

class _MatrixRoomPageState extends State<MatrixRoomPage> {
  final _input = TextEditingController();
  Timeline? _timeline;
  bool _sending = false;
  String? _error;

  @override
  void initState() {
    super.initState();
    widget.room
        .getTimeline(onUpdate: () {
          if (mounted) setState(() {});
        })
        .then((timeline) {
          if (mounted) {
            setState(() => _timeline = timeline);
          } else {
            timeline.cancelSubscriptions();
          }
        })
        .catchError((Object error) {
          if (mounted) setState(() => _error = error.toString());
        });
  }

  @override
  void dispose() {
    _timeline?.cancelSubscriptions();
    _input.dispose();
    super.dispose();
  }

  Future<void> _send() async {
    final text = _input.text.trim();
    if (text.isEmpty || _sending) return;
    setState(() {
      _sending = true;
      _error = null;
    });
    try {
      await widget.room.sendTextEvent(text);
      _input.clear();
    } catch (e) {
      if (mounted) setState(() => _error = e.toString());
    }
    if (mounted) setState(() => _sending = false);
  }

  @override
  Widget build(BuildContext context) {
    final events = _timeline?.events
            .where((event) => event.type == EventTypes.Message)
            .toList() ??
        [];
    return Scaffold(
      appBar: AppBar(
        title: Text(widget.room.getLocalizedDisplayname()),
        backgroundColor: const Color(0xFF10152A),
      ),
      body: Column(
        children: [
          Expanded(
            child: _timeline == null
                ? const Center(child: CircularProgressIndicator())
                : ListView.builder(
                    reverse: true,
                    padding: const EdgeInsets.all(12),
                    itemCount: events.length,
                    itemBuilder: (context, index) {
                      final event = events[index];
                      final mine = event.senderId == widget.room.client.userID;
                      return Align(
                        alignment:
                            mine ? Alignment.centerRight : Alignment.centerLeft,
                        child: Container(
                          constraints: const BoxConstraints(maxWidth: 320),
                          margin: const EdgeInsets.symmetric(vertical: 4),
                          padding: const EdgeInsets.symmetric(
                            horizontal: 14,
                            vertical: 10,
                          ),
                          decoration: BoxDecoration(
                            color: mine
                                ? const Color(0xFF5545B8)
                                : const Color(0xFF202743),
                            borderRadius: BorderRadius.circular(16),
                          ),
                          child: Column(
                            crossAxisAlignment: CrossAxisAlignment.start,
                            children: [
                              if (!mine)
                                Text(
                                  event.senderFromMemoryOrFallback
                                      .calcDisplayname(),
                                  style: const TextStyle(
                                    color: Color(0xFFBDB3FF),
                                    fontSize: 11,
                                  ),
                                ),
                              Text(event.body),
                            ],
                          ),
                        ),
                      );
                    },
                  ),
          ),
          if (_error != null)
            Padding(
              padding: const EdgeInsets.symmetric(horizontal: 12),
              child: Text(
                _error!,
                style: const TextStyle(color: Color(0xFFFF8B96)),
              ),
            ),
          SafeArea(
            top: false,
            child: Padding(
              padding: const EdgeInsets.fromLTRB(12, 6, 12, 10),
              child: Row(
                children: [
                  Expanded(
                    child: TextField(
                      controller: _input,
                      minLines: 1,
                      maxLines: 5,
                      onSubmitted: (_) => _send(),
                      decoration: InputDecoration(
                        hintText: 'Сообщение…',
                        filled: true,
                        fillColor: const Color(0xFF171D36),
                        border: OutlineInputBorder(
                          borderRadius: BorderRadius.circular(24),
                          borderSide: BorderSide.none,
                        ),
                      ),
                    ),
                  ),
                  const SizedBox(width: 8),
                  IconButton.filled(
                    onPressed: _sending ? null : _send,
                    icon: _sending
                        ? const SizedBox(
                            width: 18,
                            height: 18,
                            child: CircularProgressIndicator(strokeWidth: 2),
                          )
                        : const Icon(Icons.send_rounded),
                  ),
                ],
              ),
            ),
          ),
        ],
      ),
    );
  }
}

class _ContactsPage extends StatelessWidget {
  const _ContactsPage({required this.client});

  final Client client;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: const [
              Icon(
                Icons.people_outline,
                size: 58,
                color: Color(0xFF9B8BFF),
              ),
              SizedBox(height: 14),
              Text(
                'Контакты',
                style: TextStyle(fontSize: 22, fontWeight: FontWeight.bold),
              ),
              SizedBox(height: 8),
              Text(
                'Список пользователей и синхронизация телефонной книги — следующий этап.',
                textAlign: TextAlign.center,
                style: TextStyle(color: Color(0xFF9BA7C9)),
              ),
            ],
          ),
        ),
      );
}

class _ProfilePage extends StatelessWidget {
  const _ProfilePage({required this.user});

  final Map<String, dynamic> user;

  @override
  Widget build(BuildContext context) => Center(
        child: Padding(
          padding: const EdgeInsets.all(28),
          child: Column(
            mainAxisSize: MainAxisSize.min,
            children: [
              const Icon(
                Icons.account_circle_outlined,
                size: 58,
                color: Color(0xFF9B8BFF),
              ),
              const SizedBox(height: 14),
              Text(
                user['nickname']?.toString() ?? 'Профиль',
                style: const TextStyle(
                  fontSize: 22,
                  fontWeight: FontWeight.bold,
                ),
              ),
              const SizedBox(height: 8),
              Text(
                user['phone']?.toString() ?? '',
                style: const TextStyle(color: Color(0xFF9BA7C9)),
              ),
            ],
          ),
        ),
      );
}
