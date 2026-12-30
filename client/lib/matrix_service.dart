import 'package:flutter/foundation.dart' show kIsWeb;
import 'package:flutter_secure_storage/flutter_secure_storage.dart';
import 'package:matrix/matrix.dart';
import 'package:matrix/encryption.dart';
import 'package:path/path.dart' as p;
import 'package:path_provider/path_provider.dart';
import 'package:sqflite/sqflite.dart' as sqflite;

import 'matrix_platform.dart';

const _storage = FlutterSecureStorage();

class SnichatMatrixService {
  SnichatMatrixService._(this.client);
  final Client client;

  static Future<SnichatMatrixService> connect({bool waitForSync = false}) async {
    final token = await _storage.read(key: 'matrix_access_token');
    final homeserver = await _storage.read(key: 'matrix_homeserver');
    final userId = await _storage.read(key: 'matrix_user_id');
    final deviceId = await _storage.read(key: 'matrix_device_id');
    if ([token, homeserver, userId, deviceId].any((value) => value == null || value.isEmpty)) {
      throw StateError('Matrix-сессия не создана. Проверьте адрес сервера и повторите вход.');
    }

    final database = await MatrixSdkDatabase.init(
      'snichat_matrix',
      database: kIsWeb ? null : await _openDatabase(),
    );
    final client = Client(
      'Snichat',
      database: database,
      nativeImplementations: createMatrixNativeImplementations(),
    );
    await client.init(
      newToken: token,
      newHomeserver: Uri.parse(homeserver!),
      newUserID: UserId(userId!),
      newDeviceID: DeviceId(deviceId!),
      waitForFirstSync: waitForSync,
    );

    if (!kIsWeb && client.encryptionEnabled) {
      final cryptoState = await client.getCryptoIdentityState();
      if (!cryptoState.connected) {
        final recoveryKey = await _storage.read(key: 'matrix_recovery_key');
        if (cryptoState.initialized && recoveryKey != null && recoveryKey.isNotEmpty) {
          await client.restoreCryptoIdentity(recoveryKey);
        } else if (!cryptoState.initialized) {
          final generated = await client.initCryptoIdentity();
          await _storage.write(key: 'matrix_recovery_key', value: generated);
          await _storage.write(key: 'matrix_recovery_key_pending_notice', value: generated);
        } else {
          throw StateError('Не найден ключ восстановления E2EE для этого устройства.');
        }
      }
    }
    return SnichatMatrixService._(client);
  }

  static Future<sqflite.Database> _openDatabase() async {
    final directory = await getApplicationSupportDirectory();
    return sqflite.openDatabase(p.join(directory.path, 'snichat_matrix.db'));
  }

  Future<void> logout() async {
    try { await client.logout(); } catch (_) { await client.clear(); }
    await client.dispose();
  }
}
