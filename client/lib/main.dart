import 'package:flutter/material.dart';

void main() => runApp(const SnichatApp());

class SnichatApp extends StatelessWidget {
  const SnichatApp({super.key});

  @override
  Widget build(BuildContext context) {
    const background = Color(0xFF080B1B);
    return MaterialApp(
      debugShowCheckedModeBanner: false,
      title: 'Snichat',
      theme: ThemeData(
        brightness: Brightness.dark,
        scaffoldBackgroundColor: background,
        colorScheme: ColorScheme.fromSeed(
          seedColor: const Color(0xFF8B5CF6),
          brightness: Brightness.dark,
          surface: const Color(0xFF151A31),
        ),
        useMaterial3: true,
      ),
      home: const HomeScreen(),
    );
  }
}

class HomeScreen extends StatefulWidget {
  const HomeScreen({super.key});

  @override
  State<HomeScreen> createState() => _HomeScreenState();
}

class _HomeScreenState extends State<HomeScreen> {
  int _tab = 0;
  final _pages = const [ChatsPage(), ContactsPage(), ProfilePage()];

  @override
  Widget build(BuildContext context) {
    return Scaffold(
      body: DecoratedBox(
        decoration: const BoxDecoration(
          gradient: LinearGradient(
            begin: Alignment.topLeft,
            end: Alignment.bottomRight,
            colors: [Color(0xFF101A3A), Color(0xFF080B1B), Color(0xFF1A1035)],
          ),
        ),
        child: SafeArea(child: _pages[_tab]),
      ),
      bottomNavigationBar: NavigationBar(
        selectedIndex: _tab,
        onDestinationSelected: (value) => setState(() => _tab = value),
        backgroundColor: const Color(0xFF10152A),
        indicatorColor: const Color(0xFF43327B),
        destinations: const [
          NavigationDestination(icon: Icon(Icons.forum_outlined), selectedIcon: Icon(Icons.forum), label: 'Чаты'),
          NavigationDestination(icon: Icon(Icons.people_outline), selectedIcon: Icon(Icons.people), label: 'Контакты'),
          NavigationDestination(icon: Icon(Icons.person_outline), selectedIcon: Icon(Icons.person), label: 'Профиль'),
        ],
      ),
    );
  }
}

class ChatsPage extends StatelessWidget {
  const ChatsPage({super.key});

  static const _chats = [
    _Chat('Команда Snichat', 'Добро пожаловать в новый Snichat', 'Сейчас', 'S', Color(0xFF7657E8), 2),
    _Chat('Александр', 'Отправил фотографию', '12:42', 'A', Color(0xFF247E9B), 0),
    _Chat('Друзья', 'Мария: Отлично, договорились!', 'Вчера', 'Д', Color(0xFFB05D9A), 0),
  ];

  @override
  Widget build(BuildContext context) {
    return Column(
      crossAxisAlignment: CrossAxisAlignment.start,
      children: [
        Padding(
          padding: const EdgeInsets.fromLTRB(22, 18, 22, 14),
          child: Row(
            children: [
              Container(
                width: 42, height: 42,
                decoration: BoxDecoration(
                  borderRadius: BorderRadius.circular(14),
                  gradient: const LinearGradient(colors: [Color(0xFF6D5AE6), Color(0xFF28A6C7)]),
                ),
                child: const Icon(Icons.bubble_chart_rounded, color: Colors.white),
              ),
              const SizedBox(width: 12),
              const Expanded(
                child: Column(crossAxisAlignment: CrossAxisAlignment.start, children: [
                  Text('Snichat', style: TextStyle(fontSize: 25, fontWeight: FontWeight.w800, letterSpacing: .2)),
                  Text('Твои разговоры — твоя вселенная', style: TextStyle(color: Color(0xFF9BA7C9), fontSize: 11)),
                ]),
              ),
              IconButton(onPressed: () {}, icon: const Icon(Icons.search_rounded)),
              IconButton(onPressed: () {}, icon: const Icon(Icons.edit_square)),
            ],
          ),
        ),
        Padding(
          padding: const EdgeInsets.symmetric(horizontal: 20),
          child: Container(
            padding: const EdgeInsets.symmetric(horizontal: 14, vertical: 12),
            decoration: BoxDecoration(
              color: const Color(0xFF1B2342).withOpacity(.82),
              borderRadius: BorderRadius.circular(16),
              border: Border.all(color: const Color(0xFF6B69C9).withOpacity(.28)),
            ),
            child: const Row(children: [
              Icon(Icons.lock_outline, color: Color(0xFF9B8BFF), size: 18),
              SizedBox(width: 10),
              Expanded(child: Text('Личные и групповые чаты с E2EE', style: TextStyle(fontSize: 12, color: Color(0xFFD5D8F4)))),
              Icon(Icons.chevron_right, color: Color(0xFF9BA7C9)),
            ]),
          ),
        ),
        const Padding(
          padding: EdgeInsets.fromLTRB(22, 24, 22, 10),
          child: Text('ТВОИ ЧАТЫ', style: TextStyle(color: Color(0xFF8995B8), fontSize: 11, fontWeight: FontWeight.w700, letterSpacing: 1.5)),
        ),
        Expanded(
          child: ListView.separated(
            padding: const EdgeInsets.fromLTRB(12, 0, 12, 18),
            itemCount: _chats.length,
            separatorBuilder: (_, __) => const SizedBox(height: 5),
            itemBuilder: (context, index) {
              final chat = _chats[index];
              return ListTile(
                shape: RoundedRectangleBorder(borderRadius: BorderRadius.circular(17)),
                tileColor: const Color(0xFF11182F).withOpacity(.72),
                leading: CircleAvatar(
                  radius: 25, backgroundColor: chat.color,
                  child: Text(chat.letter, style: const TextStyle(fontWeight: FontWeight.bold, color: Colors.white)),
                ),
                title: Text(chat.name, style: const TextStyle(fontWeight: FontWeight.w700, fontSize: 14)),
                subtitle: Text(chat.message, maxLines: 1, overflow: TextOverflow.ellipsis, style: const TextStyle(color: Color(0xFF9BA7C9), fontSize: 12)),
                trailing: Column(mainAxisAlignment: MainAxisAlignment.center, crossAxisAlignment: CrossAxisAlignment.end, children: [
                  Text(chat.time, style: const TextStyle(color: Color(0xFF8995B8), fontSize: 10)),
                  if (chat.unread > 0) ...[
                    const SizedBox(height: 5),
                    Container(padding: const EdgeInsets.symmetric(horizontal: 7, vertical: 2), decoration: const BoxDecoration(color: Color(0xFF7961E8), shape: BoxShape.circle), child: Text('${chat.unread}', style: const TextStyle(fontSize: 10, fontWeight: FontWeight.bold))),
                  ],
                ]),
                onTap: () => ScaffoldMessenger.of(context).showSnackBar(const SnackBar(content: Text('Подключение чатов появится на следующем этапе.'))),
              );
            },
          ),
        ),
      ],
    );
  }
}

class ContactsPage extends StatelessWidget {
  const ContactsPage({super.key});
  @override
  Widget build(BuildContext context) => const _PlaceholderPage(icon: Icons.people_alt_outlined, title: 'Контакты', subtitle: 'Твои контакты Snichat появятся здесь.');
}

class ProfilePage extends StatelessWidget {
  const ProfilePage({super.key});
  @override
  Widget build(BuildContext context) => const _PlaceholderPage(icon: Icons.person_pin_circle_outlined, title: 'Профиль', subtitle: 'Настройки аккаунта, аватар и приватность.');
}

class _PlaceholderPage extends StatelessWidget {
  const _PlaceholderPage({required this.icon, required this.title, required this.subtitle});
  final IconData icon;
  final String title;
  final String subtitle;
  @override
  Widget build(BuildContext context) => Center(child: Padding(padding: const EdgeInsets.all(28), child: Column(mainAxisSize: MainAxisSize.min, children: [
    Icon(icon, size: 58, color: const Color(0xFF9B8BFF)),
    const SizedBox(height: 14),
    Text(title, style: const TextStyle(fontSize: 23, fontWeight: FontWeight.bold)),
    const SizedBox(height: 8),
    Text(subtitle, textAlign: TextAlign.center, style: const TextStyle(color: Color(0xFF9BA7C9))),
  ])));
}

class _Chat {
  const _Chat(this.name, this.message, this.time, this.letter, this.color, this.unread);
  final String name, message, time, letter;
  final Color color;
  final int unread;
}